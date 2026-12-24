import { expect } from "@effect/vitest";
import {
  type AuthEnvironmentScope,
  type AuthSessionState,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  type OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadBoundedSnapshot,
  type OrchestrationV2ThreadDetailSnapshot,
  type OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadTranscript,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { FetchHttpClient, type HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import {
  BearerConnectionTarget,
  type PreparedConnection,
  type PreparedHttpAuthorization,
} from "../../src/connection/model.ts";
import * as RpcHttp from "../../src/rpc/http.ts";
import { fetchEnvironmentBoundedThreadSnapshot } from "../../src/state/boundedThreadSnapshotHttp.ts";
import { resolveDeviceHubAccess } from "../../src/state/deviceHubAccess.ts";
import { v2Projection } from "../../src/state/orchestrationV2TestFixtures.ts";
import * as PullRequestDiffLoader from "../../src/state/pullRequestDiffHttp.ts";
import { fetchEnvironmentSessionState } from "../../src/state/session.ts";
import { fetchEnvironmentShellSnapshot } from "../../src/state/shellSnapshotHttp.ts";
import { fetchEnvironmentThreadHistoryPage } from "../../src/state/threadHistoryHttp.ts";
import * as ThreadSnapshotLoader from "../../src/state/threadSnapshotHttp.ts";
import { fetchEnvironmentThreadTranscript } from "../../src/state/threadTranscriptHttp.ts";
import type { FakeHostOptions } from "../FakeHost.ts";
import { Host, doStep, expectStep } from "./Actors.ts";
import { createStoryStore, type ClientStoryState, type HostRef, type StoryStep } from "./Runner.ts";

const encodeBoundedSnapshot = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2ThreadBoundedSnapshot),
);
const encodeThreadTranscript = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2ThreadTranscript),
);

const AUTH = {
  policy: "loopback-browser",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["bearer-access-token"],
  sessionCookieName: "t3_session",
} satisfies AuthSessionState["auth"];
const THREAD = {
  snapshotSequence: 2,
  projection: v2Projection,
} satisfies OrchestrationV2ThreadDetailSnapshot;
const TRANSCRIPT = {
  threadId: v2Projection.thread.id,
  title: v2Projection.thread.title,
  updatedAt: v2Projection.updatedAt,
  items: v2Projection.visibleTurnItems,
} satisfies OrchestrationV2ThreadTranscript;

const FIXTURES = {
  ORIGIN: "http://127.0.0.1:3773",
  DIFF_RESULT: { patch: "diff --git a/file.ts b/file.ts", truncated: false, nextCursor: null },
  SESSION: {
    authenticated: true,
    auth: AUTH,
    scopes: ["orchestration:read", "orchestration:operate"],
    sessionMethod: "bearer-access-token",
  } satisfies AuthSessionState,
  UNAUTHENTICATED_SESSION: { authenticated: false, auth: AUTH } satisfies AuthSessionState,
  SHELL: {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [],
    threads: [],
    archivedThreads: [],
  } satisfies OrchestrationV2ShellSnapshot,
  THREAD,
  BOUNDED_THREAD: {
    ...THREAD,
    historyCursor: "older-page",
    hasMoreHistory: true,
    latestLocalTurnOrdinal: 3,
  } satisfies OrchestrationV2ThreadBoundedSnapshot,
  THREAD_HISTORY: {
    snapshotSequence: 2,
    items: [],
    nextCursor: null,
    hasMoreHistory: false,
  } satisfies OrchestrationV2ThreadHistoryPage,
  MCP_THREAD_ID: ThreadId.make("mcp:3534bc83-1c17-4a1e-9118-601c2766d355"),
};

const DIFF = { projectId: ProjectId.make("project-1"), repository: "owner/repository", number: 42 };
const THREAD_ID = THREAD.projection.thread.id;
const BOUNDED_PATH = `/api/orchestration/threads/${THREAD_ID}/bounded`;
const HISTORY_PATH = `/api/orchestration/threads/${THREAD_ID}/history`;

type LoaderKind =
  | "pr-diff"
  | "session"
  | "shell"
  | "thread-transcript"
  | "bounded-thread"
  | "thread-history";
type CallKind = LoaderKind | "thread-snapshot" | "device-hub";
type LoaderInput = { readonly prepared: PreparedConnection };
type LoaderDef = {
  readonly method: string;
  readonly path: string;
  readonly expected: unknown;
  readonly wire?: unknown;
  readonly load: (
    input: LoaderInput,
    opts?: { readonly threadId?: ThreadId; readonly timeoutMs?: number },
  ) => Effect.Effect<
    unknown,
    | RpcHttp.RemoteEnvironmentRequestError
    | PullRequestDiffLoader.PullRequestDiffCredentialRejectedError,
    HttpClient.HttpClient
  >;
};

const LOADER_BY_KIND: Record<LoaderKind, LoaderDef> = {
  "pr-diff": {
    method: "POST",
    path: "/api/pull-requests/diff",
    expected: FIXTURES.DIFF_RESULT,
    load: (i) => PullRequestDiffLoader.fetchEnvironmentPullRequestDiff({ ...i, diff: DIFF }),
  },
  session: {
    method: "GET",
    path: "/api/auth/session",
    expected: FIXTURES.SESSION,
    load: (i, o) =>
      fetchEnvironmentSessionState({
        ...i,
        ...(o?.timeoutMs === undefined ? {} : { timeoutMs: o.timeoutMs }),
      }),
  },
  shell: {
    method: "GET",
    path: "/api/orchestration/shell",
    expected: FIXTURES.SHELL,
    load: fetchEnvironmentShellSnapshot,
  },
  "thread-transcript": {
    method: "GET",
    path: `/api/orchestration/threads/${TRANSCRIPT.threadId}/transcript`,
    expected: TRANSCRIPT,
    wire: encodeThreadTranscript(TRANSCRIPT),
    load: (i) => fetchEnvironmentThreadTranscript({ ...i, threadId: TRANSCRIPT.threadId }),
  },
  "bounded-thread": {
    method: "GET",
    path: BOUNDED_PATH,
    expected: FIXTURES.BOUNDED_THREAD,
    wire: encodeBoundedSnapshot(FIXTURES.BOUNDED_THREAD),
    load: (i, o) =>
      fetchEnvironmentBoundedThreadSnapshot({ ...i, threadId: o?.threadId ?? THREAD_ID }),
  },
  "thread-history": {
    method: "GET",
    path: HISTORY_PATH,
    expected: FIXTURES.THREAD_HISTORY,
    load: (i) =>
      fetchEnvironmentThreadHistoryPage({ ...i, threadId: THREAD_ID, cursor: "older-page" }),
  },
};

const ALL_LOADERS = Object.keys(LOADER_BY_KIND) as ReadonlyArray<LoaderKind>;

type EndpointResponseMode =
  | { readonly kind: "ok" }
  | { readonly kind: "reject"; readonly reason?: string }
  | { readonly kind: "scope-required"; readonly requiredScope: AuthEnvironmentScope }
  | { readonly kind: "hang-first-gate-second" }
  | { readonly kind: "gate-then-ok" }
  | { readonly kind: "status"; readonly status: number; readonly body: unknown };

type FetchOptions = {
  /** `null` sends the browser's cookies instead of a token. */
  readonly bearerToken?: string | null;
  readonly threadId?: ThreadId;
  readonly timeoutMs?: number;
};
type ObservedFetchCall = {
  readonly url: string;
  readonly credentials: RequestCredentials | undefined;
};
type CallStarts = {
  readonly hostReqStart: number;
  readonly fetchCalls: ReadonlyArray<ObservedFetchCall>;
};

const snapshotCall = (
  state: ClientStoryState,
  host: HostRef,
  matchPath: (pathname: string) => boolean,
  outcome: Exit.Exit<unknown, unknown>,
  starts: CallStarts,
) => {
  const allHostRequests = state.host(host).httpRequests.slice(starts.hostReqStart);
  return {
    outcome,
    requests: allHostRequests.filter((r) => matchPath(r.pathname)),
    fetchCalls: starts.fetchCalls,
  };
};

type RecordedCall = ReturnType<typeof snapshotCall>;
type PendingCall = CallStarts & {
  readonly host: HostRef;
  readonly matchPath: (pathname: string) => boolean;
  readonly fiber: Fiber.Fiber<Exit.Exit<unknown, unknown>>;
};

const httpAuthStore = createStoryStore(() => ({
  endpointGates: new Map<
    string,
    { readonly requests: Queue.Queue<number>; readonly gate: Deferred.Deferred<void> }
  >(),
  pendingCalls: new Map<string, PendingCall>(),
  lastCall: undefined as RecordedCall | undefined,
}));

type HttpAuthContext = ReturnType<typeof httpAuthStore.get>;
type StepFn<E = never> = (
  state: ClientStoryState,
  ctx: HttpAuthContext,
) => Effect.Effect<void, E, Scope.Scope> | void;

const step = <E = never>(label: string, fn: StepFn<E>): StoryStep =>
  doStep(label, (state) => fn(state, httpAuthStore.get(state)));
const check = <E = never>(label: string, fn: StepFn<E>): StoryStep =>
  expectStep(label, (state) => fn(state, httpAuthStore.get(state)));

const requireEntry = <K, V>(map: Map<K, V>, key: K, message: string): V => {
  const value = map.get(key);
  if (value === undefined) throw new Error(message);
  return value;
};
const requireLastCall = (ctx: HttpAuthContext): RecordedCall => {
  if (ctx.lastCall === undefined) throw new Error("HttpAuth: no HTTP auth call recorded yet");
  return ctx.lastCall;
};

const credentialRejectedResponse = (reason = "invalid_credential") =>
  Response.json(
    {
      _tag: "EnvironmentAuthInvalidError",
      code: "auth_invalid",
      reason,
      traceId: "trace-rejected",
    },
    { status: 401 },
  );

const preparedFor = (host: HostRef, bearerToken: string | null = "bearer-token") => {
  const target = new BearerConnectionTarget({
    environmentId: host.environmentId,
    label: "Ubuntu",
    connectionId: `local:${host.environmentId}`,
    httpBaseUrl: host.options.httpBaseUrl,
    wsBaseUrl: host.options.httpBaseUrl.replace(/^http/, "ws"),
  });
  const httpAuthorization: PreparedHttpAuthorization | null =
    bearerToken === null ? null : { _tag: "Bearer", token: bearerToken };
  return {
    environmentId: target.environmentId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: `${target.wsBaseUrl}/ws`,
    httpAuthorization,
    target,
  } satisfies PreparedConnection;
};

const makeObservedFetchLayer = (state: ClientStoryState) => {
  const fetchCalls: Array<ObservedFetchCall> = [];
  const observedFetch: typeof globalThis.fetch = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push({ url, credentials: init?.credentials });
    return state.fetchFn(input, init);
  };
  return {
    fetchCalls,
    httpLayer: Layer.merge(
      RpcHttp.layerRemoteHttpClient(observedFetch),
      Layer.succeed(FetchHttpClient.Fetch, observedFetch),
    ),
  };
};

const buildCallSpec = (
  state: ClientStoryState,
  host: HostRef,
  kind: CallKind,
  options: FetchOptions,
) => {
  const observed = makeObservedFetchLayer(state);
  const starts: CallStarts = {
    hostReqStart: state.host(host).httpRequests.length,
    fetchCalls: observed.fetchCalls,
  };
  const prepared = preparedFor(host, options.bearerToken);

  if (kind === "thread-snapshot") {
    const loader = Context.get(state.runtimeContext(), ThreadSnapshotLoader.ThreadSnapshotLoader);
    return {
      starts,
      matchPath: (p: string) => p === BOUNDED_PATH,
      effect: Effect.exit(loader.load(prepared, THREAD_ID)),
    };
  }
  if (kind === "device-hub") {
    return {
      starts,
      matchPath: (p: string) => p.startsWith("/api/auth/websocket-ticket"),
      effect: resolveDeviceHubAccess({ prepared, hubBasePath: "/api/preview-stream" }).pipe(
        Effect.provide(state.runtimeLayer()),
        Effect.exit,
      ),
    };
  }

  const loader = LOADER_BY_KIND[kind];
  const expectedPath =
    kind === "bounded-thread" && options.threadId !== undefined
      ? `/api/orchestration/threads/${encodeURIComponent(options.threadId)}/bounded`
      : loader.path;
  return {
    starts,
    matchPath: (p: string) => p === expectedPath,
    effect: loader
      .load(
        { prepared },
        {
          ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        },
      )
      .pipe(Effect.provide(observed.httpLayer), Effect.exit),
  };
};

type ExpectLastCallOptions = {
  readonly requestCount?: number;
  readonly urls?: ReadonlyArray<string>;
  readonly pathnameContains?: string;
  readonly authorizationHeader?: string | undefined;
  readonly fetchCredentials?: RequestCredentials | undefined;
  readonly abortedFlags?: ReadonlyArray<boolean>;
};

export const HttpAuth = {
  ...FIXTURES,
  ALL_LOADERS,

  host: (
    id: string,
    options: Omit<FakeHostOptions, "environmentId" | "label"> & { readonly label?: string },
  ): HostRef => Host.define(id, { label: options.label ?? "Ubuntu", ...options }),

  serveAllLoaders: (host: HostRef): StoryStep =>
    step(`host ${host.environmentId} serves all HTTP loaders`, (state) => {
      const fakeHost = state.host(host);
      for (const kind of ALL_LOADERS) {
        const loader = LOADER_BY_KIND[kind];
        const body = loader.wire ?? loader.expected;
        fakeHost.setHttpHandler(loader.path, () => Effect.succeed(Response.json(body)));
      }
      fakeHost.setHttpPatternHandler(
        "bounded-mcp",
        (pathname) => pathname.includes("/mcp%3A") && pathname.endsWith("/bounded"),
        () => Effect.succeed(Response.json(encodeBoundedSnapshot(FIXTURES.BOUNDED_THREAD))),
      );
    }),

  respond: (
    host: HostRef,
    target: LoaderKind | "media-ticket",
    mode: EndpointResponseMode | null,
  ): StoryStep =>
    step(`host ${host.environmentId} ${target} -> ${mode?.kind ?? "clear"}`, (state, ctx) =>
      Effect.gen(function* () {
        const fakeHost = state.host(host);
        const path =
          target === "media-ticket"
            ? "/api/auth/websocket-ticket/media"
            : LOADER_BY_KIND[target].path;
        const okResponse =
          target === "media-ticket"
            ? {}
            : (LOADER_BY_KIND[target].wire ?? LOADER_BY_KIND[target].expected);
        if (mode === null) {
          fakeHost.setHttpHandler(path, undefined);
          return;
        }
        if (mode.kind === "hang-first-gate-second" || mode.kind === "gate-then-ok") {
          const requests = yield* Queue.unbounded<number>();
          const gate = yield* Deferred.make<void>();
          ctx.endpointGates.set(`${host.environmentId}:${target}`, { requests, gate });
          let attempt = 0;
          fakeHost.setHttpHandler(path, () =>
            Effect.gen(function* () {
              const current = ++attempt;
              yield* Queue.offer(requests, current);
              if (mode.kind === "hang-first-gate-second" && current === 1) {
                return yield* Effect.never;
              }
              yield* Deferred.await(gate);
              return Response.json(okResponse);
            }),
          );
          return;
        }
        fakeHost.setHttpHandler(path, () =>
          Effect.sync(() => {
            switch (mode.kind) {
              case "ok":
                return Response.json(okResponse);
              case "reject":
                return credentialRejectedResponse(mode.reason);
              case "scope-required":
                return Response.json(
                  {
                    _tag: "EnvironmentScopeRequiredError",
                    code: "insufficient_scope",
                    requiredScope: mode.requiredScope,
                    traceId: "trace-scope",
                  },
                  { status: 403 },
                );
              case "status":
                return Response.json(mode.body, { status: mode.status });
            }
          }),
        );
      }),
    ),

  fetch: (host: HostRef, kind: CallKind, options: FetchOptions = {}): StoryStep =>
    step(`fetch ${kind} on ${host.environmentId}`, (state, ctx) =>
      Effect.gen(function* () {
        const spec = buildCallSpec(state, host, kind, options);
        ctx.lastCall = snapshotCall(state, host, spec.matchPath, yield* spec.effect, spec.starts);
      }),
    ),

  startFetch: (
    name: string,
    host: HostRef,
    kind: CallKind,
    options: FetchOptions = {},
  ): StoryStep =>
    step(`start ${kind} fetch '${name}'`, (state, ctx) =>
      Effect.gen(function* () {
        const spec = buildCallSpec(state, host, kind, options);
        const fiber = yield* Effect.forkScoped(spec.effect, { startImmediately: true });
        ctx.pendingCalls.set(name, { host, matchPath: spec.matchPath, fiber, ...spec.starts });
      }),
    ),

  awaitRequest: (
    host: HostRef,
    kind: LoaderKind,
    options?: {
      readonly racePending?: { readonly name: string; readonly expect: "sent" | "settled" };
    },
  ): StoryStep =>
    step(`await ${kind} request`, (_state, ctx) =>
      Effect.gen(function* () {
        const gate = requireEntry(ctx.endpointGates, `${host.environmentId}:${kind}`, "No gate");
        if (options?.racePending === undefined) {
          yield* Queue.take(gate.requests);
          return;
        }
        const pending = requireEntry(ctx.pendingCalls, options.racePending.name, "No pending call");
        const winner = yield* Effect.raceFirst(
          Queue.take(gate.requests).pipe(Effect.as("sent" as const)),
          Fiber.await(pending.fiber).pipe(Effect.as("settled" as const)),
        );
        expect(winner).toBe(options.racePending.expect);
      }),
    ),

  releaseGate: (host: HostRef, kind: LoaderKind): StoryStep =>
    step(`release ${kind} gate`, (_state, ctx) =>
      Deferred.succeed(
        requireEntry(ctx.endpointGates, `${host.environmentId}:${kind}`, "No gate").gate,
        undefined,
      ).pipe(Effect.asVoid),
    ),

  awaitPending: (name: string): StoryStep =>
    step(`await pending call '${name}'`, (state, ctx) =>
      Effect.gen(function* () {
        const pending = requireEntry(ctx.pendingCalls, name, `No pending call '${name}'`);
        ctx.pendingCalls.delete(name);
        ctx.lastCall = snapshotCall(
          state,
          pending.host,
          pending.matchPath,
          yield* Fiber.join(pending.fiber),
          pending,
        );
      }),
    ),

  expectLoaderAuthorized: (kind: LoaderKind): StoryStep =>
    check(`${kind} sent the backend's bearer token`, (_state, ctx) => {
      const call = requireLastCall(ctx);
      const loader = LOADER_BY_KIND[kind];
      expect(Exit.isSuccess(call.outcome)).toBe(true);
      if (Exit.isSuccess(call.outcome)) expect(call.outcome.value).toEqual(loader.expected);
      expect(call.requests).toHaveLength(1);
      const req = call.requests[0]!;
      const url = new URL(req.url);
      expect([url.pathname, req.method]).toEqual([loader.path, loader.method]);
      expect(req.headers.authorization).toBe("Bearer bearer-token");
      expect(call.fetchCalls[0]?.credentials).toBeUndefined();
      if (loader.path.startsWith("/api/orchestration/")) {
        expect(req.headers[ORCHESTRATION_PROTOCOL_HEADER.toLowerCase()]).toBe(
          ORCHESTRATION_PROTOCOL_VERSION_TEXT,
        );
      }
      if (kind === "thread-history") expect(url.searchParams.get("cursor")).toBe("older-page");
    }),

  expectSuccess: (expected: unknown, options?: { readonly match?: boolean }): StoryStep =>
    check("last HTTP auth call succeeded", (_state, ctx) => {
      const { outcome } = requireLastCall(ctx);
      if (!Exit.isSuccess(outcome)) {
        throw new Error(`Expected success, failed with: ${Cause.pretty(outcome.cause)}`);
      }
      if (options?.match === true) {
        expect(outcome.value).toMatchObject(expected as Record<string, unknown>);
      } else {
        expect(outcome.value).toEqual(expected);
      }
    }),

  expectFailure: (expected: Record<string, unknown>): StoryStep =>
    check("last HTTP auth call failed", (_state, ctx) => {
      const { outcome } = requireLastCall(ctx);
      if (!Exit.isFailure(outcome)) {
        throw new Error(`Expected failure, succeeded with: ${JSON.stringify(outcome.value)}`);
      }
      const error = Option.getOrThrowWith(
        Cause.findErrorOption(outcome.cause),
        () => new Error(`Expected typed failure, got: ${Cause.pretty(outcome.cause)}`),
      );
      expect(error).toMatchObject(expected);
    }),

  expectLastCall: (options: ExpectLastCallOptions): StoryStep =>
    check("last HTTP auth call transport assertions", (_state, ctx) => {
      const { requests, fetchCalls } = requireLastCall(ctx);
      if (options.requestCount !== undefined) expect(requests).toHaveLength(options.requestCount);
      if (options.urls !== undefined) expect(requests.map((r) => r.url)).toEqual(options.urls);
      if (options.pathnameContains !== undefined) {
        expect(new URL(requests[0]!.url).pathname).toContain(options.pathnameContains);
      }
      if (Object.hasOwn(options, "authorizationHeader")) {
        expect(requests[0]!.headers.authorization).toBe(options.authorizationHeader);
      }
      if (Object.hasOwn(options, "fetchCredentials")) {
        expect(fetchCalls[0]!.credentials).toBe(options.fetchCredentials);
      }
      if (options.abortedFlags !== undefined) {
        expect(requests.map((r) => r.aborted)).toEqual(options.abortedFlags);
      }
    }),
};
