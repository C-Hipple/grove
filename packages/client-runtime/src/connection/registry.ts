import { routineSpan } from "@t3tools/shared/routineSpan";
import { EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as Persistence from "../platform/persistence.ts";
import {
  type ConnectionCatalogEntry,
  entryWithLabel,
  type PlatformConnectionRegistration,
} from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import { ConnectionBlockedError, type SupervisorConnectionState } from "./model.ts";
import * as LocalBackendTokens from "./localBackendTokens.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionDriver from "./driver.ts";
import * as ConnectionWakeups from "./wakeups.ts";

export class EnvironmentNotRegisteredError extends Schema.TaggedError<EnvironmentNotRegisteredError>()(
  "EnvironmentNotRegisteredError",
  {
    environmentId: EnvironmentId,
  },
) {
  override get message(): string {
    return `Environment ${this.environmentId} is not registered.`;
  }
}

export class EnvironmentRegistry extends Context.Service<
  EnvironmentRegistry,
  {
    readonly entries: SubscriptionRef.SubscriptionRef<
      ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
    >;
    readonly reconcilePlatform: (
      registrations: ReadonlyArray<PlatformConnectionRegistration>,
    ) => Effect.Effect<void>;
    /** Applies the name a connected server reports for itself, without reconnecting. */
    readonly followServerLabel: (
      environmentId: EnvironmentId,
      label: string,
    ) => Effect.Effect<void>;
    readonly retryNow: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly setEnabled: (
      environmentId: EnvironmentId,
      enabled: boolean,
    ) => Effect.Effect<void, EnvironmentNotRegisteredError | ConnectionBlockedError>;
    readonly setPinned: (
      environmentId: EnvironmentId,
      pinned: boolean,
    ) => Effect.Effect<
      void,
      EnvironmentNotRegisteredError | Persistence.ConnectionPersistenceError
    >;
    readonly setCompatibility: (
      environmentId: EnvironmentId,
      error: ConnectionBlockedError | null,
    ) => Effect.Effect<void>;
    readonly state: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<SupervisorConnectionState, EnvironmentNotRegisteredError>;
    readonly stateChanges: (
      environmentId: EnvironmentId,
    ) => Stream.Stream<SupervisorConnectionState, EnvironmentNotRegisteredError>;
    readonly run: <A, E, R>(
      environmentId: EnvironmentId,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<
      A,
      E | EnvironmentNotRegisteredError,
      Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
    >;
    readonly runStream: <A, E, R>(
      environmentId: EnvironmentId,
      stream: Stream.Stream<A, E, R>,
    ) => Stream.Stream<
      A,
      E | EnvironmentNotRegisteredError,
      Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
    >;
    readonly followStream: <A, E, R>(
      environmentId: EnvironmentId,
      stream: Stream.Stream<A, E, R>,
      options?: {
        readonly onRemoved?: Stream.Stream<
          A,
          E,
          Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
        >;
      },
    ) => Stream.Stream<A, E, Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>>;
  }
>()("@t3tools/client-runtime/connection/registry/EnvironmentRegistry") {}

interface EnvironmentServiceScope {
  readonly entry: ConnectionCatalogEntry;
  readonly supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  readonly scope: Scope.Closeable;
}

/** @public */
export const make = Effect.gen(function* () {
  const registryScope = yield* Scope.Scope;
  const pins = yield* Persistence.EnvironmentPins;
  const cache = yield* Persistence.EnvironmentCacheStore;
  const ownedDataCleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
  const tokens = yield* LocalBackendTokens.LocalBackendTokens;
  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const entries = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
    new Map(),
  );
  const serviceScopes = yield* SubscriptionRef.make<
    ReadonlyMap<EnvironmentId, EnvironmentServiceScope>
  >(new Map());
  const pinnedEnvironmentIds = yield* Ref.make(yield* pins.load);
  interface LeaseLock {
    readonly semaphore: Semaphore.Semaphore;
    readonly users: number;
  }

  const leaseLocks = yield* Ref.make<ReadonlyMap<EnvironmentId, LeaseLock>>(new Map());
  const leaseLocksGuard = yield* Semaphore.make(1);

  const withLeaseLock = <A, E, R>(
    environmentId: EnvironmentId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      leaseLocksGuard.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(leaseLocks);
          const existing = current.get(environmentId);
          if (existing !== undefined) {
            yield* Ref.set(
              leaseLocks,
              new Map(current).set(environmentId, {
                semaphore: existing.semaphore,
                users: existing.users + 1,
              }),
            );
            return existing.semaphore;
          }
          const semaphore = yield* Semaphore.make(1);
          yield* Ref.set(leaseLocks, new Map(current).set(environmentId, { semaphore, users: 1 }));
          return semaphore;
        }),
      ),
      (semaphore) => semaphore.withPermits(1)(effect),
      (semaphore) =>
        leaseLocksGuard.withPermits(1)(
          Ref.update(leaseLocks, (current) => {
            const existing = current.get(environmentId);
            if (existing === undefined || existing.semaphore !== semaphore) {
              return current;
            }
            const next = new Map(current);
            if (existing.users === 1) {
              next.delete(environmentId);
            } else {
              next.set(environmentId, {
                semaphore,
                users: existing.users - 1,
              });
            }
            return next;
          }),
        ),
    ).pipe(Effect.withSpan("EnvironmentRegistry.withLeaseLock", { attributes: routineSpan }));

  const getEntry = Effect.fn("EnvironmentRegistry.getEntry", { attributes: routineSpan })(
    function* (environmentId: EnvironmentId) {
      const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
      if (entry === undefined) {
        return yield* new EnvironmentNotRegisteredError({
          environmentId,
        });
      }
      return entry;
    },
  );

  const closeServiceScope = Effect.fn("EnvironmentRegistry.closeServiceScope")(function* (
    environmentId: EnvironmentId,
  ) {
    const current = yield* SubscriptionRef.get(serviceScopes);
    const lease = current.get(environmentId);
    if (lease === undefined) {
      return;
    }
    const next = new Map(current);
    next.delete(environmentId);
    yield* SubscriptionRef.set(serviceScopes, next);
    yield* Scope.close(lease.scope, Exit.void);
  });

  const createServiceScope = Effect.fn("EnvironmentRegistry.createServiceScope")(
    (entry: ConnectionCatalogEntry) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const environmentId = entry.target.environmentId;
          const scope = yield* Scope.fork(registryScope);
          const supervisor = yield* EnvironmentSupervisor.make(entry, {
            // Seed the intent to avoid publishing a false switched-off state
            // before an enabled, compatible environment starts connecting.
            initiallyDesired: entry.enabled && entry.unsupportedReason === undefined,
            followLabel: (label) => followServerLabel(environmentId, label),
          }).pipe(
            Effect.provideService(Connectivity.Connectivity, connectivity),
            Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
            Effect.provideService(ConnectionWakeups.ConnectionWakeups, wakeups),
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const next = new Map(current);
            next.set(environmentId, { entry, supervisor, scope });
            return next;
          });
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.runForEach((state) =>
              state.phase === "blocked" && state.lastFailure?.reason === "unsupported"
                ? setCompatibility(environmentId, state.lastFailure)
                : Effect.void,
            ),
            Effect.forkIn(scope),
          );
          return supervisor;
        }),
      ),
  );

  const acquireSupervisor = Effect.fn("EnvironmentRegistry.acquireSupervisor", {
    attributes: routineSpan,
  })(function* (environmentId: EnvironmentId) {
    return yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        const existing = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (existing !== undefined) {
          if (Equal.equals(existing.entry, entry)) {
            return existing.supervisor;
          }
          yield* closeServiceScope(environmentId);
        }
        return yield* createServiceScope(entry);
      }),
    );
  });

  const run: EnvironmentRegistry["Service"]["run"] = Effect.fn("EnvironmentRegistry.run")(
    function* <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) {
      const supervisor = yield* acquireSupervisor(environmentId);
      return yield* Effect.provideService(
        effect,
        EnvironmentSupervisor.EnvironmentSupervisor,
        supervisor,
      );
    },
  );

  const runStream: EnvironmentRegistry["Service"]["runStream"] = <A, E, R>(
    environmentId: EnvironmentId,
    stream: Stream.Stream<A, E, R>,
  ) =>
    Stream.unwrap(
      acquireSupervisor(environmentId).pipe(
        Effect.map((supervisor) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        ),
      ),
    );

  const followStream: EnvironmentRegistry["Service"]["followStream"] = <A, E, R>(
    environmentId: EnvironmentId,
    stream: Stream.Stream<A, E, R>,
    options?: {
      readonly onRemoved?: Stream.Stream<
        A,
        E,
        Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
      >;
    },
  ) =>
    Stream.suspend(() => {
      // Stays set until `onRemoved` finishes so a rapid re-add that interrupts a pending reset
      // still runs `onRemoved` before starting the replacement supervisor's stream.
      let hadSupervisor = false;
      let needsReset = false;
      return Stream.concat(
        Stream.fromEffect(SubscriptionRef.get(entries)),
        SubscriptionRef.changes(entries),
      ).pipe(
        Stream.map((current) => Option.fromUndefinedOr(current.get(environmentId))),
        Stream.changesWith(
          (previous, current) => Option.getOrNull(previous) === Option.getOrNull(current),
        ),
        Stream.mapEffect(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: () => Effect.option(acquireSupervisor(environmentId)),
          }),
        ),
        Stream.changesWith(
          (previous, current) => Option.getOrNull(previous) === Option.getOrNull(current),
        ),
        Stream.switchMap((current) => {
          if (hadSupervisor) needsReset = true;
          hadSupervisor = Option.isSome(current);
          const reset =
            needsReset && options?.onRemoved !== undefined
              ? Stream.concat(
                  options.onRemoved,
                  Stream.drain(
                    Stream.fromEffect(
                      Effect.sync(() => {
                        needsReset = false;
                      }),
                    ),
                  ),
                )
              : Stream.empty;
          return Option.match(current, {
            onNone: () => reset,
            onSome: (supervisor) =>
              Stream.concat(
                reset,
                Stream.provideService(
                  stream,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
              ),
          });
        }),
      );
    });

  const installEntryLocked = Effect.fn("EnvironmentRegistry.installEntryLocked")(function* (
    entry: ConnectionCatalogEntry,
  ) {
    const target = entry.target;
    const previous = (yield* SubscriptionRef.get(entries)).get(target.environmentId);
    const existingScope = (yield* SubscriptionRef.get(serviceScopes)).get(target.environmentId);
    if (
      previous !== undefined &&
      Equal.equals(previous, entry) &&
      existingScope !== undefined &&
      Equal.equals(existingScope.entry, entry)
    ) {
      return;
    }

    yield* closeServiceScope(target.environmentId);
    yield* SubscriptionRef.update(entries, (current) => {
      const next = new Map(current);
      next.set(target.environmentId, entry);
      return next;
    });
    yield* createServiceScope(entry);
  });

  const installRegistration = Effect.fn("EnvironmentRegistry.installRegistration")(function* (
    registration: PlatformConnectionRegistration,
  ) {
    const { environmentId } = registration.target;
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const previous = (yield* SubscriptionRef.get(entries)).get(environmentId);
        const registered: ConnectionCatalogEntry = {
          target: registration.target,
          enabled: previous?.enabled ?? true,
          ...((yield* Ref.get(pinnedEnvironmentIds)).has(environmentId) ? { pinned: true } : {}),
        };
        // The live server name, once followed, outranks the label a refreshed registration
        // carries, so a credential renewal does not restart the connection over a label.
        const labelled =
          previous === undefined ? registered : entryWithLabel(registered, previous.target.label);
        const entry: ConnectionCatalogEntry =
          previous?.unsupportedReason !== undefined &&
          previous.target.httpBaseUrl === registration.target.httpBaseUrl
            ? {
                ...labelled,
                unsupportedReason: previous.unsupportedReason,
                ...(previous.serverUpdateRequired === true ? { serverUpdateRequired: true } : {}),
              }
            : labelled;

        const replacedToken =
          "token" in registration
            ? tokens.get(registration.target.connectionId) !== undefined &&
              tokens.get(registration.target.connectionId) !== registration.token
              ? registration.token
              : undefined
            : undefined;
        if ("token" in registration) {
          tokens.set(registration.target.connectionId, registration.token);
        }

        yield* installEntryLocked(entry);
        if (replacedToken === undefined) return;

        const scope = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (scope === undefined) return;
        const state = yield* SubscriptionRef.get(scope.supervisor.state);
        if (
          state.phase === "connecting" ||
          state.phase === "backoff" ||
          (state.phase === "blocked" && state.lastFailure?.reason === "authentication")
        ) {
          yield* scope.supervisor.retryNow;
        } else if (state.phase === "connected") {
          yield* SubscriptionRef.updateSome(scope.supervisor.prepared, (current) =>
            Option.isSome(current) && current.value.httpAuthorization !== null
              ? Option.some(
                  Option.some({
                    ...current.value,
                    httpAuthorization: { _tag: "Bearer" as const, token: replacedToken },
                  }),
                )
              : Option.none(),
          );
        }
      }),
    );
  });

  const removeEnvironment = Effect.fn("EnvironmentRegistry.removeEnvironment")(function* (
    environmentId: EnvironmentId,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
        yield* closeServiceScope(environmentId);
        yield* SubscriptionRef.update(entries, (current) => {
          const next = new Map(current);
          next.delete(environmentId);
          return next;
        });
        if (entry?.target._tag === "BearerConnectionTarget") {
          tokens.delete(entry.target.connectionId);
        }
        yield* Effect.all(
          [
            cache.clear(environmentId).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Could not clear cached environment data after removal.", {
                  environmentId,
                  error,
                }),
              ),
            ),
            ownedDataCleanup.clear(environmentId),
          ],
          { concurrency: "unbounded", discard: true },
        );
      }),
    );
  });

  const reconcileLock = yield* Semaphore.make(1);
  let appliedRegistrations: ReadonlyArray<PlatformConnectionRegistration> | undefined;
  // Untraced: platforms repeat unchanged registrations every few seconds, and a
  // span per poll would make idle clients export traces continuously.
  const reconcilePlatform = Effect.fnUntraced(function* (
    registrations: ReadonlyArray<PlatformConnectionRegistration>,
  ) {
    if (Equal.equals(appliedRegistrations, registrations)) return;
    appliedRegistrations = undefined;
    const desiredIds = new Set(
      registrations.map((registration) => registration.target.environmentId),
    );
    for (const environmentId of (yield* SubscriptionRef.get(entries)).keys()) {
      if (!desiredIds.has(environmentId)) yield* removeEnvironment(environmentId);
    }
    yield* Effect.forEach(registrations, installRegistration, { discard: true });
    appliedRegistrations = registrations;
  }, reconcileLock.withPermits(1));

  const followServerLabel = Effect.fn("EnvironmentRegistry.followServerLabel")(function* (
    environmentId: EnvironmentId,
    reported: string,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
        if (entry === undefined || entry.target.label === reported) return;
        const next = entryWithLabel(entry, reported);
        // The live service keeps running: only the label changed.
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(environmentId, { ...lease, entry: next }),
          );
        }
        yield* SubscriptionRef.update(entries, (current) =>
          new Map(current).set(environmentId, next),
        );
      }).pipe(Effect.uninterruptible),
    );
  });

  const retryNow = (environmentId: EnvironmentId) =>
    acquireSupervisor(environmentId).pipe(
      Effect.flatMap((supervisor) => supervisor.retryNow),
      Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }),
      Effect.withSpan("EnvironmentRegistry.retryNow"),
    );
  const setEnabled = Effect.fn("EnvironmentRegistry.setEnabled")(function* (
    environmentId: EnvironmentId,
    enabled: boolean,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        if (enabled && entry.unsupportedReason !== undefined) {
          return yield* new ConnectionBlockedError({
            reason: "unsupported",
            detail: entry.unsupportedReason,
          });
        }
        if (entry.enabled === enabled) {
          return;
        }
        const next: ConnectionCatalogEntry = { ...entry, enabled };
        // Update the lease in place so the supervisor keeps its generation and
        // durable streams; `installEntryLocked` would tear it down instead.
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const nextScopes = new Map(current);
            nextScopes.set(environmentId, { ...lease, entry: next });
            return nextScopes;
          });
        }
        yield* SubscriptionRef.update(entries, (current) => {
          const nextEntries = new Map(current);
          nextEntries.set(environmentId, next);
          return nextEntries;
        });
        if (lease !== undefined) {
          yield* enabled ? lease.supervisor.connect : lease.supervisor.disconnect;
        } else if (enabled) {
          yield* createServiceScope(next);
        }
      }),
    );
  });

  const setPinned = Effect.fn("EnvironmentRegistry.setPinned")(function* (
    environmentId: EnvironmentId,
    pinned: boolean,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        if ((entry.pinned === true) === pinned) {
          return;
        }
        const nextPins = new Set(yield* Ref.get(pinnedEnvironmentIds));
        if (pinned) nextPins.add(environmentId);
        else nextPins.delete(environmentId);
        yield* pins.save(nextPins);
        yield* Ref.set(pinnedEnvironmentIds, nextPins);
        const { pinned: _previousPinned, ...rest } = entry;
        const next: ConnectionCatalogEntry = pinned ? { ...rest, pinned: true } : rest;
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const nextScopes = new Map(current);
            nextScopes.set(environmentId, { ...lease, entry: next });
            return nextScopes;
          });
        }
        yield* SubscriptionRef.update(entries, (current) => {
          const nextEntries = new Map(current);
          nextEntries.set(environmentId, next);
          return nextEntries;
        });
      }).pipe(Effect.uninterruptible),
    );
  });

  const state = Effect.fn("EnvironmentRegistry.state")(function* (environmentId: EnvironmentId) {
    const supervisor = yield* acquireSupervisor(environmentId);
    return yield* SubscriptionRef.get(supervisor.state);
  });
  const stateChanges = (environmentId: EnvironmentId) =>
    followStream(
      environmentId,
      Stream.unwrap(
        EnvironmentSupervisor.EnvironmentSupervisor.pipe(
          Effect.map((supervisor) => SubscriptionRef.changes(supervisor.state)),
        ),
      ),
    );

  yield* Effect.addFinalizer(() =>
    SubscriptionRef.get(serviceScopes).pipe(
      Effect.flatMap((current) =>
        Effect.forEach(current.values(), (lease) => Scope.close(lease.scope, Exit.void), {
          concurrency: "unbounded",
          discard: true,
        }),
      ),
    ),
  );
  const setCompatibility = Effect.fn("EnvironmentRegistry.setCompatibility")(function* (
    environmentId: EnvironmentId,
    error: ConnectionBlockedError | null,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
        if (
          entry === undefined ||
          (entry.unsupportedReason === (error?.message ?? undefined) &&
            entry.serverUpdateRequired === (error?.serverUpdateRequired ?? undefined))
        )
          return;
        const {
          unsupportedReason: _previousReason,
          serverUpdateRequired: _previousUpdateRequired,
          ...rest
        } = entry;
        // Compatibility pauses connections without changing the user's saved on/off choice.
        const next: ConnectionCatalogEntry =
          error === null
            ? rest
            : {
                ...rest,
                unsupportedReason: error.message,
                ...(error.serverUpdateRequired === true ? { serverUpdateRequired: true } : {}),
              };
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(environmentId, { ...lease, entry: next }),
          );
          if (error !== null) yield* lease.supervisor.disconnect;
          else if (next.enabled) yield* lease.supervisor.connect;
        }
        yield* SubscriptionRef.update(entries, (current) =>
          new Map(current).set(environmentId, next),
        );
      }),
    );
  });

  return EnvironmentRegistry.of({
    entries,
    reconcilePlatform,
    followServerLabel,
    retryNow,
    setEnabled,
    setPinned,
    setCompatibility,
    state,
    stateChanges,
    run,
    runStream,
    followStream,
  });
});

export const layer = Layer.effect(EnvironmentRegistry, make);
