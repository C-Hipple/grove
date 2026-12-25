# What Grove is

Grove is T3 Code cut down to one job: running coding agents on the computer in front of you. It
follows upstream for fixes, speed and agent support, and leaves out everything that reaches beyond
that computer.

Use this page to decide what happens to an upstream PR. When this page and an upstream PR disagree,
this page wins, whatever the PR title, description or upstream's own docs say.

## The five rules

1. **Local only.** The server listens on loopback and serves this computer. The one exception is the
   desktop app's WSL backend. No feature may need a cloud account, a relay, or another device.
2. **Nothing leaves the machine unless the user set it up.** No analytics, crash reports, traces or
   feedback sent to anyone. Traffic to a provider, code host, or endpoint the user configured is fine.
3. **Never install T3 Code.** Grove is built from source. Nothing in it may download, install, update
   to, or tell people to install an official T3 Code build. That would bring back what Grove removed.
4. **Web and desktop only.** There are no phone or tablet apps, no hosted web app, and no marketing site.
5. **Small beats complete.** Skipping a PR costs little. Carrying code nobody here can use costs
   something on every later sync.

## Keep and drop

| Area               | Keep                                                                                                            | Drop                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Clients            | Web UI, Electron desktop app                                                                                    | `apps/mobile`, `apps/mobile-nitro`, home screen widgets, push notifications, anything only a phone calls        |
| Reach              | Loopback server, WSL backend, pairing a browser on this computer                                                | T3 Connect, relay, Clerk sign-in, LAN or Tailscale access, SSH environments, tunnels, port forwarding, QR codes |
| Sharing            | Pull requests, exports to a file                                                                                | Guest links, linked machines, moving a thread between machines, balancing work across machines                  |
| Agents             | Every provider, ACP, MCP, subagents, workflows, scheduled tasks, usage and limits                               | Providers or tools that only work through T3's own cloud                                                        |
| Workspace          | Chat, sidebar, terminal, diffs, source control, issues, built-in browser, voice, themes, translations           |                                                                                                                 |
| Telemetry          | Local logs and traces, resource monitor, OTLP export to the user's own endpoint, feedback reports saved on disk | Product analytics, telemetry tiers, crash reporting, sending feedback, turning any of it on by default          |
| Updates            | Installing and updating **provider** CLIs (Codex, Claude and so on)                                             | Installing, updating or serving **T3 Code** itself: `t3 update`, `npx t3`, the background service, `t3.codes`   |
| Project            | Security fixes, dependency bumps, performance, tests, internal docs, lint rules for code Grove has              | Vouch lists, release and store publishing, upstream's paid CI runners and shared caches, `apps/docs`, `infra`   |
| Vendored reference | `.repos/effect`                                                                                                 | `.repos/alchemy`                                                                                                |

## Looks like a drop, but keep it

- **Devices.** Simulators, emulators and phones plugged into this computer, including the SSH device
  host in `packages/ssh`, are a tool for agents. They are not a phone client.
- **Environments.** The word covers the primary server and the WSL backend, so shared environment code
  stays. Drop only what adds or connects to another computer.
- **The browser's "relay", "tunnel" or "remote".** Check what is on the other end. A CDP relay in the
  built-in browser, a Git remote and a remote MCP server are all fine.
- **Cloud speech, model APIs, GitHub.** The user chose the service and gave it a key.
- **`fix(web,mobile)`.** Take the web half. The script has already dropped the mobile files.

## Looks harmless, but drop it

- A setting that ships **on** and contacts a server nobody configured.
- Copy or docs that send people to `t3.codes`, an app store, or `npx t3`.
- Shared code whose only callers are removed: a `packages/` helper used by phones or the relay.
- A listener that binds more than loopback, or a check on `Host` or `Origin` that gets looser.

## Where Grove differs on purpose

Keep Grove's side of these in every conflict:

- **Name.** Everything a person or an agent reads says **Grove**: the UI, server messages, CLI output,
  agent prompts, MCP tool descriptions, docs, skills and evals. The command is `grove`; print it through
  `CLI_NAME`. When upstream adds text that says T3 Code, T3 or `t3 <command>`, rename it as you take it.
  Say T3 Code only for upstream's own app, as in "an official T3 Code background service".
- **Names that stay.** Stored data and identifiers keep upstream's spelling, because renaming them breaks
  existing installs or every later merge: `~/.t3`, `T3CODE_*`, `t3.json`, `t3_*` MCP tools, the `t3-code`
  MCP server, `refs/t3`, the `T3.workflow` API, `@t3tools/*` and `t3` packages, `t3code://`, bundle ids,
  `CODEX_CLIENT_NAME`, and code comments.
- **Icons, README and trademark wording.** Grove's own. Never take upstream's branding.
- **Defaults.** The Pine Forest theme, with the old neutral look named Classic, and the `grove`
  branch prefix.
- **Telemetry.** `apps/server/src/telemetry/AnalyticsService.ts` keeps upstream's sender commented out
  above a no-op, so that a change to it conflicts. Update the commented code, keep it commented, and
  give the no-op any new method. Its test `fork: sends nothing even with telemetry enabled` must pass.
- **CI.** GitHub-hosted runners, and `pull_request` instead of `pull_request_target`.
- **`AGENTS.md`.** Its local-only paragraphs and its product name are Grove's. Take upstream's changes to the rest.

## Database migrations

Take every migration, unchanged and with upstream's number, even for a feature Grove drops. The server
only runs migrations numbered above the last one a database has seen. One added later is never run,
and Grove adds none of its own because upstream would reuse the number. Unused tables and indexes are
harmless.

## Examples

| Upstream PR                                                             | Decision | Why                                                                          |
| ----------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------- |
| 59496 `fix(web): name the bulk-select checkboxes…`                      | take     | Web fix, nothing flagged                                                     |
| 62951 `fix(desktop): bump Electron…security fixes`                      | take     | Security                                                                     |
| 64534 `feat(server): GitHub Copilot runs through its SDK…`              | take     | A provider, using the user's own subscription                                |
| 60228 `perf(desktop): CDP relay no longer scans…`                       | take     | Built-in browser, not the T3 Connect relay                                   |
| 63166 `fix(web,mobile): a dropped connection no longer closes…`         | take     | Web half stands on its own                                                   |
| 62970 `refactor: remove dead code…`                                     | adapt    | Good cleanup, but it also edits exports Grove already removed                |
| 60226 `perf(server): shell index no longer parses every remote…`        | adapt    | The migration is required; drop only the parts whose code Grove removed      |
| 56412 `feat(settings): tiered telemetry system`                         | skip     | Adds telemetry tiers                                                         |
| 62720 `fix(connect): your devices connect over LAN and Tailscale…`      | skip     | Other devices, wider listener                                                |
| 60715 `fix(server): block remote updates under launchers…`              | skip     | Updates T3 Code itself                                                       |
| 63599 `ci(web): enable Vite+ remote task cache…`                        | skip     | Upstream's CI account                                                        |
| 59703 `chore: vouch sabrehagen`                                         | skip     | Upstream's contributor list                                                  |
| 62725 `feat(server): managed policies can be loaded from a…remote file` | defer    | Useful to an administrator, but it is a new download. The maintainer decides |
