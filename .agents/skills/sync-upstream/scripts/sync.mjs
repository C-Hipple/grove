#!/usr/bin/env node
// Walks upstream T3 Code PRs one at a time and records what Grove did with each.
// Run with no arguments for usage. SKILL.md says when to use each command.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const UPSTREAM_URL = "https://github.com/pingdotgg/t3code.git";
const UPSTREAM = "refs/remotes/upstream/main";
const LEDGER = ".agents/skills/sync-upstream/ledger.tsv";
const MIGRATIONS = "apps/server/src/persistence/Migrations/";
const LOCKFILE = "pnpm-lock.yaml";
const CATALOG = /^apps\/(web|desktop)\/src\/i18n\/translations\/[^/]+\.json$/;
const TEST = /(\.test\.|\.testkit\.|\/test\/|\/testkit\/|\/fixtures\/|testFixtures)/;
const SWEEPING = 60;

const USAGE = `sync.mjs <command>
  fetch                     download upstream main
  status                    progress, deferred PRs, and any PR in progress
  next [count]              record PRs that only touch removed code, then describe the next ones
  show <pr>                 describe one PR, with its live diff
  search <regex>            undecided PRs whose title matches
  take <pr>...              apply PRs as they are, one commit each
  adapt <pr>                apply one PR without committing, so you can edit it
  continue <note>           commit the PR in progress; the note says what you changed
  abort                     throw away the PR in progress
  skip <pr>... <reason>     record PRs Grove does not want
  defer <pr>... <reason>    record PRs that need the maintainer's decision
  checkpoint                commit the ledger
  report                    Markdown summary of this branch's decisions
A <pr> is an upstream PR number or an upstream commit SHA.`;

class SyncError extends Error {}
const fail = (message) => {
  throw new SyncError(message);
};

const run = (args, { ok = [0], input } = {}) => {
  const result = NodeChildProcess.spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    input,
    maxBuffer: 1024 ** 3,
  });
  if (result.error) throw result.error;
  if (!ok.includes(result.status)) fail(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return { status: result.status, out: result.stdout };
};
const git = (...args) => run(args).out.trim();
const lines = (text) => text.split("\n").filter(Boolean);

process.chdir(git("rev-parse", "--show-toplevel"));
const statePath = git("rev-parse", "--git-path", "sync-upstream.json");
const readState = () =>
  NodeFS.existsSync(statePath) ? JSON.parse(NodeFS.readFileSync(statePath, "utf8")) : undefined;

const LEDGER_HEADER = "# commit\tpr\tdecision\tnote\n";
const parseLedger = (text) =>
  new Map(
    lines(text)
      .filter((line) => !line.startsWith("#"))
      .map((line) => {
        const [sha, pr, decision, note = ""] = line.split("\t");
        return [sha, { sha, pr, decision, note }];
      }),
  );
const ledger = parseLedger(NodeFS.existsSync(LEDGER) ? NodeFS.readFileSync(LEDGER, "utf8") : "");
const record = (commit, decision, note = "") => {
  ledger.set(commit.key, {
    sha: commit.key,
    pr: commit.pr ?? "-",
    decision,
    note: note.replaceAll(/\s+/g, " ").trim(),
  });
  const rows = [...ledger.values()].map((e) => [e.sha, e.pr, e.decision, e.note].join("\t"));
  NodeFS.writeFileSync(LEDGER, `${LEDGER_HEADER}${rows.join("\n")}\n`);
};

const loadHistory = () => {
  if (run(["rev-parse", "--verify", "-q", UPSTREAM], { ok: [0, 1] }).status !== 0) {
    fail("No upstream yet. Run: sync.mjs fetch");
  }
  const base = git("merge-base", "HEAD", UPSTREAM);
  const commits = lines(
    git("log", "--reverse", "--first-parent", "--format=%H%x09%s", `${base}..${UPSTREAM}`),
  ).map((line, index) => {
    const [sha, subject] = line.split("\t");
    return { sha, key: sha.slice(0, 12), subject, index, pr: /\(#(\d+)\)$/.exec(subject)?.[1] };
  });
  return { base, commits };
};
const { base, commits } =
  process.argv[2] === undefined || process.argv[2] === "fetch"
    ? { base: "", commits: [] }
    : loadHistory();
const undecided = () => commits.filter((commit) => !ledger.has(commit.key));

const find = (id) => {
  const wanted = id.replace(/^#/, "");
  const matches = commits.filter(
    (c) => c.pr === wanted || (wanted.length > 6 && c.sha.startsWith(wanted)),
  );
  if (matches.length === 0) fail(`No upstream PR or commit ${id} after the fork point.`);
  if (matches.length > 1) {
    fail(`${id} is ${matches.length} commits. Use a SHA: ${matches.map((c) => c.key).join(", ")}`);
  }
  return matches[0];
};
const label = (commit) => (commit.pr ? `#${commit.pr}` : commit.key);

const directories = (paths) => {
  const found = new Set();
  for (const path of paths) {
    for (let dir = NodePath.posix.dirname(path); dir !== "."; dir = NodePath.posix.dirname(dir)) {
      if (found.has(dir)) break;
      found.add(dir);
    }
  }
  return found;
};

let movedCache;
// Vendored and removed trees are left out: comparing their files takes most of the time.
const movedFiles = () =>
  (movedCache ??= new Map(
    lines(
      git(
        "diff",
        "-M90%",
        "-l0",
        "--diff-filter=R",
        "--name-status",
        base,
        "HEAD",
        "--",
        ".",
        ":!.repos",
        ":!apps/mobile*",
        ":!apps/marketing",
        ":!infra",
      ),
    ).map((line) => line.split("\t").slice(1)),
  ));

let treeCache;
const trees = () => {
  if (treeCache) return treeCache;
  const list = (ref) => lines(git("ls-tree", "-r", "--name-only", ref));
  const head = new Set(list("HEAD"));
  const original = new Set(list(base));
  const headDirs = directories(head);
  const removedDirs = new Set([...directories(original)].filter((dir) => !headDirs.has(dir)));
  treeCache = { head, original, removedDirs, moved: movedFiles() };
  return treeCache;
};

// A file is Grove's to ignore when the fork deleted it, or when only a skipped PR ever added it.
const isRemoved = (path, commit) => {
  const { head, original, removedDirs, moved } = trees();
  if (head.has(path) || moved.has(path)) return false;
  if (original.has(path)) return true;
  for (let dir = NodePath.posix.dirname(path); dir !== "."; dir = NodePath.posix.dirname(dir)) {
    if (removedDirs.has(dir)) return true;
  }
  return creator(path, commit)?.decision === "skip";
};
const creator = (path, commit) => {
  const sha = git(
    "log",
    "-1",
    "--diff-filter=A",
    "--format=%H",
    `${base}..${commit.sha}^`,
    "--",
    path,
  );
  return sha
    ? (ledger.get(sha.slice(0, 12)) ?? { sha: sha.slice(0, 12), decision: "undecided" })
    : undefined;
};

const changes = (commit) =>
  lines(git("diff-tree", "-r", "--no-renames", "--name-status", "--no-commit-id", commit.sha)).map(
    (line) => {
      const [status, path] = line.split("\t");
      return { status, path, removed: isRemoved(path, commit) };
    },
  );

const addsMigration = (files) =>
  files.some((f) => f.status === "A" && f.path.startsWith(MIGRATIONS) && !TEST.test(f.path));
const migrationCommits = () => {
  const shas = new Set(
    lines(
      git("log", "--diff-filter=A", "--format=%H", `${base}..${UPSTREAM}`, "--", `${MIGRATIONS}*`),
    ),
  );
  return commits.filter((commit) => shas.has(commit.sha) && addsMigration(changes(commit)));
};

const FLAG_LINES = [
  [
    "removed-feature",
    /t3 connect|\bclerk\b|\bguest|tailscale|\brelay|peer ?link|linked (?:machine|environment)|\bhand ?off (?:to|between) machines?|\bdpop\b|\bmobile\b|\bphone\b|\bpush notification|expo-|react-native|\bnitro\b/i,
  ],
  [
    "telemetry",
    /analytics|telemetry|posthog|\bsentry\b|\baxiom\b|crash report|usage data\b|AgentFeedbackMode/i,
  ],
  [
    "installs-t3",
    /npx t3|npm (?:i|install) .*\bt3\b|\bt3@|t3 (?:update|install|service)|selfUpdate|bootService|releases\/download|electron-updater|autoUpdater/i,
  ],
  [
    "listener",
    /0\.0\.0\.0|--host\b|--lan\b|\bloopback\b|allowedHosts|access-control-allow-origin/i,
  ],
];
const LOCAL_URL =
  /^https?:\/\/(?:localhost|127\.|\[::1\]|[^/]*example\.|[^/]*\.(?:test|invalid|local)\b|www\.w3\.org)/i;

const flagsFor = (commit, files) => {
  const live = files.filter((file) => !file.removed);
  const flags = new Map();
  const add = (name, evidence) => {
    const seen = flags.get(name) ?? new Set();
    if (seen.size < 3) seen.add(evidence.trim().slice(0, 110));
    flags.set(name, seen);
  };
  if (live.length < files.length)
    add("part-removed", `${files.length - live.length} files dropped`);
  if (live.length > SWEEPING) add("sweeping", `${live.length} files`);
  if (
    /securit(?:y|ies) (?:fix|patch|update|issue)|vulnerab|\bcve\b|\bxss\b|path traversal|injection\b|untrusted|\bspoof|\bbypass/i.test(
      commit.subject,
    )
  ) {
    add("security", commit.subject);
  }
  for (const [name, pattern] of FLAG_LINES) if (pattern.test(commit.subject)) add(name, "title");
  for (const { path, status } of live) {
    const { head, moved } = trees();
    if (path.startsWith(MIGRATIONS) && status === "A")
      add("migration", NodePath.posix.basename(path));
    if (path.startsWith(".github/")) add("ci", path);
    if (/(^|\/)package\.json$|^pnpm-workspace\.yaml$|^patches\//.test(path))
      add("dependencies", path);
    if (/^(AGENTS|CLAUDE|README|SECURITY|TRADEMARK)\.md$|^\.agents\//.test(path))
      add("project-docs", path);
    if (/^apps\/server\/src\/service\/|^apps\/desktop\/src\/updates\//.test(path))
      add("installs-t3", path);
    if (moved.has(path)) add("moved", `${path} is now ${moved.get(path)}`);
    else if (status !== "A" && !head.has(path)) {
      const source = creator(path, commit);
      add(
        "needs-other-pr",
        `${path} comes from ${source?.pr ?? source?.sha} (${source?.decision})`,
      );
    }
  }
  const scanned = live
    .map((file) => file.path)
    .filter((path) => !TEST.test(path) && !path.startsWith(".repos/") && path !== LOCKFILE);
  if (scanned.length > 0 && scanned.length <= 400) {
    let path = "";
    for (const line of lines(
      git("diff-tree", "-p", "-U0", "--no-commit-id", commit.sha, "--", ...scanned),
    )) {
      if (line.startsWith("+++ ")) path = line.slice(6);
      if (!line.startsWith("+") || line.startsWith("+++")) continue;
      const text = line.slice(1);
      const source = /^(apps|packages|native)\/.*\.(ts|tsx|js|mjs|json|css|html|rs|swift)$/.test(
        path,
      );
      if (source && !CATALOG.test(path)) {
        for (const [name, pattern] of FLAG_LINES) if (pattern.test(text)) add(name, text);
        for (const url of text.match(/https?:\/\/[^\s"'`)>]+/g) ?? []) {
          if (!LOCAL_URL.test(url)) add("outbound", url);
        }
        if (/T3 Code|\bT3\b(?![.\w])|`t3 [a-z]/.test(text)) add("brand", text);
      }
      if (path === "packages/contracts/src/settings.ts" && /default/i.test(text))
        add("defaults", text);
    }
  }
  return flags;
};

const mergeConflicts = (commit) => {
  const result = run(
    [
      "-c",
      "merge.directoryRenames=false",
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      `--merge-base=${commit.sha}^`,
      "HEAD",
      commit.sha,
    ],
    { ok: [0, 1] },
  );
  return result.status === 0
    ? []
    : [...new Set(lines(result.out).slice(1))].filter(
        (path) => !CATALOG.test(path) && path !== LOCKFILE && !isRemoved(path, commit),
      );
};

const describe = (commit, files = changes(commit)) => {
  const live = files.filter((file) => !file.removed);
  const flags = flagsFor(commit, files);
  const conflicts = mergeConflicts(commit);
  // Product-name copy is fixed once per batch, so it does not hold up a PR.
  const blocking = [...flags.keys()].filter((name) => name !== "brand");
  const lane = blocking.length === 0 && conflicts.length === 0 ? "FAST" : "READ";
  console.log(`\n${lane}  ${label(commit)}  ${commit.key}  ${commit.subject}`);
  const shown = live.slice(0, 8).map((file) => `${file.status} ${file.path}`);
  if (live.length > 8) shown.push(`… and ${live.length - 8} more`);
  for (const line of shown) console.log(`      ${line}`);
  for (const [name, evidence] of flags)
    console.log(`      ! ${name}: ${[...evidence].join(" | ")}`);
  if (conflicts.length > 0) {
    const extra = conflicts.length > 6 ? ` … ${conflicts.length} in all` : "";
    console.log(`      ! conflicts: ${conflicts.slice(0, 6).join(", ")}${extra}`);
  }
};

// Works on the file's own text, one entry at a time, so untouched entries keep their formatting.
const catalogEntries = (text) =>
  new Map(
    text
      .replace(/^\{\n|\n\}\n?$/g, "")
      .split(/,\n(?= {2}")/)
      .filter(Boolean)
      .map((entry) => [/^ {2}("[^"]*"):/.exec(entry)?.[1], entry]),
  );
const catalogValue = (entry) => entry && JSON.stringify(JSON.parse(`{${entry}}`));
const mergeCatalog = (path) => {
  const stage = (n) => {
    const result = run(["show", `:${n}:${path}`], { ok: [0, 128] });
    return catalogEntries(result.status === 0 ? result.out : "");
  };
  const [before, ours, theirs] = [stage(1), stage(2), stage(3)];
  const removed = [...before.keys()].filter((key) => !theirs.has(key));
  for (const key of removed) ours.delete(key);
  const added = new Map();
  let previous;
  for (const [key, entry] of theirs) {
    if (catalogValue(before.get(key)) !== catalogValue(entry)) {
      if (ours.has(key)) ours.set(key, entry);
      else added.set(previous, [...(added.get(previous) ?? []), entry]);
    }
    if (ours.has(key)) previous = key;
  }
  const merged = [...(added.get(undefined) ?? [])];
  for (const [key, entry] of ours) merged.push(entry, ...(added.get(key) ?? []));
  const text = `{\n${merged.join(",\n")}\n}\n`;
  JSON.parse(text);
  NodeFS.writeFileSync(path, text);
  git("add", "--", path);
};

const unmerged = () => lines(git("diff", "--name-only", "--diff-filter=U"));

const requireIdle = () => {
  const state = readState();
  if (state) fail(`${state.label} is still in progress. Finish it with continue, or use abort.`);
};

const apply = (commit) => {
  requireIdle();
  const dirty = lines(run(["status", "--porcelain"]).out).filter(
    (l) => !l.endsWith(LEDGER) && !l.endsWith("sync-upstream/"),
  );
  if (dirty.length > 0) fail(`Commit your other changes first:\n${dirty.slice(0, 10).join("\n")}`);
  const files = changes(commit);
  if (addsMigration(files)) {
    const earlier = migrationCommits().filter(
      (c) => c.index < commit.index && !["take", "adapt"].includes(ledger.get(c.key)?.decision),
    );
    if (earlier.length > 0) {
      fail(
        `${label(commit)} adds a database migration. Databases run migrations in order and never go back, so first take: ${earlier.map(label).join(", ")}`,
      );
    }
  }
  NodeFS.writeFileSync(statePath, JSON.stringify({ sha: commit.sha, label: label(commit) }));
  run(["-c", "merge.directoryRenames=false", "cherry-pick", "--no-commit", commit.sha], {
    ok: [0, 1],
  });
  const removed = files.filter((file) => file.removed).map((file) => file.path);
  for (let i = 0; i < removed.length; i += 500) {
    git("rm", "-rfq", "--ignore-unmatch", "--", ...removed.slice(i, i + 500));
  }
  for (const path of unmerged()) {
    if (CATALOG.test(path)) mergeCatalog(path);
    else if (path === LOCKFILE) git("checkout", "HEAD", "--", LOCKFILE);
  }
  return unmerged();
};

const commitPick = (commit, decision, note) => {
  const empty = run(["diff", "--cached", "--quiet"], { ok: [0, 1] }).status === 0;
  if (!empty) {
    const [author, date] = git("log", "-1", "--format=%an <%ae>%n%aI", commit.sha).split("\n");
    const message = `${git("log", "-1", "--format=%B", commit.sha)}\n(cherry picked from commit ${commit.sha})\n`;
    // Hooks would reformat upstream's files on every PR; check:changed covers the batch.
    run(
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "gc.auto=0",
        "commit",
        "-q",
        `--author=${author}`,
        `--date=${date}`,
        "-F",
        "-",
      ],
      { input: message },
    );
  }
  NodeFS.rmSync(statePath, { force: true });
  treeCache = undefined;
  record(commit, decision, empty ? `nothing left to apply. ${note}` : note);
  console.log(
    `${decision}  ${label(commit)}  ${empty ? "(no changes)" : git("rev-parse", "--short", "HEAD")}`,
  );
};

const splitIds = (args) => {
  const end = args.findIndex((arg) => !/^#?\d+$|^[0-9a-f]{7,40}$/.test(arg));
  const ids = end === -1 ? args : args.slice(0, end);
  if (ids.length === 0) fail(USAGE);
  const found = ids.map(find).sort((a, b) => a.index - b.index);
  return { found, rest: end === -1 ? "" : args.slice(end).join(" ") };
};

const decide = (decision, args) => {
  requireIdle();
  const { found, rest } = splitIds(args);
  if (!rest) fail(`Say why: sync.mjs ${decision} <pr>... <reason>`);
  for (const commit of found) {
    if (addsMigration(changes(commit))) {
      fail(
        `${label(commit)} adds a database migration, and a skipped migration can never be added later. Use adapt: keep the migration and Migrations.ts, and drop the rest.`,
      );
    }
    record(commit, decision, rest);
    console.log(`${decision}  ${label(commit)}  ${commit.subject}`);
  }
};

const commands = {
  fetch() {
    run(["fetch", "-q", "--no-tags", UPSTREAM_URL, `+refs/heads/main:${UPSTREAM}`]);
    console.log(
      `upstream main is ${git("log", "-1", "--format=%h, %cd", "--date=short", UPSTREAM)}`,
    );
  },
  status() {
    const counts = Object.groupBy(ledger.values(), (entry) => entry.decision);
    const count = (name) => counts[name]?.length ?? 0;
    console.log(
      `${undecided().length} of ${commits.length} upstream PRs undecided. take ${count("take")}, adapt ${count("adapt")}, skip ${count("skip")}, defer ${count("defer")}.`,
    );
    for (const entry of counts.defer ?? [])
      console.log(`deferred  #${entry.pr}  ${entry.sha}  ${entry.note}`);
    const state = readState();
    if (state)
      console.log(`IN PROGRESS ${state.label}. Unresolved: ${unmerged().join(", ") || "none"}`);
  },
  next(args) {
    requireIdle();
    const wanted = Number(args[0] ?? 10);
    if (!Number.isInteger(wanted) || wanted < 1) fail("next takes a count, such as: next 10");
    let shown = 0;
    let dropped = 0;
    for (const commit of undecided()) {
      const files = changes(commit);
      if (files.length > 0 && files.every((file) => file.removed)) {
        record(commit, "skip", "only touches removed code");
        dropped += 1;
        continue;
      }
      if (shown === wanted) break;
      describe(commit, files);
      shown += 1;
    }
    console.log(`\n${dropped} PRs recorded as skip: they only touch code Grove removed.`);
    console.log(shown === 0 ? "Nothing left to decide." : `${undecided().length} still undecided.`);
  },
  show(args) {
    const commit = find(args[0] ?? fail(USAGE));
    const files = changes(commit);
    describe(commit, files);
    const live = files.filter((f) => !f.removed && !CATALOG.test(f.path) && f.path !== LOCKFILE);
    if (live.length === 0) return;
    const diff = git(
      "diff-tree",
      "-p",
      "--no-commit-id",
      commit.sha,
      "--",
      ...live.slice(0, 400).map((f) => f.path),
    );
    const limit = 40_000;
    console.log(`\n${diff.slice(0, limit)}`);
    if (diff.length > limit) {
      console.log(
        `\n… cut at ${limit} characters. Read one file with: git show ${commit.key} -- <path>`,
      );
    }
  },
  search(args) {
    const pattern = new RegExp(args[0] ?? fail(USAGE), "i");
    for (const c of undecided())
      if (pattern.test(c.subject)) console.log(`${label(c)}  ${c.key}  ${c.subject}`);
  },
  take(args) {
    const { found, rest } = splitIds(args);
    if (rest) fail(`Not a PR number: ${rest}`);
    for (const commit of found) {
      const conflicts = apply(commit);
      if (conflicts.length > 0) {
        fail(
          `${label(commit)} conflicts. Fix these files, then run continue with a note, or run abort:\n${conflicts.join("\n")}`,
        );
      }
      commitPick(commit, "take", "");
    }
  },
  adapt(args) {
    const commit = find(args[0] ?? fail(USAGE));
    const conflicts = apply(commit);
    console.log(
      `${label(commit)} is applied but not committed. Edit it, then run continue with a note.`,
    );
    if (conflicts.length > 0) console.log(`Conflicts:\n${conflicts.join("\n")}`);
  },
  continue(args) {
    const state = readState() ?? fail("No PR is in progress.");
    const note = args.join(" ").trim();
    if (!note) fail("Say what you changed: sync.mjs continue <note>");
    const commit = find(state.sha);
    const marked = unmerged().filter(
      (path) => NodeFS.existsSync(path) && /^(<{7}|>{7}) /m.test(NodeFS.readFileSync(path, "utf8")),
    );
    if (marked.length > 0) fail(`Conflict markers are left in:\n${marked.join("\n")}`);
    git("add", "-A", "--", ".", `:(exclude)${LEDGER}`);
    const files = changes(commit);
    const lost = files.filter(
      (f) => f.status === "A" && f.path.startsWith(MIGRATIONS) && !NodeFS.existsSync(f.path),
    );
    if (lost.length > 0) fail(`Keep the migration: ${lost.map((f) => f.path).join(", ")}`);
    commitPick(commit, "adapt", note);
  },
  abort() {
    const state = readState() ?? fail("No PR is in progress.");
    const saved = NodeFS.existsSync(LEDGER) ? NodeFS.readFileSync(LEDGER, "utf8") : undefined;
    git("reset", "-q", "--hard", "HEAD");
    if (saved !== undefined) NodeFS.writeFileSync(LEDGER, saved);
    NodeFS.rmSync(statePath, { force: true });
    console.log(`${state.label} is undone and undecided.`);
  },
  skip: (args) => decide("skip", args),
  defer: (args) => decide("defer", args),
  checkpoint() {
    requireIdle();
    git("add", "--", LEDGER);
    if (run(["diff", "--cached", "--quiet", "--", LEDGER], { ok: [0, 1] }).status === 0) {
      console.log("The ledger is already committed.");
      return;
    }
    run([
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-q",
      "-m",
      "chore(upstream): record sync decisions",
      "--",
      LEDGER,
    ]);
    console.log(`Ledger committed. ${undecided().length} undecided.`);
  },
  report() {
    const old = run(["show", `origin/main:${LEDGER}`], { ok: [0, 128] });
    const before = parseLedger(old.status === 0 ? old.out : "");
    const fresh = [...ledger.values()].filter((e) => before.get(e.sha)?.decision !== e.decision);
    const titles = new Map(commits.map((c) => [c.key, c.subject.replaceAll(/ ?\(#\d+\)/g, "")]));
    const auto = fresh.filter((e) => e.note === "only touches removed code");
    // Plain numbers, because GitHub posts a reference on upstream's PR for a link or a hash.
    const row = (e) =>
      `- t3code ${e.pr}: ${titles.get(e.sha) ?? e.sha}${e.note ? ` (${e.note})` : ""}`;
    for (const [name, title] of [
      ["defer", "Needs a decision"],
      ["adapt", "Taken with changes"],
      ["skip", "Skipped"],
      ["take", "Taken as is"],
    ]) {
      const rows = fresh.filter((e) => e.decision === name && !auto.includes(e));
      if (rows.length > 0)
        console.log(`## ${title} (${rows.length})\n\n${rows.map(row).join("\n")}\n`);
    }
    console.log(`${auto.length} more PRs only touched code Grove removed.`);
  },
};

const [name, ...args] = process.argv.slice(2);
try {
  if (!name || !Object.hasOwn(commands, name)) fail(USAGE);
  commands[name](args);
} catch (error) {
  if (!(error instanceof SyncError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
