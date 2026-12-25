import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { ManagedPolicyDocument } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSelfUpdate from "./selfUpdate.ts";

const makeSelfUpdate = Effect.fn("test.make_self_update")(function* (options: {
  readonly mode: "web" | "desktop";
  readonly run?: DesktopAppUpdate.DesktopAppUpdate["Service"]["run"];
  readonly policy?: ManagedPolicyDocument;
}) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-self-update-test-" });
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
  );
  return yield* ServerSelfUpdate.make().pipe(
    Effect.provideService(DesktopAppUpdate.DesktopAppUpdate, {
      available: true,
      run: options.run ?? (() => Effect.die("unexpected desktop app update run")),
      commit: () => Effect.never,
    }),
    Effect.provide(
      Layer.merge(
        ServerConfig.layer({ ...config, mode: options.mode }),
        ManagedPolicy.layerTest(options.policy),
      ),
    ),
  );
});

it.layer(NodeServices.layer)("server self update", (it) => {
  it.effect("refuses to update a server the desktop app does not run", () =>
    Effect.gen(function* () {
      const selfUpdate = yield* makeSelfUpdate({ mode: "web" });
      expect((yield* selfUpdate.update({ targetVersion: "1.1.0" }).pipe(Effect.flip)).reason).toBe(
        "This server cannot update itself. Update Grove on the machine it runs on, then restart it.",
      );
    }),
  );

  it.effect("refuses every update when the managed policy turns updates off", () =>
    Effect.gen(function* () {
      const selfUpdate = yield* makeSelfUpdate({
        mode: "desktop",
        policy: {
          schemaVersion: 1,
          organization: "Example Corp",
          limits: { updates: { mode: "off" } },
        },
      });
      expect((yield* selfUpdate.update({ targetVersion: "1.1.0" }).pipe(Effect.flip)).reason).toBe(
        "Example Corp manages T3 Code updates.",
      );
    }),
  );

  it.effect("delegates desktop-managed updates to the desktop app when available", () =>
    Effect.gen(function* () {
      const stages: string[] = [];
      const selfUpdate = yield* makeSelfUpdate({
        mode: "desktop",
        run: (reportProgress, target) => {
          expect(target).toEqual({ targetVersion: "1.1.0" });
          return reportProgress("downloading").pipe(
            Effect.andThen(reportProgress("installing")),
            Effect.as({ targetVersion: "1.2.0", method: "desktop-app" as const }),
          );
        },
      });
      const result = yield* selfUpdate.update({ targetVersion: "1.1.0" }, (stage) =>
        Effect.sync(() => void stages.push(stage)),
      );
      expect(result).toEqual({ targetVersion: "1.2.0", method: "desktop-app" });
      expect(stages).toEqual(["downloading", "installing"]);
    }),
  );
});

it("a host crosses tracks only to a release that knows its whole database", () => {
  const cross = (
    serverVersion: string,
    targetVersion: string,
    targetDatabaseMigration: number | undefined,
    databaseMigration = 72,
  ) =>
    ServerSelfUpdate.trackSwitchBlockReason({
      serverVersion,
      targetVersion,
      targetDatabaseMigration,
      databaseMigration: () => databaseMigration,
    });
  const nightly = "0.1.4-nightly.20261027.3796";

  expect(cross(nightly, "0.1.4", 72)).toBeNull();
  // Another client moved this host to a newer Nightly after the switch was planned.
  expect(cross(nightly, "0.1.4", 72, 73)).toContain("does not support yet");
  expect(cross(nightly, "0.1.4", undefined)).toContain("Cannot confirm");
  // A Stable tag can carry a migration the latest Nightly lacks.
  expect(cross("0.1.4", nightly, 72, 73)).toContain("does not support yet");
  expect(cross("0.1.3", "0.1.4", undefined)).toBeNull();
  // A database that exists but cannot be read proves nothing.
  expect(
    ServerSelfUpdate.trackSwitchBlockReason({
      serverVersion: nightly,
      targetVersion: "0.1.4",
      targetDatabaseMigration: 72,
      databaseMigration: () => undefined,
    }),
  ).toContain("Cannot confirm");
});
