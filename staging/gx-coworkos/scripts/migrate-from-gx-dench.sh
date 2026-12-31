#!/usr/bin/env bash
# Safe offline migration from a stopped gx-dench Umbrel app directory to a new
# gx-coworkos app directory. Never deletes or alters gx-dench. Never prints secret
# values. Fails closed on missing/failing Docker, running writers, critical
# symlinks, partial sources, env collisions, incomplete copies, or conflicts.
# Rollback is strictly non-destructive (preserves the entire migrated copy).
set -euo pipefail
umask 077

MODE="migrate"
SRC=""
DST=""
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage:
  migrate-from-gx-dench.sh --from <gx-dench-dir> --to <gx-coworkos-dir> [--dry-run]
  migrate-from-gx-dench.sh --rollback --to <gx-coworkos-dir>

Requirements:
  - Docker CLI access to confirm all gx-dench / gx-coworkos writers are stopped
    (fails closed if docker is missing or unreachable).
  - Source must contain data/{instance,home,configuration}, valid app.env
    (CONTROL_PLANE=1, MULTI_TENANCY=1, AUTH_REQUIRED=1, AUDIT=1, non-empty
    OWNER_EMAIL, https PUBLIC_URL, no duplicate/colliding keys), and owner
    evidence (data/owner-password-initialized for local auth, or
    WORKOS_CLIENT_ID + WORKOS_API_KEY for workos).
  - Destination must be absent or strictly empty for migration.
  - Rollback preserves the ENTIRE destination directory (including any data
    written after migration) by moving it to a timestamped archive folder.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) SRC="$2"; shift 2 ;;
    --to) DST="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --rollback) MODE="rollback"; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "gx-coworkos migrate: unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -n "${DST}" ]] || { echo "gx-coworkos migrate: --to is required" >&2; exit 2; }
MARKER_NAME=".gx-coworkos-migration.json"

PRESERVED_PATHS=(
  "browser-keys"
  "data/instance"
  "data/home"
  "data/configuration"
  "data/owner-password-initialized"
  "data/pre-migrate-snapshot.json"
  "observability"
  "computer-homes"
  "backups-manuais"
  "snapshots"
)

assert_no_running_containers() {
  local pattern="$1"
  local label="$2"
  if ! command -v docker >/dev/null 2>&1; then
    echo "gx-coworkos migrate: docker CLI is unavailable; cannot confirm ${label} stopped (failing closed)." >&2
    exit 1
  fi
  local running
  if ! running="$(docker ps --format '{{.Names}}' 2>&1)"; then
    echo "gx-coworkos migrate: docker ps failed; cannot confirm ${label} stopped (failing closed)." >&2
    exit 1
  fi
  local hit
  hit="$(printf '%s\n' "${running}" | grep -E "${pattern}" || true)"
  if [[ -n "${hit}" ]]; then
    echo "gx-coworkos migrate: running container(s) detected for ${label}: ${hit//$'\n'/, }; stop all writers first." >&2
    exit 1
  fi
}

assert_lock_stopped() {
  local lock_path="$1"
  local label="$2"
  if [[ -L "${lock_path}" ]]; then
    echo "gx-coworkos migrate: critical lock path is a symlink (${lock_path}); refusing." >&2
    exit 1
  fi
  if [[ -e "${lock_path}" ]]; then
    if ! command -v flock >/dev/null 2>&1; then
      echo "gx-coworkos migrate: flock unavailable; cannot verify lock ${lock_path} for ${label} (failing closed)." >&2
      exit 1
    fi
    if ! flock --nonblock --no-fork "${lock_path}" true; then
      echo "gx-coworkos migrate: active lock detected at ${lock_path}; stop ${label} first." >&2
      exit 1
    fi
  fi
}

assert_no_postmaster_pid() {
  local dir="$1"
  local label="$2"
  if [[ -d "${dir}/data/instance/whatsapp-native" ]]; then
    local pidfile
    pidfile="$(find "${dir}/data/instance/whatsapp-native" -maxdepth 4 -name postmaster.pid -print -quit 2>/dev/null || true)"
    if [[ -n "${pidfile}" ]]; then
      echo "gx-coworkos migrate: database lock file present (${pidfile}); stop Postgres for ${label} first." >&2
      exit 1
    fi
  fi
}

assert_status_stopped() {
  local dir="$1"
  local label="$2"
  local require_present="$3"
  local status_file="${dir}/data/integration-status"
  if [[ -L "${status_file}" ]]; then
    echo "gx-coworkos migrate: critical status file is a symlink (${status_file}); refusing." >&2
    exit 1
  fi
  if [[ ! -f "${status_file}" ]]; then
    if [[ "${require_present}" == "1" ]]; then
      echo "gx-coworkos migrate: missing ${status_file}; cannot confirm ${label} is stopped." >&2
      exit 1
    fi
    return 0
  fi
  local value
  if ! value="$(tr -d '[:space:]' < "${status_file}")"; then
    echo "gx-coworkos migrate: unreadable ${status_file}; refusing." >&2
    exit 1
  fi
  case "${value}" in
    stopped|failed) ;;
    ready|starting)
      echo "gx-coworkos migrate: ${label} integration-status is '${value}'; stop ${label} before proceeding." >&2
      exit 1
      ;;
    *)
      echo "gx-coworkos migrate: uncertain ${label} integration-status '${value}'; refusing." >&2
      exit 1
      ;;
  esac
}

if [[ "${MODE}" == "rollback" ]]; then
  if [[ -L "${DST}" || ! -d "${DST}" ]]; then
    echo "gx-coworkos rollback: target is not a real directory: ${DST}" >&2
    exit 1
  fi
  DST="$(cd "${DST}" && pwd -P)"
  marker="${DST}/${MARKER_NAME}"
  if [[ -L "${marker}" || ! -f "${marker}" ]]; then
    echo "gx-coworkos rollback: missing or symlinked ${MARKER_NAME}; refusing to touch an unowned directory." >&2
    exit 1
  fi
  state="$(jq -r '.state // empty' "${marker}" 2>/dev/null || true)"
  src_recorded="$(jq -r '.sourcePath // empty' "${marker}" 2>/dev/null || true)"
  if [[ "${state}" != "complete" || -z "${src_recorded}" ]]; then
    echo "gx-coworkos rollback: invalid migration marker; refusing." >&2
    exit 1
  fi
  if [[ ! -d "${src_recorded}" || -L "${src_recorded}" ]]; then
    echo "gx-coworkos rollback: recorded origin ${src_recorded} missing or symlinked; refusing rollback." >&2
    exit 1
  fi
  # Refuse active or uncertain gx-coworkos instance before moving anything.
  assert_no_running_containers '^gx-coworkos_' 'gx-coworkos'
  assert_lock_stopped "${DST}/data/.server-host.lock" 'gx-coworkos'
  assert_lock_stopped "${DST}/data/instance/.server-host.lock" 'gx-coworkos'
  assert_no_postmaster_pid "${DST}" 'gx-coworkos'
  assert_status_stopped "${DST}" 'gx-coworkos' '0'

  # Non-destructive rollback: atomically preserve the ENTIRE DST directory
  # (including any files created after migration) without deleting a single byte.
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  archive="${DST}.rolled-back-${ts}-$$"
  if [[ -e "${archive}" || -L "${archive}" ]]; then
    echo "gx-coworkos rollback: archive target already exists (${archive}); refusing overwrite." >&2
    exit 1
  fi
  python3 - "${DST}" "${archive}" <<'PY'
import os, sys
src, dst = sys.argv[1:3]
if os.path.lexists(dst):
    raise SystemExit(f"gx-coworkos rollback: archive target already exists ({dst}); refusing overwrite.")
os.rename(src, dst)
PY
  echo "gx-coworkos rollback: preserved entire migrated copy at ${archive}; origin ${src_recorded} remains intact."
  exit 0
fi

# --- MIGRATE MODE ---
[[ -n "${SRC}" ]] || { echo "gx-coworkos migrate: --from is required" >&2; exit 2; }
if [[ -L "${SRC}" || ! -d "${SRC}" ]]; then
  echo "gx-coworkos migrate: source must be a real directory (not a symlink): ${SRC}" >&2
  exit 1
fi
SRC="$(cd "${SRC}" && pwd -P)"
DST_PARENT="$(dirname "${DST}")"
DST_BASE="$(basename "${DST}")"
if [[ ! -d "${DST_PARENT}" ]]; then
  echo "gx-coworkos migrate: destination parent does not exist: ${DST_PARENT}" >&2
  exit 1
fi
DST="$(cd "${DST_PARENT}" && pwd -P)/${DST_BASE}"

if [[ "${SRC}" == "${DST}" || "${DST}" == "${SRC}/"* || "${SRC}" == "${DST}/"* ]]; then
  echo "gx-coworkos migrate: source and destination must not overlap" >&2
  exit 1
fi

# 1. Confirm ALL writers are stopped (fail closed on missing/failing Docker or flock).
assert_no_running_containers '^gx-(dench|coworkos)_' 'gx-dench/gx-coworkos'
assert_lock_stopped "${SRC}/data/.server-host.lock" 'gx-dench'
assert_lock_stopped "${SRC}/data/instance/.server-host.lock" 'gx-dench'
assert_no_postmaster_pid "${SRC}" 'gx-dench'
assert_status_stopped "${SRC}" 'gx-dench' '1'

# 2. Check destination safety / idempotent repeat.
DST_EXISTS_EMPTY=0
if [[ -e "${DST}" || -L "${DST}" ]]; then
  if [[ -L "${DST}" || ! -d "${DST}" ]]; then
    echo "gx-coworkos migrate: destination conflict (not a real directory): ${DST}" >&2
    exit 1
  fi
  if [[ -f "${DST}/${MARKER_NAME}" && ! -L "${DST}/${MARKER_NAME}" ]]; then
    existing_state="$(jq -r '.state // empty' "${DST}/${MARKER_NAME}" 2>/dev/null || true)"
    existing_src="$(jq -r '.sourcePath // empty' "${DST}/${MARKER_NAME}" 2>/dev/null || true)"
    if [[ "${existing_state}" == "complete" && "${existing_src}" == "${SRC}" ]]; then
      python3 - "${DST}" "${MARKER_NAME}" <<'PY'
import json, os, re, sys

dst, marker_name = sys.argv[1:3]
for rel_dir in ("data", "data/instance", "data/home", "data/configuration"):
    p = os.path.join(dst, rel_dir)
    if os.path.islink(p) or not os.path.isdir(p):
        raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: missing or symlinked {rel_dir} at {dst}")
ws_dir = os.path.join(dst, "data", "instance", "workspace")
if os.path.lexists(ws_dir) and (os.path.islink(ws_dir) or not os.path.isdir(ws_dir)):
    raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: workspace is not a real directory at {dst}")
with open(os.path.join(dst, marker_name), "r", encoding="utf-8") as mf:
    marker = json.load(mf)
if marker.get("workspacePromoted"):
    canon = os.path.join(ws_dir, ".coworkos")
    if os.path.islink(canon) or not os.path.isdir(canon):
        raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: missing promoted workspace/.coworkos at {dst}")

env_path = os.path.join(dst, "data", "configuration", "app.env")
coworkos_env_path = os.path.join(dst, "coworkos.env")
for p in (env_path, coworkos_env_path):
    if os.path.islink(p) or not os.path.isfile(p):
        raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: missing or symlinked {os.path.relpath(p, dst)} at {dst}")

values = {}
with open(env_path, "r", encoding="utf-8") as ef:
    for idx, raw in enumerate(ef, 1):
        line = raw.rstrip("\r\n")
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if "=" not in line:
            raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: malformed app.env line {idx}")
        key, val = line.split("=", 1)
        key = key.strip()
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: invalid key on app.env line {idx}")
        if key in values:
            raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: duplicate key {key} in app.env")
        values[key] = val.strip()

for key in sorted(values):
    if key.startswith("HERMES_DENCH_"):
        canon = "COWORKOS_" + key[len("HERMES_DENCH_"):]
        if canon in values and values[canon] != values[key]:
            raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: divergent {key}/{canon} in app.env")

def eff(suffix):
    canon = "COWORKOS_" + suffix
    legacy = "HERMES_DENCH_" + suffix
    return values[canon] if canon in values else values.get(legacy, "")

for suffix in ("CONTROL_PLANE", "MULTI_TENANCY", "AUTH_REQUIRED", "AUDIT"):
    if eff(suffix) != "1":
        raise SystemExit(f"gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: app.env missing {suffix}=1")
if not eff("OWNER_EMAIL").strip():
    raise SystemExit("gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: app.env missing non-empty OWNER_EMAIL")
if not eff("PUBLIC_URL").startswith("https://"):
    raise SystemExit("gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: app.env missing https PUBLIC_URL")
provider = eff("AUTH_PROVIDER") or "local"
if provider == "local":
    owner_marker = os.path.join(dst, "data", "owner-password-initialized")
    if os.path.islink(owner_marker) or not os.path.isfile(owner_marker):
        raise SystemExit("gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: missing owner-password-initialized")
elif provider == "workos":
    if not values.get("WORKOS_CLIENT_ID") or not values.get("WORKOS_API_KEY"):
        raise SystemExit("gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: missing WorkOS credentials in app.env")
else:
    raise SystemExit("gx-coworkos migrate: INVALID_MIGRATED_DESTINATION: unsupported AUTH_PROVIDER")
PY
      echo "gx-coworkos migrate: already-migrated (${SRC} -> ${DST}); nothing duplicated."
      exit 0
    fi
  fi
  if [[ -n "$(ls -A "${DST}")" ]]; then
    echo "gx-coworkos migrate: destination conflict (non-empty without matching ${MARKER_NAME}): ${DST}" >&2
    exit 1
  fi
  DST_EXISTS_EMPTY=1
fi

# 3. Validate source structure & reject critical symlinks before staging.
for critical_dir in "data" "data/instance" "data/home" "data/configuration"; do
  p="${SRC}/${critical_dir}"
  if [[ -L "${p}" || ! -d "${p}" || ! -r "${p}" ]]; then
    echo "gx-coworkos migrate: missing, unreadable or symlinked required directory: ${p}" >&2
    exit 1
  fi
done
for optional_dir in "browser-keys" "observability" "computer-homes" "backups-manuais" "snapshots"; do
  p="${SRC}/${optional_dir}"
  if [[ -L "${p}" ]]; then
    echo "gx-coworkos migrate: critical optional directory is a symlink: ${p}" >&2
    exit 1
  fi
done
if [[ -e "${SRC}/data/instance/workspace" || -L "${SRC}/data/instance/workspace" ]]; then
  if [[ -L "${SRC}/data/instance/workspace" || ! -d "${SRC}/data/instance/workspace" ]]; then
    echo "gx-coworkos migrate: data/instance/workspace must be a real directory (not a symlink): ${SRC}/data/instance/workspace" >&2
    exit 1
  fi
fi
for critical_file in "data/configuration/app.env" "data/owner-password-initialized" "data/pre-migrate-snapshot.json"; do
  p="${SRC}/${critical_file}"
  if [[ -L "${p}" ]]; then
    echo "gx-coworkos migrate: critical file is a symlink: ${p}" >&2
    exit 1
  fi
done
app_env_src="${SRC}/data/configuration/app.env"
if [[ ! -f "${app_env_src}" || ! -r "${app_env_src}" ]]; then
  echo "gx-coworkos migrate: missing or unreadable ${app_env_src}; refusing incomplete migration." >&2
  exit 1
fi

# 4. Dry-run / preflight validation + streaming copy + verification + offline key/workspace promotion.
run_python_migration() {
  local staging_arg="$1"
  python3 - "${SRC}" "${staging_arg}" "${MARKER_NAME}" "${DRY_RUN}" "${PRESERVED_PATHS[@]}" <<'PY'
import hashlib, json, os, re, shutil, stat, sys
from datetime import datetime, timezone

src, staging, marker_name, dry_run_flag, *rel_paths = sys.argv[1:]
dry_run = dry_run_flag == "1"
CHUNK_BYTES = 1024 * 1024

def parse_env_strict(path):
    entries = []
    values = {}
    with open(path, "rb") as bf:
        raw_bytes = bf.read()
    env_sha = hashlib.sha256(raw_bytes).hexdigest()
    text = raw_bytes.decode("utf-8")
    for idx, raw in enumerate(text.splitlines(), 1):
        line = raw.rstrip("\r\n")
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            entries.append(("raw", line))
            continue
        if "=" not in line:
            raise RuntimeError(f"INVALID_APP_ENV: malformed line {idx} in app.env")
        key, val = line.split("=", 1)
        key = key.strip()
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            raise RuntimeError(f"INVALID_APP_ENV: invalid variable name on line {idx} in app.env")
        if key in values:
            raise RuntimeError(f"DUPLICATE_ENV_KEY: duplicate variable {key} on line {idx} in app.env; refusing ambiguous config.")
        values[key] = val.strip()
        entries.append(("kv", key, val))
    return entries, values, env_sha

def resolve_and_check_env(values):
    # Detect collisions between HERMES_DENCH_<X> and COWORKOS_<X> without logging secret values.
    for key in sorted(values):
        if key.startswith("HERMES_DENCH_"):
            canon = "COWORKOS_" + key[len("HERMES_DENCH_"):]
            if canon in values and values[canon] != values[key]:
                raise RuntimeError(f"ENV_COLLISION: {key} and {canon} have divergent values; resolve before migrating.")

    def effective(suffix):
        canon = "COWORKOS_" + suffix
        legacy = "HERMES_DENCH_" + suffix
        if canon in values:
            return values[canon]
        return values.get(legacy, "")

    # Enforce the FULL tools/server/config.mjs:53-56 contract for both local and workos.
    for suffix in ("CONTROL_PLANE", "MULTI_TENANCY", "AUTH_REQUIRED", "AUDIT"):
        if effective(suffix) != "1":
            raise RuntimeError(f"INVALID_LOGIN_CONFIG: server contract requires {suffix}=1.")
    if not effective("OWNER_EMAIL").strip():
        raise RuntimeError("INVALID_LOGIN_CONFIG: server contract requires non-empty OWNER_EMAIL.")

    # Validate PUBLIC_URL presence and scheme.
    pub = effective("PUBLIC_URL")
    if not pub or not pub.startswith("https://"):
        raise RuntimeError("INVALID_PUBLIC_URL: COWORKOS_PUBLIC_URL / HERMES_DENCH_PUBLIC_URL must be an https:// URL.")

    # Validate owner initialization evidence (never allow migration to reset owner).
    provider = effective("AUTH_PROVIDER") or "local"
    owner_marker = os.path.join(src, "data", "owner-password-initialized")
    if provider == "local":
        if os.path.islink(owner_marker) or not os.path.isfile(owner_marker):
            raise RuntimeError("OWNER_NOT_INITIALIZED: missing data/owner-password-initialized for local auth; refusing migration.")
    elif provider == "workos":
        if not values.get("WORKOS_CLIENT_ID") or not values.get("WORKOS_API_KEY"):
            raise RuntimeError("OWNER_NOT_INITIALIZED: workos auth requires WORKOS_CLIENT_ID and WORKOS_API_KEY in app.env.")
    else:
        raise RuntimeError("INVALID_AUTH_PROVIDER: unsupported auth provider in app.env.")

def transform_env_keys(entries):
    # Rename HERMES_DENCH_* -> COWORKOS_* key names ONLY; keep every secret value byte-identical.
    present_canon = {item[1] for item in entries if item[0] == "kv" and item[1].startswith("COWORKOS_")}
    out = []
    for item in entries:
        if item[0] == "raw":
            out.append(item[1])
            continue
        _, key, raw_val = item
        if key.startswith("HERMES_DENCH_"):
            canon = "COWORKOS_" + key[len("HERMES_DENCH_"):]
            if canon in present_canon:
                # Identical value already verified above; drop duplicate legacy key line.
                continue
            out.append(f"{canon}={raw_val}")
            present_canon.add(canon)
        else:
            out.append(f"{key}={raw_val}")
    return "\n".join(out) + "\n"

# Validate app.env and owner evidence first (pin SHA-256 of the exact validated bytes).
app_env_path = os.path.join(src, "data", "configuration", "app.env")
env_entries, env_values, env_sha = parse_env_strict(app_env_path)
resolve_and_check_env(env_values)

# Check workspace directory, conflict, and marker symlink BEFORE copying.
ws_root = os.path.join(src, "data", "instance", "workspace")
if os.path.lexists(ws_root) and (os.path.islink(ws_root) or not os.path.isdir(ws_root)):
    raise RuntimeError("WORKSPACE_CONFLICT: workspace must be a real directory (not a symlink).")
ws_legacy = os.path.join(ws_root, ".hermes-dench")
ws_canon = os.path.join(ws_root, ".coworkos")
if os.path.lexists(ws_legacy) and os.path.lexists(ws_canon):
    raise RuntimeError("WORKSPACE_CONFLICT: source has both workspace/.hermes-dench and workspace/.coworkos; refusing silent merge.")
if os.path.lexists(ws_legacy) and (os.path.islink(ws_legacy) or not os.path.isdir(ws_legacy)):
    raise RuntimeError("WORKSPACE_CONFLICT: workspace/.hermes-dench must be a real directory (not a symlink).")
if os.path.isdir(ws_legacy) and os.path.islink(os.path.join(ws_legacy, ".migrated-from")):
    raise RuntimeError("WORKSPACE_CONFLICT: workspace/.hermes-dench/.migrated-from is a symlink; refusing.")

if dry_run:
    print(f"gx-coworkos migrate: dry-run OK ({src})")
    sys.exit(0)

def hash_file_streaming(path):
    h = hashlib.sha256()
    size = 0
    with open(path, "rb") as f:
        while True:
            chunk = f.read(CHUNK_BYTES)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
    return size, h.hexdigest()

def copy_file_streaming(src_path, dst_path):
    h = hashlib.sha256()
    size = 0
    with open(src_path, "rb") as r, open(dst_path, "wb") as w:
        while True:
            chunk = r.read(CHUNK_BYTES)
            if not chunk:
                break
            w.write(chunk)
            h.update(chunk)
            size += len(chunk)
        w.flush()
        os.fsync(w.fileno())
    return size, h.hexdigest()

manifest = []
file_count = 0
total_bytes = 0
symlink_count = 0
dir_count = 0

def copy_and_record(rel):
    global file_count, total_bytes, symlink_count, dir_count
    src_path = os.path.join(src, rel)
    if not os.path.lexists(src_path):
        return
    dst_path = os.path.join(staging, rel)
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    st = os.lstat(src_path)
    if stat.S_ISDIR(st.st_mode):
        os.makedirs(dst_path, exist_ok=True)
        dir_count += 1
        manifest.append(("dir", rel, stat.S_IMODE(st.st_mode), st.st_uid, st.st_gid, st.st_ino, st.st_mtime_ns, 0, ""))
        for name in sorted(os.listdir(src_path)):
            copy_and_record(os.path.join(rel, name))
        os.chmod(dst_path, stat.S_IMODE(st.st_mode))
        os.utime(dst_path, (st.st_atime, st.st_mtime))
    elif stat.S_ISLNK(st.st_mode):
        target = os.readlink(src_path)
        os.symlink(target, dst_path)
        symlink_count += 1
        manifest.append(("symlink", rel, 0o777, st.st_uid, st.st_gid, st.st_ino, st.st_mtime_ns, 0, target))
    elif stat.S_ISREG(st.st_mode):
        size, digest = copy_file_streaming(src_path, dst_path)
        after = os.lstat(src_path)
        if after.st_ino != st.st_ino or after.st_size != st.st_size or after.st_mtime_ns != st.st_mtime_ns or size != st.st_size:
            raise RuntimeError(f"SOURCE_MODIFIED: {rel} changed during copy; stop all writers and retry.")
        os.chmod(dst_path, stat.S_IMODE(st.st_mode))
        os.utime(dst_path, (st.st_atime, st.st_mtime))
        if os.geteuid() == 0:
            os.chown(dst_path, st.st_uid, st.st_gid)
        file_count += 1
        total_bytes += size
        manifest.append(("file", rel, stat.S_IMODE(st.st_mode), st.st_uid, st.st_gid, st.st_ino, st.st_mtime_ns, size, digest))
    else:
        raise RuntimeError(f"UNSUPPORTED_ENTRY: special file in source: {rel}")

for rel in rel_paths:
    copy_and_record(rel)

# Verify EVERY copied entry against source manifest AND confirm source stability BEFORE promoting.
manifest_hash = hashlib.sha256()
for kind, rel, mode, uid, gid, ino, mtime_ns, size, expected in manifest:
    src_path = os.path.join(src, rel)
    dst_path = os.path.join(staging, rel)
    if not os.path.lexists(dst_path):
        raise RuntimeError(f"INCOMPLETE_COPY: missing {rel}")
    src_after = os.lstat(src_path)
    if src_after.st_ino != ino or src_after.st_mtime_ns != mtime_ns or (kind == "file" and src_after.st_size != size):
        raise RuntimeError(f"SOURCE_MODIFIED: {rel} changed before promotion; stop all writers and retry.")
    dst_st = os.lstat(dst_path)
    if kind == "dir":
        if not stat.S_ISDIR(dst_st.st_mode):
            raise RuntimeError(f"INCOMPLETE_COPY: expected dir {rel}")
        if os.geteuid() == 0:
            os.chown(dst_path, uid, gid)
    elif kind == "symlink":
        if not stat.S_ISLNK(dst_st.st_mode) or os.readlink(dst_path) != expected:
            raise RuntimeError(f"INCOMPLETE_COPY: symlink mismatch {rel}")
    else:
        if not stat.S_ISREG(dst_st.st_mode):
            raise RuntimeError(f"INCOMPLETE_COPY: expected file {rel}")
        actual_size, actual_digest = hash_file_streaming(dst_path)
        if actual_size != size or actual_digest != expected:
            raise RuntimeError(f"INCOMPLETE_COPY: size/SHA-256 mismatch at {rel}")
    manifest_hash.update(f"{kind}\0{rel}\0{mode}\0{size}\0{expected}\n".encode("utf-8"))

# Ensure validated app.env stayed byte-identical to what was copied before transforming.
_, copied_env_sha = hash_file_streaming(app_env_path)
if copied_env_sha != env_sha:
    raise RuntimeError("SOURCE_MODIFIED: data/configuration/app.env changed during migration; stop all writers and retry.")

# Offline rename of HERMES_DENCH_* -> COWORKOS_* KEY NAMES ONLY inside staging copy.
staged_app_env = os.path.join(staging, "data", "configuration", "app.env")
staged_coworkos_env = os.path.join(staging, "coworkos.env")
if os.path.islink(staged_app_env) or os.path.islink(staged_coworkos_env):
    raise RuntimeError("INCOMPLETE_COPY: staged env path unexpectedly became a symlink.")
transformed_env = transform_env_keys(env_entries)
with open(staged_app_env, "w", encoding="utf-8") as ef:
    ef.write(transformed_env)
    ef.flush()
    os.fsync(ef.fileno())
os.chmod(staged_app_env, 0o600)
if os.geteuid() == 0:
    st_env = os.lstat(app_env_path)
    os.chown(staged_app_env, st_env.st_uid, st_env.st_gid)
with open(staged_coworkos_env, "w", encoding="utf-8") as ff:
    ff.write(transformed_env)
    ff.flush()
    os.fsync(ff.fileno())
os.chmod(staged_coworkos_env, 0o600)

# Offline promotion of workspace/.hermes-dench -> workspace/.coworkos inside staging copy only.
staged_ws = os.path.join(staging, "data", "instance", "workspace")
staged_ws_legacy = os.path.join(staged_ws, ".hermes-dench")
staged_ws_canon = os.path.join(staged_ws, ".coworkos")
workspace_promoted = False
if os.path.lexists(staged_ws) and (os.path.islink(staged_ws) or not os.path.isdir(staged_ws)):
    raise RuntimeError("WORKSPACE_CONFLICT: staged workspace is not a real directory.")
if os.path.lexists(staged_ws_legacy):
    if os.path.islink(staged_ws_legacy) or not os.path.isdir(staged_ws_legacy):
        raise RuntimeError("WORKSPACE_CONFLICT: staged workspace/.hermes-dench is not a real directory.")
    if os.path.lexists(staged_ws_canon):
        raise RuntimeError("WORKSPACE_CONFLICT: staged workspace/.coworkos already exists.")
    marker_ws = os.path.join(staged_ws_legacy, ".migrated-from")
    if os.path.islink(marker_ws):
        raise RuntimeError("WORKSPACE_CONFLICT: staged .migrated-from is a symlink.")
    if not os.path.lexists(marker_ws):
        fd = os.open(marker_ws, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as wf:
            json.dump({"sources": [".hermes-dench"], "conflicts": [], "keptExisting": [], "migratedAt": datetime.now(timezone.utc).isoformat()}, wf, indent=2)
            wf.write("\n")
            wf.flush()
            os.fsync(wf.fileno())
    os.rename(staged_ws_legacy, staged_ws_canon)
    workspace_promoted = True

marker = {
    "version": 1,
    "state": "complete",
    "sourcePath": src,
    "workspacePromoted": workspace_promoted,
    "envKeysRenamed": any(item[0] == "kv" and item[1].startswith("HERMES_DENCH_") for item in env_entries),
    "completedAt": datetime.now(timezone.utc).isoformat(),
    "fileCount": file_count,
    "dirCount": dir_count,
    "symlinkCount": symlink_count,
    "totalBytes": total_bytes,
    "manifestSha256": manifest_hash.hexdigest(),
}
marker_path = os.path.join(staging, marker_name)
with open(marker_path, "w", encoding="utf-8") as mf:
    json.dump(marker, mf, indent=2)
    mf.write("\n")
    mf.flush()
    os.fsync(mf.fileno())
os.chmod(marker_path, 0o600)
PY
}

if [[ "${DRY_RUN}" == "1" ]]; then
  run_python_migration "/nonexistent-dry-run"
  exit 0
fi

# Create our private staging directory FIRST; arm cleanup trap only after it exists.
STAGING="$(mktemp -d "${DST_PARENT}/.gx-coworkos.migrating-XXXXXX")"
chmod 700 "${STAGING}"
cleanup() {
  if [[ -n "${STAGING:-}" && -d "${STAGING}" && ! -L "${STAGING}" ]]; then
    rm -rf "${STAGING}"
  fi
}
trap cleanup EXIT

run_python_migration "${STAGING}"

# Re-verify ALL writers remain stopped right before atomic publish.
assert_no_running_containers '^gx-(dench|coworkos)_' 'gx-dench/gx-coworkos'
assert_lock_stopped "${SRC}/data/.server-host.lock" 'gx-dench'
assert_lock_stopped "${SRC}/data/instance/.server-host.lock" 'gx-dench'
assert_no_postmaster_pid "${SRC}" 'gx-dench'
assert_status_stopped "${SRC}" 'gx-dench' '1'

# Non-nesting POSIX atomic rename after rechecking destination safety.
python3 - "${STAGING}" "${DST}" "${DST_EXISTS_EMPTY}" <<'PY'
import os, sys
staging, dst, exists_empty = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
if os.path.lexists(dst):
    if not exists_empty:
        raise SystemExit(f"gx-coworkos migrate: destination appeared during migration; refusing overwrite: {dst}")
    if os.path.islink(dst) or not os.path.isdir(dst) or os.listdir(dst):
        raise SystemExit(f"gx-coworkos migrate: destination changed during migration; refusing merge: {dst}")
    os.rmdir(dst)
# os.rename never nests into an existing directory (unlike shell mv).
os.rename(staging, dst)
PY
trap - EXIT
echo "gx-coworkos migrate: complete (${SRC} -> ${DST}); origin gx-dench remains intact."
