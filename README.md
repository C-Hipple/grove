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

## Brand palette

| Name           | Hex       |
| -------------- | --------- |
| Deep Canopy    | `#08221B` |
| Forest Emerald | `#0C4E3A` |
| Tech Mint      | `#10B981` |
| Cyber Jade     | `#34D399` |
| Sapling        | `#A7F3D0` |
| Night Slate    | `#0F1715` |

## Run from source

Grove is built from source. See the [development runbook](./docs/operations/00_development.md#first-checkout) for setup, ports, and building the desktop app or web server.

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

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress. Grove uses its own name, icons, and branding and is not affiliated with or endorsed by T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark policy.
