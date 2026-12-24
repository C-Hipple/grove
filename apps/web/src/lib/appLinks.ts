import { promptLinkDeepLink } from "@t3tools/shared/promptLinks";

/** A link that opens `path` in this app: a page of this server, or a desktop deep link. */
export function appLinkFor(path: string): string {
  const { origin, protocol } = window.location;
  return /^https?:$/.test(protocol)
    ? new URL(path, origin).toString()
    : promptLinkDeepLink(path, protocol.slice(0, -1));
}
