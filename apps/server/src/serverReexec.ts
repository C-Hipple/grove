/** Restarts a packaged server into the version `grove update` selected, in the same terminal. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";

/** `grove update` installs `<dir>/versions/<version>/grove` and points `<dir>/current` at one of them. */
export const CURRENT_LINK = "current";
export const VERSIONS_DIR = "versions";

/** Kills a process that does not handle it, so send it only to a server that says it is restartable. */
export const RESTART_SIGNAL = "SIGUSR2";

let requested: { readonly file: string; readonly args: ReadonlyArray<string> } | undefined;

const hasFlag = (args: ReadonlyArray<string>, flag: string) =>
  args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));

/** The original arguments, on the same port so open browsers reconnect instead of opening a tab. */
const restartArguments = (args: ReadonlyArray<string>, port: number) => [
  ...args,
  ...(hasFlag(args, "--port") ? [] : ["--port", String(port)]),
  ...(hasFlag(args, "--no-browser") ? [] : ["--no-browser"]),
];

/**
 * What a packaged server restarts into: whichever version `current` names by then. Undefined when
 * `grove update` did not install it.
 */
const restartEntryPath = Effect.fn("ServerReexec.restartEntryPath")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const executablePath = yield* HostProcess.ExecutablePath;
  const versionsDir = path.dirname(path.dirname(executablePath));
  if (path.basename(versionsDir) !== VERSIONS_DIR) return undefined;
  const entryPath = path.join(
    path.dirname(versionsDir),
    CURRENT_LINK,
    path.basename(executablePath),
  );
  const exists = yield* fs.exists(entryPath).pipe(Effect.orElseSucceed(() => false));
  return exists ? entryPath : undefined;
});

/** Listens for restart requests. Returns whether this server can restart itself. */
export const enable = Effect.fn("ServerReexec.enable")(function* (port: number) {
  if (!(yield* HostProcess.IsExecutable) || (yield* HostProcess.Platform) === "win32") return false;
  const file = yield* restartEntryPath();
  if (file === undefined) return false;
  const args = restartArguments((yield* HostProcess.Arguments).slice(2), port);
  // Never removed: an unhandled second request would kill the server during its shutdown.
  yield* Effect.sync(() =>
    process.on(RESTART_SIGNAL, () => {
      if (requested !== undefined) return;
      requested = { file, args };
      // Shut down as a SIGTERM would, so threads record how to continue.
      process.emit("SIGTERM");
    }),
  );
  return true;
});

/** Runs after the server has shut down. Replaces the process image, so the terminal keeps its job. */
export const teardown: Runtime.Teardown = (exit, onExit) => {
  if (requested !== undefined) {
    try {
      process.execve?.(requested.file, [requested.file, ...requested.args], process.env);
    } catch (cause) {
      process.stderr.write(
        `Grove stopped but could not start ${requested.file}: ${String(cause)}\nRun \`grove\` to start it again.\n`,
      );
    }
  }
  Runtime.defaultTeardown(exit, onExit);
};
