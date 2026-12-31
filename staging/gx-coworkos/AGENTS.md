# CoworkOS Umbrel package (staging)

This directory lives **outside the active Umbrel catalog** (`staging/gx-coworkos/`)
until the two real CoworkOS GHCR image digests
(`ghcr.io/guivarelaxp/coworkos:<sha>@sha256:...` and
`ghcr.io/guivarelaxp/coworkos:computer-<sha>@sha256:...`) are published.
Do not move it into the repository root with placeholders, mutable tags, or
reused `gx-dench` digests.

`gx-coworkos` is a **new installation**, never an in-place update of `gx-dench`.
App source links point to `guivarelaxp/denchclaw-crm`; this store lives at
`guivarelaxp/umbrel-apps`. `gx-dench/` remains untouched.

## Rules

- Materialize only via `node staging/gx-coworkos/materialize.mjs --app-digest ... --computer-digest ... --commit ... --version ... --out gx-coworkos`.
- `pre-start` creates `app.env` (`COWORKOS_*`, `dono@coworkos.local`) **only** on a
  fresh install. Migrated `gx-dench` instances keep their existing `app.env`,
  owner email/password, secrets, WorkOS configuration and values untouched.
- `post-start` sets the initial password only when `owner-password-initialized`
  is absent, preserves panel port 443 and other Tailscale Serve handlers, and
  keeps `computer` isolated off `default` (`computer_control` internal with
  `coworkosctl` + `computer_egress`).
- `scripts/migrate-from-gx-dench.sh` migrates directly from `gx-dench` (no
  intermediate step or alias), has NO production bypass env vars, fails closed
  without Docker/flock access, requires ALL `gx-dench_*`/`gx-coworkos_*`
  containers stopped, validates `app.env` (login trio, `https://` URL, no
  divergent key collisions) and owner evidence (local marker or WorkOS keys),
  rejects critical symlinks, promotes `workspace/.hermes-dench` →
  `workspace/.coworkos` and renames `HERMES_DENCH_*` → `COWORKOS_*` keys inside
  the copy only, streams files in 1 MiB chunks with SHA-256 + stability checks,
  uses non-destructive rollback (`os.rename` to `.rolled-back-<UTC>-<pid>`,
  never `rm -rf`), and never deletes or modifies `gx-dench`.
- `materialize.mjs` requires distinct, immutable SHA-256 digests and requires
  `--version` to carry the exact 8-char prefix of `--commit`.
- Validate with `bash -n`, `docker compose config` (against a temp materialized
  copy), and `node --test staging/gx-coworkos/tests/gx-coworkos.test.mjs`.
