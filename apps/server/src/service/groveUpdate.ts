/** Installs Grove's own GitHub releases and switches the `grove` command between them. */
import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchivePlatformKey,
  parseChecksums,
} from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

import { CLI_NAME } from "../cliName.ts";
import * as ProcessRunner from "../processRunner.ts";
import { CURRENT_LINK, VERSIONS_DIR } from "../serverReexec.ts";
import {
  ensurePinnedRuntimeInstalled,
  PinnedRuntimeInstallError,
  type PinnedRuntimePaths,
  pinnedRuntimePaths,
  type PinnedRuntimeProgress,
} from "./pinnedRuntime.ts";

const GROVE_RELEASES_URL = "https://github.com/C-Hipple/grove/releases";

// The version becomes a folder name, so nothing else may pass.
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const ARCHIVE_NAME = /^grove-(.+)-((?:darwin|linux|win32)-(?:arm64|x64))\.(?:tar\.gz|zip)$/;

export class GroveUpdateError extends Schema.TaggedError<GroveUpdateError>()("GroveUpdateError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  // The command prints the message itself, without a stack trace.
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.reason;
  }
}

export const isGroveUpdateError = Schema.is(GroveUpdateError);

const failWith = (reason: string) => (cause: unknown) => new GroveUpdateError({ reason, cause });

/** `0.2.0` from `0.2.0` or `v0.2.0`; undefined for anything that is not an exact version. */
export function parseGroveVersion(value: string): string | undefined {
  const version = value.trim().replace(/^v/, "");
  return VERSION.test(version) ? version : undefined;
}

/**
 * The version of the release GitHub marks as latest. Its checksum list names every archive, so this
 * needs no API call and no API quota.
 */
export const resolveLatestVersion = Effect.fn("GroveUpdate.resolveLatestVersion")(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const response = yield* httpClient
    .get(`${GROVE_RELEASES_URL}/latest/download/${CLI_RELEASE_CHECKSUMS_FILE}`)
    .pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(failWith("Could not reach the Grove releases. Check your connection.")),
    );
  if (response.status === 404) {
    return yield* new GroveUpdateError({ reason: "Grove has no published release yet." });
  }
  if (response.status !== 200) {
    return yield* new GroveUpdateError({
      reason: `Could not read the latest Grove release (HTTP ${response.status}).`,
    });
  }
  const checksums = parseChecksums(
    yield* response.text.pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(failWith("Could not read the latest Grove release.")),
    ),
  );
  for (const fileName of checksums.keys()) {
    const version = parseGroveVersion(ARCHIVE_NAME.exec(fileName)?.[1] ?? "");
    if (version !== undefined) return version;
  }
  return yield* new GroveUpdateError({ reason: "The latest Grove release has no downloads." });
});

const currentLinkOf = (path: Path.Path, versionDir: string) =>
  path.join(path.dirname(path.dirname(versionDir)), CURRENT_LINK);

const installedPaths = Effect.fn("GroveUpdate.installedPaths")(function* (
  baseDir: string,
  version: string,
) {
  const path = yield* Path.Path;
  return pinnedRuntimePaths(path, baseDir, version, yield* HostProcess.Platform);
});

/** The installed version `current` names, if any. */
export const currentVersion = Effect.fn("GroveUpdate.currentVersion")(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { versionDir } = yield* installedPaths(baseDir, "0.0.0");
  const target = yield* fs.readLink(currentLinkOf(path, versionDir)).pipe(Effect.option);
  if (Option.isNone(target)) return undefined;
  const version = parseGroveVersion(path.basename(target.value));
  if (version === undefined) return undefined;
  const { sentinelPath } = yield* installedPaths(baseDir, version);
  const complete = yield* fs.exists(sentinelPath).pipe(Effect.orElseSucceed(() => false));
  return complete ? version : undefined;
});

/** Downloads `version`, checks its SHA-256, unpacks it and runs it once. Switches nothing. */
export const installVersion = Effect.fn("GroveUpdate.installVersion")(function* (input: {
  readonly baseDir: string;
  readonly version: string;
  readonly onProgress: (progress: PinnedRuntimeProgress) => void;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  if (platform === "win32" || cliArchivePlatformKey(platform, arch) === undefined) {
    return yield* new GroveUpdateError({
      reason: `\`grove update\` does not support ${platform}-${arch}. Build Grove from source instead.`,
    });
  }
  return yield* ensurePinnedRuntimeInstalled({
    baseDir: input.baseDir,
    version: input.version,
    fs,
    path,
    runner,
    platform,
    arch,
    httpClient: yield* HttpClient.HttpClient,
    releaseBaseUrl: `${GROVE_RELEASES_URL}/download`,
    onProgress: input.onProgress,
    validate: (runtime) =>
      runner.run({ command: runtime.entryPath, args: ["--version"], timeout: "1 minute" }).pipe(
        Effect.mapError(
          (cause) => new PinnedRuntimeInstallError({ step: "starting the new version", cause }),
        ),
        Effect.filterOrFail(
          (result) => result.code === 0 && result.stdout.trim().endsWith(`v${input.version}`),
          (result) =>
            new PinnedRuntimeInstallError({
              step: "starting the new version",
              exitCode: Number(result.code),
            }),
        ),
        Effect.asVoid,
      ),
  }).pipe(
    Effect.catchTags({
      PinnedRuntimeInstallError: (error) =>
        new GroveUpdateError({
          reason: `Could not install Grove ${input.version} while ${error.step}${
            error.httpStatus === undefined ? "" : ` (HTTP ${error.httpStatus})`
          }. Nothing was changed.`,
          cause: error,
        }),
    }),
  );
});

export const backupPathFor = (path: Path.Path, databasePath: string) =>
  path.join(path.dirname(databasePath), "before-update.sqlite");

/**
 * Copies the database before a new version can migrate it, since migrations only go forward. Keeps
 * one backup. Returns its path, or undefined when there is no database yet.
 */
export const backupDatabase = Effect.fn("GroveUpdate.backupDatabase")(function* (
  databasePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const reason =
    "Could not back up the database, so nothing was changed. Check free disk space and retry.";
  if (!(yield* fs.exists(databasePath).pipe(Effect.mapError(failWith(reason))))) return undefined;
  const backupPath = backupPathFor(path, databasePath);
  const partialPath = `${backupPath}.partial`;
  return yield* Effect.gen(function* () {
    yield* fs.remove(partialPath, { force: true });
    yield* Effect.tryPromise({
      try: async () => {
        const source = new NodeSqlite.DatabaseSync(databasePath, {
          readOnly: true,
          timeout: 5_000,
        });
        try {
          // One step: a copy in batches starts over each time the running server writes.
          await NodeSqlite.backup(source, partialPath, { rate: 0x7fff_ffff });
        } finally {
          source.close();
        }
      },
      catch: failWith(reason),
    });
    yield* fs.chmod(partialPath, 0o600);
    yield* fs.rename(partialPath, backupPath);
    return backupPath;
  }).pipe(
    Effect.mapError(failWith(reason)),
    Effect.ensuring(fs.remove(partialPath, { force: true }).pipe(Effect.ignore)),
  );
});

/** Points a symlink at `target` in one step, so no reader ever finds it missing. */
const replaceLink = Effect.fn("GroveUpdate.replaceLink")(function* (target: string, link: string) {
  const fs = yield* FileSystem.FileSystem;
  const pending = `${link}.new`;
  yield* fs.remove(pending, { force: true });
  yield* fs.symlink(target, pending);
  yield* fs.rename(pending, link);
});

/** Makes an installed version the one `grove` starts. */
export const activateVersion = Effect.fn("GroveUpdate.activateVersion")(
  function* (paths: PinnedRuntimePaths) {
    const path = yield* Path.Path;
    yield* replaceLink(
      path.join(VERSIONS_DIR, path.basename(paths.versionDir)),
      currentLinkOf(path, paths.versionDir),
    );
  },
  Effect.mapError(failWith("Could not switch to the new version. The old one is still in use.")),
);

/**
 * Links `~/.local/bin/grove` to the current version. Replaces another link, such as one to a source
 * checkout, but never a real file.
 */
export const linkCommand = Effect.fn("GroveUpdate.linkCommand")(
  function* (paths: PinnedRuntimePaths) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const binDir = path.join(yield* HostProcess.HomeDirectory, ".local", "bin");
    const commandPath = path.join(binDir, CLI_NAME);
    const entryPath = path.join(
      currentLinkOf(path, paths.versionDir),
      path.basename(paths.entryPath),
    );
    const previous = yield* fs.readLink(commandPath).pipe(Effect.option);
    const result = { commandPath, entryPath, previous: Option.getOrUndefined(previous) };
    if (result.previous === entryPath) return { ...result, status: "unchanged" as const };
    if (Option.isNone(previous) && (yield* fs.exists(commandPath))) {
      return { ...result, status: "blocked" as const };
    }
    yield* fs.makeDirectory(binDir, { recursive: true });
    yield* replaceLink(entryPath, commandPath);
    return { ...result, status: "linked" as const };
  },
  Effect.mapError(failWith("Installed the new version, but could not link the `grove` command.")),
);

/** Removes installed versions other than `keep`. Leaves unfinished installs to their own process. */
export const pruneVersions = Effect.fn("GroveUpdate.pruneVersions")(function* (
  baseDir: string,
  keep: ReadonlySet<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const versionsDir = path.dirname((yield* installedPaths(baseDir, "0.0.0")).versionDir);
  const entries = yield* fs.readDirectory(versionsDir).pipe(Effect.orElseSucceed(() => []));
  for (const entry of entries) {
    if (keep.has(entry) || parseGroveVersion(entry) !== entry) continue;
    yield* fs
      .remove(path.join(versionsDir, entry), { recursive: true, force: true })
      .pipe(Effect.ignore({ log: true }));
  }
});

/** Threads with work a restart would interrupt, or undefined when the database cannot say. */
export const countActiveThreads = (databasePath: string) =>
  Effect.try({
    try: () => {
      const database = new NodeSqlite.DatabaseSync(databasePath, {
        readOnly: true,
        timeout: 5_000,
      });
      try {
        const row = database
          .prepare(
            `SELECT COUNT(DISTINCT thread_id) AS active FROM orchestration_v2_projection_runs
           WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')`,
          )
          .get();
        return Number(row?.active);
      } finally {
        database.close();
      }
    },
    catch: failWith("Could not read the database."),
  }).pipe(Effect.orElseSucceed(() => undefined));
