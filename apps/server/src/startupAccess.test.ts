import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/http";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import { resolveBaseDir } from "./os-jank.ts";
import * as Sqlite from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettings from "./serverSettings.ts";
import { headlessServeOutput, resolveLocalOrigin } from "./startupAccess.ts";

it("names the bound loopback address instead of localhost", () => {
  expect(resolveLocalOrigin(undefined, 3773)).toBe("http://127.0.0.1:3773");
  expect(resolveLocalOrigin("0.0.0.0", 3773)).toBe("http://127.0.0.1:3773");
  expect(resolveLocalOrigin("[::]", 3773)).toBe("http://[::1]:3773");
  expect(resolveLocalOrigin("192.168.1.42", 3773)).toBe("http://192.168.1.42:3773");
});

describe("headlessServeOutput", () => {
  const layerHttpServer = Layer.succeed(
    HttpServer.HttpServer,
    HttpServer.make({
      address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
      serve: () => Effect.void,
    }),
  );

  const layerHeadlessServe = (options?: {
    readonly configOverrides?: Partial<ServerConfig.ServerConfig["Service"]>;
    readonly onCredentialIssued?: (credential: string) => void;
  }) => {
    const layerConfig = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.map(ServerConfig.ServerConfig, (config) => ({
        ...config,
        ...options?.configOverrides,
      })),
    ).pipe(
      Layer.provide(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-startup-access-test-",
        }).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    const layerAuth = Layer.effect(
      EnvironmentAuth.EnvironmentAuth,
      Effect.map(EnvironmentAuth.EnvironmentAuth, (real) =>
        EnvironmentAuth.EnvironmentAuth.of({
          ...real,
          issueStartupPairingCredential: () =>
            real.issueStartupPairingCredential().pipe(
              Effect.tap((issued) =>
                Effect.sync(() => {
                  options?.onCredentialIssued?.(issued.credential);
                }),
              ),
            ),
        }),
      ),
    ).pipe(
      Layer.provide(EnvironmentAuth.layer),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(Sqlite.layerMemory),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ServerEnvironment.layerIdentity),
      Layer.provideMerge(layerConfig),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return Layer.mergeAll(layerAuth, layerHttpServer, NodeServices.layer);
  };

  const expectIssuedCredentialInOutput = (
    text: string,
    expectedOrigin: string,
    issuedCredentials: ReadonlyArray<string>,
  ) => {
    expect(issuedCredentials).toHaveLength(1);
    const credential = issuedCredentials[0]!;
    const pairingUrlMatch = /one-time link in a browser on this machine: (\S+)$/m.exec(text);
    expect(pairingUrlMatch?.[1]).toBeDefined();
    const pairingUrl = new URL(pairingUrlMatch![1]!);
    expect(pairingUrl.origin).toBe(expectedOrigin);
    expect(pairingUrl.pathname).toBe("/pair");
    expect(new URLSearchParams(pairingUrl.hash.slice(1)).get("token")).toBe(credential);
  };

  const output = (
    serviceManaged: boolean,
    configOverrides: Partial<ServerConfig.ServerConfig["Service"]> = {},
  ) => {
    const issuedCredentials: Array<string> = [];
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const text = yield* headlessServeOutput({ serviceManaged });
      const issued = (yield* auth.listPairingLinks({ excludeSubjects: [] })).length;
      return { text, issued, issuedCredentials };
    }).pipe(
      Effect.provide(
        layerHeadlessServe({
          configOverrides,
          onCredentialIssued: (credential) => void issuedCredentials.push(credential),
        }),
      ),
    );
  };

  it.effect("prints pairing details for a server run in a terminal", () =>
    Effect.gen(function* () {
      const { text, issued, issuedCredentials } = yield* output(false);
      expect(issued).toBe(1);
      expectIssuedCredentialInOutput(text, "http://127.0.0.1:3773", issuedCredentials);
    }),
  );

  it.effect("prints the address and the pair command for the background service", () =>
    Effect.gen(function* () {
      const { text, issued, issuedCredentials } = yield* output(true, {
        baseDir: yield* resolveBaseDir(undefined),
      });
      expect(issued).toBe(0);
      expect(issuedCredentials).toEqual([]);
      expect(text).not.toContain("oken");
      expect(text).toBe(
        [
          "T3 Code server is ready.",
          "Address: http://127.0.0.1:3773",
          "Run `t3 pair` on this machine to get a link that opens it.",
          "",
        ].join("\n"),
      );
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.provideService(HostProcess.HomeDirectory, "/home/tester"),
    ),
  );

  it.effect("names the service's T3 home in the pair command when it is not the default", () =>
    Effect.gen(function* () {
      const { text } = yield* output(true, { baseDir: "/srv/t3 home" });
      expect(text).toContain("Run `t3 pair --base-dir '/srv/t3 home'` on this machine");
    }).pipe(Effect.provideService(HostProcess.HomeDirectory, "/home/tester")),
  );
});
