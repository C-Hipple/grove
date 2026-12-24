import { isWildcardHost } from "@t3tools/shared/hostClassification";
import { msg, useMessages } from "gt-react";

import { readLocalApi } from "~/localApi";

import { resolveLocalServerUrl } from "./localServerUrl";

/** Whether an http(s) URL names a wildcard bind address, which not every browser can open. */
export function isWildcardWebUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && isWildcardHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** Opens a URL from an environment's output in the system browser. */
export function useOpenInSystemBrowser(): (url: string) => Promise<void> {
  const m = useMessages();
  return async (url) => {
    const api = readLocalApi();
    if (!api) throw new Error(m(msg("Link opening is unavailable.")));
    await api.shell.openExternal(isWildcardWebUrl(url) ? resolveLocalServerUrl(url) : url);
  };
}
