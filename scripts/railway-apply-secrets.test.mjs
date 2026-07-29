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
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

function runPreseed(file) {
  const result = spawnSync(
    "bash",
    [script, "--rotation-preseed", "--dry-run"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        ENV_FILE: file,
        RAILWAY_ENVIRONMENT: "production",
      },
    },
  );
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
    new RegExp(`^${key}=(.*)$`, "m")
      .exec(text)?.[1]
      ?.replace(/^["']|["']$/g, "");

  assert.equal(value("R2_BUCKET"), "gogocash-catalog-production");
  assert.equal(value("R2_PUBLIC_BASE_URL"), "https://media.gogocash.co");
});

test("template > .env.railway.production.example > emits only canonical production hosts", () => {
  const text = readFileSync(examplePath, "utf8");

  for (const expected of [
    "ADMIN_APP_URL=https://admin.gogocash.co",
    "WEB_APP_URL=https://app.gogocash.co",
    "CUSTOMER_APP_URL=https://app.gogocash.co",
    "CUSTOMER_FRONTEND_URL=https://app.gogocash.co",
    "API_BASE_URL=https://api.gogocash.co",
    "EMAIL_LOGO_URL=https://media.gogocash.co/email/gogocash-logo.png",
    "NEXT_PUBLIC_API_URL=https://api.gogocash.co",
    "NEXT_PUBLIC_APP_URL=https://app.gogocash.co",
    "NEXTAUTH_URL=https://admin.gogocash.co",
    "EXPO_PUBLIC_API_URL=https://api.gogocash.co",
    "EXPO_PUBLIC_FRONTEND_URL=https://app.gogocash.co",
  ]) {
    assert.match(text, new RegExp(`^${expected.replaceAll(".", "\\.")}$`, "m"));
  }
  assert.doesNotMatch(
    text,
    /^[A-Z0-9_]+=.*(?:api-beta|admin-beta|beta)\.gogocash\.co/m,
    "legacy production aliases must never be emitted by the production template",
  );
});

test("apply contract > forwards every canonical URL producer to its owning service", () => {
  const scriptText = readFileSync(script, "utf8");

  for (const name of [
    "ADMIN_APP_URL",
    "WEB_APP_URL",
    "CUSTOMER_APP_URL",
    "CUSTOMER_FRONTEND_URL",
    "API_BASE_URL",
    "EMAIL_LOGO_URL",
  ]) {
    assert.match(scriptText, new RegExp(`set_var gogocash-api ${name}(?:\\n|$)`));
  }
  assert.match(
    scriptText,
    /set_var gogocash-admin NEXT_PUBLIC_APP_URL(?:\n|$)/,
  );
});

test("template > .env.railway.production.example > is sourceable by the script", () => {
  // An unquoted <PLACEHOLDER> is a shell redirection, not a literal, so an
  // unfilled template used to abort with a bogus "No such file or directory".
  const result = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail; set -a; source "$1"; set +a; echo SOURCED_OK',
      "_",
      examplePath,
    ],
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

  assert.deepEqual(
    offenders,
    [],
    "unquoted <PLACEHOLDER> will be parsed as a redirect",
  );
});

// ── the guard ───────────────────────────────────────────────────────────────

test("apply --dry-run > given staging media values targeting production > refuses and names the keys", () => {
  const result = runApply({
    file: envFile(STAGING_MEDIA),
    environment: "production",
  });

  assert.notEqual(
    result.status,
    0,
    `expected refusal, got 0\n${result.output}`,
  );
  assert.match(result.output, /R2_BUCKET/);
  assert.match(result.output, /R2_PUBLIC_BASE_URL/);
});

test("apply --dry-run > given correct production media values > proceeds", () => {
  const result = runApply({
    file: envFile(PRODUCTION_MEDIA),
    environment: "production",
  });

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /done/);
});

test("apply --dry-run > given staging media values targeting the preview env > proceeds", () => {
  // Staging markers are CORRECT for the preview environment. The guard must
  // compare against the target env, not blanket-ban the string "staging".
  const result = runApply({
    file: envFile(STAGING_MEDIA),
    environment: "preview",
  });

  assert.equal(result.status, 0, result.output);
});

test("apply --dry-run > given production media values targeting the preview env > refuses", () => {
  const result = runApply({
    file: envFile(PRODUCTION_MEDIA),
    environment: "preview",
  });

  assert.notEqual(
    result.status,
    0,
    `expected refusal, got 0\n${result.output}`,
  );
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
  const result = runApply({
    file: envFile("JWT_SECRET=abc123"),
    environment: "production",
  });

  assert.equal(result.status, 0, result.output);
});

test("rotation preseed > requires and applies JWT-independent dependencies only", () => {
  const result = runPreseed(
    envFile(
      [
        "ANALYTICS_ACTOR_HMAC_SECRET=analytics-test-only",
        "MEDIA_UPLOAD_SIGNING_SECRET=media-test-only",
        "INVOLVE_SECRET=current-test-only",
        "INVOLVE_SECRET_OLD=rollback-test-only",
        "JWT_SECRET=must-not-apply",
        "JWT_ADMIN_SECRET=must-not-apply-either",
      ].join("\n"),
    ),
  );

  assert.equal(result.status, 0, result.output);
  for (const key of [
    "ANALYTICS_ACTOR_HMAC_SECRET",
    "MEDIA_UPLOAD_SIGNING_SECRET",
    "INVOLVE_SECRET",
    "INVOLVE_SECRET_OLD",
  ]) {
    assert.match(result.output, new RegExp(`set\\s+${key} -> gogocash-api`));
  }
  assert.doesNotMatch(result.output, /set\s+JWT_SECRET/);
  assert.doesNotMatch(result.output, /set\s+JWT_ADMIN_SECRET/);
  assert.doesNotMatch(result.output, /test-only|must-not-apply/);
});

test("rotation preseed > missing a dependency fails before writes", () => {
  const result = runPreseed(
    envFile(
      [
        "ANALYTICS_ACTOR_HMAC_SECRET=analytics-test-only",
        "MEDIA_UPLOAD_SIGNING_SECRET=media-test-only",
        "INVOLVE_SECRET=current-test-only",
      ].join("\n"),
    ),
  );

  assert.notEqual(result.status, 0);
  assert.match(result.output, /INVOLVE_SECRET_OLD/);
  assert.doesNotMatch(result.output, /set\s+/);
});

test("rotation preseed > passes values on stdin, suppresses partial deploys, then redeploys once", () => {
  const root = mkdtempSync(join(tmpdir(), "railway-cli-fake-"));
  tmpRoots.push(root);
  const binDir = join(root, "bin");
  const callLog = join(root, "calls.log");
  mkdirSync(binDir);
  writeFileSync(
    join(binDir, "railway"),
    `#!/usr/bin/env bash
set -euo pipefail
printf 'args' >> "$RAILWAY_FAKE_LOG"
printf ' <%s>' "$@" >> "$RAILWAY_FAKE_LOG"
printf '\\n' >> "$RAILWAY_FAKE_LOG"
if [[ "\${1:-}" == "variable" && "\${2:-}" == "set" ]]; then
  IFS= read -r value || true
  printf 'stdin-bytes=%s\\n' "\${#value}" >> "$RAILWAY_FAKE_LOG"
fi
`,
    { mode: 0o700 },
  );
  const secretValues = [
    "analytics-test-only",
    "media-test-only",
    "current-test-only",
    "rollback-test-only",
  ];
  const file = envFile(
    [
      `ANALYTICS_ACTOR_HMAC_SECRET=${secretValues[0]}`,
      `MEDIA_UPLOAD_SIGNING_SECRET=${secretValues[1]}`,
      `INVOLVE_SECRET=${secretValues[2]}`,
      `INVOLVE_SECRET_OLD=${secretValues[3]}`,
    ].join("\n"),
  );

  const result = spawnSync("bash", [script, "--rotation-preseed"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      ENV_FILE: file,
      PATH: `${binDir}:${process.env.PATH}`,
      RAILWAY_ENVIRONMENT: "production",
      RAILWAY_FAKE_LOG: callLog,
    },
  });
  const calls = readFileSync(callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.equal(result.status, 0, output);
  assert.equal((calls.match(/<variable> <set>/g) ?? []).length, 4);
  assert.equal((calls.match(/<redeploy>/g) ?? []).length, 1);
  assert.equal((calls.match(/<--stdin>/g) ?? []).length, 4);
  assert.equal((calls.match(/<--skip-deploys>/g) ?? []).length, 4);
  for (const value of secretValues) {
    assert.doesNotMatch(output, new RegExp(value));
  }
});
