import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as PlatformConnectionSource from "../platform/source.ts";
import * as RpcSession from "../rpc/session.ts";
import * as ConnectionDriver from "./driver.ts";
import * as LocalBackendTokens from "./localBackendTokens.ts";
import * as EnvironmentRegistry from "./registry.ts";
import * as ConnectionResolver from "./resolver.ts";

export type ConnectionLayerOptions = RpcSession.RpcSessionOptions;

export function layerWithOptions(options: ConnectionLayerOptions) {
  const layerDriver = ConnectionDriver.layer.pipe(
    Layer.provide(Layer.mergeAll(ConnectionResolver.layer, RpcSession.layer(options))),
  );
  const layerServices = Layer.mergeAll(
    EnvironmentRegistry.layer.pipe(Layer.provide(layerDriver)),
    ConnectionResolver.layer,
  ).pipe(Layer.provide(LocalBackendTokens.layer));
  const layerStartup = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const platformSource = yield* PlatformConnectionSource.PlatformConnectionSource;
      yield* platformSource.registrations.pipe(
        Stream.runForEach(registry.reconcilePlatform),
        Effect.forkScoped,
      );
    }).pipe(Effect.withSpan("clientRuntime.connection.application.start")),
  );
  return layerStartup.pipe(
    Layer.provideMerge(layerServices),
    Layer.provideMerge(Layer.succeed(RpcSession.ServerConfigSubscription, options)),
    Layer.provideMerge(RemoteEnvironmentAuthorization.layer),
  );
}

export const layer = layerWithOptions({});
