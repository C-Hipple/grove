# Server updates

## Grove never installs T3 Code

Upstream runs a background service whose launcher downloads official T3 Code releases and swaps
them in. Those releases carry the cloud and remote features this fork removes, so the service, its
launcher, the install scripts, the npm launcher and the AUR package are removed. No code path may
download, install or start an official T3 Code build, and no message or doc may tell a user to. Keep
it that way when merging upstream: an upstream change that touches a removed file stays deleted.

[pinnedRuntime.ts](../../apps/server/src/service/pinnedRuntime.ts) is the part of the old service that
stays, for installing Grove's own releases with [`grove update`](#grove-update). It differs from upstream in two
ways that a merge must not undo: it downloads from `C-Hipple/grove`, and it unpacks under
`grove-runtime` in the Grove home. Upstream uses `runtime` there with the same version numbers, so
sharing it could make Grove run an official build it finds already installed.

The checksum comes from the same release as the archive. It catches a damaged or incomplete download,
not a compromised release; build attestations exist for that.

Two leftovers are deliberate:

- [Server ownership](../../apps/server/src/serverOwnership.ts) still recognizes an official T3 Code
  service on the same Grove home and refuses to start beside it. Two builds writing one database can
  corrupt it. Grove reports the service and leaves stopping it to the user.
- The contracts still decode the service's update capability, so a client can read an older
  server's descriptor.

## Desktop updates

The desktop app can update itself only when its build names a release feed. Installing stops the bundled backend, so the update uses a two-phase handoff: the client
prepares a token while connected and commits after receiving it. Any other server refuses the update
request and asks the user to update Grove on that machine.

## `grove update`

[groveUpdate.ts](../../apps/server/src/service/groveUpdate.ts) installs Grove's own GitHub releases,
only when a user runs the command. Nothing checks for or downloads a release in the background.

[install.sh](../../install.sh) does the first install: it unpacks a release where `grove update`
keeps versions, then runs that version's `grove update` for everything else. It is at the repository
root because upstream's own installer is `scripts/install.sh`, where a merge could mix the two.

- **One switch.** `current` is a symlink beside `versions`, replaced by rename. The `grove` command
  and a restarting server both go through it, so they cannot disagree on the version.
- **Restarting without a supervisor.** Grove has no background service, so the server restarts
  itself: it shuts down normally and then [replaces its own process](../../apps/server/src/serverReexec.ts)
  with `execve`. The PID and terminal stay the same, and the update can run from an agent's shell,
  which dies with the server. The request is a signal that kills a process not handling it, so it is
  only sent to a server whose runtime record says it is restartable.
- **Going back.** Migrations only go forward, so moving to a newer version first copies the database.
  Moving to an older one must not replace that copy, because it may be needed then.

## Recovering interrupted threads

- On startup, retire effects tied to the lost process before admitting new work.
- Persist restart-continuation intent in the durable outbox and wait for activation before running
  it so slow providers never delay readiness.
- Cap consecutive crash recoveries per unfinished turn so a crashing turn cannot loop forever.
- Never auto-continue a turn that is archived, settled, snoozed, user-stopped, or waiting on a
  blocking user action (approval, question, or secret).
