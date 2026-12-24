import { BearerConnectionTarget, type ConnectionTarget, PrimaryConnectionTarget } from "./model.ts";

export interface ConnectionCatalogEntry {
  readonly target: ConnectionTarget;
  readonly enabled: boolean;
  readonly pinned?: boolean;
  readonly unsupportedReason?: string;
  readonly serverUpdateRequired?: boolean;
}

interface PrimaryConnectionRegistration {
  readonly target: PrimaryConnectionTarget;
}

export interface BearerConnectionRegistration {
  readonly target: BearerConnectionTarget;
  readonly token: string;
}

/**
 * The primary stays on same-origin cookie auth; the other backends on this computer live on a
 * separate loopback origin and authenticate with a bearer token minted from their bootstrap
 * credential.
 */
export type PlatformConnectionRegistration =
  | PrimaryConnectionRegistration
  | BearerConnectionRegistration;

export function entryWithLabel(
  entry: ConnectionCatalogEntry,
  label: string,
): ConnectionCatalogEntry {
  const { target } = entry;
  if (target.label === label) return entry;
  return {
    ...entry,
    target:
      target._tag === "PrimaryConnectionTarget"
        ? new PrimaryConnectionTarget({ ...target, label })
        : new BearerConnectionTarget({ ...target, label }),
  };
}
