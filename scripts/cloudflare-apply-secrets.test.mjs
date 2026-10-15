import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The applier against a fake wrangler that records its arguments and stdin,
// run from a throwaway repo layout holding a copy of the script and the two
// Worker configs, so the test does not depend on what this checkout contains.
// Every value is synthetic.
const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sourceScript = join(repoRoot, "scripts/cloudflare-apply-secrets.sh");
const EDGE = "synthetic-edge-secret-0123456789abcdef";
const AUTH = "synthetic-nextauth-secret-0123456789abcdef";
const SIGNIN = "synthetic-signin-0123456789";

function workspace(envBody, mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), "cf-secrets-"));
  const root = join(dir, "repo");
  mkdirSync(join(root, "scripts"), { recursive: true });
  copyFileSync(sourceScript, join(root, "scripts/cloudflare-apply-secrets.sh"));
  for (const config of [
    "infra/cloudflare/gateway/wrangler.preview.jsonc",
    "apps/admin/wrangler.preview.jsonc",
    "apps/admin/synthetic-api/wrangler.preview.jsonc",
  ]) {
    mkdirSync(join(root, config, ".."), { recursive: true });
    writeFileSync(join(root, config), "{}\n");
  }
  const envFile = join(dir, "values.env");
  writeFileSync(envFile, envBody);
  chmodSync(envFile, mode);
  const log = join(dir, "wrangler.log");
  const fake = join(dir, "wrangler");
  writeFileSync(
    fake,
    `#!/usr/bin/env bash\nset -euo pipefail\nstdin="$(cat)"\nprintf 'ARGS:%s\\nSTDIN:%s\\n' "$*" "$stdin" >> ${JSON.stringify(log)}\n`,
  );
  chmodSync(fake, 0o755);
  return { dir, root, envFile, log, fake };
}

function run(args, ws, extraEnv = {}, shellFlags = []) {
  return spawnSync("bash", [...shellFlags, join(ws.root, "scripts/cloudflare-apply-secrets.sh"), ...args], {
    cwd: ws.root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ENV_FILE: ws.envFile,
      WRANGLER_BIN: ws.fake,
      ...extraEnv,
    },
  });
}

const TOKEN_ENV = { CLOUDFLARE_API_TOKEN: "synthetic-token", CLOUDFLARE_ACCOUNT_ID: "synthetic-account" };
const fullFile = `GOGOCASH_CLOUDFLARE_LANE=preview\nCF_EDGE_SECRET=${EDGE}\nNEXTAUTH_URL=https://admin-preview.example.test\nNEXTAUTH_SECRET=${AUTH}\nSYNTHETIC_ADMIN_PASSWORD=${SIGNIN}\n`;
const recorded = (ws) => {
  try {
    return readFileSync(ws.log, "utf8");
  } catch {
    return "";
  }
};

test("apply > given admin-preview > then each value goes to wrangler on stdin, never in arguments or output", () => {
  const ws = workspace(fullFile);
  const result = run(["admin-preview"], ws, TOKEN_ENV);
  assert.equal(result.status, 0, result.stderr);
  const calls = recorded(ws);
  assert.match(calls, /ARGS:secret put NEXTAUTH_URL --config apps\/admin\/wrangler\.preview\.jsonc\nSTDIN:https:\/\/admin-preview\.example\.test\n/);
  assert.match(calls, new RegExp(`ARGS:secret put NEXTAUTH_SECRET --config apps/admin/wrangler\\.preview\\.jsonc\\nSTDIN:${AUTH}\\n`));
  assert.ok(!calls.includes("CF_EDGE_SECRET"), "the gateway key must not reach the admin Worker");
  assert.ok(!calls.includes("SYNTHETIC_ADMIN_PASSWORD"), "the synthetic API's key must not reach the admin Worker");
  assert.equal((calls.match(/ARGS:/g) ?? []).length, 2);
  for (const line of calls.split("\n").filter((l) => l.startsWith("ARGS:"))) {
    assert.ok(!line.includes(AUTH) && !line.includes(EDGE), "no value may appear in process arguments");
  }
  assert.ok(!result.stdout.includes(AUTH) && !result.stderr.includes(AUTH), "no value may be printed");
  assert.match(result.stdout, /NEXTAUTH_SECRET -> admin-preview/);
});

test("apply > given gateway-preview > then only CF_EDGE_SECRET is put", () => {
  const ws = workspace(fullFile);
  const result = run(["gateway-preview"], ws, TOKEN_ENV);
  assert.equal(result.status, 0, result.stderr);
  const calls = recorded(ws);
  assert.match(calls, new RegExp(`ARGS:secret put CF_EDGE_SECRET --config infra/cloudflare/gateway/wrangler\\.preview\\.jsonc\\nSTDIN:${EDGE}\\n`));
  assert.equal((calls.match(/ARGS:/g) ?? []).length, 1);
});

test("apply > given admin-synthetic-api-preview > then only SYNTHETIC_ADMIN_PASSWORD is put, on the synthetic Worker", () => {
  const ws = workspace(fullFile);
  const result = run(["admin-synthetic-api-preview"], ws, TOKEN_ENV);
  assert.equal(result.status, 0, result.stderr);
  const calls = recorded(ws);
  assert.match(calls, new RegExp(`ARGS:secret put SYNTHETIC_ADMIN_PASSWORD --config apps/admin/synthetic-api/wrangler\\.preview\\.jsonc\\nSTDIN:${SIGNIN}\\n`));
  assert.equal((calls.match(/ARGS:/g) ?? []).length, 1);
  assert.ok(!result.stdout.includes(SIGNIN));
});

test("dry run > given values > then it lists KEY -> Worker only and never calls wrangler", () => {
  const ws = workspace(fullFile);
  const result = run(["admin-preview", "--dry-run"], ws);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[dry-run\] NEXTAUTH_SECRET -> admin-preview/);
  assert.ok(!result.stdout.includes(AUTH));
  assert.equal(recorded(ws), "");
});

test("refusals > given xtrace, a bad target, a readable file, no lane, unknown keys, http or short secrets > then nothing is put", () => {
  const cases = [
    { name: "xtrace", ws: workspace(fullFile), args: ["admin-preview"], env: TOKEN_ENV, flags: ["-x"], error: /xtrace is refused/ },
    { name: "app-web", ws: workspace(fullFile), args: ["app-web-preview"], env: TOKEN_ENV, error: /target must be/ },
    { name: "group-readable", ws: workspace(fullFile, 0o640), args: ["admin-preview"], env: TOKEN_ENV, error: /readable by group or others/ },
    { name: "no lane", ws: workspace(fullFile.replace("GOGOCASH_CLOUDFLARE_LANE=preview\n", "")), args: ["admin-preview"], env: TOKEN_ENV, error: /must set GOGOCASH_CLOUDFLARE_LANE=preview/ },
    { name: "production lane", ws: workspace(fullFile.replace("=preview", "=production")), args: ["admin-preview"], env: TOKEN_ENV, error: /must set GOGOCASH_CLOUDFLARE_LANE=preview/ },
    { name: "unknown key", ws: workspace(`${fullFile}DATABASE_URL=postgres://synthetic\n`), args: ["admin-preview"], env: TOKEN_ENV, error: /does not manage/ },
    { name: "http url", ws: workspace(fullFile.replace("https://admin-preview", "http://admin-preview")), args: ["admin-preview"], env: TOKEN_ENV, error: /NEXTAUTH_URL must be an https:\/\/ URL/ },
    { name: "API_URL", ws: workspace(`${fullFile}API_URL=https://api.example.test\n`), args: ["admin-preview"], env: TOKEN_ENV, error: /sets API_URL\. On Workers the admin's only upstream is its service binding \(ADMIN_API_UPSTREAM/ },
    { name: "short sign-in password", ws: workspace(fullFile.replace(SIGNIN, "short-pw")), args: ["admin-synthetic-api-preview"], env: TOKEN_ENV, error: /SYNTHETIC_ADMIN_PASSWORD must be at least 16/ },
    { name: "short secret", ws: workspace(fullFile.replace(AUTH, "short")), args: ["admin-preview"], env: TOKEN_ENV, error: /NEXTAUTH_SECRET must be at least 32/ },
    { name: "no token", ws: workspace(fullFile), args: ["admin-preview"], env: {}, error: /CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required/ },
    { name: "not key=value", ws: workspace(`${fullFile}export NEXTAUTH_SECRET=x\n`), args: ["admin-preview"], env: TOKEN_ENV, error: /not KEY=VALUE/ },
  ];
  for (const c of cases) {
    const result = run(c.args, c.ws, c.env, c.flags ?? []);
    assert.notEqual(result.status, 0, `${c.name} must fail`);
    assert.match(result.stderr, c.error, `${c.name}: ${result.stderr}`);
    assert.equal(recorded(c.ws), "", `${c.name} must not call wrangler`);
    assert.ok(![AUTH, EDGE, SIGNIN].some((v) => result.stderr.includes(v)), `${c.name} must not print a value`);
  }
});

test("template > given the committed example > then every value is blank except the lane marker", () => {
  const template = readFileSync(join(repoRoot, ".env.cloudflare.preview.example"), "utf8");
  const assignments = [...template.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(
    assignments.map(([k]) => k),
    ["GOGOCASH_CLOUDFLARE_LANE", "CF_EDGE_SECRET", "NEXTAUTH_URL", "NEXTAUTH_SECRET", "SYNTHETIC_ADMIN_PASSWORD"],
  );
  for (const [key, value] of assignments) {
    assert.equal(value, key === "GOGOCASH_CLOUDFLARE_LANE" ? "preview" : "", `${key} must stay blank in the template`);
  }
});
