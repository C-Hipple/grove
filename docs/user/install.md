# Install Grove

Grove runs coding agents on your computer and lets you control them from the desktop app or your browser.

> **Grove is a local-only fork of T3 Code.** Install the [packaged `grove` command](#packaged-grove-command) or build it from source. The official T3 Code installers, `npx t3`, Homebrew, winget, Scoop, AUR and Nix packages are a different app, which still includes the cloud, phone and remote features this fork removes. Don't use them to install or update Grove.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch Grove first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Packaged `grove` command

Grove's own builds for Linux x64 and Apple silicon are on its [releases page](https://github.com/C-Hipple/grove/releases). They include everything the server needs, so you don't need Node.js or a compiler.

```bash
curl -fsSL https://raw.githubusercontent.com/C-Hipple/grove/main/install.sh | sh
```

The script downloads the latest release, checks it against the release's checksums, and installs it as `grove` in `~/.local/bin`. Then run `grove`. To install an exact version, such as a prerelease, name it:

```bash
curl -fsSL https://raw.githubusercontent.com/C-Hipple/grove/main/install.sh | sh -s -- 1.2.3-beta.1
```

To install by hand instead:

1. Download the archive for your computer and unpack it: `tar -xzf grove-*.tar.gz`
2. Install it as `grove` in `~/.local/bin`: `./grove-*/grove update`
3. Run `grove`. You can delete the archive and the folder you unpacked.

If you already run Grove from a source checkout, run `grove update --packaged` instead.

## Build from source

Follow the [first checkout](../operations/00_development.md#first-checkout) steps, then build the desktop app or the server.

## Command line

Build the server and run it from the checkout:

```bash
vp run build:desktop
node apps/server/dist/bin.mjs
```

The desktop app also bundles the `grove` command ([below](#the-grove-command)).

| Task                          | Command                                                             |
| ----------------------------- | ------------------------------------------------------------------- |
| Start server and open web app | `grove` (or `grove ./my-project`)                                   |
| Start server without browser  | `grove serve`                                                       |
| Open it in another browser    | `grove pair` ([Details](#open-it-in-a-browser))                     |
| Reclaim database space        | `grove doctor` ([Details](./diagnostics.md#reclaim-database-space)) |

If `grove` reports a server is already running, open it with `grove pair` or pass a separate `--base-dir`. Run `grove --help` for all commands.

The server runs while the desktop app or its terminal is open. There is no background service. If an official T3 Code background service uses the same Grove home, Grove does not start until you stop that service or choose another home with `--base-dir`.

### Open it in a browser

Grove only accepts connections from the computer it runs on. A new browser needs a one-time link: run `grove pair`, or choose **Settings → Environment → Create link** in a browser that is already signed in, and open the link within 5 minutes.

- Links are never written to logs. Treat one as a password until it has been used.
- A browser stays signed in while you use it. After 30 days without use it needs a new link.
- See and revoke signed-in browsers and agents under **Settings → Environment → Authorized clients**, or with `grove auth session list` and `grove auth session revoke <id>`.
- To allow less than full control, pass `--scope <scope>` (repeatable), such as `grove pair --scope orchestration:read`.

## Desktop app

Build an installer for your platform with the [desktop artifact](../operations/00_development.md#desktop-artifacts) commands, then install the file from `release/`.

- **Linux AppImage**: Make the file executable and run it directly (`chmod +x ./*.AppImage`).

### The `grove` command

The desktop app bundles `grove`. It does not install the command by itself: choose **Install** under **Settings → About → grove command** to link it, and **Remove** to undo that. Use **Add to PATH** if needed, then open a new terminal.

- **Open a folder in the running desktop app**: Run `grove app` (or `grove app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Environment** to run agents and projects inside WSL (install provider CLIs inside that distro). Grove manages its own server runtime inside WSL automatically. With **WSL only** on, the `grove` command installs inside that distro, where it uses the same server and data as the app.

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**.

| Provider         | Install and authenticate                                                                                                                | Guide                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**        | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**       | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**   | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**  | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**     | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**         | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**           | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**    | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**           | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **ACP Registry** | Add GitHub Copilot and other agents in **Settings → Providers → Add provider → Show more**.                                             | [ACP](./providers-acp.md)                 |

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during Grove's readiness check, increase its probe deadline (in milliseconds) in the server's environment and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 grove serve
```

| Provider     | Environment variable                   |
| ------------ | -------------------------------------- |
| Codex        | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how Grove works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Updating Grove](./updating.md): keep Grove and your providers up to date.
