# Rakazo Umbrel package

Packages the upstream Rakazo web stack (`ghcr.io/elie222/rakazo/app` and
`ghcr.io/elie222/rakazo/computer`, pinned by digest); do not modify Rakazo
application code here. `umbrel-app.yml.template` renders the initial owner
password; `exports.sh` derives all runtime secrets with Umbrel's
`derive_entropy`. Never commit runtime secrets, Umbrel seeds, tokens or private
keys.

Native `hooks/` run on the Umbrel host. They manage only Tailscale Serve port
8470 (`http://127.0.0.1:13470`) and must preserve every other handler,
especially the panel on 443 and `gx-dench` on 8460/8446/8447/10000. Only the
`supervisor` container may mount `/var/run/docker.sock` (no published port);
`api`, `worker`, `web` and `postgres` must never receive the Docker socket, host
networking or Tailscale state. The web service name MUST remain `web` so
`supervisor` attaches it to isolated per-bot computer networks.

Publish HTTPS only after `api` is healthy, `web` responds and the initial owner
account (`dono@rakazo.local`) exists. An owner's changed password must survive
restarts.

Validate with `bash -n gx-rakazo/exports.sh gx-rakazo/hooks/*`, `docker compose
config` with synthetic exports and an `app_proxy` override, and isolated real
Docker runtime testing (migrations, `bootstrap-owner`, login, bot computer
provisioning and restart persistence) before publishing. An image update pins
the new digests and bumps `version` in both manifests. Never uninstall on the
production Umbrel to debug: it deletes app data.
