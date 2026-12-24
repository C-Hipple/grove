import {
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadDetailSnapshot,
  type ServerConfig,
  type ThreadId,
  type VcsListRefsResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { PlatformConnectionRegistration } from "../src/connection/catalog.ts";
import type { NetworkStatus } from "../src/connection/model.ts";
import * as Connectivity from "../src/connection/connectivity.ts";
import * as ConnectionWakeups from "../src/connection/wakeups.ts";
import * as ClientCapabilities from "../src/platform/capabilities.ts";
import * as Persistence from "../src/platform/persistence.ts";
import * as PlatformConnectionSource from "../src/platform/source.ts";
import { EnvironmentQueryStore } from "../src/state/queryPersistence.ts";

export type InMemoryStorageLayer = Layer.Layer<
  Persistence.EnvironmentPins | Persistence.EnvironmentCacheStore
>;

export interface InMemoryStorage {
  readonly pinnedEnvs: Set<EnvironmentId>;
  readonly shellCache: Map<EnvironmentId, Persistence.CachedShellSnapshot>;
  readonly threadCache: Map<string, OrchestrationV2ThreadDetailSnapshot>;
  readonly serverConfigCache: Map<EnvironmentId, ServerConfig>;
  readonly vcsRefsCache: Map<string, VcsListRefsResult>;
  readonly queryCache: Map<string, string>;
  readonly ownedDataCleared: Array<EnvironmentId>;
  readonly counters: {
    shellSaves: number;
    serverConfigSaves: number;
    threadLoads: number;
    threadSaves: number;
    threadRemoves: number;
    vcsRefsClears: number;
  };
  beforeLoadThread?:
    | ((environmentId: EnvironmentId, threadId: ThreadId) => Effect.Effect<void>)
    | undefined;
  beforeSaveShell?:
    | ((
        environmentId: EnvironmentId,
        snapshot: OrchestrationV2ShellSnapshot,
        origin?: Persistence.CachedShellSnapshot["origin"],
      ) => Effect.Effect<void>)
    | undefined;
  /** Build Effect layers backed by this storage (can be called again to simulate app restart!). */
  readonly makeLayer: () => InMemoryStorageLayer;
}

const threadKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}::${threadId}`;
const vcsKey = (environmentId: EnvironmentId, cwd: string) => `${environmentId}::${cwd}`;
const queryKey = (environmentId: EnvironmentId, key: string) => `${environmentId}::${key}`;

export const makeInMemoryStorage = (): InMemoryStorage => {
  const pinnedEnvs = new Set<EnvironmentId>();
  const shellCache = new Map<EnvironmentId, Persistence.CachedShellSnapshot>();
  const threadCache = new Map<string, OrchestrationV2ThreadDetailSnapshot>();
  const serverConfigCache = new Map<EnvironmentId, ServerConfig>();
  const vcsRefsCache = new Map<string, VcsListRefsResult>();
  const queryCache = new Map<string, string>();
  const ownedDataCleared: Array<EnvironmentId> = [];
  const counters = {
    shellSaves: 0,
    serverConfigSaves: 0,
    threadLoads: 0,
    threadSaves: 0,
    threadRemoves: 0,
    vcsRefsClears: 0,
  };

  const storage: InMemoryStorage = {
    pinnedEnvs,
    shellCache,
    threadCache,
    serverConfigCache,
    vcsRefsCache,
    queryCache,
    ownedDataCleared,
    counters,
    makeLayer: () => {
      const pins = Layer.succeed(
        Persistence.EnvironmentPins,
        Persistence.EnvironmentPins.of({
          load: Effect.sync(() => new Set(pinnedEnvs)),
          save: (environmentIds) =>
            Effect.sync(() => {
              pinnedEnvs.clear();
              for (const environmentId of environmentIds) pinnedEnvs.add(environmentId);
            }),
        }),
      );

      const cacheStore = Layer.succeed(
        Persistence.EnvironmentCacheStore,
        Persistence.EnvironmentCacheStore.of({
          loadShell: (environmentId) =>
            Effect.sync(() => Option.fromNullishOr(shellCache.get(environmentId))),
          saveShell: Effect.fn("InMemoryCacheStore.saveShell")(
            function* (environmentId, snapshot, origin) {
              if (storage.beforeSaveShell !== undefined) {
                yield* storage.beforeSaveShell(environmentId, snapshot, origin);
              }
              counters.shellSaves += 1;
              shellCache.set(environmentId, {
                ...snapshot,
                ...(origin === undefined ? {} : { origin }),
              });
            },
          ),
          loadThread: Effect.fn("InMemoryCacheStore.loadThread")(
            function* (environmentId, threadId) {
              if (storage.beforeLoadThread !== undefined) {
                yield* storage.beforeLoadThread(environmentId, threadId);
              }
              counters.threadLoads += 1;
              return Option.fromNullishOr(threadCache.get(threadKey(environmentId, threadId)));
            },
          ),
          saveThread: (environmentId, snapshot) =>
            Effect.sync(() => {
              counters.threadSaves += 1;
              threadCache.set(threadKey(environmentId, snapshot.projection.thread.id), snapshot);
            }),
          removeThread: (environmentId, threadId) =>
            Effect.sync(() => {
              counters.threadRemoves += 1;
              threadCache.delete(threadKey(environmentId, threadId));
            }),
          loadServerConfig: (environmentId) =>
            Effect.sync(() => Option.fromNullishOr(serverConfigCache.get(environmentId))),
          saveServerConfig: (environmentId, config) =>
            Effect.sync(() => {
              counters.serverConfigSaves += 1;
              serverConfigCache.set(environmentId, config);
            }),
          loadVcsRefs: (environmentId, cwd) =>
            Effect.sync(() => Option.fromNullishOr(vcsRefsCache.get(vcsKey(environmentId, cwd)))),
          saveVcsRefs: (environmentId, cwd, refs) =>
            Effect.sync(() => {
              vcsRefsCache.set(vcsKey(environmentId, cwd), refs);
            }),
          removeVcsRefs: (environmentId, cwd) =>
            Effect.sync(() => {
              vcsRefsCache.delete(vcsKey(environmentId, cwd));
            }),
          clearVcsRefs: (environmentId) =>
            Effect.sync(() => {
              counters.vcsRefsClears += 1;
              const prefix = `${environmentId}::`;
              for (const key of Array.from(vcsRefsCache.keys())) {
                if (key.startsWith(prefix)) vcsRefsCache.delete(key);
              }
            }),
          clear: (environmentId) =>
            Effect.sync(() => {
              shellCache.delete(environmentId);
              serverConfigCache.delete(environmentId);
              const prefix = `${environmentId}::`;
              for (const key of Array.from(threadCache.keys())) {
                if (key.startsWith(prefix)) threadCache.delete(key);
              }
              for (const key of Array.from(vcsRefsCache.keys())) {
                if (key.startsWith(prefix)) vcsRefsCache.delete(key);
              }
              for (const key of Array.from(queryCache.keys())) {
                if (key.startsWith(prefix)) queryCache.delete(key);
              }
            }),
        }),
      );

      const queryStore = Layer.succeed(EnvironmentQueryStore, {
        load: (environmentId, key) =>
          Effect.sync(() => Option.fromNullishOr(queryCache.get(queryKey(environmentId, key)))),
        save: (environmentId, key, payload) =>
          Effect.sync(() => {
            queryCache.set(queryKey(environmentId, key), payload);
          }),
      });

      const ownedDataCleanup = Layer.succeed(Persistence.EnvironmentOwnedDataCleanup, {
        clear: (environmentId) =>
          Effect.sync(() => {
            ownedDataCleared.push(environmentId);
          }),
      });

      return Layer.mergeAll(pins, cacheStore, queryStore, ownedDataCleanup);
    },
  };

  return storage;
};

export interface FakePlatform {
  readonly storage: InMemoryStorage;
  readonly setNetworkStatus: (status: NetworkStatus) => Effect.Effect<void>;
  readonly emitWakeup: (wakeup: ConnectionWakeups.ConnectionWakeup) => Effect.Effect<void>;
  /** Adds a local backend, or replaces the one with the same environment id. */
  readonly publishRegistration: (
    registration: PlatformConnectionRegistration,
  ) => Effect.Effect<void>;
  readonly withdrawRegistration: (environmentId: EnvironmentId) => Effect.Effect<void>;
  readonly setPrimaryBearerToken: (token: string | null) => void;
  readonly makeLayer: () => Layer.Layer<
    | Connectivity.Connectivity
    | ConnectionWakeups.ConnectionWakeups
    | PlatformConnectionSource.PlatformConnectionSource
    | ClientCapabilities.PrimaryEnvironmentAuth
    | ClientCapabilities.ClientPresentation
    | Persistence.EnvironmentPins
    | Persistence.EnvironmentCacheStore
  >;
}

/** Deterministic Random (returns 1.0 for max jitter) so backoff math is exact under TestClock. */
export const layerDeterministicRandom = Layer.succeed(Random.Random, {
  nextDoubleUnsafe: () => 1,
  nextIntUnsafe: () => 1,
});

export const makeFakePlatform = Effect.fn("ClientTestkit.makeFakePlatform")(function* (
  options: {
    readonly initialNetworkStatus?: NetworkStatus;
    readonly clientMetadata?: ClientCapabilities.ClientPresentation["Service"]["metadata"];
    readonly storage?: InMemoryStorage;
  } = {},
) {
  const storage = options.storage ?? makeInMemoryStorage();
  const networkRef = yield* SubscriptionRef.make<NetworkStatus>(
    options.initialNetworkStatus ?? "online",
  );
  const networkChanges = yield* PubSub.unbounded<NetworkStatus>();
  const wakeupsPubSub = yield* PubSub.unbounded<ConnectionWakeups.ConnectionWakeup>();
  const platformRegistrationsRef = yield* SubscriptionRef.make<
    ReadonlyArray<PlatformConnectionRegistration>
  >([]);

  let primaryBearerToken: string | null = null;

  const clientMetadata = options.clientMetadata ?? {
    surface: "web",
    deviceType: "desktop",
    label: "Test Client",
    os: "macos",
  };

  const makeLayer: FakePlatform["makeLayer"] = () =>
    Layer.mergeAll(
      storage.makeLayer(),
      Connectivity.layer({
        status: SubscriptionRef.get(networkRef),
        changes: Stream.fromPubSub(networkChanges),
      }),
      ConnectionWakeups.layer({
        changes: Stream.fromPubSub(wakeupsPubSub),
      }),
      Layer.succeed(
        PlatformConnectionSource.PlatformConnectionSource,
        PlatformConnectionSource.PlatformConnectionSource.of({
          registrations: SubscriptionRef.changes(platformRegistrationsRef),
        }),
      ),
      Layer.succeed(
        ClientCapabilities.PrimaryEnvironmentAuth,
        ClientCapabilities.PrimaryEnvironmentAuth.of({
          bearerToken: Effect.sync(() => Option.fromNullishOr(primaryBearerToken)),
        }),
      ),
      Layer.succeed(
        ClientCapabilities.ClientPresentation,
        ClientCapabilities.ClientPresentation.of({ metadata: clientMetadata }),
      ),
    );

  return {
    storage,
    setNetworkStatus: Effect.fn("FakePlatform.setNetworkStatus")(function* (status) {
      yield* SubscriptionRef.set(networkRef, status);
      yield* PubSub.publish(networkChanges, status);
    }),
    emitWakeup: (wakeup) => PubSub.publish(wakeupsPubSub, wakeup),
    publishRegistration: (registration) =>
      SubscriptionRef.update(platformRegistrationsRef, (current) => {
        const { environmentId } = registration.target;
        return current.some((entry) => entry.target.environmentId === environmentId)
          ? current.map((entry) =>
              entry.target.environmentId === environmentId ? registration : entry,
            )
          : [...current, registration];
      }),
    withdrawRegistration: (environmentId) =>
      SubscriptionRef.update(platformRegistrationsRef, (current) =>
        current.filter((entry) => entry.target.environmentId !== environmentId),
      ),
    setPrimaryBearerToken: (token) => {
      primaryBearerToken = token;
    },
    makeLayer,
  } satisfies FakePlatform;
});
