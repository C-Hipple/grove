import type { ConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type EnvironmentId,
  type ProviderRuntimeModeLimit,
  type RuntimeMode,
} from "@t3tools/contracts";

import { desktopLocalBackendId } from "~/connection/desktopLocal";

export type FolderDropTarget = "local" | "unavailable" | { readonly wslBackendId: string };

export function folderDropTarget(input: {
  environmentId: EnvironmentId;
  primaryEnvironmentId: EnvironmentId | null;
  connection: { readonly target: ConnectionTarget } | null;
  primaryRunsInWsl: boolean;
}): FolderDropTarget {
  if (input.environmentId === input.primaryEnvironmentId) {
    return input.primaryRunsInWsl ? { wslBackendId: PRIMARY_LOCAL_ENVIRONMENT_ID } : "local";
  }
  const backendId =
    input.connection === null ? null : desktopLocalBackendId(input.connection.target);
  return backendId?.startsWith("wsl:") ? { wslBackendId: backendId } : "unavailable";
}

export function resolveLocalFilePath(
  file: File,
  getPathForFile: ((file: File) => string) | undefined,
): string | null {
  const path = getPathForFile?.(file);
  return typeof path === "string" && path.length > 0 ? path : null;
}

export function canFallbackLocalFileToPath(input: {
  readonly runtimeMode: RuntimeMode;
  readonly runtimeModeCeilingDenial: string | undefined;
  readonly runtimeModeLimits: ReadonlyArray<ProviderRuntimeModeLimit>;
  readonly canInsertComposerText: boolean;
  readonly target: FolderDropTarget;
}): boolean {
  return (
    input.target !== "unavailable" &&
    input.canInsertComposerText &&
    input.runtimeMode === "full-access" &&
    input.runtimeModeCeilingDenial === undefined &&
    !input.runtimeModeLimits.some((limit) => limit.mode === "full-access")
  );
}
