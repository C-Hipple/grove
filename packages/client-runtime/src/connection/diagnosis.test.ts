import { EnvironmentAuthInvalidError, EnvironmentScopeRequiredError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { presentConnectionDiagnosis } from "./diagnosis.ts";
import { credentialMissingError, mapRemoteEnvironmentError } from "./errors.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionAttemptError,
  ConnectionTransientError,
  type SupervisorConnectionState,
} from "./model.ts";

const backoff = (lastFailure: ConnectionAttemptError): SupervisorConnectionState => ({
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  phase: "backoff",
  attempt: 3,
  lastFailure,
  retryAt: Date.UTC(2026, 9, 19, 12, 0, 30),
});

const diagnose = (state: SupervisorConnectionState) =>
  presentConnectionDiagnosis({ hostLabel: "Ubuntu", state });

const results = (state: SupervisorConnectionState) =>
  diagnose(state)?.hops.map((hop) => `${hop.hop}:${hop.result}`);

describe("presentConnectionDiagnosis", () => {
  it("names the part that failed and reports the attempt it is on", () => {
    const state = backoff(
      new ConnectionTransientError({ reason: "network", detail: "No answer.", hop: "server" }),
    );
    expect(diagnose(state)?.headline).toBe("T3 Code on Ubuntu did not answer");
    expect(results(state)).toEqual(["device:ok", "server:failed"]);
    expect(diagnose(state)?.retryAttempt).toBe(3);
    expect(
      diagnose({ ...state, phase: "connecting", attempt: 4, retryAt: null })?.retryAttempt,
    ).toBe(4);
    expect(diagnose({ ...state, phase: "blocked", retryAt: null })?.retryAttempt).toBeNull();

    expect(results(backoff(credentialMissingError("wsl")))).toEqual([
      "device:failed",
      "server:unchecked",
    ]);
  });

  it("explains expired, revoked, missing, and forbidden access instead of generic refusal", () => {
    const refused = (
      refusal: Pick<EnvironmentAuthInvalidError, "reason" | "credentialFailureReason">,
    ) =>
      diagnose(
        backoff(
          mapRemoteEnvironmentError(
            new EnvironmentAuthInvalidError({
              code: "auth_invalid",
              traceId: "trace-refused",
              ...refusal,
            }),
          ),
        ),
      );

    const expired = refused({
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });
    expect(expired?.headline).toBe("This app's session on Ubuntu expired");
    expect(expired?.facts).toContainEqual(["Cause", "session_expired"]);

    const revoked = refused({
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
    });
    expect(revoked?.headline).toBe("This app's access to Ubuntu was revoked");
    expect(revoked?.facts).toContainEqual(["Cause", "session_revoked"]);

    const missing = refused({ reason: "missing_credential" });
    expect(missing?.headline).toBe("T3 Code on Ubuntu did not receive this app's sign-in");
    expect(missing?.steps.join(" ")).toContain("t3 pair");

    expect(refused({ reason: "invalid_credential" })?.headline).toBe(
      "T3 Code on Ubuntu did not accept this app",
    );

    expect(
      diagnose(
        backoff(
          mapRemoteEnvironmentError(
            new EnvironmentScopeRequiredError({
              code: "insufficient_scope",
              requiredScope: "orchestration:read",
              traceId: "trace-scope",
            }),
          ),
        ),
      )?.headline,
    ).toBe("This app does not have permission to access Ubuntu");
  });
});
