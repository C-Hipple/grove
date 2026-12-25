import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import packageJson from "../../package.json" with { type: "json" };
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateRefusal } from "../policy/managedUpdates.ts";
import * as ProcessRunner from "../processRunner.ts";
import { isServerOwnershipHeld } from "../serverOwnership.ts";
import { RESTART_SIGNAL } from "../serverReexec.ts";
import {
  type PersistedServerRuntimeState,
  readLiveServerRuntimeState,
} from "../serverRuntimeState.ts";
import * as GroveUpdate from "../service/groveUpdate.ts";
import type { PinnedRuntimeProgress } from "../service/pinnedRuntime.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";

const RESTART_TIMEOUT = "2 minutes";

/** Redraws one line in a terminal; prints each stage once anywhere else. */
const progressReporter = (version: string) => {
  const interactive = process.stderr.isTTY === true;
  let shown = "";
  return (progress: PinnedRuntimeProgress) => {
    const percent =
      progress.stage === "download" && progress.total !== undefined && interactive
        ? ` ${Math.floor((progress.received / progress.total) * 100)}%`
        : "";
    const label = {
      download: `Downloading Grove ${version}...`,
      verify: "Checking the download...",
      extract: "Unpacking...",
      validate: "Starting it once to check it runs...",
      cached: `Grove ${version} is already downloaded.`,
    }[progress.stage];
    const line = `${label}${percent}`;
    if (line === shown) return;
    const newStage = !shown.startsWith(label);
    process.stderr.write(
      interactive ? `${newStage && shown !== "" ? "\n" : "\r\x1b[2K"}${line}` : `${line}\n`,
    );
    shown = line;
  };
};

const threads = (count: number) => (count === 1 ? "1 thread is" : `${count} threads are`);

/** Whether the server at `statePath` came back as `version`. */
const awaitRestart = (statePath: string, version: string) =>
  readLiveServerRuntimeState(statePath).pipe(
    Effect.map(Option.exists((state) => state.serverVersion === version)),
    Effect.repeat({ until: (ready) => ready, schedule: Schedule.spaced("500 millis") }),
    Effect.timeout(RESTART_TIMEOUT),
    Effect.orElseSucceed(() => false),
  );

const restartServer = Effect.fn("cli.update.restartServer")(function* (input: {
  readonly server: PersistedServerRuntimeState;
  readonly version: string;
  readonly force: boolean;
  readonly dbPath: string;
  readonly statePath: string;
  readonly rollbackHint: string;
}) {
  const { server, version } = input;
  const running = `Grove ${server.serverVersion ?? "(unknown version)"} is still running (pid ${server.pid}).`;
  if (server.restartable !== true || !isServerOwnershipHeld(input.statePath)) {
    yield* Console.log(`${running} Stop it and start Grove again to use ${version}.`);
    return;
  }
  if (!input.force) {
    const active = yield* GroveUpdate.countActiveThreads(input.dbPath);
    if (active !== 0) {
      const why =
        active === undefined ? "It may have threads working." : `${threads(active)} working.`;
      yield* Console.log(
        `${running} ${why} Run \`grove update --restart\` to restart it now; supported threads continue afterwards.`,
      );
      return;
    }
  }
  yield* Console.log(`Restarting Grove (pid ${server.pid}) in its own terminal...`);
  yield* Effect.try({
    try: () => process.kill(server.pid, RESTART_SIGNAL),
    catch: (cause) =>
      new GroveUpdate.GroveUpdateError({
        reason: `Could not ask the running server to restart. Stop it and start Grove again to use ${version}.`,
        cause,
      }),
  });
  if (!(yield* awaitRestart(input.statePath, version))) {
    return yield* new GroveUpdate.GroveUpdateError({
      reason: `Grove ${version} has not started yet. Check the terminal it runs in.${input.rollbackHint}`,
    });
  }
  yield* Console.log(`Grove ${version} is running at ${server.origin}.`);
});

const runUpdate = Effect.fn("cli.update.run")(function* (
  flags: {
    readonly version: Option.Option<string>;
    readonly restart: boolean;
    readonly packaged: boolean;
  },
  config: {
    readonly baseDir: string;
    readonly dbPath: string;
    readonly serverRuntimeStatePath: string;
  },
) {
  const { document } = yield* ManagedPolicy.ManagedPolicy;
  const refusal = managedUpdateRefusal(document);
  if (refusal !== undefined) return yield* new GroveUpdate.GroveUpdateError({ reason: refusal });
  if (document?.limits?.updates?.feedUrl !== undefined) {
    return yield* new GroveUpdate.GroveUpdateError({
      reason: `${document.organization} sends Grove updates through its own mirror, which \`grove update\` does not use.`,
    });
  }
  if (!(yield* HostProcess.IsExecutable) && !flags.packaged) {
    return yield* new GroveUpdate.GroveUpdateError({
      reason:
        "This Grove runs from a source checkout. To update it, pull the changes, build again and restart.\nTo switch the `grove` command to the packaged releases instead, run `grove update --packaged`.",
    });
  }
  const requested = Option.map(flags.version, (value) => GroveUpdate.parseGroveVersion(value));
  if (Option.isSome(requested) && requested.value === undefined) {
    return yield* new CliError.UserError({
      cause: flags.version,
      userMessage: "Pass an exact version, such as `grove update 1.2.3`.",
    });
  }

  const path = yield* Path.Path;
  const version = Option.getOrUndefined(requested) ?? (yield* GroveUpdate.resolveLatestVersion());
  const previous = yield* GroveUpdate.currentVersion(config.baseDir);
  const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);

  const report = progressReporter(version);
  let progressShown = false;
  const paths = yield* GroveUpdate.installVersion({
    baseDir: config.baseDir,
    version,
    onProgress: (progress) => {
      if (version === previous && progress.stage === "cached") return;
      progressShown = true;
      report(progress);
    },
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if (progressShown && process.stderr.isTTY) process.stderr.write("\n");
      }),
    ),
  );

  let rollbackHint = "";
  if (version === previous) {
    yield* Console.log(`Grove ${version} is already installed.`);
  } else {
    // An older version cannot migrate the database, and going back may need the existing backup.
    const goingBack = previous !== undefined && compareSemverVersions(version, previous) < 0;
    const backupPath = goingBack ? undefined : yield* GroveUpdate.backupDatabase(config.dbPath);
    yield* GroveUpdate.activateVersion(paths);
    yield* Console.log(
      `Grove ${version} is installed.${previous === undefined ? "" : ` It replaces ${previous}.`}`,
    );
    if (backupPath !== undefined) {
      yield* Console.log(`The database as it was before the update is at ${backupPath}.`);
    }
    if (goingBack) {
      yield* Console.log(
        `If ${version} cannot open the database, restore ${GroveUpdate.backupPathFor(path, config.dbPath)}, the copy made before the last update.`,
      );
    } else if (previous !== undefined) {
      rollbackHint = ` To go back, run \`grove update ${previous}\`.`;
    }
  }

  const link = yield* GroveUpdate.linkCommand(paths);
  if (link.status === "blocked") {
    yield* Console.log(
      `${link.commandPath} is not a link, so it was left alone. Start this version with ${link.entryPath}.`,
    );
  } else if (link.status === "linked") {
    yield* Console.log(
      `\`grove\` now runs ${link.entryPath}${link.previous === undefined ? "" : ` instead of ${link.previous}`}.`,
    );
  }

  const server = Option.getOrUndefined(running);
  yield* GroveUpdate.pruneVersions(
    config.baseDir,
    new Set(
      [version, previous, server?.serverVersion, packageJson.version].filter(
        (kept) => kept !== undefined,
      ),
    ),
  );
  if (server !== undefined && server.serverVersion !== version) {
    yield* restartServer({
      server,
      version,
      force: flags.restart,
      dbPath: config.dbPath,
      statePath: config.serverRuntimeStatePath,
      rollbackHint,
    });
  }
});

export const updateCommand = Command.make("update", {
  ...projectLocationFlags,
  version: Argument.String("version").pipe(
    Argument.withDescription("Exact version to switch to (defaults to the latest release)."),
    Argument.optional,
  ),
  restart: Flag.Boolean("restart").pipe(
    Flag.withDescription("Restart a running server even while threads are working."),
    Flag.withDefault(false),
  ),
  packaged: Flag.Boolean("packaged").pipe(
    Flag.withDescription("Switch the `grove` command from a source checkout to packaged releases."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withShortDescription("Update Grove to its latest release."),
  Command.withDescription(
    "Download the latest Grove release from GitHub, check it, and switch the `grove` command to it. A running server restarts into it when no thread is working.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
        prepareDirectories: false,
      });
      yield* runUpdate(flags, config).pipe(
        Effect.tapError((error) =>
          GroveUpdate.isGroveUpdateError(error) ? Console.error(error.message) : Effect.void,
        ),
        Effect.provide([ManagedPolicy.layer, ProcessRunner.layer]),
      );
    }),
  ),
);
