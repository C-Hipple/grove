import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import { describe, it } from "@effect/vitest";

import * as Story from "../testkit/story/Story.ts";

const { Connection } = Story;

const PRIMARY_URL = "http://127.0.0.1:3773";
const WSL_URL = "http://127.0.0.1:3774";

describe("Spec: Connection Lifecycle, Wakeups, and Registry", () => {
  it.effect("connects local servers while the computer is offline and turns one off", () => {
    const primary = Story.Host.define("env-primary", {
      label: "Local Mac",
      httpBaseUrl: PRIMARY_URL,
    });
    const wsl = Story.Host.define("env-wsl", { label: "Ubuntu", httpBaseUrl: WSL_URL });

    return Story.make({
      name: "offline-startup-and-disconnect-priority",
      initialNetworkStatus: "offline",
      hosts: [primary, wsl],
    })(
      Story.Client.setPlatformPrimary(primary),
      Story.Client.registerBearer(wsl),
      Story.Client.awaitConnected(primary, { minGeneration: 1 }),
      Story.Client.awaitConnected(wsl, { minGeneration: 1 }),

      // Explicit disconnect beats concurrent wakeups and closes the socket.
      Story.Network.wakeup("application-active"),
      Story.Network.wakeup("network-changed"),
      Story.Client.setEnabled(wsl, false),
      Story.Client.awaitPhase(wsl, "available"),
      Connection.expectEntry(wsl, { enabled: false }),
      Connection.expectTransport(wsl, { allSocketsClosed: true }),
      Story.Client.expectConnected(primary),
    );
  });

  it.effect("presents an involuntary close as reconnecting and keeps the cached config", () => {
    const wsl = Story.Host.define("env-involuntary-close", {
      label: "Ubuntu",
      httpBaseUrl: WSL_URL,
    });

    return Story.make({ name: "involuntary-close", hosts: [wsl] })(
      Story.Client.registerBearer(wsl),
      Story.Client.awaitConnected(wsl, { minGeneration: 1 }),

      Connection.seedServerConfigCache(wsl),
      Connection.setEndpoint(wsl, { socketOpenDelay: "50 millis" }),
      Story.Host.dropSockets(wsl, { code: 1012 }),
      Story.Client.awaitPhase(wsl, "backoff"),
      Connection.expectState(wsl, {
        phase: "backoff",
        presented: { phase: "reconnecting" },
      }),
      Story.Network.wakeup("application-active"),
      Story.Client.awaitPhase(wsl, "connecting"),
      Connection.expectState(wsl, {
        phase: "connecting",
        presented: { phase: ["connecting", "reconnecting"], error: null, traceId: null },
      }),
      Connection.setEndpoint(wsl, { socketOpenDelay: null }),
      Story.advance("1 second"),
      Story.Client.awaitConnected(wsl, { minGeneration: 2 }),
      Connection.expectStorage(wsl, { hasServerConfigCache: true }),
    );
  });

  it.effect("stays idle while the server refuses the session, then recovers on retry", () => {
    const wsl = Story.Host.define("env-refused", { label: "Ubuntu", httpBaseUrl: WSL_URL });

    return Story.make({ name: "refused-session-and-recovery", hosts: [wsl] })(
      Connection.setTicketFault(wsl, {
        status: 401,
        credentialFailureReason: "session_revoked",
        traceId: "trace-revoked-1",
      }),
      Story.Client.registerBearer(wsl),
      Story.Client.awaitPhase(wsl, "blocked"),
      Connection.expectState(wsl, {
        failure: {
          tag: "ConnectionBlockedError",
          reason: "authentication",
          failureCause: "session_revoked",
          traceId: "trace-revoked-1",
        },
      }),
      Story.advance("1 hour"),
      Connection.expectTransport(wsl, { socketCount: 0 }),

      // A failed handshake with a valid session stays transient in backoff.
      Connection.setTicketFault(wsl, null),
      Connection.setEndpoint(wsl, { failSocketOpen: true }),
      Story.Client.retryNow(wsl),
      Story.Client.awaitPhase(wsl, "backoff"),
      Connection.expectState(wsl, { failure: { tag: "ConnectionTransientError" } }),

      Connection.setEndpoint(wsl, { failSocketOpen: false }),
      Story.Network.wakeup("network-changed"),
      Story.advance("2 seconds"),
      Story.Client.awaitConnected(wsl, { minGeneration: 1 }),
    );
  });

  it.effect("refuses a different install that now answers on the backend's address", () => {
    const wsl = Story.Host.define("env-expected", { label: "Ubuntu", httpBaseUrl: WSL_URL });
    const other = Story.Host.define("env-other", {
      label: "Other install",
      httpBaseUrl: PRIMARY_URL,
    });

    return Story.make({ name: "identity-mismatch", hosts: [wsl, other] })(
      Story.Client.registerBearer(wsl, { httpBaseUrl: PRIMARY_URL }),
      Story.Client.awaitPhase(wsl, "blocked"),
      Connection.expectState(wsl, {
        failure: { tag: "ConnectionBlockedError", reason: "configuration" },
      }),
      Connection.expectTransport(other, {
        socketCount: 0,
        httpRequests: { pathname: "/api/auth/websocket-ticket/rpc", count: 0 },
      }),
    );
  });

  it.effect("probes on foreground wakeups and reconnects when the probe fails", () => {
    const box = Story.Host.define("env-wakeups", { label: "Ubuntu", httpBaseUrl: WSL_URL });

    return Story.make({ name: "foreground-wakeups", hosts: [box] })(
      Story.Client.registerBearer(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),

      // Foregrounding probes the live session; a long wake also counts a confirmed resume.
      Story.Network.wakeup("application-active"),
      Story.settle(),
      Story.Client.expectConnected(box, { generation: 1 }),
      Story.Network.wakeup("application-active-long"),
      Story.settle(),
      Connection.expectState(box, { phase: "connected", generation: 1, minConfirmedResumes: 1 }),

      Story.Host.setProbeBehavior(box, { mode: "fail", message: "probe died" }),
      Story.Network.wakeup("application-active"),
      Story.settle(),
      Story.Host.setProbeBehavior(box, { mode: "ok" }),
      Story.advance("1 second"),
      Story.Client.awaitConnected(box, { minGeneration: 2 }),
    );
  });

  it.effect("rescues a timed-out probe and replaces a socket that stops answering", () => {
    const box = Story.Host.define("env-liveness", { label: "Ubuntu", httpBaseUrl: WSL_URL });

    return Story.make({ name: "supervisor-liveness-probe-and-stall", hosts: [box] })(
      Story.Client.registerBearer(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),

      Story.Host.setProbeBehavior(box, { mode: "silent" }),
      Story.Network.wakeup("application-active"),
      Story.settle(1),
      Story.advance("14 seconds"),
      Story.Host.setProbeBehavior(box, { mode: "ok" }),
      Story.advance("2 seconds"),
      Story.Client.expectConnected(box, { generation: 1 }),

      // An unanswered RPC on a silent socket replaces it well before the 15s probe limit.
      Connection.setEndpoint(box, { suppressPong: true }),
      Story.Host.setProbeBehavior(box, { mode: "silent" }),
      Connection.sendPendingRpc(box),
      Story.advance("4 seconds"),
      Story.Client.awaitConnected(box, { minGeneration: 2 }),
      Story.Client.expectConnected(box, { generation: 2 }),
    );
  });

  it.effect("times out a hung setup at 15s and ignores wakeups while it runs", () => {
    const box = Story.Host.define("env-setup-timeout", { label: "Ubuntu", httpBaseUrl: WSL_URL });
    const ticketPath = "/api/auth/websocket-ticket/rpc";

    return Story.make({ name: "hung-setup-timeout", hosts: [box] })(
      Connection.setTicketFault(box, "hang"),
      Story.Client.registerBearer(box),
      Story.Client.awaitPhase(box, "connecting"),
      // A slow ticket request is sent a second time after 2 seconds.
      Story.advance("3 seconds"),
      Connection.expectTransport(box, { httpRequests: { pathname: ticketPath, count: 2 } }),
      Connection.remember(box),

      Story.Network.wakeup("application-active"),
      Story.advance("2 seconds"),
      Connection.expectTransport(box, { httpRequests: { pathname: ticketPath, count: 2 } }),
      Connection.expectState(box, { phase: "connecting", failure: null }),

      Story.advance("10 seconds"),
      Connection.expectState(box, { failure: { tag: "ConnectionTransientError" } }),
      Story.advance("2 seconds"),
      Connection.expectTransport(box, { httpRequests: { pathname: ticketPath, increased: true } }),
    );
  });

  it.effect("recovers an outdated server and pins or renames without reconnecting", () => {
    const box = Story.Host.define("env-reg-1", { label: "Alpha", httpBaseUrl: WSL_URL });
    const outdated = Story.Host.define("env-reg-2", {
      label: "Outdated",
      httpBaseUrl: PRIMARY_URL,
      orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1,
    });

    return Story.make({
      name: "registry-compatibility-and-pinning",
      hosts: [box, outdated],
      seedStorage: (storage) => {
        storage.pinnedEnvs.add(box.environmentId);
      },
    })(
      Story.Client.registerBearer(outdated),
      Story.Client.registerBearer(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Story.Client.awaitPhase(outdated, "available"),
      Connection.expectEntry(outdated, { unsupported: true, enabled: true }),
      Connection.expectEntry(box, { pinned: true }),

      Connection.upgradeProtocol(outdated),
      Connection.setCompatibility(outdated, null),
      Story.Client.awaitConnected(outdated, { minGeneration: 1 }),

      // Turned off while unsupported, it stays off once it is supported again.
      Story.Client.setEnabled(outdated, false),
      Connection.setCompatibility(outdated, {
        reason: "unsupported",
        detail: "Update server",
        serverUpdateRequired: true,
      }),
      Connection.setCompatibility(outdated, null),
      Connection.expectEntry(outdated, { enabled: false }),

      Connection.setPinned(box, false),
      Connection.setPinned(box, true),
      Story.Host.configure(box, 'rename host to "Alpha Renamed"', (host) => {
        const renamed = {
          ...host.serverConfig,
          environment: { ...host.descriptor, label: "Alpha Renamed" },
        };
        host.serverConfig = renamed;
        host.pushServerConfig({ version: 1, type: "snapshot", config: renamed });
      }),
      Story.settle(2),
      Story.Client.expectConnected(box, { generation: 1 }),
      Connection.expectEntry(box, { label: "Alpha Renamed" }),

      // The pin outlives a restart.
      Story.Client.restart(),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Connection.expectEntry(box, { pinned: true }),
    );
  });

  it.effect("forgets a backend the platform withdraws, keeping its pin", () => {
    const box = Story.Host.define("env-withdrawn", { label: "Ubuntu", httpBaseUrl: WSL_URL });

    return Story.make({ name: "withdrawn-backend", hosts: [box] })(
      Story.Client.registerBearer(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Connection.setPinned(box, true),
      Connection.seedServerConfigCache(box),
      Story.Client.remove(box),
      Story.settle(),
      Connection.expectEntry(box, { present: false }),
      Connection.expectStorage(box, { hasServerConfigCache: false, ownedDataCleared: true }),
      Connection.expectTransport(box, { allSocketsClosed: true }),

      Story.Client.registerBearer(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Connection.expectEntry(box, { pinned: true }),
    );
  });

  it.effect("keeps followStream alive when the backend comes back on another port", () => {
    const nextUrl = "http://127.0.0.1:3999";
    const box = Story.Host.define("env-follow", {
      label: "Ubuntu",
      httpBaseUrl: WSL_URL,
      aliasOrigins: [nextUrl],
    });

    return Story.make({ name: "followstream-across-port-change", hosts: [box] })(
      Story.Client.registerBearer(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Connection.startFollowStream(box, { expectInitialUrl: WSL_URL }),
      Connection.setPinned(box, true),
      Story.Client.expectConnected(box, { generation: 1 }),

      Story.Client.registerBearer(box, { httpBaseUrl: nextUrl }),
      Story.Client.awaitConnected(box),
      Connection.expectFollowStreamObserved(box, nextUrl),
    );
  });

  it.effect("rotates a backend's bearer token without dropping its socket", () => {
    const box = Story.Host.define("env-rotation", {
      label: "Ubuntu",
      httpBaseUrl: WSL_URL,
      acceptedBearerTokens: ["token-1"],
    });

    return Story.make({ name: "bearer-live-rotation", hosts: [box] })(
      Story.Client.registerBearer(box, { bearerToken: "wrong-token" }),
      Story.Client.awaitPhase(box, "blocked"),
      Story.Client.registerBearer(box, { bearerToken: "token-1" }),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),

      Connection.remember(box),
      Story.Host.configure(box, "accept the rotated token", (h) =>
        h.setAcceptedBearerTokens(["token-1", "token-2"]),
      ),
      Story.Client.registerBearer(box, { bearerToken: "token-2" }),
      Connection.expectState(box, {
        phase: "connected",
        generation: 1,
        prepared: { bearerToken: "token-2" },
      }),
      Connection.expectTransport(box, { socketCountUnchanged: true }),
    );
  });
});
