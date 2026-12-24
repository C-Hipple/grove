import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

/** Bearer tokens for the other backends on this computer, by connection id. Held in memory only. */
export class LocalBackendTokens extends Context.Service<LocalBackendTokens, Map<string, string>>()(
  "@t3tools/client-runtime/connection/localBackendTokens",
) {}

export const layer = Layer.sync(LocalBackendTokens, () => new Map<string, string>());
