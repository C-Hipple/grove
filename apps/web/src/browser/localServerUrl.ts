import { isWildcardHost } from "@t3tools/shared/hostClassification";
import { normalizePreviewUrl } from "@t3tools/shared/preview";

/**
 * The address this machine opens a backend's dev server at. Every backend runs on this computer,
 * so only a wildcard bind address, which names no host, has to change.
 */
export function resolveLocalServerUrl(rawUrl: string): string {
  try {
    const url = new URL(normalizePreviewUrl(rawUrl));
    if (isWildcardHost(url.hostname)) url.hostname = "localhost";
    return url.toString();
  } catch {
    return rawUrl;
  }
}
