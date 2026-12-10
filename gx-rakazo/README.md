# Rakazo on Umbrel

This package runs the **web version** of [Rakazo](https://github.com/guivarelaxp/rakazo)
using official upstream multi-arch images (`ghcr.io/elie222/rakazo/app` and
`ghcr.io/elie222/rakazo/computer`, pinned by digest) on umbrelOS. Nothing is
compiled on the Umbrel, and the desktop app is not packaged here.

## Access

Install from **Guilherme Apps** while the Tailscale app is running and signed in.
The `post-start` hook publishes this app on the existing Tailscale node only:

| HTTPS port | Backend (host loopback) | Use |
|-----------:|-------------------------|-----|
| 8470 | 127.0.0.1:13470 | Rakazo web UI, API/RPC proxy and noVNC screen proxy |

Open `https://YOUR-UMBREL-NAME.ts.net:8470` from a Tailscale-connected device.
The panel's port 443 and other Serve mappings (`gx-dench`, `gx-fleet`, etc.) are
preserved; a port already used by another service makes the hook fail instead of
taking it over. No public internet endpoint is created and nothing is published
on the LAN.

The initial owner account is `dono@rakazo.local` (also listed in
`RAKAZO_ADMIN_EMAILS`). Umbrel shows the initial password, derived from the
private per-app seed. It is bootstrapped once with `SIGNUPS_ENABLED=false`;
later starts never reset a password changed inside Rakazo.

## Configuration and models

Edit `data/configuration/app.env` (never `rakazo.env`, which is refreshed on
every start) to add provider keys (e.g. `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`) or override limits, then restart the app. You can also connect
model providers and subscriptions directly in the UI under **Settings → Models**.

## Start sequence

1. `pre-start` creates `data/{postgres,appdata,webassets,configuration}`, sets
   UID `1000:1000` ownership on `appdata` and `webassets`, writes
   `configuration/app.env` once (Tailscale origin, closed signups, conservative
   bot-computer limits) and copies it to `rakazo.env` (`chmod 600`).
2. `postgres` becomes healthy, `data-init` fixes `/data` ownership, `migrate`
   applies Prisma migrations as the owner role, `computer` ensures the pinned
   bot-computer image is cached, and `supervisor`, `api`, `worker`, `web` start.
3. `post-start` waits for `gx-rakazo_api_1` (`healthy`) and `127.0.0.1:13470`,
   bootstraps `dono@rakazo.local` once via `bootstrap-owner.js`, and publishes
   Tailscale Serve on HTTPS port `8470`.

`data/integration-status` must say `ready`; `data/public-url` gives the address.

## Bot computers and memory budget

Only the `supervisor` container mounts `/var/run/docker.sock` (no host port;
token-protected). `api`, `worker`, `web`, and `postgres` never receive the
Docker socket.

Default limits in `configuration/app.env` are tuned for a 15 GiB Umbrel host
running alongside `gx-dench`:

- `RAKAZO_COMPUTER_MEMORY=1536m` (`RAKAZO_COMPUTER_SWAP=0`)
- `RAKAZO_COMPUTER_CPUS=2`
- `SANDBOX_MAX_COMPUTERS_PER_USER=1` and `SANDBOX_MAX_COMPUTERS_PER_SPACE=1`
- `SANDBOX_IDLE_MS=900000` (15 minutes idle auto-stop)

Avoid running Machines VMs (Windows/Android) at the same time as an active
Rakazo bot computer on a 15 GiB host.

## Updates and backups

An update pins new image digests and bumps `version` in `umbrel-app.yml` and
`umbrel-app.yml.template`. Stop the app and back up `data/` before updating.
Uninstalling deletes app data.
