// Cross-environment guard for railway-apply-secrets.sh.
//
// The script defaults to RAILWAY_ENVIRONMENT=production and pushes R2_BUCKET /
// R2_PUBLIC_BASE_URL. Its input is a copy of .env.railway.production.example,
// which historically shipped STAGING media values — so a re-run with defaults
// would silently repoint live production media at the staging bucket. Every
// existing production offer row would then resolve against a bucket that is
// not where production writes.
//
// These tests pin two things: the shipped template carries production values,
// and the script refuses to apply a contradicting one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = resolve(repoRoot, "scripts/railway-apply-secrets.sh");
const examplePath = resolve(repoRoot, ".env.railway.production.example");

const tmpRoots = [];
function envFile(contents) {
  const dir = mkdtempSync(join(tmpdir(), "railway-secrets-"));
  tmpRoots.push(dir);
  const file = join(dir, ".env.railway.test");
  writeFileSync(file, contents);
  return file;
}

test.after(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});

function runApply({ file, environment }) {
  // --dry-run never shells out to the `railway` CLI, so the guard is
  // exercised with no credentials and no network.
  const result = spawnSync("bash", [script, "--dry-run"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ENV_FILE: file, RAILWAY_ENVIRONMENT: environment },
  });
  return { ...result, output: `${result.stdout}${result.stderr}` };
}

const PRODUCTION_MEDIA = [
  "R2_BUCKET=gogocash-catalog-production",
  'R2_PUBLIC_BASE_URL="https://media.gogocash.co"',
].join("\n");

const STAGING_MEDIA = [
  "R2_BUCKET=gogocash-catalog-staging",
  'R2_PUBLIC_BASE_URL="https://media-staging.gogocash.co"',
].join("\n");

// ── the template itself ─────────────────────────────────────────────────────

test("template > .env.railway.production.example > carries PRODUCTION media values", () => {
  const text = readFileSync(examplePath, "utf8");
  const value = (key) =>
    new RegExp(`^${key}=(.*)$`, "m").exec(text)?.[1]?.replace(/^["']|["']$/g, "");

  assert.equal(value("R2_BUCKET"), "gogocash-catalog-production");
  assert.equal(value("R2_PUBLIC_BASE_URL"), "https://media.gogocash.co");
});

test("template > .env.railway.production.example > is sourceable by the script", () => {
  // An unquoted <PLACEHOLDER> is a shell redirection, not a literal, so an
  // unfilled template used to abort with a bogus "No such file or directory".
  const result = spawnSync(
    "bash",
    ["-c", 'set -euo pipefail; set -a; source "$1"; set +a; echo SOURCED_OK', "_", examplePath],
    { cwd: repoRoot, encoding: "utf8" },
  );

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /SOURCED_OK/);
});

test("template > every placeholder > is quoted so sourcing cannot redirect", () => {
  const text = readFileSync(examplePath, "utf8");
  const offenders = text
    .split("\n")
    .filter((line) => /^[A-Z0-9_]+=[^"']*<[A-Z0-9_]+>/.test(line));

  assert.deepEqual(offenders, [], "unquoted <PLACEHOLDER> will be parsed as a redirect");
});

// ── the guard ───────────────────────────────────────────────────────────────

test("apply --dry-run > given staging media values targeting production > refuses and names the keys", () => {
  const result = runApply({ file: envFile(STAGING_MEDIA), environment: "production" });

  assert.notEqual(result.status, 0, `expected refusal, got 0\n${result.output}`);
  assert.match(result.output, /R2_BUCKET/);
  assert.match(result.output, /R2_PUBLIC_BASE_URL/);
});

test("apply --dry-run > given correct production media values > proceeds", () => {
  const result = runApply({ file: envFile(PRODUCTION_MEDIA), environment: "production" });

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /done/);
});

test("apply --dry-run > given staging media values targeting the preview env > proceeds", () => {
  // Staging markers are CORRECT for the preview environment. The guard must
  // compare against the target env, not blanket-ban the string "staging".
  const result = runApply({ file: envFile(STAGING_MEDIA), environment: "preview" });

  assert.equal(result.status, 0, result.output);
});

test("apply --dry-run > given production media values targeting the preview env > refuses", () => {
  const result = runApply({ file: envFile(PRODUCTION_MEDIA), environment: "preview" });

  assert.notEqual(result.status, 0, `expected refusal, got 0\n${result.output}`);
});

test("apply --dry-run > given the guard trips > then no VALUE is ever printed", () => {
  // The script's core promise is that it logs `KEY -> service` and never a
  // value. A guard that echoes the offending value to explain itself would
  // break that for every secret-adjacent key.
  const result = runApply({
    file: envFile(`${STAGING_MEDIA}\nJWT_SECRET=super-secret-never-print-me`),
    environment: "production",
  });

  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.output, /super-secret-never-print-me/);
  assert.doesNotMatch(result.output, /gogocash-catalog-staging/);
});

test("apply --dry-run > given an explicit override > proceeds despite the mismatch", () => {
  const result = spawnSync("bash", [script, "--dry-run"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      ENV_FILE: envFile(STAGING_MEDIA),
      RAILWAY_ENVIRONMENT: "production",
      ALLOW_CROSS_ENV_MEDIA: "1",
    },
  });

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test("apply --dry-run > given media keys are absent entirely > proceeds", () => {
  // The script skips empty keys; the guard must not invent a failure for a
  // file that simply does not set media at all.
  const result = runApply({ file: envFile("JWT_SECRET=abc123"), environment: "production" });

  assert.equal(result.status, 0, result.output);
});
