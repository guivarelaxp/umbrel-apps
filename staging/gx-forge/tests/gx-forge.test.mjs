import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FORBIDDEN_LEGACY_DIGESTS, materializePackage } from "../materialize.mjs";

const STAGING = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATE = join(STAGING, "scripts", "migrate-from-gx-dench.sh");

function runMigrate(args, extraEnv = {}) {
  return spawnSync("bash", [MIGRATE, ...args], {
    encoding: "utf8",
    env: { ...process.env, FORGE_SKIP_DOCKER_CHECK: "1", ...extraEnv },
  });
}

function seedGxDench(dir) {
  for (const sub of [
    "data/instance/workspace/.hermes-dench/web-chat",
    "data/instance/whatsapp-native",
    "data/instance/openbsp",
    "data/instance/computer",
    "data/home/.omp",
    "data/configuration",
    "observability",
    "computer-homes/chief",
    "backups-manuais",
    "snapshots/snap-1",
  ]) {
    mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
  }
  writeFileSync(join(dir, "data/integration-status"), "stopped\n", { mode: 0o644 });
  writeFileSync(join(dir, "data/owner-password-initialized"), "", { mode: 0o600 });
  writeFileSync(join(dir, "data/pre-migrate-snapshot.json"), JSON.stringify({ version: 2, started: "a".repeat(40), healthy: true, pending: null }), { mode: 0o600 });
  writeFileSync(
    join(dir, "data/configuration/app.env"),
    "HERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_OWNER_EMAIL=owner@example.invalid\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n",
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "data/instance/workspace/.hermes-dench/web-chat/index.json"), JSON.stringify([{ id: "c1" }]), { mode: 0o600 });
  writeFileSync(join(dir, "data/instance/whatsapp-native/server-install.json"), JSON.stringify({ installed: true }), { mode: 0o600 });
  writeFileSync(join(dir, "data/instance/openbsp/preview.json"), JSON.stringify({ ok: true }), { mode: 0o600 });
  writeFileSync(join(dir, "data/instance/computer/control.token"), "synthetic-token-0000\n", { mode: 0o600 });
  writeFileSync(join(dir, "data/home/.omp/config.json"), JSON.stringify({ profile: "default" }), { mode: 0o600 });
  writeFileSync(join(dir, "observability/dench-datacat.key"), "synthetic-key-0000\n", { mode: 0o600 });
  writeFileSync(join(dir, "computer-homes/chief/note.txt"), "kept\n", { mode: 0o600 });
  writeFileSync(join(dir, "backups-manuais/manual.tar"), "backup\n", { mode: 0o600 });
  writeFileSync(join(dir, "snapshots/snap-1/meta.json"), "{}\n", { mode: 0o600 });
  symlinkSync("index.json", join(dir, "data/instance/workspace/.hermes-dench/web-chat/current.json"));
}

test("materializer refuses legacy digests, mutable tags and identical digests, and renders valid package", () => {
  const root = mkdtempSync(join(tmpdir(), "gx-forge-mat-"));
  try {
    const appDigest = `sha256:${"1".repeat(64)}`;
    const computerDigest = `sha256:${"2".repeat(64)}`;
    const commitSha = "a".repeat(40);
    const outDir = join(root, "gx-forge");

    assert.throws(() => materializePackage({ appDigest: FORBIDDEN_LEGACY_DIGESTS[0], computerDigest, commitSha, version: "2026.12.30-aaaaaaaa", outDir }), /legacy/);
    assert.throws(() => materializePackage({ appDigest: "latest", computerDigest, commitSha, version: "2026.12.30-aaaaaaaa", outDir }), /app-digest/);
    assert.throws(() => materializePackage({ appDigest, computerDigest: appDigest, commitSha, version: "2026.12.30-aaaaaaaa", outDir }), /distinct/);

    materializePackage({ appDigest, computerDigest, commitSha, version: "2026.12.30-aaaaaaaa", outDir });
    const compose = readFileSync(join(outDir, "docker-compose.yml"), "utf8");
    assert.match(compose, new RegExp(`ghcr\\.io/guivarelaxp/forge@${appDigest}`));
    assert.match(compose, new RegExp(`ghcr\\.io/guivarelaxp/forge:computer-${commitSha}@${computerDigest}`));
    assert.doesNotMatch(compose, /__FORGE_/);

    // Umbrel injects `app_proxy`'s image at runtime; supply an override in the
    // test only so `docker compose config` validates the full compose schema.
    const override = join(root, "umbrel-override.yml");
    writeFileSync(override, "services:\n  app_proxy:\n    image: getumbrel/app-proxy:test\n");
    const check = spawnSync(
      "docker",
      ["compose", "-f", join(outDir, "docker-compose.yml"), "-f", override, "config"],
      {
        encoding: "utf8",
        env: { ...process.env, APP_DATA_DIR: outDir, APP_DATA_ROOT: join(root, "data") },
      },
    );
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /gx-forge_app_1/);
    assert.match(check.stdout, /interface_name: forgectl/);
    assert.match(check.stdout, /internal: true/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("offline migration preserves all trees, secrets, permissions, owner marker, symlinks, supports idempotent repeat and rollback", () => {
  const root = mkdtempSync(join(tmpdir(), "gx-forge-mig-"));
  try {
    const src = join(root, "gx-dench");
    const dst = join(root, "gx-forge");
    seedGxDench(src);

    const dry = runMigrate(["--from", src, "--to", dst, "--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(existsSync(dst), false);

    const ok = runMigrate(["--from", src, "--to", dst]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /complete/);

    assert.equal(readFileSync(join(dst, "data/configuration/app.env"), "utf8"), readFileSync(join(src, "data/configuration/app.env"), "utf8"));
    assert.equal(readFileSync(join(dst, "forge.env"), "utf8"), readFileSync(join(src, "data/configuration/app.env"), "utf8"));
    assert.equal(statSync(join(dst, "data/configuration/app.env")).mode & 0o777, 0o600);
    assert.equal(existsSync(join(dst, "data/owner-password-initialized")), true);
    assert.equal(existsSync(join(dst, "observability/dench-datacat.key")), true);
    assert.equal(existsSync(join(dst, "computer-homes/chief/note.txt")), true);
    assert.equal(existsSync(join(dst, "backups-manuais/manual.tar")), true);
    assert.equal(existsSync(join(dst, "snapshots/snap-1/meta.json")), true);
    assert.equal(readlinkSync(join(dst, "data/instance/workspace/.hermes-dench/web-chat/current.json")), "index.json");
    assert.equal(existsSync(join(src, "data/configuration/app.env")), true);

    // Repeat is idempotent
    const repeat = runMigrate(["--from", src, "--to", dst]);
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.match(repeat.stdout, /already-migrated/);

    // Explicit rollback removes migrated copy and preserves gx-dench intact
    const rb = runMigrate(["--rollback", "--to", dst]);
    assert.equal(rb.status, 0, rb.stderr);
    assert.equal(existsSync(join(dst, "data/configuration/app.env")), false);
    assert.equal(existsSync(join(src, "data/configuration/app.env")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("offline migration refuses running source, destination conflict and incomplete copy without losing data", () => {
  const root = mkdtempSync(join(tmpdir(), "gx-forge-adv-"));
  const src = join(root, "gx-dench");
  const dst = join(root, "gx-forge");
  try {
    seedGxDench(src);

    // 1. Running source refused
    writeFileSync(join(src, "data/integration-status"), "ready\n");
    const running = runMigrate(["--from", src, "--to", dst]);
    assert.notEqual(running.status, 0);
    assert.match(running.stderr, /stop gx-dench/);
    assert.equal(existsSync(dst), false);

    // Restore stopped state
    writeFileSync(join(src, "data/integration-status"), "stopped\n");

    // 2. Destination conflict refused without touching existing content or origin
    mkdirSync(dst, { recursive: true });
    writeFileSync(join(dst, "keep.txt"), "existing-data");
    const conflict = runMigrate(["--from", src, "--to", dst]);
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /conflict/);
    assert.equal(readFileSync(join(dst, "keep.txt"), "utf8"), "existing-data");
    assert.equal(existsSync(join(src, "data/configuration/app.env")), true);

    // 3. Incomplete copy refused, staging cleaned, destination stays absent
    rmSync(dst, { recursive: true, force: true });
    const corrupt = runMigrate(["--from", src, "--to", dst], {
      FORGE_ALLOW_TEST_FAULT: "1",
      FORGE_TEST_CORRUPT_REL: "data/configuration/app.env",
    });
    assert.notEqual(corrupt.status, 0);
    assert.match(corrupt.stderr, /INCOMPLETE_COPY/);
    assert.equal(existsSync(dst), false);
    assert.deepEqual(readdirSync(root).filter((n) => n.includes("migrating")), []);
    assert.equal(existsSync(join(src, "data/configuration/app.env")), true);
  } finally {
    chmodSync(src, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});
