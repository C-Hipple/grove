import { describe, expect, it } from "@effect/vitest";
import { EnvironmentAuthInvalidError } from "@t3tools/contracts";

import { mapRemoteEnvironmentError } from "./errors.ts";

describe("mapRemoteEnvironmentError", () => {
  it.each([
    {
      name: "an expired session",
      refusal: { reason: "invalid_credential", credentialFailureReason: "session_expired" },
      mapped: {
        failureCause: "session_expired",
        detail: "The environment session has expired.",
      },
    },
    {
      name: "a revoked session",
      refusal: { reason: "invalid_credential", credentialFailureReason: "session_revoked" },
      mapped: {
        failureCause: "session_revoked",
        detail: "The environment session was revoked.",
      },
    },
    {
      name: "a missing credential",
      refusal: { reason: "missing_credential" },
      mapped: {
        failureCause: "missing_credential",
        detail: "The environment did not receive credentials for this request.",
      },
    },
  ] as const)("maps $name to its own cause", ({ refusal, mapped }) => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          traceId: "trace-refused",
          ...refusal,
        }),
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "server",
      ...mapped,
    });
  });
});
