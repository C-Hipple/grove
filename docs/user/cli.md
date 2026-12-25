# CLI reference (`grove`)

The `grove` command runs and manages Grove servers, threads, workflows, and diagnostics. Run `grove --help` or `grove <command> --help` for full flags.

See [Install Grove](./install.md#command-line) to get the command.

## Running Grove

| Command                        | Description                                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `grove [path]` / `grove start` | Start a foreground server and open the web app (optionally in a project directory).                                        |
| `grove serve`                  | Start the server without opening a browser (`--port`, `--host`, `--base-dir`).                                             |
| `grove app [path]`             | Open a directory as a project/thread in the running desktop app.                                                           |
| `grove pair`                   | Print a one-time link that opens the running server in a browser on this computer (`--scope <scope>`, `--ttl <duration>`). |

## Threads, projects, and workflows

| Command          | Description                                                                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grove thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-grove-thread). |
| `grove project`  | Manage projects on the host (e.g. `grove project add <path> --track <folder>`).                                                                                                                                               |
| `grove workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                        |

## Environments, auth, themes, and policy

| Command             | Description                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `grove environment` | Show or change this environment's name (`grove environment name "Big Box"`, `--reset`).                                                   |
| `grove auth`        | Manage one-time codes and sessions (`pairing create`, `session list/revoke/issue`).                                                       |
| `grove mcp url`     | Print the MCP endpoint for agents on this computer (`--json`). See [Outside agents](./outside-agents.md).                                 |
| `grove theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                       |
| `grove policy`      | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`). |

## Diagnostics and maintenance

| Command               | Description                                                                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `grove update`        | Update a packaged Grove to its latest release, or switch to a given version. See [Updating](./updating.md#update-the-packaged-grove-command). |
| `grove doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read.                                    |
| `grove browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.                                      |
| `grove browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.                                      |
| `grove trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                                                                |
| `grove triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the Grove triage playbook.                                                    |
| `grove feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`).                                    |
