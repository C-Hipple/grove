<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="96" height="96" alt="Grove logo" />
</p>

<h1 align="center">Grove</h1>

<p align="center">Agent control manager for concurrent worktrees and swarm orchestration.</p>

> **Grove** is an unofficial, local-only fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with or endorsed by T3 Tools, Inc. The cloud relay, phone apps, remote access, and product analytics are removed or turned off: the server accepts connections only from the computer it runs on.

Grove runs the coding agents on your machine and gives them one fast interface.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, Grove can control it.

## What you get

- **Your subscriptions.** Grove does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop and web.** One server on your computer. The desktop app and your browser show the same threads.
- **Local only.** No cloud account, no access from other devices, no usage tracking.
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request.
- **Fast.** Performance is a core requirement. We measure it and treat dropped frames as bugs.
- **Open.** Source code is MIT licensed.

## Why "Grove"?

In Utah there is a forest called Pando. It looks like some 47,000 aspens, but it is a single organism: every trunk rises from one shared root system.

A Git repository with many worktrees grows the same way. Each worktree stands on its own, with its own branch and its own light, while underneath they all draw on one history. Put an agent in each and you have a grove: one is fixing a bug, one is trying an idea that may not survive the winter, one is quietly writing tests in the shade.

The rest of the name follows from there:

- **Trees grow side by side.** Agents work at the same time without tangling each other's branches.
- **Not every sapling makes it.** Plant freely, keep what thrives, and clear the rest. The roots don't mind.
- **A grove is small enough to walk.** A forest is where you get lost. A grove is where you know every tree, and where you can see what each agent is up to.
- **It grows where it is planted.** Grove lives on your computer and doesn't send its seeds to the cloud.

The agents do the growing. You are the one who tends it.

## Brand palette

| Name           | Hex       |
| -------------- | --------- |
| Deep Canopy    | `#08221B` |
| Forest Emerald | `#0C4E3A` |
| Tech Mint      | `#10B981` |
| Cyber Jade     | `#34D399` |
| Sapling        | `#A7F3D0` |
| Night Slate    | `#0F1715` |

## Install

On Linux x64 or an Apple silicon Mac:

```bash
curl -fsSL https://raw.githubusercontent.com/C-Hipple/grove/main/install.sh | sh
```

This downloads the latest [release](https://github.com/C-Hipple/grove/releases), checks it against the release's checksums, and installs `grove` in `~/.local/bin`. You don't need Node.js or a compiler. Then run `grove` to start, and `grove update` to update.

[Install and first run](./docs/user/install.md#packaged-grove-command) covers exact versions and installing by hand.

## Run from source

On other platforms, or for the desktop app, build Grove from source. See the [development runbook](./docs/operations/00_development.md#first-checkout) for setup, ports, and building the desktop app or web server.

### Sign in to an agent

Grove needs at least one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Upstream & License

Grove is forked from [pingdotgg/t3code](https://github.com/pingdotgg/t3code) and licensed under the [MIT License](./LICENSE).

To bring in upstream changes, run `/sync-upstream` in a coding agent opened on this repository. The [skill](./.agents/skills/sync-upstream/SKILL.md) goes through upstream's merged pull requests one at a time and takes, adapts, or skips each one. [What Grove is](./.agents/skills/sync-upstream/references/philosophy.md) lists what Grove keeps and what it leaves out.

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress. Grove uses its own name, icons, and branding and is not affiliated with or endorsed by T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark policy.
