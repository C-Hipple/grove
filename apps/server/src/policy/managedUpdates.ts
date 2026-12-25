import { managedUpdatesMessage, type ManagedPolicyDocument } from "@t3tools/contracts";

/** Why the managed policy refuses an update, or `undefined` when it allows it. */
export function managedUpdateRefusal(
  document: ManagedPolicyDocument | undefined,
): string | undefined {
  return document?.limits?.updates?.mode === "off"
    ? managedUpdatesMessage(document.organization)
    : undefined;
}
