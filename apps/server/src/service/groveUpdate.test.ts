import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { cliArchiveFileName } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as GroveUpdate from "./groveUpdate.ts";

it("accepts only exact versions, which become folder names", () => {
  assert.equal(GroveUpdate.parseGroveVersion("v1.2.3-beta.1"), "1.2.3-beta.1");
  for (const value of ["", "latest", "1.2", "../1.2.3", "1.2.3/..", "1.2.3-..", "1.2.3-a/b"]) {
    assert.isUndefined(GroveUpdate.parseGroveVersion(value), value);
  }
});

it.effect("reads the latest version from the archive names a release publishes", () =>
  Effect.gen(function* () {
    const checksums = `${"0".repeat(64)}  ${cliArchiveFileName("1.2.3", "linux-x64")}\n`;
    const version = yield* GroveUpdate.resolveLatestVersion().pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(checksums))),
        ),
      ),
    );
    assert.equal(version, "1.2.3");
  }),
);

it.layer(NodeServices.layer)("groveUpdate", (it) => {
  it.effect("backs up writes still in the write-ahead log of an open database", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const databasePath = path.join(yield* fs.makeTempDirectoryScoped(), "statev2.sqlite");
      const live = new NodeSqlite.DatabaseSync(databasePath);
      yield* Effect.addFinalizer(() => Effect.sync(() => live.close()));
      live.exec(
        "PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept')",
      );

      const backupPath = yield* GroveUpdate.backupDatabase(databasePath);
      live.exec("DELETE FROM t");

      const backup = new NodeSqlite.DatabaseSync(backupPath ?? "", { readOnly: true });
      yield* Effect.addFinalizer(() => Effect.sync(() => backup.close()));
      assert.equal(backup.prepare("SELECT v FROM t").get()?.v, "kept");
    }),
  );

  it.effect("replaces a `grove` link but never a real file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const command = path.join(home, ".local/bin/grove");
      const versionDir = path.join(home, "runtime/versions/1.2.3");
      const paths = {
        versionDir,
        entryPath: path.join(versionDir, "grove"),
        sentinelPath: path.join(versionDir, ".install-complete"),
      };
      const link = GroveUpdate.linkCommand(paths).pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
      );
      yield* fs.makeDirectory(path.dirname(command), { recursive: true });
      yield* fs.symlink("/checkout/t3", command);

      assert.equal((yield* link).status, "linked");
      assert.equal(yield* fs.readLink(command), path.join(home, "runtime/current/grove"));

      yield* fs.remove(command);
      yield* fs.writeFileString(command, "mine");
      assert.equal((yield* link).status, "blocked");
      assert.equal(yield* fs.readFileString(command), "mine");
    }),
  );
});
