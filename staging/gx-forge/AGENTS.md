# Forge Umbrel package (staging)

This directory lives **outside the active Umbrel catalog** (`staging/gx-forge/`)
until the two real Forge GHCR image digests (`ghcr.io/guivarelaxp/forge@sha256:...`
and `ghcr.io/guivarelaxp/forge:computer-<sha>@sha256:...`) are published.
Do not move it into the repository root with placeholders, mutable tags, or
reused `gx-dench` digests.

`gx-forge` is a **new installation**, never an in-place update of `gx-dench`.
`gx-dench/` remains untouched.

## Rules

- Materialize only via `node staging/gx-forge/materialize.mjs --app-digest ... --computer-digest ... --commit ... --version ... --out gx-forge`.
- `pre-start` creates `app.env` (`FORGE_*`, `dono@forge.local`) **only** on a
  fresh install. Migrated `gx-dench` instances keep their existing `app.env`,
  owner email/password, secrets and `HERMES_DENCH_*` values untouched.
- `post-start` sets the initial password only when `owner-password-initialized`
  is absent, preserves panel port 443 and other Tailscale Serve handlers, and
  keeps `computer` isolated off `default` (`computer_control` internal with
  `forgectl` + `computer_egress`).
- `scripts/migrate-from-gx-dench.sh` requires `gx-dench` stopped, copies to a
  private staging directory, verifies every file's size and SHA-256 plus
  symlink targets, refuses destination conflicts and incomplete copies,
  supports explicit `--rollback`, and never deletes or modifies `gx-dench`.
- Validate with `bash -n`, `docker compose config` (against a temp materialized
  copy), and `node --test staging/gx-forge/tests/gx-forge.test.mjs`.
