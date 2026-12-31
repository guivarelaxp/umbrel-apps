import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
const PEARLESCENT_PNG_LINE_SHA256 = "d95d53acf30bc38b4e3c5667014c96959bdf10e182954053e1c3455ca6e63ea9";

/** Creates a temp bin directory containing a fake `docker` CLI (zero script bypass env vars). */
function makeFakeDockerBin(root, { stdout = "", exitCode = 0 } = {}) {
  const binDir = join(root, `bin-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(binDir, { recursive: true });
  const dockerPath = join(binDir, "docker");
  writeFileSync(
    dockerPath,
    `#!/usr/bin/env bash\nif [[ "${exitCode}" != "0" ]]; then echo "docker daemon unreachable" >&2; exit ${exitCode}; fi\nprintf '%s' ${JSON.stringify(stdout)}\n`,
    { mode: 0o755 },
  );
  return binDir;
}

function runMigrate(args, binDir, { pathOverride } = {}) {
  const basePath = pathOverride ?? (binDir ? `${binDir}:${process.env.PATH}` : process.env.PATH);
  return spawnSync("bash", [MIGRATE, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: basePath },
  });
}

function seedGxDench(dir, { appEnv, ownerMarker = true, status = "stopped" } = {}) {
  for (const sub of [
    "browser-keys",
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
  writeFileSync(join(dir, "browser-keys/profile.key"), "synthetic-browser-key\n", { mode: 0o600 });
  writeFileSync(join(dir, "data/integration-status"), `${status}\n`, { mode: 0o644 });
  if (ownerMarker) writeFileSync(join(dir, "data/owner-password-initialized"), "", { mode: 0o600 });
  writeFileSync(
    join(dir, "data/pre-migrate-snapshot.json"),
    JSON.stringify({ version: 2, started: "a".repeat(40), healthy: true, pending: null }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(dir, "data/configuration/app.env"),
    appEnv ??
      [
        "HERMES_DENCH_CONTROL_PLANE=1",
        "HERMES_DENCH_MULTI_TENANCY=1",
        "HERMES_DENCH_AUTH_REQUIRED=1",
        "HERMES_DENCH_AUDIT=1",
        "HERMES_DENCH_OWNER_EMAIL=owner@example.invalid",
        "HERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460",
        "OPENBSP_UI_ALLOWED_HOST=node.example.ts.net",
        "",
      ].join("\n"),
    { mode: 0o600 },
  );
  writeFileSync(
    join(dir, "data/instance/workspace/.hermes-dench/web-chat/index.json"),
    JSON.stringify([{ id: "c1" }]),
    { mode: 0o600 },
  );
  writeFileSync(
    join(dir, "data/instance/whatsapp-native/server-install.json"),
    JSON.stringify({ installed: true }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "data/instance/openbsp/preview.json"), JSON.stringify({ ok: true }), { mode: 0o600 });
  writeFileSync(join(dir, "data/instance/computer/control.token"), "synthetic-token-0000\n", { mode: 0o600 });
  writeFileSync(join(dir, "data/home/.omp/config.json"), JSON.stringify({ profile: "default" }), { mode: 0o600 });
  writeFileSync(join(dir, "observability/dench-datacat.key"), "synthetic-key-0000\n", { mode: 0o600 });
  writeFileSync(join(dir, "computer-homes/chief/note.txt"), "kept\n", { mode: 0o600 });
  writeFileSync(join(dir, "backups-manuais/manual.tar"), "backup\n", { mode: 0o600 });
  writeFileSync(join(dir, "snapshots/snap-1/meta.json"), "{}\n", { mode: 0o600 });
  symlinkSync("index.json", join(dir, "data/instance/workspace/.hermes-dench/web-chat/current.json"));
}

test("materializer refuses legacy digests, mutable/unpinned tags, identical digests, version/SHA mismatch, and renders valid package", () => {
  const root = mkdtempSync(join(tmpdir(), "gx-coworkos-mat-"));
  try {
    const appDigest = `sha256:${"1".repeat(64)}`;
    const computerDigest = `sha256:${"2".repeat(64)}`;
    const commitSha = "abcdef12".padEnd(40, "0");
    const outDir = join(root, "gx-coworkos");

    assert.throws(
      () =>
        materializePackage({
          appDigest: FORBIDDEN_LEGACY_DIGESTS[0],
          computerDigest,
          commitSha,
          version: "2026.12.30-abcdef12",
          outDir,
        }),
      /legacy/,
    );
    assert.throws(
      () =>
        materializePackage({
          appDigest,
          computerDigest: FORBIDDEN_LEGACY_DIGESTS[1],
          commitSha,
          version: "2026.12.30-abcdef12",
          outDir,
        }),
      /legacy/,
    );
    assert.throws(
      () => materializePackage({ appDigest: "latest", computerDigest, commitSha, version: "2026.12.30-abcdef12", outDir }),
      /app-digest/,
    );
    assert.throws(
      () =>
        materializePackage({
          appDigest: `ghcr.io/guivarelaxp/coworkos:${commitSha}`,
          computerDigest,
          commitSha,
          version: "2026.12.30-abcdef12",
          outDir,
        }),
      /app-digest/,
    );
    assert.throws(
      () =>
        materializePackage({
          appDigest,
          computerDigest: `computer-${commitSha}`,
          commitSha,
          version: "2026.12.30-abcdef12",
          outDir,
        }),
      /computer-digest/,
    );
    assert.throws(
      () =>
        materializePackage({
          appDigest,
          computerDigest: appDigest,
          commitSha,
          version: "2026.12.30-abcdef12",
          outDir,
        }),
      /distinct/,
    );
    assert.throws(
      () =>
        materializePackage({
          appDigest,
          computerDigest,
          commitSha,
          version: "2026.12.30-deadbeef",
          outDir,
        }),
      /does not match --commit/,
    );
    assert.throws(
      () =>
        materializePackage({
          appDigest,
          computerDigest,
          commitSha: commitSha.toUpperCase(),
          version: "2026.12.30-abcdef12",
          outDir,
        }),
      /commit/,
    );

    materializePackage({ appDigest, computerDigest, commitSha, version: "2026.12.30-abcdef12", outDir });
    assert.throws(
      () => materializePackage({ appDigest, computerDigest, commitSha, version: "2026.12.30-abcdef12", outDir }),
      /already exists/,
    );

    const compose = readFileSync(join(outDir, "docker-compose.yml"), "utf8");
    assert.match(compose, new RegExp(`ghcr\\.io/guivarelaxp/coworkos:${commitSha}@${appDigest}`));
    assert.match(compose, new RegExp(`ghcr\\.io/guivarelaxp/coworkos:computer-${commitSha}@${computerDigest}`));
    assert.doesNotMatch(compose, /__COWORKOS_/);
    assert.match(compose, /\$\{APP_DATA_DIR\}\/coworkos\.env/);

    const manifestTemplate = readFileSync(join(outDir, "umbrel-app.yml.template"), "utf8");
    const manifest = readFileSync(join(outDir, "umbrel-app.yml"), "utf8");
    assert.match(manifestTemplate, /^id: gx-coworkos$/m);
    assert.match(manifestTemplate, /^name: CoworkOS$/m);
    assert.match(manifestTemplate, /^tagline: "Build better relationships\."$/m);
    assert.match(manifestTemplate, /^defaultUsername: dono@coworkos\.local$/m);
    assert.match(manifestTemplate, /^defaultPassword: "\$\{APP_COWORKOS_OWNER_PASSWORD\}"$/m);
    assert.match(manifest, /^defaultPassword: ""$/m);
    assert.match(manifest, /^website: https:\/\/github\.com\/guivarelaxp\/denchclaw-crm$/m);
    assert.match(manifest, /^repo: https:\/\/github\.com\/guivarelaxp\/denchclaw-crm$/m);
    assert.match(manifest, /^support: https:\/\/github\.com\/guivarelaxp\/denchclaw-crm\/issues$/m);
    assert.match(manifest, /^icon: https:\/\/raw\.githubusercontent\.com\/guivarelaxp\/umbrel-apps\/main\/gx-coworkos\/icon\.svg$/m);
    assert.match(manifest, /^submission: https:\/\/github\.com\/guivarelaxp\/umbrel-apps$/m);
    assert.doesNotMatch(manifestTemplate, /__COWORKOS_/);
    assert.doesNotMatch(manifest, /__COWORKOS_/);

    for (const rel of [
      "exports.sh",
      "hooks/pre-start",
      "hooks/post-start",
      "hooks/post-stop",
      "hooks/pre-uninstall",
      "scripts/migrate-from-gx-dench.sh",
    ]) {
      assert.ok((statSync(join(outDir, rel)).mode & 0o111) !== 0, `${rel} must remain executable`);
    }

    const iconLines = readFileSync(join(outDir, "icon.svg"), "utf8").split(/(?<=\n)/);
    assert.match(iconLines[0], /aria-label="CoworkOS"/);
    const pngLineSha = createHash("sha256").update(iconLines[1]).digest("hex");
    assert.equal(pngLineSha, PEARLESCENT_PNG_LINE_SHA256);

    const override = join(root, "umbrel-override.yml");
    writeFileSync(override, "services:\n  app_proxy:\n    image: getumbrel/app-proxy:test\n");
    const check = spawnSync("docker", ["compose", "-f", join(outDir, "docker-compose.yml"), "-f", override, "config"], {
      encoding: "utf8",
      env: { ...process.env, APP_DATA_DIR: outDir, APP_DATA_ROOT: join(root, "data") },
    });
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /gx-coworkos_app_1/);
    assert.match(check.stdout, /hostname: coworkos-computer/);
    assert.match(check.stdout, /interface_name: coworkosctl/);
    assert.match(check.stdout, /COMPUTER_CONTROL_INTERFACE: coworkosctl/);
    assert.match(check.stdout, /internal: true/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("offline migration promotes workspace/.coworkos and COWORKOS_* keys, preserves everything, repeats idempotently and rolls back non-destructively", () => {
  const root = mkdtempSync(join(tmpdir(), "gx-coworkos-mig-"));
  try {
    const bin = makeFakeDockerBin(root);
    const src = join(root, "gx-dench");
    const dst = join(root, "gx-coworkos");
    seedGxDench(src);

    const dry = runMigrate(["--from", src, "--to", dst, "--dry-run"], bin);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(existsSync(dst), false);

    // Pre-created empty destination directory is permitted and replaced atomically.
    mkdirSync(dst, { mode: 0o700 });
    const ok = runMigrate(["--from", src, "--to", dst], bin);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /complete/);

    // Keys renamed to COWORKOS_*, secret/owner values untouched, origin kept intact.
    const migratedEnv = readFileSync(join(dst, "data/configuration/app.env"), "utf8");
    assert.match(migratedEnv, /^COWORKOS_CONTROL_PLANE=1$/m);
    assert.match(migratedEnv, /^COWORKOS_OWNER_EMAIL=owner@example\.invalid$/m);
    assert.match(migratedEnv, /^COWORKOS_PUBLIC_URL=https:\/\/node\.example\.ts\.net:8460$/m);
    assert.match(migratedEnv, /^OPENBSP_UI_ALLOWED_HOST=node\.example\.ts\.net$/m);
    assert.doesNotMatch(migratedEnv, /^HERMES_DENCH_/m);
    assert.equal(readFileSync(join(dst, "coworkos.env"), "utf8"), migratedEnv);
    assert.match(readFileSync(join(src, "data/configuration/app.env"), "utf8"), /^HERMES_DENCH_CONTROL_PLANE=1$/m);
    assert.equal(statSync(join(dst, "data/configuration/app.env")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dst, "coworkos.env")).mode & 0o777, 0o600);

    // Workspace promoted inside gx-coworkos copy only; origin keeps .hermes-dench intact.
    assert.equal(
      readFileSync(join(dst, "data/instance/workspace/.coworkos/web-chat/index.json"), "utf8"),
      JSON.stringify([{ id: "c1" }]),
    );
    assert.equal(readlinkSync(join(dst, "data/instance/workspace/.coworkos/web-chat/current.json")), "index.json");
    assert.equal(existsSync(join(dst, "data/instance/workspace/.coworkos/.migrated-from")), true);
    assert.equal(existsSync(join(dst, "data/instance/workspace/.hermes-dench")), false);
    assert.equal(existsSync(join(src, "data/instance/workspace/.hermes-dench/web-chat/index.json")), true);

    assert.equal(existsSync(join(dst, "data/owner-password-initialized")), true);
    assert.equal(existsSync(join(dst, "observability/dench-datacat.key")), true);
    assert.equal(existsSync(join(dst, "computer-homes/chief/note.txt")), true);
    assert.equal(existsSync(join(dst, "backups-manuais/manual.tar")), true);
    assert.equal(existsSync(join(dst, "snapshots/snap-1/meta.json")), true);

    // Repeat is idempotent
    const repeat = runMigrate(["--from", src, "--to", dst], bin);
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.match(repeat.stdout, /already-migrated/);

    // Post-migration writes + active status MUST refuse rollback!
    mkdirSync(join(dst, "data/instance"), { recursive: true });
    writeFileSync(join(dst, "data/instance/after-migration.txt"), "new-record-must-survive\n");
    writeFileSync(join(dst, "data/integration-status"), "ready\n");
    const activeRb = runMigrate(["--rollback", "--to", dst], bin);
    assert.notEqual(activeRb.status, 0);
    assert.match(activeRb.stderr, /stop gx-coworkos/);
    assert.equal(readFileSync(join(dst, "data/instance/after-migration.txt"), "utf8"), "new-record-must-survive\n");

    // Once stopped, rollback is NON-DESTRUCTIVE: preserves entire copy incl. after-migration.txt!
    writeFileSync(join(dst, "data/integration-status"), "stopped\n");
    const rb = runMigrate(["--rollback", "--to", dst], bin);
    assert.equal(rb.status, 0, rb.stderr);
    const archived = readdirSync(root).filter((n) => n.startsWith("gx-coworkos.rolled-back-"));
    assert.equal(archived.length, 1);
    assert.equal(
      readFileSync(join(root, archived[0], "data/instance/after-migration.txt"), "utf8"),
      "new-record-must-survive\n",
    );
    assert.equal(existsSync(join(src, "data/configuration/app.env")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reproduced adverse failures are all refused fail-closed without bypasses or data loss", () => {
  const root = mkdtempSync(join(tmpdir(), "gx-coworkos-adv-"));
  const binOk = makeFakeDockerBin(root);
  const binErr = makeFakeDockerBin(root, { exitCode: 1 });
  const binRunInit = makeFakeDockerBin(root, { stdout: "gx-dench_whatsapp-init_1\n" });
  const binRunComp = makeFakeDockerBin(root, { stdout: "gx-dench_computer_1\n" });
  const binRunCowork = makeFakeDockerBin(root, { stdout: "gx-coworkos_app_1\n" });
  const srcNoEnv = join(root, "no-env");
  const srcNoOwner = join(root, "no-owner");
  const srcWorkos = join(root, "workos-ok");
  const srcCollision = join(root, "collision");
  const srcIdentical = join(root, "identical-dup");
  const srcBadTrio = join(root, "bad-trio");
  const srcSymlink = join(root, "symlink");
  const srcValid = join(root, "valid");
  const srcDbPid = join(root, "db-pid");
  const srcMissingHome = join(root, "missing-home");
  const srcWsBoth = join(root, "ws-both");
  const srcUnreadable = join(root, "unreadable-file");
  const srcLocked = join(root, "locked");
  try {
    // 1. Missing app.env -> refused
    seedGxDench(srcNoEnv);
    rmSync(join(srcNoEnv, "data/configuration/app.env"));
    const rNoEnv = runMigrate(["--from", srcNoEnv, "--to", join(root, "dst-1")], binOk);
    assert.notEqual(rNoEnv.status, 0);
    assert.match(rNoEnv.stderr, /missing or unreadable/);
    assert.equal(existsSync(join(root, "dst-1")), false);

    // 2. Missing owner-password-initialized for local auth -> refused
    seedGxDench(srcNoOwner, { ownerMarker: false });
    const rNoOwner = runMigrate(["--from", srcNoOwner, "--to", join(root, "dst-2")], binOk);
    assert.notEqual(rNoOwner.status, 0);
    assert.match(rNoOwner.stderr, /OWNER_NOT_INITIALIZED/);
    assert.equal(existsSync(join(root, "dst-2")), false);

    // 3. WorkOS auth without local marker succeeds and preserves WorkOS / callback / Google values untouched
    seedGxDench(srcWorkos, {
      ownerMarker: false,
      appEnv: [
        "HERMES_DENCH_CONTROL_PLANE=1",
        "HERMES_DENCH_MULTI_TENANCY=1",
        "HERMES_DENCH_AUTH_REQUIRED=1",
        "HERMES_DENCH_AUDIT=1",
        "HERMES_DENCH_OWNER_EMAIL=legacy-owner@example.invalid",
        "HERMES_DENCH_AUTH_PROVIDER=workos",
        "HERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460",
        "WORKOS_CLIENT_ID=client_synthetic",
        "WORKOS_API_KEY=key_synthetic",
        "WORKOS_REDIRECT_URI=https://node.example.ts.net:8460/api/auth/workos/callback",
        "GOOGLE_OAUTH_CLIENT_ID=google_synthetic",
        "",
      ].join("\n"),
    });
    const dstWorkos = join(root, "dst-workos");
    const rWorkos = runMigrate(["--from", srcWorkos, "--to", dstWorkos], binOk);
    assert.equal(rWorkos.status, 0, rWorkos.stderr);
    const workosEnv = readFileSync(join(dstWorkos, "data/configuration/app.env"), "utf8");
    assert.match(workosEnv, /^COWORKOS_OWNER_EMAIL=legacy-owner@example\.invalid$/m);
    assert.match(workosEnv, /^COWORKOS_AUTH_PROVIDER=workos$/m);
    assert.match(workosEnv, /^WORKOS_CLIENT_ID=client_synthetic$/m);
    assert.match(workosEnv, /^WORKOS_API_KEY=key_synthetic$/m);
    assert.match(workosEnv, /^WORKOS_REDIRECT_URI=https:\/\/node\.example\.ts\.net:8460\/api\/auth\/workos\/callback$/m);
    assert.match(workosEnv, /^GOOGLE_OAUTH_CLIENT_ID=google_synthetic$/m);
    assert.equal(readFileSync(join(dstWorkos, "browser-keys/profile.key"), "utf8"), "synthetic-browser-key\n");

    // 3b. Every invalid app.env contract case is refused in BOTH dry-run and migrate.
    const invalidEnvs = [
      ["no-trio", "HERMES_DENCH_AUDIT=1\nHERMES_DENCH_OWNER_EMAIL=owner@example.invalid\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n"],
      ["partial-trio", "HERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_MULTI_TENANCY=0\nHERMES_DENCH_AUTH_REQUIRED=0\nHERMES_DENCH_AUDIT=1\nHERMES_DENCH_OWNER_EMAIL=owner@example.invalid\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n"],
      ["no-audit", "HERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_MULTI_TENANCY=1\nHERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_OWNER_EMAIL=owner@example.invalid\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n"],
      ["no-owner-email", "HERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_MULTI_TENANCY=1\nHERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_AUDIT=1\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n"],
      ["http-url", "HERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_MULTI_TENANCY=1\nHERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_AUDIT=1\nHERMES_DENCH_OWNER_EMAIL=owner@example.invalid\nHERMES_DENCH_PUBLIC_URL=http://node.example.ts.net:8460\n"],
      ["workos-missing-key", "HERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_MULTI_TENANCY=1\nHERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_AUDIT=1\nHERMES_DENCH_OWNER_EMAIL=owner@example.invalid\nHERMES_DENCH_AUTH_PROVIDER=workos\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\nWORKOS_CLIENT_ID=client_only\n"],
      ["dup-key", "HERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_MULTI_TENANCY=1\nHERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_AUDIT=1\nHERMES_DENCH_OWNER_EMAIL=a@example.invalid\nHERMES_DENCH_OWNER_EMAIL=b@example.invalid\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n"],
      ["dup-same", "HERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_CONTROL_PLANE=1\nHERMES_DENCH_MULTI_TENANCY=1\nHERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_AUDIT=1\nHERMES_DENCH_OWNER_EMAIL=owner@example.invalid\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n"],
    ];
    for (const [label, badEnv] of invalidEnvs) {
      const s = join(root, `bad-${label}`);
      const d = join(root, `dst-bad-${label}`);
      seedGxDench(s, { appEnv: badEnv, ownerMarker: label !== "workos-missing-key" });
      const rd = runMigrate(["--from", s, "--to", d, "--dry-run"], binOk);
      assert.notEqual(rd.status, 0, `dry-run should fail for ${label}`);
      const rm = runMigrate(["--from", s, "--to", d], binOk);
      assert.notEqual(rm.status, 0, `migrate should fail for ${label}`);
      assert.equal(existsSync(d), false, `${label} must not create destination`);
    }

    // 3c. Template documents Funnel 10000 accurately, backupIgnore excludes browser-keys & .coworkos, CLAUDE.md points to @AGENTS.md.
    const appTemplate = readFileSync(join(STAGING, "umbrel-app.yml.template.in"), "utf8");
    assert.doesNotMatch(appTemplate, /Nada é publicado na internet/);
    assert.match(appTemplate, /Funnel na porta\s+10000/);
    assert.match(appTemplate, /browser-keys\/\*/);
    assert.match(appTemplate, /workspace\/\.coworkos\/browser-profiles\/\*/);
    assert.equal(readFileSync(join(STAGING, "CLAUDE.md"), "utf8").trim(), "@AGENTS.md");

    // 3d. Symlinked workspace & dual workspace/.hermes-dench + workspace/.coworkos are refused BEFORE copying.
    const outside = join(root, "outside");
    mkdirSync(join(outside, ".hermes-dench"), { recursive: true });
    const srcSymWs = join(root, "src-sym-ws");
    seedGxDench(srcSymWs);
    rmSync(join(srcSymWs, "data/instance/workspace"), { recursive: true, force: true });
    symlinkSync(outside, join(srcSymWs, "data/instance/workspace"));
    assert.match(runMigrate(["--from", srcSymWs, "--to", join(root, "dst-sym-ws")], binOk).stderr, /symlink/);
    assert.equal(existsSync(join(root, "dst-sym-ws")), false);
    assert.equal(existsSync(join(outside, ".coworkos")), false);

    seedGxDench(srcWsBoth);
    mkdirSync(join(srcWsBoth, "data/instance/workspace/.coworkos"), { recursive: true });
    assert.match(runMigrate(["--from", srcWsBoth, "--to", join(root, "dst-ws-both")], binOk).stderr, /WORKSPACE_CONFLICT/);
    assert.equal(existsSync(join(root, "dst-ws-both")), false);

    // 3e. Corrupted already-migrated destination (missing app.env, coworkos.env, or owner marker) fails closed.
    const srcRe = join(root, "src-re");
    const dstRe = join(root, "dst-re");
    seedGxDench(srcRe);
    assert.equal(runMigrate(["--from", srcRe, "--to", dstRe], binOk).status, 0);
    rmSync(join(dstRe, "data/configuration/app.env"));
    assert.match(runMigrate(["--from", srcRe, "--to", dstRe], binOk).stderr, /INVALID_MIGRATED_DESTINATION/);
    writeFileSync(join(dstRe, "data/configuration/app.env"), readFileSync(join(dstRe, "coworkos.env"), "utf8"));
    rmSync(join(dstRe, "data/owner-password-initialized"));
    assert.match(runMigrate(["--from", srcRe, "--to", dstRe], binOk).stderr, /INVALID_MIGRATED_DESTINATION/);

    // 3f. pre-start: fresh install writes COWORKOS_* + dono@coworkos.local; migrated instance preserves owner/WorkOS and refuses broken config.
    const preStart = join(STAGING, "hooks", "pre-start");
    const postStart = join(STAGING, "hooks", "post-start");
    const hookLog = join(root, "hook-calls.log");
    const hookBin = join(root, "hook-bin");
    mkdirSync(hookBin, { recursive: true });
    writeFileSync(
      join(hookBin, "docker"),
      `#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> ${JSON.stringify(hookLog)}
if [[ "$*" == *"serve status --json"* ]]; then
  if [[ "\${FAKE_SERVE_CONFLICT:-0}" == "1" ]]; then
    printf '%s' '{"TCP":{"443":{"HTTPS":true},"8460":{"HTTPS":true}},"Web":{"node.example.ts.net:8460":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:9999"}}}}}'
  else
    printf '%s' '{"TCP":{"443":{"HTTPS":true}},"Web":{"node.example.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:80"}}}}}'
  fi
elif [[ "$*" == *"status --json"* ]]; then
  printf '%s' '{"Self":{"DNSName":"node.example.ts.net."}}'
else
  cat >/dev/null || true
fi
`,
      { mode: 0o755 },
    );
    writeFileSync(join(hookBin, "curl"), `#!/usr/bin/env bash\nexit 0\n`, { mode: 0o755 });
    for (const stub of ["chown", "install"]) {
      writeFileSync(join(hookBin, stub), `#!/usr/bin/env bash\nexit 0\n`, { mode: 0o755 });
    }
    const runHook = (hook, appDir, extraEnv = {}) =>
      spawnSync("bash", [hook], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${hookBin}:${process.env.PATH}`,
          APP_DATA_DIR: appDir,
          APP_DATA_ROOT: join(appDir, "data"),
          APP_COWORKOS_OWNER_PASSWORD: "synthetic-owner-password",
          ...extraEnv,
        },
      });

    const freshHookDir = join(root, "hook-fresh");
    mkdirSync(freshHookDir, { recursive: true });
    const rFreshPre = runHook(preStart, freshHookDir);
    assert.equal(rFreshPre.status, 0, rFreshPre.stderr);
    const freshEnv = readFileSync(join(freshHookDir, "data/configuration/app.env"), "utf8");
    assert.match(freshEnv, /^COWORKOS_OWNER_EMAIL=dono@coworkos\.local$/m);
    assert.match(freshEnv, /^COWORKOS_PUBLIC_URL=https:\/\/node\.example\.ts\.net:8460$/m);
    assert.equal(readFileSync(join(freshHookDir, "coworkos.env"), "utf8"), freshEnv);
    const rFreshPost = runHook(postStart, freshHookDir);
    assert.equal(rFreshPost.status, 0, rFreshPost.stderr);
    const freshCalls = readFileSync(hookLog, "utf8");
    assert.match(freshCalls, /--workdir \/opt\/coworkos\/web gx-coworkos_app_1 node owner-password\.cjs/);
    assert.equal(existsSync(join(freshHookDir, "data/owner-password-initialized")), true);
    assert.doesNotMatch(freshCalls, /--https=443/);

    writeFileSync(hookLog, "");
    const migratedHookDir = join(root, "hook-migrated");
    const rMigHook = runMigrate(["--from", srcRe, "--to", migratedHookDir], binOk);
    assert.equal(rMigHook.status, 0, rMigHook.stderr);
    const rMigPre = runHook(preStart, migratedHookDir);
    assert.equal(rMigPre.status, 0, rMigPre.stderr);
    const rMigPost = runHook(postStart, migratedHookDir);
    assert.equal(rMigPost.status, 0, rMigPost.stderr);
    assert.doesNotMatch(readFileSync(hookLog, "utf8"), /owner-password\.cjs/);

    writeFileSync(hookLog, "");
    const rWorkosPre = runHook(preStart, dstWorkos);
    assert.equal(rWorkosPre.status, 0, rWorkosPre.stderr);
    const rWorkosPost = runHook(postStart, dstWorkos);
    assert.equal(rWorkosPost.status, 0, rWorkosPost.stderr);
    assert.doesNotMatch(readFileSync(hookLog, "utf8"), /owner-password\.cjs/);

    writeFileSync(hookLog, "");
    const portConflict = runHook(postStart, dstWorkos, { FAKE_SERVE_CONFLICT: "1" });
    assert.notEqual(portConflict.status, 0);
    assert.match(portConflict.stderr, /port 8460 is already assigned/);
    assert.doesNotMatch(readFileSync(hookLog, "utf8"), /serve --bg/);

    rmSync(join(migratedHookDir, "data/configuration/app.env"));
    const hookMissing = runHook(preStart, migratedHookDir);
    assert.notEqual(hookMissing.status, 0);
    assert.match(hookMissing.stderr, /missing configuration\/app\.env/);
    assert.equal(existsSync(join(migratedHookDir, "data/configuration/app.env")), false);
    writeFileSync(
      join(migratedHookDir, "data/configuration/app.env"),
      "COWORKOS_CONTROL_PLANE=1\nCOWORKOS_MULTI_TENANCY=0\nCOWORKOS_AUTH_REQUIRED=0\nCOWORKOS_PUBLIC_URL=https://node.example.ts.net:8460\n",
    );
    const hookBad = runHook(preStart, migratedHookDir);
    assert.notEqual(hookBad.status, 0);
    assert.match(hookBad.stderr, /requires COWORKOS_MULTI_TENANCY=1/);

    // 4. Divergent HERMES_DENCH_* / COWORKOS_* key collision -> refused without leaking values
    seedGxDench(srcCollision, {
      appEnv: [
        "HERMES_DENCH_CONTROL_PLANE=1",
        "HERMES_DENCH_MULTI_TENANCY=1",
        "HERMES_DENCH_AUTH_REQUIRED=1",
        "HERMES_DENCH_AUDIT=1",
        "HERMES_DENCH_OWNER_EMAIL=owner@example.invalid",
        "COWORKOS_PUBLIC_URL=https://secret-a.example.ts.net:8460",
        "HERMES_DENCH_PUBLIC_URL=https://secret-b.example.ts.net:8460",
        "",
      ].join("\n"),
    });
    const rCol = runMigrate(["--from", srcCollision, "--to", join(root, "dst-col")], binOk);
    assert.notEqual(rCol.status, 0);
    assert.match(rCol.stderr, /ENV_COLLISION/);
    assert.doesNotMatch(rCol.stderr, /secret-a|secret-b/);

    // 4b. Identical HERMES_DENCH_* / COWORKOS_* pair deduplicates cleanly without losing value
    seedGxDench(srcIdentical, {
      appEnv: [
        "COWORKOS_PUBLIC_URL=https://node.example.ts.net:8460",
        "HERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460",
        "HERMES_DENCH_CONTROL_PLANE=1",
        "HERMES_DENCH_MULTI_TENANCY=1",
        "HERMES_DENCH_AUTH_REQUIRED=1",
        "HERMES_DENCH_AUDIT=1",
        "HERMES_DENCH_OWNER_EMAIL=owner@example.invalid",
        "",
      ].join("\n"),
    });
    const dstIdentical = join(root, "dst-identical");
    assert.equal(runMigrate(["--from", srcIdentical, "--to", dstIdentical], binOk).status, 0);
    const dedupEnv = readFileSync(join(dstIdentical, "data/configuration/app.env"), "utf8");
    assert.equal(dedupEnv.match(/^COWORKOS_PUBLIC_URL=/gm)?.length, 1);
    assert.doesNotMatch(dedupEnv, /^HERMES_DENCH_/m);

    // 5. Partial login trio -> refused
    seedGxDench(srcBadTrio, {
      appEnv: "HERMES_DENCH_AUTH_REQUIRED=1\nHERMES_DENCH_PUBLIC_URL=https://node.example.ts.net:8460\n",
    });
    assert.match(runMigrate(["--from", srcBadTrio, "--to", join(root, "dst-trio")], binOk).stderr, /INVALID_LOGIN_CONFIG/);

    // 6. Critical symlink -> refused
    seedGxDench(srcSymlink);
    rmSync(join(srcSymlink, "data/owner-password-initialized"));
    symlinkSync("/etc/hosts", join(srcSymlink, "data/owner-password-initialized"));
    assert.match(runMigrate(["--from", srcSymlink, "--to", join(root, "dst-sym")], binOk).stderr, /symlink/);

    // 7. Docker missing/error, active containers, postmaster.pid, uncertain status, active lock -> all fail closed
    seedGxDench(srcValid);
    assert.match(
      runMigrate(["--from", srcValid, "--to", join(root, "dst-nodocker")], null, { pathOverride: "/usr/bin:/bin" }).stderr,
      /docker CLI is unavailable/,
    );
    assert.match(runMigrate(["--from", srcValid, "--to", join(root, "dst-err")], binErr).stderr, /docker ps failed/);
    assert.match(runMigrate(["--from", srcValid, "--to", join(root, "dst-init")], binRunInit).stderr, /gx-dench_whatsapp-init_1/);
    assert.match(runMigrate(["--from", srcValid, "--to", join(root, "dst-comp")], binRunComp).stderr, /gx-dench_computer_1/);
    assert.match(runMigrate(["--from", srcValid, "--to", join(root, "dst-cowork")], binRunCowork).stderr, /gx-coworkos_app_1/);

    seedGxDench(srcDbPid);
    mkdirSync(join(srcDbPid, "data/instance/whatsapp-native/postgres"), { recursive: true });
    writeFileSync(join(srcDbPid, "data/instance/whatsapp-native/postgres/postmaster.pid"), "1234\n");
    assert.match(runMigrate(["--from", srcDbPid, "--to", join(root, "dst-pid")], binOk).stderr, /postmaster\.pid/);

    for (const badStatus of ["ready", "starting", "unknown-state"]) {
      const s = join(root, `status-${badStatus}`);
      seedGxDench(s, { status: badStatus });
      assert.notEqual(runMigrate(["--from", s, "--to", join(root, `dst-status-${badStatus}`)], binOk).status, 0);
    }

    seedGxDench(srcLocked);
    writeFileSync(join(srcLocked, "data/.server-host.lock"), "123\n");
    const flockBin = makeFakeDockerBin(root);
    writeFileSync(join(flockBin, "flock"), `#!/usr/bin/env bash\nexit 1\n`, { mode: 0o755 });
    const rLocked = runMigrate(["--from", srcLocked, "--to", join(root, "dst-locked")], flockBin);
    assert.notEqual(rLocked.status, 0);
    assert.match(rLocked.stderr, /active lock detected/);

    // 8. Incomplete source / unreadable file during copy -> refused without leaving staging/destination behind
    seedGxDench(srcMissingHome);
    rmSync(join(srcMissingHome, "data/home"), { recursive: true, force: true });
    assert.match(runMigrate(["--from", srcMissingHome, "--to", join(root, "dst-nohome")], binOk).stderr, /missing, unreadable or symlinked/);
    assert.equal(existsSync(join(root, "dst-nohome")), false);

    seedGxDench(srcUnreadable);
    const unreadableFile = join(srcUnreadable, "data/home/.omp/secret.bin");
    writeFileSync(unreadableFile, "blocked\n", { mode: 0o000 });
    const dstUnreadable = join(root, "dst-unreadable");
    const rUnreadable = runMigrate(["--from", srcUnreadable, "--to", dstUnreadable], binOk);
    chmodSync(unreadableFile, 0o600);
    assert.notEqual(rUnreadable.status, 0);
    assert.equal(existsSync(dstUnreadable), false);
    assert.equal(readdirSync(root).filter((n) => n.startsWith(".gx-coworkos.migrating-")).length, 0);

    // 9. Non-empty destination conflict -> refused without touching destination
    const conflict = join(root, "dst-conflict");
    mkdirSync(conflict, { recursive: true });
    writeFileSync(join(conflict, "keep.txt"), "existing");
    assert.match(runMigrate(["--from", srcValid, "--to", conflict], binOk).stderr, /conflict/);
    assert.equal(readFileSync(join(conflict, "keep.txt"), "utf8"), "existing");
    assert.equal(existsSync(join(srcValid, "data/configuration/app.env")), true);
  } finally {
    if (existsSync(srcValid)) chmodSync(srcValid, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});
