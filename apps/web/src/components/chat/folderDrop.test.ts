import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { canFallbackLocalFileToPath, folderDropTarget } from "./folderDrop";

const environmentId = EnvironmentId.make("local");
const backend = (connectionId: string) => ({
  target: new BearerConnectionTarget({
    environmentId,
    label: "server",
    connectionId,
    httpBaseUrl: "http://127.0.0.1:3774",
    wsBaseUrl: "ws://127.0.0.1:3774",
  }),
});

describe("folderDropTarget", () => {
  it.each([
    ["the primary", environmentId, null, false, "local"],
    ["the primary running in WSL", environmentId, null, true, { wslBackendId: "primary" }],
    [
      "a desktop WSL backend",
      EnvironmentId.make("primary"),
      backend("local:wsl:Ubuntu"),
      false,
      { wslBackendId: "wsl:Ubuntu" },
    ],
    [
      "an environment that is not connected",
      EnvironmentId.make("primary"),
      null,
      false,
      "unavailable",
    ],
  ] as const)(
    "targets %s",
    (_name, primaryEnvironmentId, connection, primaryRunsInWsl, expected) => {
      expect(
        folderDropTarget({ environmentId, primaryEnvironmentId, connection, primaryRunsInWsl }),
      ).toEqual(expected);
    },
  );
});

describe("canFallbackLocalFileToPath", () => {
  const allowed = {
    runtimeMode: "full-access" as const,
    runtimeModeCeilingDenial: undefined,
    runtimeModeLimits: [],
    canInsertComposerText: true,
    target: "local" as const,
  };

  it.each([
    ["local full-access", allowed, true],
    ["WSL full-access", { ...allowed, target: { wslBackendId: "wsl:Ubuntu" } }, true],
    ["unavailable environment", { ...allowed, target: "unavailable" as const }, false],
    ["auto mode", { ...allowed, runtimeMode: "auto" as const }, false],
    ["supervised mode", { ...allowed, runtimeMode: "approval-required" as const }, false],
    ["auto-accept-edits mode", { ...allowed, runtimeMode: "auto-accept-edits" as const }, false],
    [
      "managed ceiling denial",
      { ...allowed, runtimeModeCeilingDenial: "Org limits threads to Auto." },
      false,
    ],
    [
      "provider folder limit on full-access",
      {
        ...allowed,
        runtimeModeLimits: [{ mode: "full-access" as const, reason: "project-settings" as const }],
      },
      false,
    ],
    ["composer cannot accept text", { ...allowed, canInsertComposerText: false }, false],
  ] as const)("handles %s", (_label, input, expected) => {
    expect(canFallbackLocalFileToPath(input)).toBe(expected);
  });
});
