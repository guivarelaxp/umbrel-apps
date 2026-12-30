# Forge on Umbrel (Staging Package)

Package staging for `gx-forge`, prepared outside the active Guilherme Apps
catalog until both real `ghcr.io/guivarelaxp/forge` digests are published.

`gx-forge` installs alongside `gx-dench` as a **new app** — never as an update
that overwrites `gx-dench`. The `gx-dench` package remains intact.

## Materialization (at publish time)

Once Forge's CI publishes the app and computer images:

```bash
node staging/gx-forge/materialize.mjs \
  --app-digest sha256:<APP_DIGEST> \
  --computer-digest sha256:<COMPUTER_DIGEST> \
  --commit <40-hex-commit-sha> \
  --version YYYY.MM.DD-<8hex> \
  --out gx-forge
```

The materializer rejects mutable tags, malformed/identical digests, unresolved
placeholders, and the legacy `gx-dench` digests.

## Offline migration from `gx-dench`

1. Stop `gx-dench` completely (no running container, no `.server-host.lock`,
   `integration-status` must not be `ready`/`starting`).
2. Preview:
   ```bash
   bash staging/gx-forge/scripts/migrate-from-gx-dench.sh \
     --from /path/to/app-data/gx-dench \
     --to /path/to/app-data/gx-forge \
     --dry-run
   ```
3. Migrate (origin `gx-dench` is never modified or deleted):
   ```bash
   bash staging/gx-forge/scripts/migrate-from-gx-dench.sh \
     --from /path/to/app-data/gx-dench \
     --to /path/to/app-data/gx-forge
   ```
   Preserves `data/instance`, `data/home`, `data/configuration` (secrets
   verbatim), `data/owner-password-initialized`, `data/pre-migrate-snapshot.json`,
   `observability`, `computer-homes`, `backups-manuais`, `snapshots`, real
   permissions, timestamps and symlinks, with full SHA-256 verification before
   atomic publication.
4. Rollback (only removes the migrated copy written by this script; `gx-dench`
   stays intact and ready to restart):
   ```bash
   bash staging/gx-forge/scripts/migrate-from-gx-dench.sh \
     --rollback \
     --to /path/to/app-data/gx-forge
   ```

## Ports and isolation

Same private Tailscale HTTPS layout as `gx-dench`, preserving panel port 443:
- `8460` → `127.0.0.1:13460` (Forge, `/terminal-ws/` → `13461`)
- `8446` → `127.0.0.1:13446` (Forge WhatsApp UI)
- `8447` → `127.0.0.1:13447` (Forge WhatsApp API)
- Funnel `10000` → `127.0.0.1:13481` (receive-only Meta webhook)

`derive_entropy` in `exports.sh` only sets the initial owner password for a
fresh install; migrated instances preserve `owner-password-initialized` and
their existing password/secrets.
