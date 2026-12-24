import { describe, it } from "@effect/vitest";

import * as Story from "../testkit/story/Story.ts";

const { HttpAuth } = Story;

const {
  ALL_LOADERS,
  BOUNDED_THREAD,
  MCP_THREAD_ID,
  ORIGIN,
  SESSION,
  THREAD,
  THREAD_HISTORY,
  UNAUTHENTICATED_SESSION,
} = HttpAuth;

describe("Spec: Authenticated Environment HTTP Requests", () => {
  it.effect("authorizes every HTTP loader and percent-encodes MCP thread IDs", () => {
    const host = HttpAuth.host("env-http-loaders", { httpBaseUrl: ORIGIN });

    return Story.make({ name: "http-loaders-and-mcp-encoding", hosts: [host] })(
      HttpAuth.serveAllLoaders(host),
      ...ALL_LOADERS.flatMap((loader) => [
        HttpAuth.fetch(host, loader),
        HttpAuth.expectLoaderAuthorized(loader),
      ]),

      HttpAuth.fetch(host, "bounded-thread", { threadId: MCP_THREAD_ID }),
      HttpAuth.expectSuccess(BOUNDED_THREAD),
      HttpAuth.expectLastCall({ requestCount: 1, pathnameContains: "/mcp%3A3534bc83-" }),

      HttpAuth.fetch(host, "thread-snapshot"),
      HttpAuth.expectSuccess({
        _tag: "present",
        snapshot: { ...THREAD, latestLocalTurnOrdinal: BOUNDED_THREAD.latestLocalTurnOrdinal },
        history: {
          historyCursor: BOUNDED_THREAD.historyCursor,
          hasMoreHistory: true,
          latestLocalTurnOrdinal: BOUNDED_THREAD.latestLocalTurnOrdinal,
        },
      }),
    );
  });

  it.effect("surfaces a refusal's own error after a single request", () => {
    const host = HttpAuth.host("env-http-refused", { httpBaseUrl: ORIGIN });

    return Story.make({ name: "http-refusals", hosts: [host] })(
      HttpAuth.respond(host, "pr-diff", { kind: "reject" }),
      HttpAuth.fetch(host, "pr-diff"),
      HttpAuth.expectFailure({
        _tag: "PullRequestDiffCredentialRejectedError",
        repository: "owner/repository",
        traceId: "trace-rejected",
      }),
      HttpAuth.expectLastCall({ requestCount: 1 }),

      HttpAuth.respond(host, "pr-diff", {
        kind: "scope-required",
        requiredScope: "orchestration:read",
      }),
      HttpAuth.fetch(host, "pr-diff"),
      HttpAuth.expectFailure({ _tag: "EnvironmentScopeRequiredError" }),
      HttpAuth.expectLastCall({ requestCount: 1 }),
    );
  });

  it.effect("sends cookies only when the environment has no token", () => {
    const host = HttpAuth.host("env-http-cookie-bearer", { httpBaseUrl: ORIGIN });

    return Story.make({ name: "cookie-and-bearer-requests", hosts: [host] })(
      HttpAuth.respond(host, "session", {
        kind: "status",
        status: 200,
        body: UNAUTHENTICATED_SESSION,
      }),

      HttpAuth.fetch(host, "session", { bearerToken: null }),
      HttpAuth.expectSuccess(UNAUTHENTICATED_SESSION),
      HttpAuth.expectLastCall({
        requestCount: 1,
        authorizationHeader: undefined,
        fetchCredentials: "include",
      }),

      HttpAuth.fetch(host, "session"),
      HttpAuth.expectSuccess(UNAUTHENTICATED_SESSION),
      HttpAuth.expectLastCall({
        requestCount: 1,
        authorizationHeader: "Bearer bearer-token",
        fetchCredentials: undefined,
      }),
    );
  });

  it.effect("falls back from a 404 media WebSocket ticket to the unbound ticket", () => {
    const host = HttpAuth.host("env-http-media-ticket", { httpBaseUrl: ORIGIN });

    return Story.make({ name: "media-ws-ticket-404-fallback", hosts: [host] })(
      HttpAuth.respond(host, "media-ticket", {
        kind: "status",
        status: 404,
        body: { message: "Not Found" },
      }),
      HttpAuth.fetch(host, "device-hub"),
      HttpAuth.expectSuccess({ query: { wsTicket: "ws-ticket-1" } }, { match: true }),
      HttpAuth.expectLastCall({
        urls: [`${ORIGIN}/api/auth/websocket-ticket/media`, `${ORIGIN}/api/auth/websocket-ticket`],
      }),
    );
  });

  it.effect(
    "aborts hung session requests at 1s timeout while allowing 20s stalls on thread history pages",
    () => {
      const host = HttpAuth.host("env-http-timeouts", { httpBaseUrl: ORIGIN });

      return Story.make({ name: "session-timeout-and-history-stall", hosts: [host] })(
        // Hung session request aborts on 1s timeout, retries once, and succeeds after 1.5s.
        HttpAuth.respond(host, "session", { kind: "hang-first-gate-second" }),
        HttpAuth.startFetch("slow-session", host, "session", { timeoutMs: 1_000 }),
        HttpAuth.awaitRequest(host, "session"),
        Story.advance("1 second"),
        HttpAuth.awaitRequest(host, "session", {
          racePending: { name: "slow-session", expect: "sent" },
        }),
        Story.advance("1500 millis"),
        HttpAuth.releaseGate(host, "session"),
        HttpAuth.awaitPending("slow-session"),
        HttpAuth.expectSuccess(SESSION),
        HttpAuth.expectLastCall({ abortedFlags: [true, false] }),

        // Older thread history page has no premature timeout across a 20s stall.
        HttpAuth.respond(host, "thread-history", { kind: "gate-then-ok" }),
        HttpAuth.startFetch("slow-history", host, "thread-history"),
        HttpAuth.awaitRequest(host, "thread-history"),
        Story.advance("20 seconds"),
        HttpAuth.releaseGate(host, "thread-history"),
        HttpAuth.awaitPending("slow-history"),
        HttpAuth.expectSuccess(THREAD_HISTORY),
        HttpAuth.expectLastCall({ requestCount: 1, abortedFlags: [false] }),
        Story.settle(10),
      );
    },
  );
});
