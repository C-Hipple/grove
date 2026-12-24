import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { type ConnectionCatalogEntry, entryWithLabel } from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  type ConnectionAttemptError,
  type ConnectionTarget,
  ConnectionTransientError,
  type NetworkStatus,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "./model.ts";
import * as RpcSession from "../rpc/session.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 300_000;
const SESSION_LOSS_RETRY_DELAY_MS = 250;
// A cold server with a large database can take longer than 15 seconds to
// answer, and that is not a reason to drop a working connection.
const CONNECTION_ESTABLISHMENT_TIMEOUT = "15 seconds";
const establishmentTimeout = Duration.fromInputUnsafe(CONNECTION_ESTABLISHMENT_TIMEOUT);
const synchronizationTimeout = Duration.fromInputUnsafe("75 seconds");
const CONNECTION_PROBE_TIMEOUT = "15 seconds";
const QUICK_CONNECTION_PROBE_TIMEOUT = "3 seconds";
// After a long suspension pooled connections are often dead too, so the host
// check can hang with the socket. A replacement is cheaper than the wait.
const LONG_RESUME_PROBE_TIMEOUT = "1500 millis";
// A probe still unanswered this long checks the server with a fresh request. If
// the server answers while the socket stays silent, the socket is dead.
const SILENT_SOCKET_CHECK_AFTER = "500 millis";
// A socket that died while the app was suspended gives no close event, and
// waiting for its probe to time out costs seconds. A resume whose probe
// is still unanswered this long connects a replacement beside the socket, and
// whichever answers first wins. A healthy socket answers sooner.
const RESUME_REPLACEMENT_AFTER = "150 millis";
// Pooled HTTP connections usually died with the socket, and a request on one
// stalls until it times out. Before a replacement connects, host checks start
// this far apart, each taking one such connection. The first answer drops the
// stalled ones, so the connect's own requests open fresh connections.
const RESUME_HOST_CHECK_EVERY = Duration.millis(300);
const RESUME_HOST_CHECKS = 3;
const RESUME_HOST_CHECK_LIMIT = "1 second";
const SILENT_SOCKET_RECHECK_EVERY = "1 second";
const FRAME_CHECK_EVERY = "100 millis";
// A request no frame has followed for this long checks the socket, which the
// ping timeout would otherwise leave stalled for 15 seconds or more.
const UNANSWERED_REQUEST_CHECK_NANOS = Duration.toNanosUnsafe("1 second");
const BACKOFF_RESET_AFTER_MS = 30_000;

type SupervisorSignal =
  | { readonly _tag: "ConnectRequested" }
  | { readonly _tag: "DisconnectRequested" }
  | { readonly _tag: "RetryRequested" }
  | { readonly _tag: "NetworkChanged"; readonly network: NetworkStatus }
  | { readonly _tag: "Wakeup"; readonly reason: ConnectionWakeups.ConnectionWakeup };

// What a connected lease reacts to: a queued signal, or its own check finding
// a request that the socket never answered.
type ConnectedLeaseSignal = SupervisorSignal | { readonly _tag: "RequestUnanswered" };

// Every reader of these refs, every environment query among them, wakes on each publish, and
// an attempt reports a stage or lease it already holds. Only a change is published.
function setIfChanged<A>(
  ref: SubscriptionRef.SubscriptionRef<A>,
  next: A,
  same: (current: A, next: A) => boolean,
) {
  return SubscriptionRef.updateSome(ref, (current) =>
    same(current, next) ? Option.none() : Option.some(next),
  );
}

const sameConnectionState = (current: SupervisorConnectionState, next: SupervisorConnectionState) =>
  (Object.keys(next) as Array<keyof SupervisorConnectionState>).every((key) =>
    Object.is(current[key], next[key]),
  );

const setLease = <A>(
  ref: SubscriptionRef.SubscriptionRef<Option.Option<A>>,
  next: Option.Option<A>,
) =>
  setIfChanged(
    ref,
    next,
    (current, value) => Option.getOrUndefined(current) === Option.getOrUndefined(value),
  );

type ConnectedLease = ConnectionDriver.EnvironmentConnectionLease;

type AttemptOutcome =
  | {
      readonly _tag: "Interrupted";
      readonly established: boolean;
      readonly stable: boolean;
      readonly resetRetry: boolean;
    }
  | {
      readonly _tag: "Failure";
      readonly established: boolean;
      readonly stable: boolean;
      readonly failure: ConnectionAttemptError;
    };

// A session connecting or connected beside the live one. Whoever takes the
// fiber closes the scope.
type Replacement = Fiber.Fiber<
  ConnectionDriver.EnvironmentConnectionLease & { readonly scope: Scope.Closeable },
  ConnectionAttemptError
>;

type EstablishmentEvent =
  | {
      readonly _tag: "Completed";
      readonly exit: Exit.Exit<ConnectionDriver.EnvironmentConnectionLease, ConnectionAttemptError>;
    }
  | { readonly _tag: "Interrupted"; readonly resetRetry: boolean }
  | { readonly _tag: "TimedOut" };

export interface EnvironmentSupervisorOptions {
  readonly initiallyDesired?: boolean;
  /** Shows the name the connected server reports for itself, as it changes. */
  readonly followLabel?: (label: string) => Effect.Effect<void>;
}

function retryDelayMs(failureCount: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

function annotateTarget(target: ConnectionTarget) {
  return Effect.annotateCurrentSpan({
    "environment.id": target.environmentId,
    "environment.label": target.label,
    "environment.target.kind": target._tag,
  });
}

function availableState(generation: number): SupervisorConnectionState {
  return {
    desired: false,
    phase: "available",
    stage: null,
    attempt: 0,
    generation,
    lastFailure: null,
    retryAt: null,
  };
}

function connectingState(
  generation: number,
  attempt: number,
  lastFailure: ConnectionAttemptError | null,
  stage: SupervisorConnectionState["stage"] = "preparing",
): SupervisorConnectionState {
  return {
    desired: true,
    phase: "connecting",
    stage,
    attempt,
    generation,
    lastFailure,
    retryAt: null,
  };
}

function failureFromCause(
  target: ConnectionTarget,
  cause: Cause.Cause<ConnectionAttemptError>,
  established: boolean,
  stable: boolean,
) {
  return {
    _tag: "Failure",
    established,
    stable,
    failure: cause.reasons.find(Cause.isFailReason)?.error ?? unexpectedFailure(target),
  } satisfies AttemptOutcome;
}

function unexpectedFailure(target: ConnectionTarget) {
  return new ConnectionTransientError({
    reason: "transport",
    ...translatableDetail(msg`${{ host: target.label }} connection failed unexpectedly.`),
  });
}

export class EnvironmentSupervisor extends Context.Service<
  EnvironmentSupervisor,
  {
    readonly target: ConnectionTarget;
    readonly state: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>;
    readonly session: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession.RpcSession>>;
    /** Socket that is synchronizing initial config; lets shell sync pipeline on open. */
    readonly openingSession?: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession.RpcSession>>;
    readonly prepared: SubscriptionRef.SubscriptionRef<Option.Option<PreparedConnection>>;
    readonly connect: Effect.Effect<void>;
    readonly disconnect: Effect.Effect<void>;
    readonly retryNow: Effect.Effect<void>;
  }
>()("@t3tools/client-runtime/connection/supervisor/EnvironmentSupervisor") {}

export const make = Effect.fn("EnvironmentSupervisor.make")(function* (
  entry: ConnectionCatalogEntry,
  options?: EnvironmentSupervisorOptions,
): Effect.fn.Return<
  EnvironmentSupervisor["Service"],
  never,
  | Connectivity.Connectivity
  | ConnectionDriver.ConnectionDriver
  | Scope.Scope
  | ConnectionWakeups.ConnectionWakeups
> {
  const target = entry.target;
  yield* annotateTarget(target);

  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const initiallyDesired = options?.initiallyDesired ?? false;
  const desired = yield* Ref.make(initiallyDesired);
  const signals = yield* Queue.unbounded<SupervisorSignal>();
  const resetRetryState = yield* Ref.make(false);
  const probeUnanswered = yield* Ref.make(false);
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(
    initiallyDesired ? connectingState(0, 1, null) : availableState(0),
  );
  const session = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(Option.none());
  const openingSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    Option.none(),
  );
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const currentEntry = yield* Ref.make(entry);

  // Renames arrive as config snapshots on the live session, so they show without a reconnect.
  const followServerLabel = (
    follow: NonNullable<EnvironmentSupervisorOptions["followLabel"]>,
    lease: ConnectedLease,
  ) =>
    lease.session.subscribeServerConfig().pipe(
      Stream.filter((event) => event.type === "snapshot"),
      Stream.map((event) => event.config.environment.label),
      Stream.changes,
      Stream.runForEach((label) =>
        isLiveLease(lease).pipe(
          Effect.flatMap((live) =>
            live
              ? Ref.update(currentEntry, (latest) => entryWithLabel(latest, label)).pipe(
                  Effect.andThen(follow(label)),
                )
              : Effect.void,
          ),
        ),
      ),
      Effect.ignoreCause({ log: true }),
    );

  const isLiveLease = (lease: ConnectedLease) =>
    SubscriptionRef.get(session).pipe(
      Effect.map((live) => Option.isSome(live) && live.value === lease.session),
    );

  const clearLease = Effect.all(
    [
      setLease(session, Option.none()),
      setLease(openingSession, Option.none()),
      setLease(prepared, Option.none()),
    ],
    { discard: true },
  );

  // Thread lists compare `confirmedResumes` with the count they saw last, so every later state
  // keeps it.
  let confirmedResumes = 0;
  // These and `reportProgress` are untraced: they run per event inside the attempt's span, and
  // a traced call captures a stack each time.
  const setState = (next: SupervisorConnectionState) =>
    setIfChanged(
      state,
      confirmedResumes === 0 ? next : { ...next, confirmedResumes },
      sameConnectionState,
    );
  const confirmResume = Effect.suspend(() => {
    confirmedResumes += 1;
    return SubscriptionRef.update(state, (current) => ({ ...current, confirmedResumes }));
  });

  const signal = (next: SupervisorSignal) => Queue.offer(signals, next).pipe(Effect.asVoid);

  const logUnexpectedFailure = (
    failed: "attempt" | "release" | "loop",
    cause: Cause.Cause<ConnectionAttemptError>,
  ) => {
    const died = cause.reasons.find(Cause.isDieReason);
    if (!died && cause.reasons.some(Cause.isFailReason)) return Effect.void;
    return Effect.logError(
      `Connection ${failed} failed with an unexpected ${died ? "defect" : "interruption"}.`,
    ).pipe(
      Effect.annotateLogs({
        "environment.id": target.environmentId,
        "environment.label": target.label,
        "cause.reason_count": cause.reasons.length,
        ...(died ? safeErrorLogAttributes(died.defect) : {}),
      }),
    );
  };

  const reportProgress = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    progress: ConnectionDriver.ConnectionDriverProgress,
  ) {
    if ("prepared" in progress) {
      yield* setLease(prepared, Option.some(progress.prepared));
      yield* setLease(
        openingSession,
        progress.stage === "synchronizing"
          ? Option.fromUndefinedOr(progress.session)
          : Option.none(),
      );
    } else {
      yield* setLease(openingSession, Option.none());
    }
    yield* setState(connectingState(nextGeneration, attempt, lastFailure, progress.stage));
  });

  const establishConnection = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
    reachedSynchronizing: Ref.Ref<boolean>,
  ) {
    return yield* driver.connect(yield* Ref.get(currentEntry), (progress) =>
      (progress.stage === "synchronizing" ? Ref.set(reachedSynchronizing, true) : Effect.void).pipe(
        Effect.andThen(reportProgress(attempt, nextGeneration, lastFailure, progress)),
      ),
    );
  });

  const supervisorScope = yield* Scope.Scope;
  // Set while a resume probe is unanswered. The next attempt adopts it unless
  // the live socket answers first or the loop parks.
  let replacement: Replacement | undefined;
  // The replacement connected before the live socket answered, so the session
  // on screen stays until the next attempt publishes its successor.
  let replacementReady = false;
  const replacementReachedSynchronizing = yield* Ref.make(false);
  const connectReplacement = Effect.fnUntraced(function* (lease: ConnectedLease) {
    yield* Effect.raceAll(
      Array.from({ length: RESUME_HOST_CHECKS }, (_, turn) =>
        Effect.sleep(Duration.times(RESUME_HOST_CHECK_EVERY, turn)).pipe(
          Effect.andThen(driver.hostAnswers(lease.prepared)),
          Effect.filterOrFail((answered) => answered),
        ),
      ),
    ).pipe(Effect.ignore, Effect.timeoutOption(RESUME_HOST_CHECK_LIMIT));
    const scope = yield* Scope.make();
    // Progress is not published, so the live session stays the one on screen.
    return yield* driver
      .connect(yield* Ref.get(currentEntry), (progress) =>
        progress.stage === "synchronizing"
          ? Ref.set(replacementReachedSynchronizing, true)
          : Effect.void,
      )
      .pipe(
        Scope.provide(scope),
        Effect.map((established) => ({ ...established, scope })),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      );
  });
  // Uninterruptible: an interrupt between taking the fiber and closing its
  // scope would leave a connected session that nothing owns.
  const closeReplacement = (running: Replacement) =>
    Fiber.interrupt(running).pipe(
      Effect.andThen(Fiber.await(running)),
      Effect.flatMap((exit) =>
        Exit.isSuccess(exit) ? Scope.close(exit.value.scope, Exit.void) : Effect.void,
      ),
      Effect.uninterruptible,
    );
  // Closing a socket mid-handshake can take a second. Once the live socket answers,
  // let its attempt own that cleanup without holding up the resume probe.
  const cancelLosingReplacement = Effect.gen(function* () {
    const losing = replacement;
    if (losing === undefined) return;
    replacement = undefined;
    yield* closeReplacement(losing).pipe(
      Effect.forkScoped({ startImmediately: true, uninterruptible: true }),
    );
  }).pipe(Effect.uninterruptible);
  const keepOrClearLease = Effect.suspend(() => (replacementReady ? Effect.void : clearLease));
  const dropReplacement = Effect.suspend(() => {
    const running = replacement;
    // A lease kept for a handover that will not happen is cleared with it.
    const kept = replacementReady;
    replacement = undefined;
    replacementReady = false;
    return (running === undefined ? Effect.void : closeReplacement(running)).pipe(
      Effect.andThen(kept ? clearLease : Effect.void),
    );
  }).pipe(Effect.uninterruptible);

  let wokeDuringSetup = false;
  const waitForEstablishmentInterrupt = Effect.gen(function* () {
    // An attempt keeps running through an offline report, so the network
    // returning restarts it in case it stalled meanwhile.
    let deviceOffline = (yield* connectivity.status) === "offline";
    for (;;) {
      const next = yield* Queue.take(signals);
      switch (next._tag) {
        case "DisconnectRequested":
          return false;
        case "RetryRequested":
          // Once the loop has taken this retry's flag, the running attempt is
          // the one the retry asked for.
          if (yield* Ref.get(resetRetryState)) {
            return false;
          }
          break;
        case "NetworkChanged":
          if (next.network === "offline") {
            deviceOffline = true;
          } else if (deviceOffline) {
            return true;
          }
          break;
        case "ConnectRequested":
          break;
        case "Wakeup":
          // An attempt that ran into a long suspension is likely stuck.
          if (next.reason === "application-active-long") {
            return true;
          }
          // Let a slow setup finish. If it fails on the old path, remember the wake it consumed.
          if (ConnectionWakeups.resetsRetryBackoff(next.reason)) {
            wokeDuringSetup = true;
          }
          break;
      }
    }
  });

  const isLongResume = (signal: ConnectedLeaseSignal) =>
    signal._tag === "Wakeup" && signal.reason === "application-active-long";

  const probeTimeoutFor = (next: ConnectedLeaseSignal): Duration.Input | undefined => {
    switch (next._tag) {
      case "RetryRequested":
        return QUICK_CONNECTION_PROBE_TIMEOUT;
      case "NetworkChanged":
        return next.network === "offline" ? QUICK_CONNECTION_PROBE_TIMEOUT : undefined;
      case "Wakeup":
        if (next.reason === "application-active") {
          return CONNECTION_PROBE_TIMEOUT;
        }
        // After a long suspension the data on screen is stale, so a slow
        // answer reconnects as quickly as a missing one.
        if (next.reason === "application-active-long") {
          return LONG_RESUME_PROBE_TIMEOUT;
        }
        return next.reason === "network-changed" ? QUICK_CONNECTION_PROBE_TIMEOUT : undefined;
      case "RequestUnanswered":
        return CONNECTION_PROBE_TIMEOUT;
      case "ConnectRequested":
      case "DisconnectRequested":
        return undefined;
    }
  };

  const isForegroundProbe = (next: ConnectedLeaseSignal) =>
    next._tag === "Wakeup" && next.reason === "application-active";

  // Ends "silent" when the server answers a fresh request while the socket
  // delivers nothing, as after the computer slept, and "alive" once the socket
  // delivers a frame. A slow or unreachable server never ends it.
  const awaitSilentSocket = Effect.fn("EnvironmentSupervisor.awaitSilentSocket")(function* (
    lease: ConnectedLease,
  ) {
    yield* Effect.sleep(SILENT_SOCKET_CHECK_AFTER);
    const configLoaded = yield* lease.session.initialConfig.pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false)),
    );
    if (!configLoaded) return yield* Effect.never;
    // Frames that queued while the app was suspended have drained by now, so
    // a later frame shows the path still works.
    const framesBefore = yield* lease.session.inboundFrames;
    const socketSilent = lease.session.inboundFrames.pipe(
      Effect.map((frames) => frames === framesBefore),
    );
    // The session only counts frames, so a host check slower than the probe
    // deadline would otherwise hide a frame until after the socket is replaced.
    const frameArrives = Effect.sleep(FRAME_CHECK_EVERY).pipe(
      Effect.andThen(socketSilent),
      Effect.repeat({ while: (silent) => silent }),
      Effect.as("alive" as const),
    );
    const hostAnswersWhileSilent = Effect.gen(function* () {
      while (!(yield* driver.hostAnswers(lease.prepared))) {
        yield* Effect.sleep(SILENT_SOCKET_RECHECK_EVERY);
      }
      return (yield* socketSilent) ? ("silent" as const) : ("alive" as const);
    });
    return yield* Effect.race(hostAnswersWhileSilent, frameArrives);
  });

  // Returning to the app, an explicit retry, and the network reporting offline
  // all probe the live session instead of replacing it, so a healthy socket is
  // not torn down (the offline report is often wrong, for example for a
  // loopback server).
  const monitorConnectedLease = Effect.fnUntraced(function* (lease: ConnectedLease) {
    // A probe answers an explicit retry here, so the retry must not also reset
    // the backoff of a later, unrelated failure.
    const takeSignal = Queue.take(signals).pipe(
      Effect.tap((next) =>
        next._tag === "RetryRequested" ? Ref.set(resetRetryState, false) : Effect.void,
      ),
    );
    // Skip idle ticks. Keep the same sampling times so a request must still
    // span two checks without an inbound frame before we probe.
    const requestUnanswered = Effect.gen(function* () {
      let awaitingAtFrames: number | undefined;
      for (;;) {
        let delay = UNANSWERED_REQUEST_CHECK_NANOS;
        if (awaitingAtFrames === undefined && lease.session.awaitRequest !== undefined) {
          const parkedAt = yield* Clock.monotonicTimeNanos;
          yield* lease.session.awaitRequest;
          delay -= ((yield* Clock.monotonicTimeNanos) - parkedAt) % UNANSWERED_REQUEST_CHECK_NANOS;
        }
        yield* Effect.sleep(Duration.nanos(delay));
        const frames = yield* lease.session.inboundFrames;
        if (awaitingAtFrames === frames) {
          return { _tag: "RequestUnanswered" } as const;
        }
        awaitingAtFrames = (yield* lease.session.awaitingReply) ? frames : undefined;
      }
    });
    for (;;) {
      const next: ConnectedLeaseSignal = yield* Effect.raceFirst(takeSignal, requestUnanswered);
      if (next._tag === "DisconnectRequested") return false;
      const probeTimeout = probeTimeoutFor(next);
      if (probeTimeout === undefined) {
        continue;
      }
      yield* Ref.set(probeUnanswered, true);
      // Scoped to the attempt, so a monitor that ends the attempt does not wait
      // the second a dead socket takes to acknowledge the probe's interrupt.
      let probe = yield* Effect.forkScoped(lease.session.probe);
      // A busy server can miss one foreground probe while the socket is still
      // healthy, so the first miss asks again and only the follow-up's miss
      // replaces the session.
      let toleratesMiss = isForegroundProbe(next);
      let silentSocket: Fiber.Fiber<"silent" | "alive"> | undefined;
      // A signal during a running check, such as a network change that kills
      // the socket, needs a fresh check only if the running one sees a frame.
      let recheck = false;
      let longResume = isLongResume(next);
      const startSilentSocketCheck = Effect.gen(function* () {
        silentSocket = yield* Effect.forkChild(awaitSilentSocket(lease));
        recheck = false;
      });
      // The web and desktop foreground probe allows a busy host 15 seconds,
      // and a busy host can answer a fresh request before a queued probe.
      const armSilentSocketCheck = Effect.fnUntraced(function* (signal: ConnectedLeaseSignal) {
        if (isForegroundProbe(signal)) return;
        if (silentSocket !== undefined) {
          recheck = true;
          return;
        }
        yield* startSilentSocketCheck;
      });
      yield* armSilentSocketCheck(next);
      let replacementDue: Fiber.Fiber<void> | undefined;
      const armReplacement = Effect.fnUntraced(function* (signal: ConnectedLeaseSignal) {
        if (replacement !== undefined || replacementDue !== undefined) return;
        if (!isLongResume(signal)) return;
        replacementDue = yield* Effect.forkChild(Effect.sleep(RESUME_REPLACEMENT_AFTER));
      });
      yield* armReplacement(next);
      const stopSilentSocketCheck = Effect.suspend(() =>
        silentSocket ? Fiber.interrupt(silentSocket) : Effect.void,
      );
      let longResumeStartedAt = yield* Clock.monotonicTimeNanos;
      let deadline = longResumeStartedAt + Duration.toNanosUnsafe(probeTimeout);
      for (;;) {
        const remaining = deadline - (yield* Clock.monotonicTimeNanos);
        const probeEvent = yield* Effect.raceAllFirst([
          Fiber.await(probe).pipe(
            Effect.map((exit) => ({ _tag: "ProbeCompleted" as const, exit })),
          ),
          takeSignal.pipe(Effect.map((signal) => ({ _tag: "Signal" as const, signal }))),
          Effect.sleep(Duration.nanos(remaining > 0n ? remaining : 0n)).pipe(
            Effect.as({ _tag: "TimedOut" as const }),
          ),
          (silentSocket ? Fiber.join(silentSocket) : Effect.never).pipe(
            Effect.map((check) =>
              check === "silent"
                ? { _tag: "SocketSilent" as const }
                : { _tag: "SocketAlive" as const },
            ),
          ),
          (replacementDue ? Fiber.join(replacementDue) : Effect.never).pipe(
            Effect.as({ _tag: "ReplacementDue" as const }),
          ),
          // A replacement that fails decides nothing: the probe still does.
          (replacement ? Fiber.await(replacement) : Effect.never).pipe(
            Effect.flatMap((exit) =>
              Exit.isSuccess(exit)
                ? Effect.succeed({ _tag: "ReplacementReady" as const })
                : Effect.never,
            ),
          ),
        ]);
        if (probeEvent._tag === "ReplacementDue") {
          replacementDue = undefined;
          yield* Ref.set(replacementReachedSynchronizing, false);
          replacement = yield* connectReplacement(lease).pipe(Effect.forkIn(supervisorScope));
          continue;
        }
        if (probeEvent._tag === "ReplacementReady") {
          yield* stopSilentSocketCheck;
          replacementReady = true;
          return true;
        }
        if (probeEvent._tag === "SocketAlive") {
          silentSocket = undefined;
          if (replacementDue !== undefined) {
            yield* Fiber.interrupt(replacementDue);
            replacementDue = undefined;
          }
          yield* cancelLosingReplacement;
          // A frame shows the socket still works, so its probe gets the usual resume time.
          if (longResume) {
            const aliveDeadline =
              longResumeStartedAt + Duration.toNanosUnsafe(QUICK_CONNECTION_PROBE_TIMEOUT);
            if (aliveDeadline > deadline) deadline = aliveDeadline;
          }
          if (recheck) yield* startSilentSocketCheck;
          continue;
        }
        if (probeEvent._tag === "SocketSilent") {
          // The host is reachable, so replace the socket at once, even while
          // the network reports offline.
          yield* stopSilentSocketCheck;
          return true;
        }
        if (probeEvent._tag === "TimedOut") {
          if (toleratesMiss) {
            toleratesMiss = false;
            yield* Fiber.interrupt(probe);
            probe = yield* Effect.forkScoped(lease.session.probe);
            deadline = (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(probeTimeout);
            continue;
          }
          yield* stopSilentSocketCheck;
          // A long suspension leaves the socket suspect even when the network
          // reports offline, so it is replaced like a silent one.
          if (longResume) return true;
          return yield* new ConnectionTransientError({
            reason: "timeout",
            ...translatableDetail(
              msg`${{ host: target.label }} did not respond to a connection health check.`,
            ),
          });
        }
        if (probeEvent._tag === "ProbeCompleted") {
          if (silentSocket) yield* Fiber.interrupt(silentSocket);
          if (Exit.isSuccess(probeEvent.exit)) {
            yield* Ref.set(probeUnanswered, false);
            yield* cancelLosingReplacement;
            if (longResume) yield* confirmResume;
          }
          yield* probeEvent.exit;
          break;
        }
        if (probeEvent.signal._tag === "DisconnectRequested") {
          yield* dropReplacement;
          yield* stopSilentSocketCheck;
          return false;
        }
        const signalTimeout = probeTimeoutFor(probeEvent.signal);
        if (signalTimeout !== undefined) {
          // A retry or network signal wants a definite answer, even when its
          // own deadline lands after the foreground one.
          if (!isForegroundProbe(probeEvent.signal)) toleratesMiss = false;
          if (isLongResume(probeEvent.signal) && !longResume) {
            longResume = true;
            longResumeStartedAt = yield* Clock.monotonicTimeNanos;
          }
          yield* armSilentSocketCheck(probeEvent.signal);
          yield* armReplacement(probeEvent.signal);
          const signalDeadline =
            (yield* Clock.monotonicTimeNanos) + Duration.toNanosUnsafe(signalTimeout);
          if (signalDeadline < deadline) deadline = signalDeadline;
        }
      }
    }
  });

  // Advanced as a session goes live and kept across loop restarts, so no two sessions share one.
  let generation = 0;
  const runAttempt = Effect.fnUntraced(function* (
    attempt: number,
    nextGeneration: number,
    lastFailure: ConnectionAttemptError | null,
  ) {
    const pending = replacement;
    const seamless = replacementReady;
    if (pending !== undefined) {
      yield* Effect.addFinalizer(() => closeReplacement(pending));
      replacement = undefined;
      replacementReady = false;
    }
    // One that already failed decides nothing, so this attempt connects afresh.
    const pendingExit = pending?.pollUnsafe();
    const adopting = pendingExit !== undefined && Exit.isFailure(pendingExit) ? undefined : pending;
    if (!seamless) {
      yield* setLease(prepared, Option.none());
      if (adopting !== undefined) {
        yield* setState(connectingState(nextGeneration, attempt, lastFailure));
      }
    }
    const reachedSynchronizing =
      adopting !== undefined ? replacementReachedSynchronizing : yield* Ref.make(false);
    const establishment = yield* Effect.raceAllFirst([
      Effect.exit(
        adopting !== undefined
          ? Fiber.join(adopting)
          : establishConnection(attempt, nextGeneration, lastFailure, reachedSynchronizing),
      ).pipe(
        Effect.map((exit): EstablishmentEvent => ({
          _tag: "Completed",
          exit,
        })),
      ),
      waitForEstablishmentInterrupt.pipe(
        Effect.map((resetRetry): EstablishmentEvent => ({
          _tag: "Interrupted",
          resetRetry,
        })),
      ),
      // An attempt that reaches synchronizing gets the snapshot budget on top.
      Effect.sleep(establishmentTimeout).pipe(
        Effect.andThen(Ref.get(reachedSynchronizing)),
        Effect.flatMap((reached) => (reached ? Effect.sleep(synchronizationTimeout) : Effect.void)),
        Effect.as<EstablishmentEvent>({ _tag: "TimedOut" }),
      ),
    ]);

    if (establishment._tag === "Interrupted") {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: establishment.resetRetry,
      } satisfies AttemptOutcome;
    }
    if (establishment._tag === "TimedOut") {
      return {
        _tag: "Failure",
        established: false,
        stable: false,
        failure: new ConnectionTransientError({
          reason: "timeout",
          ...translatableDetail(
            msg`${{ host: target.label }} did not respond during connection setup.`,
          ),
        }),
      } satisfies AttemptOutcome;
    }
    if (Exit.isFailure(establishment.exit)) {
      yield* logUnexpectedFailure("attempt", establishment.exit.cause);
      return failureFromCause(target, establishment.exit.cause, false, false);
    }

    if (!(yield* Ref.get(desired))) {
      return {
        _tag: "Interrupted",
        established: false,
        stable: false,
        resetRetry: false,
      } satisfies AttemptOutcome;
    }

    const connectedLease: ConnectedLease = {
      prepared: establishment.exit.value.prepared,
      session: establishment.exit.value.session,
    };
    const connectedAt = yield* Clock.currentTimeMillis;
    generation = nextGeneration;
    yield* setLease(prepared, Option.some(connectedLease.prepared));
    yield* setLease(session, Option.some(connectedLease.session));
    yield* setLease(openingSession, Option.none());
    if (options?.followLabel !== undefined) {
      yield* followServerLabel(options.followLabel, connectedLease).pipe(Effect.forkScoped);
    }
    yield* setState({
      desired: true,
      phase: "connected",
      stage: null,
      attempt,
      generation: nextGeneration,
      lastFailure: null,
      retryAt: null,
    });

    const connectedExit = yield* Effect.raceFirst(
      connectedLease.session.closed,
      monitorConnectedLease(connectedLease),
    ).pipe(Effect.exit);
    const connectedForMs = (yield* Clock.currentTimeMillis) - connectedAt;
    const stable = connectedForMs >= BACKOFF_RESET_AFTER_MS;
    if (Exit.isSuccess(connectedExit)) {
      return {
        _tag: "Interrupted",
        established: true,
        stable,
        resetRetry: connectedExit.value,
      } satisfies AttemptOutcome;
    }
    yield* logUnexpectedFailure("attempt", connectedExit.cause);
    const outcome = failureFromCause(target, connectedExit.cause, true, stable);
    yield* Effect.void.pipe(
      Effect.withSpan("EnvironmentSupervisor.connectionLost", {
        root: true,
        attributes: {
          "environment.id": target.environmentId,
          "environment.label": target.label,
          "environment.target.kind": target._tag,
          "connection.connected_ms": connectedForMs,
          "connection.failure.reason": outcome.failure.reason,
          "connection.failure.detail": outcome.failure.detail,
        },
      }),
    );
    return outcome;
  }, Effect.ensuring(keepOrClearLease));

  const waitForRetrySignal = Effect.fnUntraced(function* (delayMs: number) {
    yield* dropReplacement;
    // oxlint-disable-next-line effecttsgo/race-first-with-sleep-to-timeout -- the sleep is the retry delay (false), not a timeout around the signal loop
    return yield* Effect.raceFirst(
      Effect.sleep(delayMs).pipe(Effect.as(false)),
      Effect.gen(function* () {
        for (;;) {
          const next = yield* Queue.take(signals);
          switch (next._tag) {
            case "Wakeup":
              return ConnectionWakeups.resetsRetryBackoff(next.reason);
            case "ConnectRequested":
            case "DisconnectRequested":
            case "RetryRequested":
            case "NetworkChanged":
              return false;
          }
        }
      }),
    );
  });

  const waitForSignal = dropReplacement.pipe(
    Effect.andThen(Queue.take(signals)),
    Effect.map(
      (next) => next._tag === "Wakeup" && ConnectionWakeups.resetsRetryBackoff(next.reason),
    ),
  );

  const run = Effect.fnUntraced(function* () {
    let failureCount = 0;
    let retryAfterWake = false;
    let latestFailure: ConnectionAttemptError | null = null;
    const resetRetryLadder = () => {
      failureCount = 0;
      retryAfterWake = false;
    };

    for (;;) {
      if (yield* Ref.getAndSet(resetRetryState, false)) {
        resetRetryLadder();
        latestFailure = null;
      }
      if (!(yield* Ref.get(desired))) {
        resetRetryLadder();
        latestFailure = null;
        yield* clearLease;
        yield* setState(availableState(generation));
        yield* waitForSignal;
        continue;
      }
      const attempt = failureCount + 1;
      const nextGeneration = generation + 1;
      wokeDuringSetup = false;
      const outcome: AttemptOutcome = yield* Effect.acquireUseRelease(
        Scope.make(),
        (scope) =>
          runAttempt(attempt, nextGeneration, latestFailure).pipe(
            Scope.provide(scope),
            Effect.catchCause((cause) =>
              logUnexpectedFailure("attempt", cause).pipe(
                Effect.as(failureFromCause(target, cause, generation === nextGeneration, false)),
              ),
            ),
          ),
        (scope, exit) => {
          const close = Scope.close(scope, exit).pipe(
            Effect.catchCause((cause) => logUnexpectedFailure("release", cause)),
          );
          // A dead socket takes a second to close, and its replacement need not wait for it.
          // Await on shutdown/interrupt so teardown never resolves with a socket still open.
          return replacement === undefined || Exit.isFailure(exit)
            ? close
            : close.pipe(Effect.forkDetach({ uninterruptible: true }), Effect.asVoid);
        },
      );
      const failedProbe = yield* Ref.getAndSet(probeUnanswered, false);
      if (outcome.established) {
        // A session came up, so no earlier failure describes the connection.
        // Losing a live session is not a failed connection either, for example
        // a socket the OS killed while the app was suspended: its replacement
        // reports no failure until it fails itself.
        latestFailure = null;
        if (outcome.stable) {
          resetRetryLadder();
        }
      }
      if (outcome._tag === "Interrupted") {
        if (outcome.resetRetry) {
          resetRetryLadder();
        }
        continue;
      }

      const error = outcome.failure;
      if (!outcome.established) {
        latestFailure = error;
      }
      if (error._tag === "ConnectionBlockedError") {
        yield* setState({
          desired: yield* Ref.get(desired),
          phase: "blocked",
          stage: null,
          attempt,
          generation,
          lastFailure: error,
          retryAt: null,
        });
        const applicationActivated = yield* waitForSignal;
        if (applicationActivated) {
          resetRetryLadder();
        }
        continue;
      }

      if (failedProbe) {
        resetRetryLadder();
        yield* setState(connectingState(generation, 1, latestFailure));
        continue;
      }

      // The first loss of a live session retries almost at once; the ladder
      // still counts it, so a host that keeps dropping sessions backs off.
      const firstLoss = outcome.established && failureCount === 0;
      failureCount += 1;
      // Use the first jittered delay once without resetting the ladder. Even a wake during
      // every failed attempt must leave a full backoff between accelerated retries.
      retryAfterWake =
        wokeDuringSetup &&
        !outcome.established &&
        !retryAfterWake &&
        failureCount > 1 &&
        error.httpStatus === undefined &&
        (error.reason === "network" || error.reason === "transport" || error.reason === "timeout");
      const delayMs = firstLoss
        ? Math.round(SESSION_LOSS_RETRY_DELAY_MS * (0.5 + (yield* Random.next) / 2))
        : retryDelayMs(retryAfterWake ? 0 : failureCount - 1, yield* Random.next);
      yield* setState({
        desired: yield* Ref.get(desired),
        phase: "backoff",
        stage: null,
        attempt,
        generation,
        lastFailure: latestFailure,
        retryAt: (yield* Clock.currentTimeMillis) + delayMs,
      });
      const applicationActivated = yield* waitForRetrySignal(delayMs);
      if (applicationActivated) {
        resetRetryLadder();
      }
    }
  });

  // Registered before the fibers below so closing the scope interrupts them first.
  // A loop still running when the queue shuts down would report that as a failure.
  yield* Effect.addFinalizer(() =>
    Queue.shutdown(signals).pipe(Effect.andThen(dropReplacement), Effect.andThen(clearLease)),
  );
  // A defect in a background listener would otherwise end it for good, silently.
  // Untraced: a span here would stay open for the supervisor's whole lifetime.
  const keepRunning = Effect.fnUntraced(
    function* (task: string, effect: Effect.Effect<void>, onRestart?: Effect.Effect<void>) {
      let current = effect;
      while (true) {
        const exit = yield* Effect.exit(current);
        if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
        yield* Effect.logError("Connection supervisor task failed; restarting it.").pipe(
          Effect.annotateLogs({
            "environment.id": target.environmentId,
            "environment.label": target.label,
            task,
            ...safeErrorLogAttributes(exit.cause.reasons.find(Cause.isDieReason)?.defect),
          }),
        );
        yield* Effect.sleep(RETRY_BASE_DELAY_MS);
        current = onRestart ? onRestart.pipe(Effect.andThen(effect)) : effect;
      }
    },
    (self) => Effect.forkScoped(self),
  );

  // Every server here runs on this computer, so the device reporting offline never
  // parks one. The report still probes the live session, like any other network change.
  const lastNetwork = yield* Ref.make(yield* connectivity.status);
  const applyNetwork = (network: NetworkStatus) =>
    Ref.getAndSet(lastNetwork, network).pipe(
      Effect.flatMap((previous) =>
        previous === network ? Effect.void : signal({ _tag: "NetworkChanged", network }),
      ),
    );
  // A restarted listener may have missed changes while it was down.
  yield* keepRunning(
    "network-listener",
    connectivity.changes.pipe(Stream.runForEach(applyNetwork)),
    connectivity.status.pipe(Effect.flatMap(applyNetwork)),
  );
  yield* keepRunning(
    "wakeup-listener",
    wakeups.changes.pipe(
      Stream.filter(ConnectionWakeups.reachesConnectionSupervisor),
      Stream.runForEach((reason) => signal({ _tag: "Wakeup", reason })),
    ),
  );
  // A restarted loop has forgotten its retry ladder, so it waits out the
  // ladder's ceiling unless a signal cuts the wait short.
  yield* run().pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        yield* logUnexpectedFailure("loop", cause);
        yield* setState(
          (yield* Ref.get(desired))
            ? {
                desired: true,
                phase: "backoff",
                stage: null,
                attempt: 1,
                generation,
                lastFailure: unexpectedFailure(target),
                retryAt: (yield* Clock.currentTimeMillis) + RETRY_MAX_DELAY_MS,
              }
            : availableState(generation),
        );
        yield* waitForRetrySignal(RETRY_MAX_DELAY_MS);
      }),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  const connect = Ref.set(desired, true).pipe(
    Effect.andThen(signal({ _tag: "ConnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.connect"),
  );

  const disconnect = Ref.set(desired, false).pipe(
    Effect.andThen(signal({ _tag: "DisconnectRequested" })),
    Effect.withSpan("EnvironmentSupervisor.disconnect"),
  );

  const retryNow = Ref.set(resetRetryState, true).pipe(
    Effect.andThen(signal({ _tag: "RetryRequested" })),
    Effect.withSpan("EnvironmentSupervisor.retryNow"),
  );

  return EnvironmentSupervisor.of({
    target,
    state,
    session,
    openingSession,
    prepared,
    connect,
    disconnect,
    retryNow,
  });
});
