# CoworkOS on Umbrel (Staging Package)

Package staging for `gx-coworkos` ("Build better relationships."), prepared
outside the active Guilherme Apps catalog until both real
`ghcr.io/guivarelaxp/coworkos` digests (`:<sha>@sha256:...` and
`:computer-<sha>@sha256:...`) are published. App source lives at
`guivarelaxp/denchclaw-crm`; store repository is `guivarelaxp/umbrel-apps`.

`gx-coworkos` installs alongside `gx-dench` as a **new app** — never as an
update that overwrites `gx-dench`. The `gx-dench` package remains intact.

## Materialization (at publish time)

Once CoworkOS CI publishes the app and computer images:

```bash
node staging/gx-coworkos/materialize.mjs \
  --app-digest sha256:<APP_DIGEST> \
  --computer-digest sha256:<COMPUTER_DIGEST> \
  --commit <40-hex-commit-sha> \
  --version YYYY.MM.DD-<8hex> \
  --out gx-coworkos
```

The materializer rejects mutable tags, unpinned references, malformed/identical
digests, unresolved placeholders, and the legacy `gx-dench` digests.

## Direct offline migration order from `gx-dench` (no uninstall)

**Never uninstall `gx-dench`** — uninstalling deletes app data. The migration
script migrates directly from `gx-dench` to `gx-coworkos`, requires an **absent
or strictly empty** destination directory, and will never run over an
already-installed active `gx-coworkos`.

1. Stop `gx-dench` completely (all `gx-dench_*` containers stopped, no
   `.server-host.lock`, no `postmaster.pid`, `integration-status` = `stopped`).
   Running via SSH without Docker access fails closed by design — run on the
   Umbrel host with Docker access.
2. Validate preconditions without writing:
   ```bash
   bash staging/gx-coworkos/scripts/migrate-from-gx-dench.sh \
     --from /path/to/app-data/gx-dench \
     --to /path/to/app-data/gx-coworkos \
     --dry-run
   ```
3. Migrate **before** installing/starting `gx-coworkos` (origin `gx-dench` is
   never modified or deleted):
   ```bash
   bash staging/gx-coworkos/scripts/migrate-from-gx-dench.sh \
     --from /path/to/app-data/gx-dench \
     --to /path/to/app-data/gx-coworkos
   ```
   - Validates `app.env` (login trio, `https://` `PUBLIC_URL`, no divergent
     `HERMES_DENCH_*`/`COWORKOS_*` collisions) and owner evidence
     (`data/owner-password-initialized` for `local`, or
     `WORKOS_CLIENT_ID` + `WORKOS_API_KEY` for `workos`).
   - Streams all preserved trees (`browser-keys`, `data/instance`, `data/home`,
     `data/configuration`, `data/owner-password-initialized`,
     `data/pre-migrate-snapshot.json`, `observability`, `computer-homes`,
     `backups-manuais`, `snapshots`) in 1 MiB chunks with SHA-256 + stability
     verification.
   - Inside the `gx-coworkos` copy only: promotes `workspace/.hermes-dench` →
     `workspace/.coworkos` (with `.migrated-from`) and renames `HERMES_DENCH_*`
     → `COWORKOS_*` key names in `app.env`/`coworkos.env` without changing any
     secret value, WorkOS configuration, URL, port or permission.
4. Only after migration succeeds, install/start `gx-coworkos` pointing to the
   prepared `gx-coworkos` app-data directory. (If Umbrel pre-creates an empty
   directory, the script allows an absent or strictly empty non-symlink target
   and refuses any non-empty directory.)
5. **Non-destructive rollback** (refuses running `gx-coworkos` or uncertain
   status; preserves the **entire** migrated copy including any post-migration
   data in `<target>.rolled-back-<UTC>-<pid>`; never deletes data and never
   touches `gx-dench`):
   ```bash
   bash staging/gx-coworkos/scripts/migrate-from-gx-dench.sh \
     --rollback \
     --to /path/to/app-data/gx-coworkos
   ```
   After rollback, restart `gx-dench` safely.

## Ports and isolation

Same private Tailscale HTTPS layout as `gx-dench` (use only after stopping
`gx-dench`), preserving panel port 443:
- `8460` → `127.0.0.1:13460` (CoworkOS, `/terminal-ws/` → `13461`)
- `8446` → `127.0.0.1:13446` (CoworkOS WhatsApp UI)
- `8447` → `127.0.0.1:13447` (CoworkOS WhatsApp API)
- Funnel `10000` → `127.0.0.1:13481` (receive-only Meta webhook)

`derive_entropy` in `exports.sh` only sets the initial owner password for a
fresh install; migrated instances preserve `owner-password-initialized` and
their existing password/secrets.
