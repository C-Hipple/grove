import * as DateTime from "effect/DateTime";

import type {
  ConnectionAttemptError,
  ConnectionFailureCause,
  ConnectionHop,
  SupervisorConnectionState,
} from "./model.ts";
import { presentConnectionState } from "./presentation.ts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export type ConnectionHopResult = "ok" | "failed" | "unchecked";

export interface ConnectionDiagnosisHop {
  readonly hop: ConnectionHop;
  readonly label: string;
  readonly result: ConnectionHopResult;
}

export interface ConnectionDiagnosis {
  /** Names the part that failed, e.g. "T3 Code on Ubuntu did not answer". */
  readonly headline: string;
  readonly retryAttempt: number | null;
  readonly hops: ReadonlyArray<ConnectionDiagnosisHop>;
  readonly steps: ReadonlyArray<string>;
  readonly facts: ReadonlyArray<readonly [label: string, value: string]>;
}

export interface ConnectionDiagnosisInput {
  readonly hostLabel: string;
  readonly state: SupervisorConnectionState;
  readonly clientVersion?: string | undefined;
  readonly serverVersion?: string | null | undefined;
}

interface Located {
  readonly hop: ConnectionHop;
  readonly cause: ConnectionFailureCause | "outdated" | null;
  /** The failure named no hop, so the hops before this one were never probed. */
  readonly guessed?: true;
}

function locate(failure: ConnectionAttemptError): Located {
  if (failure._tag === "ConnectionBlockedError" && failure.serverUpdateRequired) {
    return { hop: "server", cause: "outdated" };
  }
  return failure.hop !== undefined
    ? { hop: failure.hop, cause: failure.failureCause ?? null }
    : { hop: "server", cause: null, guessed: true };
}

function headline(
  host: string,
  located: Located,
  failure: ConnectionAttemptError,
  resolve: M,
): string {
  switch (located.cause) {
    case "outdated":
      return resolve(msg`${{ host }} runs an older T3 Code`);
    case "session_expired":
      return resolve(msg`This app's session on ${{ host }} expired`);
    case "session_revoked":
      return resolve(msg`This app's access to ${{ host }} was revoked`);
    case "missing_credential":
      return resolve(msg`T3 Code on ${{ host }} did not receive this app's sign-in`);
    case null:
      break;
  }
  if (located.hop === "device") {
    return resolve(msg("This app could not prepare the connection"));
  }
  switch (failure.reason) {
    case "permission":
      return resolve(msg`This app does not have permission to access ${{ host }}`);
    case "authentication":
      return resolve(msg`T3 Code on ${{ host }} did not accept this app`);
    default:
      return resolve(msg`T3 Code on ${{ host }} did not answer`);
  }
}

function steps(
  host: string,
  located: Located,
  failure: ConnectionAttemptError,
  resolve: M,
): string[] {
  const signInAgain = [
    resolve(msg("Run `t3 pair` on this computer and open the link it prints.")),
    resolve(msg("In the desktop app, restart T3 Code instead.")),
  ];
  switch (located.cause) {
    case "outdated":
      return [resolve(msg`Update T3 Code on ${{ host }}.`)];
    case "session_expired":
    case "session_revoked":
    case "missing_credential":
      return signInAgain;
    case null:
      break;
  }
  if (located.hop === "device") {
    return [resolve(msg("Reload or restart T3 Code."))];
  }
  if (failure.reason === "permission" || failure.reason === "authentication") {
    return signInAgain;
  }
  return [
    resolve(msg`Make sure T3 Code is running on ${{ host }}.`),
    resolve(msg("Retry. If it keeps failing, copy the diagnostics.")),
  ];
}

const HOP_ORDER: ReadonlyArray<ConnectionHop> = ["device", "server"];

function hopLabel(hop: ConnectionHop, host: string, resolve: M): string {
  switch (hop) {
    case "device":
      return resolve(msg("This app"));
    case "server":
      return resolve(msg`T3 Code on ${{ host }}`);
  }
}

/**
 * Turns a connection state into what failed, in order, and what to try. Returns
 * null when nothing has failed.
 */
export function presentConnectionDiagnosis(
  input: ConnectionDiagnosisInput,
  resolve: M = mSource,
): ConnectionDiagnosis | null {
  const failure = input.state.lastFailure;
  if (failure === null) return null;
  const located = locate(failure);
  const host = input.hostLabel;
  const failedIndex = HOP_ORDER.indexOf(located.hop);
  const hops = HOP_ORDER.map((hop, index): ConnectionDiagnosisHop => ({
    hop,
    label: hopLabel(hop, host, resolve),
    result:
      index === failedIndex
        ? "failed"
        : index < failedIndex && located.guessed !== true
          ? "ok"
          : "unchecked",
  }));

  const facts: Array<readonly [string, string]> = [];
  const add = (label: string, value: string | number | null | undefined) => {
    if (value !== null && value !== undefined && value !== "") facts.push([label, String(value)]);
  };
  add(resolve(msg({ context: "diagnostics field label" })`Cause`), located.cause ?? failure.reason);
  add(resolve(msg("HTTP status")), failure.httpStatus);
  add(
    resolve(msg({ context: "diagnostics field label" })`Attempts`),
    input.state.attempt > 0 ? input.state.attempt : null,
  );
  add(
    resolve(msg("Next retry")),
    input.state.retryAt === null
      ? null
      : DateTime.formatIso(DateTime.makeUnsafe(input.state.retryAt)),
  );
  add(resolve(msg("App version")), input.clientVersion);
  add(resolve(msg("Host version")), input.serverVersion);
  add(resolve(msg({ context: "diagnostics field label" })`Error`), failure.detail);
  add(resolve(msg("Trace ID")), failure.traceId);

  return {
    headline: headline(host, located, failure, resolve),
    retryAttempt:
      presentConnectionState(input.state).phase === "reconnecting" ? input.state.attempt : null,
    hops,
    steps: steps(host, located, failure, resolve),
    facts,
  };
}
