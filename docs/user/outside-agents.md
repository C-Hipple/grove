# Outside agents

Connect other agents on this computer (Claude Code or Codex in your terminal, or any OAuth-capable MCP client) to Grove over MCP to read projects/threads, launch and message threads, and monitor events.

## Quick setup

Open the command palette (`Cmd/Ctrl+K`) and run **Use Grove in another app (MCP)** (or open **Settings → Environment**), pick your app, and follow the prompts.

- The app has to run on the same computer as Grove. Cloud assistants, such as ChatGPT or Claude in a browser, cannot reach it.
- To copy the raw MCP endpoint (`http://localhost:<port>/mcp`), use **MCP URL** in **Settings → Environment**, or run `grove mcp url`.

### CLI clients

- **Claude Code**:
  ```sh
  claude mcp add --transport http grove http://localhost:3773/mcp
  claude mcp login grove
  ```
- **Codex**:
  ```sh
  codex mcp add grove --url http://localhost:3773/mcp
  codex mcp login grove
  ```
- **Other OAuth MCP clients**: Add a custom HTTP MCP server pointing to the same URL with **OAuth** authentication (no client ID or secret needed).

Replace `3773` with your port if you changed it.

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (in a browser that is already signed in to Grove, or with a one-time code from `grove auth pairing create`).

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Environment**.

## Available tools and limits

Tools that act as a running Grove thread (`delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*`, `t3_worktree_handoff`) only work for agents running **inside** Grove.

- Use `t3_thread_launch` + `t3_thread_wait` / `t3_thread_read` to run and follow work.
- If a launch reply is lost, call `t3_thread_list` from the same session with the original `clientRequestId`, project and environment. Use `allProjects: true` for Scratch. An empty list can mean the launch is still in flight. Retrying `t3_thread_launch` can start work if the first request never arrived.
- Pass `projectId` or `threadId` explicitly (or `allProjects: true` on `t3_thread_list`).
- **MCP Events (`io.modelcontextprotocol/events`)**: Bots can poll, stream, or subscribe via HTTPS webhooks (up to 1-hour leases; latest 1,000 milestones buffered in memory) for turn, approval, PR watch, and workflow events. For local webhook testing, set `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

## Host scripts (`grove thread`)

From a terminal, drive threads directly without OAuth:

```sh
id=$(grove thread start . "Find why the tests are slow")
grove thread send "$id" "Now fix it" --wait
grove thread show "$id"
grove thread configure "$id" --provider codex --model gpt-5.5
grove thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `grove thread configure` prints a thread's provider and model. With `--provider` and `--model` (and `--option`), it saves them right away, as the `t3_thread_configure` tool does. A running turn keeps its model, and the next turn uses the new one. A running turn blocks a provider change.
- `grove thread list` shows a thread that asked a question as `needs input`. `grove thread send` answers that question instead of queuing a new turn.
