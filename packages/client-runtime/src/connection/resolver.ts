import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";

import { appendClientConnectionParams, readClientDeviceHash } from "../authorization/remote.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import {
  appendOrchestrationProtocol,
  orchestrationProtocolCompatibilityError,
} from "./compatibility.ts";
import {
  credentialMissingError,
  environmentMismatchError,
  mapRemoteEnvironmentError,
} from "./errors.ts";
import * as LocalBackendTokens from "./localBackendTokens.ts";
import type {
  BearerConnectionTarget,
  ConnectionAttemptError,
  PreparedConnection,
  PrimaryConnectionTarget,
} from "./model.ts";

export class ConnectionResolver extends Context.Service<
  ConnectionResolver,
  {
    readonly prepare: (
      entry: ConnectionCatalogEntry,
    ) => Effect.Effect<PreparedConnection, ConnectionAttemptError>;
    /**
     * Authorizes a socket without the orchestration protocol gate, for servers
     * too old to connect normally. Only update RPCs may run over it.
     */
    readonly prepareForUpdate: (entry: ConnectionCatalogEntry) => Effect.Effect<
      {
        readonly prepared: PreparedConnection;
        readonly descriptor: ExecutionEnvironmentDescriptor;
      },
      ConnectionAttemptError
    >;
  }
>()("@t3tools/client-runtime/connection/resolver/ConnectionResolver") {}

/** @public */
export const make = Effect.gen(function* () {
  const auth = yield* ClientCapabilities.PrimaryEnvironmentAuth;
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  const tokens = yield* LocalBackendTokens.LocalBackendTokens;
  const httpClient = yield* HttpClient.HttpClient;

  const authorizeBearer = (
    target: PrimaryConnectionTarget | BearerConnectionTarget,
    bearerToken: string,
  ) =>
    remote
      .authorizeBearer({
        expectedEnvironmentId: target.environmentId,
        httpBaseUrl: target.httpBaseUrl,
        wsBaseUrl: target.wsBaseUrl,
        bearerToken,
      })
      .pipe(Effect.map((authorized): PreparedConnection => ({ ...authorized, target })));

  const authorizePrimary = Effect.fn("clientRuntime.connection.broker.primary")(function* (
    target: PrimaryConnectionTarget,
  ) {
    const bearerToken = yield* auth.bearerToken;
    if (Option.isSome(bearerToken)) return yield* authorizeBearer(target, bearerToken.value);
    const url = new URL(target.wsBaseUrl);
    if (url.pathname === "" || url.pathname === "/") {
      url.pathname = "/ws";
    }
    appendClientConnectionParams(url, presentation.metadata, yield* readClientDeviceHash);
    return {
      environmentId: target.environmentId,
      label: target.label,
      httpBaseUrl: target.httpBaseUrl,
      socketUrl: url.toString(),
      httpAuthorization: null,
      target,
    } satisfies PreparedConnection;
  });

  const authorizeLocalBackend = Effect.fn("clientRuntime.connection.broker.bearer")(function* (
    target: BearerConnectionTarget,
  ) {
    const token = tokens.get(target.connectionId);
    if (token === undefined) return yield* credentialMissingError(target.connectionId);
    return yield* authorizeBearer(target, token);
  });

  const authorize = Effect.fn("clientRuntime.connection.broker.authorize")(function* (
    entry: ConnectionCatalogEntry,
  ) {
    const { target } = entry;
    yield* Effect.annotateCurrentSpan({
      "connection.environment.id": target.environmentId,
      "connection.target.kind": target._tag,
    });
    const { descriptor: authorizedDescriptor, ...prepared }: PreparedConnection =
      yield* target._tag === "PrimaryConnectionTarget"
        ? authorizePrimary(target)
        : authorizeLocalBackend(target);
    const descriptor =
      authorizedDescriptor ??
      (yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl: prepared.httpBaseUrl }).pipe(
        Effect.mapError(mapRemoteEnvironmentError),
        Effect.provideService(HttpClient.HttpClient, httpClient),
      ));
    if (descriptor.environmentId !== target.environmentId) {
      return yield* environmentMismatchError({
        expected: target.environmentId,
        actual: descriptor.environmentId,
      });
    }
    return { prepared, descriptor };
  });

  const prepare = Effect.fn("clientRuntime.connection.broker.prepare")(function* (
    entry: ConnectionCatalogEntry,
  ) {
    const { prepared, descriptor } = yield* authorize(entry);
    const compatibilityError = orchestrationProtocolCompatibilityError(descriptor);
    if (compatibilityError !== null) {
      return yield* compatibilityError;
    }
    return {
      ...prepared,
      descriptor,
      socketUrl: appendOrchestrationProtocol(prepared.socketUrl),
    };
  });

  return ConnectionResolver.of({ prepare, prepareForUpdate: authorize });
});

export const layer = Layer.effect(ConnectionResolver, make);
