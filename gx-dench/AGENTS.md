# Dench Umbrel package

Packages the Dench server image; do not change Dench itself here. The image and
its runtime contract live in the Dench repository (`docker/server/`,
`tools/server/`). `umbrel-app.yml.template` renders the initial owner password;
`exports.sh` derives it with Umbrel's `derive_entropy`. Never put runtime
secrets, Umbrel seeds, tokens or private keys in this repository.

Native `hooks/` run on the Umbrel host. They manage only this app's Tailscale
Serve ports 8460 (with `/terminal-ws/`), 8446 and 8447, plus the Funnel on
10000 that publishes only the receive-only Meta webhook (host loopback 13481),
and must preserve every other handler, especially the panel on 443. Nothing
else of Dench is public. Containers get no Docker socket,
host networking or Tailscale state. Publish only after the owner password is
set. An owner's changed password must survive restarts.

The `computer` service is the agents' desktop (image `hermes-dench:computer-<commit>`
from the same GHCR package). Its reference keeps the tag before the digest
(`hermes-dench:computer-<commit>@sha256:...`) so that `umbrel-apps.sh bump`,
which rewrites every `hermes-dench@sha256:`, never swaps it for the app image;
update it by hand only when `docker/computer` changes. It must stay off the `default`
network (only `computer_control`, internal, and `computer_egress`), keep its
capability list and `mem_limit`, and keep `computer-homes/` and the control
token out of the backup. `pre-start` creates the token and the homes folder.

Manual copies go in `backups-manuais/`, next to `data/`, never inside it:
`whatsapp-init` copies all of `data/` on every update, so a copy in there is
copied again each time and slows down and fills every update. Umbrel leaves the
folder alone when it updates the app, and it stays in the Umbrel backup on
purpose: do not add it to `backupIgnore` without asking the owner. Uninstalling
deletes it.

`whatsapp-init` runs `pre-migrate-snapshot.mjs take` before anything that
migrates and `confirm` after it; keep that order, keep the `healthcheck` of `app`
on `tools/server/health.mjs`, which is what records a version as good, and keep `snapshots/` mounted
only there, outside `data/` and in `backupIgnore`. A hook that starts writing a
new file inside `data/` can make the copy fail or be unreadable to UID 1000: add
it to `EXCLUDES` in that command, or give it to UID 1000. Package and image are
published together (README, Publishing order).

Validate with `bash -n gx-dench/exports.sh gx-dench/hooks/*`
and `docker compose config`. An image update
pins the new digest and bumps `version` in both manifests. Verify on the real
Umbrel: install state, `integration-status`, TLS, owner login, WhatsApp UI,
app-only restart. Never uninstall to debug: it deletes app data.
