#!/usr/bin/env bash
# Safe offline migration from a stopped gx-dench Umbrel app directory to a new
# gx-forge app directory. Never deletes or alters gx-dench. Never prints secret
# values. Refuses live origins, destination conflicts, and incomplete copies.
set -euo pipefail
umask 077

MODE="migrate"
SRC=""
DST=""
DRY_RUN=0
SIMULATE_CORRUPT_REL="" # internal test hook only when FORGE_ALLOW_TEST_FAULT=1

usage() {
  cat <<'EOF'
Usage:
  migrate-from-gx-dench.sh --from <gx-dench-dir> --to <gx-forge-dir> [--dry-run]
  migrate-from-gx-dench.sh --rollback --to <gx-forge-dir>

Preserves:
  data/instance, data/home, data/configuration (secrets untouched),
  data/owner-password-initialized and markers, observability, computer-homes,
  backups-manuais, snapshots, real permissions, timestamps and symlinks.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) SRC="$2"; shift 2 ;;
    --to) DST="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --rollback) MODE="rollback"; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "gx-forge migrate: unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -n "${DST}" ]] || { echo "gx-forge migrate: --to is required" >&2; exit 2; }
MARKER_NAME=".gx-forge-migration.json"

# Trees copied from gx-dench -> gx-forge.
PRESERVED_PATHS=(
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

if [[ "${MODE}" == "rollback" ]]; then
  marker="${DST}/${MARKER_NAME}"
  [[ -d "${DST}" && ! -L "${DST}" ]] || { echo "gx-forge rollback: target is not a real directory: ${DST}" >&2; exit 1; }
  [[ -f "${marker}" && ! -L "${marker}" ]] || { echo "gx-forge rollback: missing ${MARKER_NAME}; refusing to remove an unowned directory" >&2; exit 1; }
  state="$(jq -r '.state // empty' "${marker}")"
  src_recorded="$(jq -r '.sourcePath // empty' "${marker}")"
  [[ "${state}" == "complete" && -n "${src_recorded}" ]] || { echo "gx-forge rollback: invalid migration marker" >&2; exit 1; }
  # Never touch the source gx-dench directory; ensure it still exists before removing the migrated copy.
  [[ -d "${src_recorded}" ]] || { echo "gx-forge rollback: recorded source ${src_recorded} is missing; refusing rollback" >&2; exit 1; }
  # Remove only the migrated entries and marker created by this script.
  for rel in "${PRESERVED_PATHS[@]}" "forge.env" "${MARKER_NAME}"; do
    rm -rf "${DST:?}/${rel}"
  done
  echo "gx-forge rollback: removed migrated copy in ${DST}; origin ${src_recorded} remains intact."
  exit 0
fi

[[ -n "${SRC}" ]] || { echo "gx-forge migrate: --from is required" >&2; exit 2; }
SRC="$(cd "${SRC}" 2>/dev/null && pwd -P)" || { echo "gx-forge migrate: source does not exist: ${SRC}" >&2; exit 1; }
DST_PARENT="$(dirname "${DST}")"
DST_BASE="$(basename "${DST}")"
[[ -d "${DST_PARENT}" ]] || { echo "gx-forge migrate: destination parent does not exist: ${DST_PARENT}" >&2; exit 1; }
DST="$(cd "${DST_PARENT}" && pwd -P)/${DST_BASE}"

if [[ "${SRC}" == "${DST}" || "${DST}" == "${SRC}/"* || "${SRC}" == "${DST}/"* ]]; then
  echo "gx-forge migrate: source and destination must not overlap" >&2
  exit 1
fi

# 1. Confirm source is stopped (never allow two writers).
if [[ -e "${SRC}/data/instance/.server-host.lock" ]]; then
  if ! command -v flock >/dev/null 2>&1; then
    echo "gx-forge migrate: cannot verify .server-host.lock (flock unavailable)" >&2
    exit 1
  fi
  if ! flock --nonblock --no-fork "${SRC}/data/instance/.server-host.lock" true; then
    echo "gx-forge migrate: source holds .server-host.lock; stop gx-dench before migrating" >&2
    exit 1
  fi
fi
if [[ -f "${SRC}/data/integration-status" ]]; then
  src_status="$(tr -d '[:space:]' < "${SRC}/data/integration-status" 2>/dev/null || true)"
  if [[ "${src_status}" == "ready" || "${src_status}" == "starting" ]]; then
    echo "gx-forge migrate: gx-dench integration-status is '${src_status}'; stop gx-dench before migrating" >&2
    exit 1
  fi
fi
if [[ "${FORGE_SKIP_DOCKER_CHECK:-0}" != "1" ]] && command -v docker >/dev/null 2>&1; then
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx 'gx-dench_app_1'; then
    echo "gx-forge migrate: container gx-dench_app_1 is still running; stop gx-dench first" >&2
    exit 1
  fi
fi

# 2. Check destination safety / idempotent repeat.
if [[ -e "${DST}" || -L "${DST}" ]]; then
  if [[ ! -d "${DST}" || -L "${DST}" ]]; then
    echo "gx-forge migrate: destination conflict (not a real directory): ${DST}" >&2
    exit 1
  fi
  if [[ -f "${DST}/${MARKER_NAME}" && ! -L "${DST}/${MARKER_NAME}" ]]; then
    existing_state="$(jq -r '.state // empty' "${DST}/${MARKER_NAME}" 2>/dev/null || true)"
    existing_src="$(jq -r '.sourcePath // empty' "${DST}/${MARKER_NAME}" 2>/dev/null || true)"
    if [[ "${existing_state}" == "complete" && "${existing_src}" == "${SRC}" ]]; then
      echo "gx-forge migrate: already-migrated (${SRC} -> ${DST}); nothing duplicated."
      exit 0
    fi
  fi
  if [[ -n "$(ls -A "${DST}")" ]]; then
    echo "gx-forge migrate: destination conflict (non-empty without matching ${MARKER_NAME}): ${DST}" >&2
    exit 1
  fi
fi

# 3. Require preserved core folders.
for required in "data/instance" "data/home" "data/configuration"; do
  [[ -d "${SRC}/${required}" ]] || { echo "gx-forge migrate: missing required source directory: ${SRC}/${required}" >&2; exit 1; }
done

if [[ "${DRY_RUN}" == "1" ]]; then
  echo "gx-forge migrate: dry-run OK (${SRC} -> ${DST})"
  exit 0
fi

# 4. Copy into private sibling staging directory and verify every entry with Python.
STAGING="${DST_PARENT}/.gx-forge.migrating-$$-$(date +%s)"
cleanup() {
  rm -rf "${STAGING}"
}
trap cleanup EXIT
mkdir -m 0700 "${STAGING}"

python3 - "${SRC}" "${STAGING}" "${MARKER_NAME}" "${PRESERVED_PATHS[@]}" <<'PY'
import hashlib, json, os, shutil, stat, sys
from datetime import datetime, timezone

src, staging, marker_name, *rel_paths = sys.argv[1:]
allow_fault = os.environ.get("FORGE_ALLOW_TEST_FAULT") == "1"
corrupt_rel = os.environ.get("FORGE_TEST_CORRUPT_REL", "") if allow_fault else ""

def sha256_file(path):
    h = hashlib.sha256()
    size = 0
    with open(path, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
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
        manifest.append(("dir", rel, stat.S_IMODE(st.st_mode), st.st_uid, st.st_gid, 0, ""))
        for name in sorted(os.listdir(src_path)):
            copy_and_record(os.path.join(rel, name))
        os.chmod(dst_path, stat.S_IMODE(st.st_mode))
        os.utime(dst_path, (st.st_atime, st.st_mtime))
    elif stat.S_ISLNK(st.st_mode):
        target = os.readlink(src_path)
        os.symlink(target, dst_path)
        symlink_count += 1
        manifest.append(("symlink", rel, 0o777, st.st_uid, st.st_gid, 0, target))
    elif stat.S_ISREG(st.st_mode):
        size, digest = sha256_file(src_path)
        with open(src_path, "rb") as r, open(dst_path, "wb") as w:
            if corrupt_rel and rel == corrupt_rel:
                w.write(b"TRUNCATED")
            else:
                shutil.copyfileobj(r, w)
        os.chmod(dst_path, stat.S_IMODE(st.st_mode))
        os.utime(dst_path, (st.st_atime, st.st_mtime))
        if os.geteuid() == 0:
            os.chown(dst_path, st.st_uid, st.st_gid)
        file_count += 1
        total_bytes += size
        manifest.append(("file", rel, stat.S_IMODE(st.st_mode), st.st_uid, st.st_gid, size, digest))
    else:
        raise RuntimeError(f"Unsupported special file in source: {rel}")

for rel in rel_paths:
    copy_and_record(rel)

# Preserve forge.env directly from app.env without modifying any secret values.
app_env_dst = os.path.join(staging, "data", "configuration", "app.env")
if os.path.isfile(app_env_dst):
    forge_env_dst = os.path.join(staging, "forge.env")
    shutil.copy2(app_env_dst, forge_env_dst)
    os.chmod(forge_env_dst, 0o600)

# Verify EVERY copied entry against the recorded source manifest before commit.
manifest_hash = hashlib.sha256()
for kind, rel, mode, uid, gid, size, expected in manifest:
    dst_path = os.path.join(staging, rel)
    if not os.path.lexists(dst_path):
        raise RuntimeError(f"INCOMPLETE_COPY: missing {rel}")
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
        actual_size, actual_digest = sha256_file(dst_path)
        if actual_size != size or actual_digest != expected:
            raise RuntimeError(f"INCOMPLETE_COPY: size/SHA-256 mismatch at {rel}")
    manifest_hash.update(f"{kind}\0{rel}\0{mode}\0{size}\0{expected}\n".encode("utf-8"))

marker = {
    "version": 1,
    "state": "complete",
    "sourcePath": src,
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
os.chmod(marker_path, 0o600)
PY

# 5. Move staging into destination atomically (empty dir replaced if present).
if [[ -d "${DST}" ]]; then
  rmdir "${DST}"
fi
mv "${STAGING}" "${DST}"
trap - EXIT
echo "gx-forge migrate: complete (${SRC} -> ${DST}); origin gx-dench remains intact."
