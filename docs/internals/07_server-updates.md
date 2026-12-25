# Server updates

## Grove never installs T3 Code

Upstream runs a background service whose launcher downloads official T3 Code releases and swaps
them in. Those releases carry the cloud and remote features this fork removes, so the service, its
launcher, the install scripts, the npm launcher and the AUR package are removed. No code path may
download, install or start an official T3 Code build, and no message or doc may tell a user to. Keep
it that way when merging upstream: an upstream change that touches a removed file stays deleted.

[pinnedRuntime.ts](../../apps/server/src/service/pinnedRuntime.ts) is the part of the old service that
stays, for installing Grove's own releases. It has no caller yet. It differs from upstream in two
ways that a merge must not undo: it downloads from `C-Hipple/grove`, and it unpacks under
`grove-runtime` in the T3 home. Upstream uses `runtime` there with the same version numbers, so
sharing it could make Grove run an official build it finds already installed.

The checksum comes from the same release as the archive. It catches a damaged or incomplete download,
not a compromised release.

Two leftovers are deliberate:

- [Server ownership](../../apps/server/src/serverOwnership.ts) still recognizes an official T3 Code
  service on the same T3 home and refuses to start beside it. Two builds writing one database can
  corrupt it. Grove reports the service and leaves stopping it to the user.
- The contracts still decode the service's update capability, so a client can read an older
  server's descriptor.

## Desktop updates

The desktop app is the only thing that can update itself, and only when its build names a release
feed. Installing stops the bundled backend, so the update uses a two-phase handoff: the client
prepares a token while connected and commits after receiving it. Any other server refuses the update
request and asks the user to update Grove on that machine.

## Recovering interrupted threads

- On startup, retire effects tied to the lost process before admitting new work.
- Persist restart-continuation intent in the durable outbox and wait for activation before running
  it so slow providers never delay readiness.
- Cap consecutive crash recoveries per unfinished turn so a crashing turn cannot loop forever.
- Never auto-continue a turn that is archived, settled, snoozed, user-stopped, or waiting on a
  blocking user action (approval, question, or secret).
