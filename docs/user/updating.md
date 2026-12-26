# Updating Grove

The desktop app, the server and your agents' CLIs each have their own version. When one is behind, the sidebar update button handles it.

> **Grove is a local-only fork of T3 Code.** It never downloads or installs official T3 Code. To update the packaged command, run [`grove update`](#update-the-packaged-grove-command). To update a source checkout, pull its changes, [build it](../operations/00_development.md#first-checkout) again, and restart. The desktop app can only update itself when it was built with a release feed for this fork.

## Update everything at once

A desktop app with a release feed downloads updates for its current track in advance. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work.

Click the **Update** button at the bottom of the sidebar to update outdated providers, the server, and the desktop app in one step.

- Hover to preview what will update; click while running to view progress or retry failures.
- Confirmation dialogs show what is skipped and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Switch between Stable and Nightly

In the desktop app, change **Settings → About → Update track**.

- A switch is blocked if your database has schema changes the target track doesn't support yet.

## Update the packaged `grove` command

Run `grove update`. It downloads the latest [Grove release](https://github.com/C-Hipple/grove/releases), checks it, and switches `grove` to it. If nothing is working, a running Grove restarts in the terminal it already uses, and open browser tabs reconnect.

- If threads are working, the new version is installed but Grove keeps running. Run `grove update` again later, or `grove update --restart` to restart now.
- To go back, name a version: `grove update 1.2.3`. Your previous version stays downloaded.
- Before moving to a newer version, Grove copies its database to `~/.t3/userdata/before-update.sqlite`. If an older version can't open the database, stop Grove, delete `statev2.sqlite-wal` and `statev2.sqlite-shm`, and replace `statev2.sqlite` with that copy. Anything you did after the update is lost.
- Grove installed from a source checkout is not updated this way. `grove update --packaged` switches it to the releases.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Grove starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older Grove versions](./thread-migration.md).

## Update the server

| Situation         | Action                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| Desktop server    | Click **Update to …** beside **Version** in **Settings → Environment** (the app relaunches itself). |
| Packaged `grove`  | Run [`grove update`](#update-the-packaged-grove-command).                                           |
| Built from source | Pull the changes, build again, and restart the server.                                              |

## Update providers

Open **Settings → Providers** and click **Update now** on individual providers or **Update all**. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** in **Settings → Providers → Advanced** to install compatible updates when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm that only one server owns the Grove home directory.
- **Two Grove apps on macOS**: Grove used to be named **Grove (Beta)**. If an update leaves both in `/Applications`, open `/Applications/Grove.app`, re-pin it to the Dock, and delete the old one.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.
