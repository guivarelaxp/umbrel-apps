#!/usr/bin/env node
/**
 * Materializes a publishable `gx-coworkos` Umbrel package from this staging tree
 * once both real CoworkOS GHCR digests exist. Never invents digests, accepts
 * mutable tags, or reuses the legacy `gx-dench` digests.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const STAGING_DIR = dirname(fileURLToPath(import.meta.url));
const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const SHA_RE = /^[a-f0-9]{40}$/;
const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}-[a-f0-9]{8}(?:-[a-z0-9]+)?$/;

/** Known legacy gx-dench digests that MUST NEVER be reused for gx-coworkos. */
export const FORBIDDEN_LEGACY_DIGESTS = Object.freeze([
  "sha256:707f06a61f45cb6d3a6fce6bba801cf551f2bed60a293b262c6df62c84eb8738",
  "sha256:9f5711ae4065fb679f29836040940fbf7227149d4223f656c286fd7ce044bfc6",
]);

function validateInputs({ appDigest, computerDigest, commitSha, version }) {
  if (!DIGEST_RE.test(appDigest ?? "")) throw new Error("Invalid --app-digest (expected sha256:<64 hex>).");
  if (!DIGEST_RE.test(computerDigest ?? "")) throw new Error("Invalid --computer-digest (expected sha256:<64 hex>).");
  if (appDigest === computerDigest) throw new Error("--app-digest and --computer-digest must be distinct.");
  if (FORBIDDEN_LEGACY_DIGESTS.includes(appDigest) || FORBIDDEN_LEGACY_DIGESTS.includes(computerDigest)) {
    throw new Error("Refusing to reuse legacy gx-dench image digest for gx-coworkos.");
  }
  if (!SHA_RE.test(commitSha ?? "")) throw new Error("Invalid --commit (expected 40 lowercase hex chars).");
  if (!VERSION_RE.test(version ?? "")) {
    throw new Error("Invalid --version (expected YYYY.MM.DD-<8hex>[-suffix]).");
  }
  const shortSha = commitSha.slice(0, 8);
  const versionSha = version.match(/^\d{4}\.\d{2}\.\d{2}-([a-f0-9]{8})(?:-[a-z0-9]+)?$/)?.[1];
  if (versionSha !== shortSha) {
    throw new Error(`--version commit suffix (${versionSha}) does not match --commit prefix (${shortSha}).`);
  }
}

export function materializePackage({ appDigest, computerDigest, commitSha, version, outDir }) {
  validateInputs({ appDigest, computerDigest, commitSha, version });
  const destination = resolve(outDir);
  if (lstatSync(destination, { throwIfNoEntry: false })) {
    throw new Error(`Output directory already exists; refusing to overwrite: ${destination}`);
  }
  const composeTemplate = readFileSync(join(STAGING_DIR, "docker-compose.yml.template"), "utf8");
  const appTemplate = readFileSync(join(STAGING_DIR, "umbrel-app.yml.template.in"), "utf8");

  const compose = composeTemplate
    .replaceAll("__COWORKOS_APP_DIGEST__", appDigest)
    .replaceAll("__COWORKOS_COMPUTER_DIGEST__", computerDigest)
    .replaceAll("__COWORKOS_COMMIT_SHA__", commitSha);
  const manifestTemplate = appTemplate.replaceAll("__COWORKOS_VERSION__", version);
  const manifest = manifestTemplate.replace('defaultPassword: "${APP_COWORKOS_OWNER_PASSWORD}"', 'defaultPassword: ""');

  for (const [label, content] of [["docker-compose.yml", compose], ["umbrel-app.yml.template", manifestTemplate], ["umbrel-app.yml", manifest]]) {
    if (/__COWORKOS_[A-Z_]+__/.test(content)) throw new Error(`Unresolved placeholder in ${label}.`);
  }

  mkdirSync(dirname(destination), { recursive: true });
  mkdirSync(destination, { mode: 0o755 });
  try {
    for (const rel of ["exports.sh", "coworkos.env", "icon.svg", "README.md", "AGENTS.md", "hooks", "scripts"]) {
      const src = join(STAGING_DIR, rel);
      if (existsSync(src)) cpSync(src, join(destination, rel), { recursive: true, preserveTimestamps: true });
    }
    writeFileSync(join(destination, "docker-compose.yml"), compose);
    writeFileSync(join(destination, "umbrel-app.yml.template"), manifestTemplate);
    writeFileSync(join(destination, "umbrel-app.yml"), manifest);
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    throw error;
  }
  return destination;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        "app-digest": { type: "string" },
        "computer-digest": { type: "string" },
        commit: { type: "string" },
        version: { type: "string" },
        out: { type: "string" },
      },
    });
    if (!values.out) throw new Error("--out is required.");
    const output = materializePackage({
      appDigest: values["app-digest"],
      computerDigest: values["computer-digest"],
      commitSha: values.commit,
      version: values.version,
      outDir: values.out,
    });
    console.log(`Materialized gx-coworkos package at ${output}`);
  } catch (error) {
    console.error(`gx-coworkos materialize failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
