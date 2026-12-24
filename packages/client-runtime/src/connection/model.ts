import { EnvironmentId, type ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { MarkedText } from "../errors/translatable.ts";

const ConnectionTargetBase = {
  environmentId: EnvironmentId,
  label: Schema.String,
};

export class PrimaryConnectionTarget extends Schema.TaggedClass<PrimaryConnectionTarget>()(
  "PrimaryConnectionTarget",
  {
    ...ConnectionTargetBase,
    httpBaseUrl: Schema.String,
    wsBaseUrl: Schema.String,
  },
) {}

/** Another backend on this computer, such as a WSL distro, on its own origin. */
export class BearerConnectionTarget extends Schema.TaggedClass<BearerConnectionTarget>()(
  "BearerConnectionTarget",
  {
    ...ConnectionTargetBase,
    connectionId: Schema.String,
    httpBaseUrl: Schema.String,
    wsBaseUrl: Schema.String,
  },
) {}

export type ConnectionTarget = PrimaryConnectionTarget | BearerConnectionTarget;

export type NetworkStatus = "unknown" | "offline" | "online";

export const ConnectionTransientReason = Schema.Literals([
  "network",
  "timeout",
  "transport",
  "remote-unavailable",
]);
export type ConnectionTransientReason = typeof ConnectionTransientReason.Type;

export const ConnectionBlockedReason = Schema.Literals([
  "authentication",
  "configuration",
  "permission",
  "unsupported",
]);
export type ConnectionBlockedReason = typeof ConnectionBlockedReason.Type;

/** Where a connection failed: in this app, or in the backend it connects to. */
export const ConnectionHop = Schema.Literals(["device", "server"]);
export type ConnectionHop = typeof ConnectionHop.Type;

export const ConnectionFailureCause = Schema.Literals([
  "session_expired",
  "session_revoked",
  "missing_credential",
]);
export type ConnectionFailureCause = typeof ConnectionFailureCause.Type;

/** Where and why a failure happened, when the code that saw it knows. See `presentConnectionDiagnosis`. */
const ConnectionFailureFields = {
  hop: Schema.optionalKey(ConnectionHop),
  failureCause: Schema.optionalKey(ConnectionFailureCause),
  httpStatus: Schema.optionalKey(Schema.Number),
};

export class ConnectionTransientError extends Schema.TaggedError<ConnectionTransientError>()(
  "ConnectionTransientError",
  {
    reason: ConnectionTransientReason,
    detail: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    traceId: Schema.optionalKey(Schema.String),
    ...ConnectionFailureFields,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ConnectionBlockedError extends Schema.TaggedError<ConnectionBlockedError>()(
  "ConnectionBlockedError",
  {
    reason: ConnectionBlockedReason,
    detail: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    traceId: Schema.optionalKey(Schema.String),
    ...ConnectionFailureFields,
    serverUpdateRequired: Schema.optionalKey(Schema.Boolean),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type ConnectionAttemptError = ConnectionTransientError | ConnectionBlockedError;

export interface PreparedHttpAuthorization {
  readonly _tag: "Bearer";
  readonly token: string;
}

export interface PreparedConnection {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly socketUrl: string;
  readonly httpAuthorization: PreparedHttpAuthorization | null;
  readonly target: ConnectionTarget;
  /** What the server said about itself while this connection was prepared. */
  readonly descriptor?: ExecutionEnvironmentDescriptor;
}

export type SupervisorConnectionPhase =
  | "available"
  | "connecting"
  | "backoff"
  | "connected"
  | "blocked";

export type ConnectionAttemptStage = "preparing" | "opening" | "synchronizing";

export interface SupervisorConnectionState {
  readonly desired: boolean;
  readonly phase: SupervisorConnectionPhase;
  readonly stage: ConnectionAttemptStage | null;
  readonly attempt: number;
  readonly generation: number;
  readonly lastFailure: ConnectionAttemptError | null;
  readonly retryAt: number | null;
  /**
   * Counts returns of the app from the background after which the live socket answered its
   * probe, so it had delivered every earlier update. Missing until the first.
   */
  readonly confirmedResumes?: number;
}

export type ConnectionProjectionPhase = "disconnected" | "synchronizing" | "ready";

export function connectionProjectionPhase(
  state: SupervisorConnectionState,
): ConnectionProjectionPhase {
  switch (state.phase) {
    case "connecting":
      return "synchronizing";
    case "connected":
      return "ready";
    case "available":
    case "backoff":
    case "blocked":
      return "disconnected";
  }
}

export const AVAILABLE_CONNECTION_STATE: SupervisorConnectionState = Object.freeze({
  desired: false,
  phase: "available",
  stage: null,
  attempt: 0,
  generation: 0,
  lastFailure: null,
  retryAt: null,
});
