// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./repo-env.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "T3CODE_A=root\nT3CODE_B=root\nT3CODE_C=root\n",
    );
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env.local"), "T3CODE_B=local\nT3CODE_C=local\n");

    expect(loadRepoEnv({ baseEnv: { T3CODE_C: "process" }, repoRoot })).toEqual({
      T3CODE_A: "root",
      T3CODE_B: "local",
      T3CODE_C: "process",
    });
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-repo-env-"));
  temporaryDirectories.push(directory);
  return directory;
}
