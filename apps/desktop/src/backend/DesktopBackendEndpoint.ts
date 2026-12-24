import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/** Every local backend binds loopback; only the WSL ones need a wider bind inside the distro. */
export const DESKTOP_LOOPBACK_HOST = "127.0.0.1";

/** The port chosen for the primary backend at startup. */
export class DesktopBackendEndpoint extends Context.Service<
  DesktopBackendEndpoint,
  {
    readonly port: Effect.Effect<number>;
    readonly setPort: (port: number) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/backend/DesktopBackendEndpoint") {}

export const layer = Layer.effect(
  DesktopBackendEndpoint,
  Effect.gen(function* () {
    const portRef = yield* Ref.make(0);
    return DesktopBackendEndpoint.of({
      port: Ref.get(portRef),
      setPort: Effect.fn("DesktopBackendEndpoint.setPort")((port) => Ref.set(portRef, port)),
    });
  }),
);
