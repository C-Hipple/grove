import { formatHostForUrl, isWildcardHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/http";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerConfig from "./config.ts";

const normalizeHost = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

// A startup URL names the address the server bound; `localhost` can resolve to the other
// address family, where this server is not listening.
const loopbackAddressFor = (host: string | undefined): string =>
  host !== undefined && normalizeHost(host) === "::" ? "::1" : "127.0.0.1";

/** The origin a browser on this machine uses to reach a server bound to `host`. */
export const resolveLocalOrigin = (host: string | undefined, port: number): string =>
  `http://${formatHostForUrl(host && !isWildcardHost(host) ? normalizeHost(host) : loopbackAddressFor(host))}:${port}`;

const resolveListeningPort = (address: unknown, fallbackPort: number): number => {
  if (
    typeof address === "object" &&
    address !== null &&
    "port" in address &&
    typeof address.port === "number"
  ) {
    return address.port;
  }
  return fallbackPort;
};

export const buildPairingUrl = (origin: string, token: string): string => {
  const url = new URL(origin);
  url.pathname = "/pair";
  url.searchParams.delete("token");
  url.hash = new URLSearchParams([["token", token]]).toString();
  return url.toString();
};

const resolveServeOrigin = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const httpServer = yield* HttpServer.HttpServer;
  return resolveLocalOrigin(
    serverConfig.host,
    resolveListeningPort(httpServer.address, serverConfig.port),
  );
});

/** What `t3 serve` prints once it is ready. */
export const headlessServeOutput = Effect.fn("headlessServeOutput")(function* () {
  const origin = yield* resolveServeOrigin;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const issued = yield* serverAuth.issueStartupPairingCredential();
  return [
    "T3 Code server is ready.",
    `Address: ${origin}`,
    `Open this one-time link in a browser on this machine: ${buildPairingUrl(origin, issued.credential)}`,
    "",
  ].join("\n");
});
