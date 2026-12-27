# Dench on Umbrel

This package runs the Dench server image (`ghcr.io/guivarelaxp/hermes-dench`,
pinned by digest) on umbrelOS. It is built by the `Imagem do servidor` workflow
of the Dench repository from `docker/server/Dockerfile`; nothing is compiled on
the Umbrel.

## Access

Install from Guilherme Apps while the Tailscale app is running and signed in.
The `post-start` hook publishes this app on the existing Tailscale node only:

| HTTPS port | Backend (host loopback) | Use |
|-----------:|-------------------------|-----|
| 8460 | 127.0.0.1:13460 | Dench (and `/terminal-ws/` → 13461) |
| 8446 | 127.0.0.1:13446 | WhatsApp UI |
| 8447 | 127.0.0.1:13447 | WhatsApp API |

Open `https://YOUR-UMBREL-NAME.ts.net:8460` from a Tailscale-connected device.
The panel's port 443 and other Serve mappings are preserved; a port already
used by another service makes the hook fail instead of taking it over. No
public internet endpoint is created and nothing is published on the LAN.

The owner is `dono@dench.local`. Umbrel shows the initial password, derived
from the private per-app seed. It is set once; later starts never reset a
password changed in Dench, so Umbrel's shown password may become outdated.

## Start sequence

1. `pre-start` creates `data/{home,instance,configuration}` and `snapshots/` for UID 1000 and,
   once, `configuration/app.env` (login, audit, owner, public URL). It refuses
   to start if the Tailscale address no longer matches that file, and copies it
   to `dench.env`, the file Compose reads. `dench.env` ships empty because
   Umbrel pulls images before any hook runs; never edit it, edit the master.
2. `whatsapp-init` (same image, app stopped) copies the data when the version is
   new, then installs the WhatsApp stack on the first start; afterwards it
   prepares the functions cache and applies only new WhatsApp migrations through
   the canonical ledger. Failure keeps Dench down.
3. `app` starts the supervisor; `post-start` waits for `/api/system/health`,
   sets the owner password once and publishes the Tailscale ports.

`data/integration-status` must say `ready`; `data/public-url` gives the address.

## Optional web telemetry

Only the app mounts `observability/` read-only at `/run/secrets`. To opt in,
provision `observability/dench-datacat.key` privately on the host (UID 1000,
mode 0600) and restart the app. The directory is excluded from backups.
Without the key the web server runs without exporting telemetry. To disable
collection, move the key out of the directory and restart the app.

## Updates and backups

An update pins a new image digest here and bumps the version. Umbrel stops the
app, pulls the image and starts it. On the first start of each version,
`whatsapp-init` copies and verifies all of `data/` before migrating:

- The copy always holds `instance/`, `configuration/` (`app.env`) and `home/`
  (CLI logins): the previous version needs the three to run again. Left out:
  rebuildable caches, the computer credential, and the files the hooks rewrite
  on every start. `computer-homes/` is outside `data/` and is not copied.
- Copies live in `snapshots/`, private to UID 1000, mounted only by
  `whatsapp-init` and ignored by the Umbrel backup. 3 are kept, plus any with a
  `.keep` file inside; one goes only after the new one is verified.
- Room: each copy takes about as much as `data/`. An update briefly holds 4, or 5
  when the previous update left a `maybe-migrated` copy (see below), so plan for
  5 times `data/` besides the data itself. Copies with `.keep`, damaged ones and
  ones with foreign files inside never go by themselves and come on top.
- A version counts as good only after the container's health check passes and the
  app finished its own migrations; nobody has to open Dench. One of the 3 copies
  is always the newest made from a good version or from one that did not have this
  command yet, however many versions fail after it. `list` shows them as
  `"origin":"healthy"` and `"origin":"unrecorded"`.
- No verified copy, no update: with too little space (data size plus 512 MiB),
  the app or the database still running, or a failed check, nothing migrates and
  the app stays down. `docker logs gx-dench_whatsapp-init_1` says why. Data and
  earlier copies stay untouched.
- If a migration fails, the next start reuses the copy already made. If that copy
  no longer verifies, a new one is made and marked `maybe-migrated`; it never
  replaces a good one, and the broken one is left for you to remove. A restart of
  the same version and a fresh install make none.
- Copies you make by hand go in `backups-manuais/`, next to `data/`, never inside
  it: everything in `data/` is copied again on each update.

There is no automatic rollback. To go back, follow "Voltar para uma cópia no
Umbrel" in `docs/SERVER_DEPLOYMENT.md` of the Dench repository: restore a copy
into an empty folder, swap the folders, and put back the whole previous
`docker-compose.yml`, not only its digest.

The copies share the disk with the data. They do not replace an external backup.
Uninstalling deletes app data.

## Publishing order

`whatsapp-init` calls `tools/server/pre-migrate-snapshot.mjs`, which images up to
`84d6d709` do not have; with one of them the app does not start.

1. Merge the Dench change and let `Imagem do servidor` publish the image.
2. Check that the image has the command:
   `docker run --rm --entrypoint ls <image> tools/server/pre-migrate-snapshot.mjs`.
3. Merge this package together with the new digest and `version`, in one commit.
   Never merge it alone: a new install would pair it with the old image.

Before the first update, compare the size of `data/` with the free disk space.

## Limits

The Linux server controller (`deploy-server.mjs`: systemd timers, update from
Settings) is not used here; Settings ›
Atualizações shows the updater as not installed. WhatsApp Web devices are
paired by QR inside Dench.
