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
import { generateKeyPairSync } from "node:crypto";
import {
  existsSync,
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
const appDockerfiles = [
  resolve(repoRoot, "apps/app/Dockerfile.web.depot"),
  resolve(repoRoot, "apps/app/Dockerfile.web.railway"),
];

const PROJECT_ID = "9b10473a-2831-4115-a69d-091e41f0511f";
const RAILWAY_TARGETS = {
  production: {
    environmentId: "b24540c5-dc62-4585-9285-86485e86a399",
    services: {
      "gogocash-api": "912b6753-2f4c-46c5-bdd8-4eebfa0d3271",
      "gogocash-admin": "d51b463c-6efd-4da9-a021-8a0990b9d312",
    },
  },
  preview: {
    environmentId: "477ad843-3947-4392-9ff7-817c5d2d8d52",
    services: {
      "gogocash-api-preview": "3d541b8e-ad90-4fee-be19-75634338bdfd",
      "gogocash-admin-preview": "11a4e1da-bae6-4a10-8b1d-e141ea2eac06",
    },
  },
};

function railwayStatusJson(environment, overrides = {}) {
  const target = RAILWAY_TARGETS[environment];
  const services = Object.entries(target.services).map(([name, id]) => ({
    id,
    name,
  }));
  const base = {
    id: PROJECT_ID,
    name: "GoGoCash",
    environments: {
      edges: [
        {
          node: {
            id: target.environmentId,
            name: environment,
            serviceInstances: {
              edges: services.map((service) => ({
                node: {
                  environmentId: target.environmentId,
                  serviceId: service.id,
                  serviceName: service.name,
                },
              })),
            },
          },
        },
      ],
    },
    services: {
      edges: services.map((service) => ({ node: service })),
    },
  };
  return JSON.stringify({ ...base, ...overrides });
}

function alteredRailwayStatusJson(environment, alter) {
  const status = JSON.parse(railwayStatusJson(environment));
  alter(status);
  return JSON.stringify(status);
}

const tmpRoots = [];
function envFile(contents) {
  const dir = mkdtempSync(join(tmpdir(), "railway-secrets-"));
  tmpRoots.push(dir);
  const file = join(dir, ".env.railway.test");
  writeFileSync(file, contents);
  return file;
}

function mutationEnvFile(contents, environment) {
  return envFile(
    [`GOGOCASH_RAILWAY_LANE=${environment}`, contents]
      .filter(Boolean)
      .join("\n"),
  );
}

function fakeRailwayCli() {
  const root = mkdtempSync(join(tmpdir(), "railway-cli-fake-"));
  tmpRoots.push(root);
  const binDir = join(root, "bin");
  const callLog = join(root, "calls.log");
  const setCount = join(root, "set-count");
  const redeployCount = join(root, "redeploy-count");
  mkdirSync(binDir);
  writeFileSync(callLog, "");
  writeFileSync(setCount, "0");
  writeFileSync(redeployCount, "0");
  writeFileSync(
    join(binDir, "railway"),
    `#!/usr/bin/env bash
set -euo pipefail
printf 'args' >> "$RAILWAY_FAKE_LOG"
printf ' <%s>' "$@" >> "$RAILWAY_FAKE_LOG"
printf '\\n' >> "$RAILWAY_FAKE_LOG"
if [[ "\${1:-}" == "status" ]]; then
  printf '%s\\n' "$RAILWAY_FAKE_STATUS_JSON"
  exit "\${RAILWAY_FAKE_STATUS_EXIT:-0}"
elif [[ "\${1:-}" == "variable" && "\${2:-}" == "set" ]]; then
  IFS= read -r value || true
  printf 'stdin-bytes=%s\\n' "\${#value}" >> "$RAILWAY_FAKE_LOG"
  count="$(( $(<"$RAILWAY_FAKE_SET_COUNT") + 1 ))"
  printf '%s' "$count" > "$RAILWAY_FAKE_SET_COUNT"
  if [[ "\${RAILWAY_FAKE_SIGNAL_SET_AT:-0}" == "$count" ]]; then
    kill -s "\${RAILWAY_FAKE_SIGNAL:-TERM}" "$PPID"
    sleep 0.1
    exit 44
  fi
  if [[ "\${RAILWAY_FAKE_FAIL_SET_AT:-0}" == "$count" ]]; then
    exit 42
  fi
elif [[ "\${1:-}" == "redeploy" ]]; then
  count="$(( $(<"$RAILWAY_FAKE_REDEPLOY_COUNT") + 1 ))"
  printf '%s' "$count" > "$RAILWAY_FAKE_REDEPLOY_COUNT"
  if [[ "\${RAILWAY_FAKE_FAIL_REDEPLOY_AT:-0}" == "$count" ]]; then
    exit 43
  fi
fi
`,
    { mode: 0o700 },
  );
  return { binDir, callLog, setCount, redeployCount };
}

function fakeRailwayEnv(fake, overrides = {}) {
  const environment =
    overrides.RAILWAY_ENVIRONMENT === "production" ? "production" : "preview";
  return {
    ...process.env,
    PATH: `${fake.binDir}:${process.env.PATH}`,
    RAILWAY_FAKE_LOG: fake.callLog,
    RAILWAY_FAKE_SET_COUNT: fake.setCount,
    RAILWAY_FAKE_REDEPLOY_COUNT: fake.redeployCount,
    RAILWAY_FAKE_STATUS_JSON: railwayStatusJson(environment),
    ...overrides,
  };
}

function appBuildArgKeys(file) {
  return [
    ...readFileSync(file, "utf8").matchAll(
      /^ARG (EXPO_PUBLIC_[A-Z0-9_]+)(?:=.*)?$/gm,
    ),
  ].map((match) => match[1]);
}

function scriptArrayKeys(name) {
  const text = readFileSync(script, "utf8");
  const block = new RegExp(`${name}=\\(\\n([\\s\\S]*?)\\n\\)`).exec(text)?.[1];
  assert.ok(block, `${name} array must exist`);
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

function scriptAppBuildKeys() {
  return scriptArrayKeys("APP_WEB_BUILD_TIME_KEYS");
}

function templateAssignmentKeys() {
  return [
    ...readFileSync(examplePath, "utf8").matchAll(/^([A-Z][A-Z0-9_]*)=/gm),
  ].map((match) => match[1]);
}

function callLines(callLog) {
  return readFileSync(callLog, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("args"));
}

function callService(line) {
  return /<--service> <([^>]+)>/.exec(line)?.[1];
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
    "NEXTAUTH_URL=https://admin.gogocash.co",
  ]) {
    assert.match(text, new RegExp(`^${expected.replaceAll(".", "\\.")}$`, "m"));
  }
  assert.doesNotMatch(
    text,
    /^[A-Z0-9_]+=.*(?:api-beta|admin-beta|beta)\.gogocash\.co/m,
    "legacy production aliases must never be emitted by the production template",
  );
  for (const buildTimeKey of templateAssignmentKeys().filter(
    (key) => key.startsWith("NEXT_PUBLIC_") || key.startsWith("EXPO_PUBLIC_"),
  )) {
    assert.match(
      text,
      new RegExp(`^${buildTimeKey}=$`, "m"),
      `${buildTimeKey} must remain blank in the runtime-only template`,
    );
  }
});

test("app contract > manages every EXPO_PUBLIC build arg from both Dockerfiles", () => {
  const managed = [...scriptAppBuildKeys()].sort();
  // 30 base keys + 2 GoGoPass flags (upsell, plan change) + Launch V2
  // + 4 v2 engagement flags + 2 in-app chat flags + GoGoLink server resolver
  // + Solana wallet ceiling (#2995) + design mix (style-guide design, #3409).
  // The retired referral-reward flag was removed from the base set.
  assert.equal(managed.length, 42);

  for (const dockerfile of appDockerfiles) {
    assert.deepEqual([...appBuildArgKeys(dockerfile)].sort(), managed);
  }
});

test("apply contract > intentionally manages every canonical template assignment", () => {
  const managed = new Set([
    ...scriptArrayKeys("FILE_METADATA_KEYS"),
    ...scriptArrayKeys("API_KEYS"),
    ...scriptArrayKeys("API_CRON_OWNER_KEYS"),
    ...scriptArrayKeys("ADMIN_BUILD_TIME_KEYS"),
    ...scriptArrayKeys("ADMIN_RUNTIME_KEYS"),
    ...scriptAppBuildKeys(),
  ]);
  const unmanaged = templateAssignmentKeys().filter((key) => !managed.has(key));

  assert.deepEqual(unmanaged, []);
});

test("template > canonical runtime-only copy reaches the value-free plan", () => {
  const result = runApply({
    file: envFile(readFileSync(examplePath, "utf8")),
    environment: "production",
  });

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /preflight value-free plan/);
  assert.doesNotMatch(result.output, /set\s+(?:NEXT_PUBLIC_|EXPO_PUBLIC_)/);
});

test("apply contract > assigns every canonical URL producer to its owning key set", () => {
  const apiKeys = scriptArrayKeys("API_KEYS");
  const adminBuildTimeKeys = scriptArrayKeys("ADMIN_BUILD_TIME_KEYS");
  for (const name of [
    "ADMIN_APP_URL",
    "WEB_APP_URL",
    "CUSTOMER_APP_URL",
    "CUSTOMER_FRONTEND_URL",
    "API_BASE_URL",
    "EMAIL_LOGO_URL",
  ]) {
    assert.ok(apiKeys.includes(name), `${name} must belong to API_KEYS`);
  }
  assert.ok(
    adminBuildTimeKeys.includes("NEXT_PUBLIC_APP_URL"),
    "NEXT_PUBLIC_APP_URL must belong to ADMIN_BUILD_TIME_KEYS",
  );
});

// ── Solana payout rail (contract v0 §7.10, #3122) ───────────────────────────

// Every §7.10 name the API reads on Railway, minus the two signing keys (CRON
// owner only, below) and SOLANA_WITHDRAW_LOCAL_DEVNET, which only applies when
// RAILWAY_ENVIRONMENT_NAME is absent (§7.7) and so has no Railway service.
const SOLANA_API_KEYS = [
  "SOLANA_WITHDRAW_ENABLED",
  "SOLANA_WITHDRAW_REQUESTS_ENABLED",
  "SOLANA_WITHDRAW_SENDER_ENABLED",
  "SOLANA_WITHDRAW_RECONCILER_ENABLED",
  "SOLANA_CLUSTER",
  "SOLANA_PROGRAM_ID",
  "SOLANA_USDC_MINT",
  "SOLANA_CLAIM_AUTHORITY_PUBKEY",
  "SOLANA_FEE_PAYER_PUBKEY",
  "SOLANA_SIWS_DOMAIN",
  "SOLANA_SIWS_URI",
  "SOLANA_PROGRAM_UPGRADE_AUTHORITY",
  "SOLANA_PROGRAM_DEPLOY_SLOT",
  "SOLANA_RPC_URL",
  "SOLANA_RPC_PROVIDER_LABEL",
  "SOLANA_WITHDRAW_PILOT_APPROVED",
  "SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC",
  "SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC",
  "SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY",
  "SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY",
  "SOLANA_WITHDRAW_FEE_FLOOR_MINOR",
  "SOLANA_WITHDRAW_ATA_FEE_MINOR",
  "SOLANA_WITHDRAW_FX_SPREAD_BPS",
  "SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS",
  "SOLANA_WITHDRAW_FX_MIN_E8",
  "SOLANA_WITHDRAW_FX_MAX_E8",
  "SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS",
  "SOLANA_WITHDRAW_VAULT_LOW_ATOMIC",
  "SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS",
];
const SOLANA_KEYPAIR_KEYS = [
  "SOLANA_CLAIM_AUTHORITY_KEYPAIR",
  "SOLANA_FEE_PAYER_KEYPAIR",
];

// A throwaway Ed25519 keypair in the Solana CLI layout: seed then public key,
// as the compact JSON array text scripts/solana-keypair-to-env.mjs writes.
function throwawayKeypairValue() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  return JSON.stringify([
    ...Buffer.from(jwk.d, "base64url"),
    ...Buffer.from(jwk.x, "base64url"),
  ]);
}

test("apply contract > manages the §7.10 Solana names, signing keys apart", () => {
  const solanaApiKeys = scriptArrayKeys("API_KEYS").filter((key) =>
    key.startsWith("SOLANA_"),
  );
  assert.equal(solanaApiKeys.length, 29);
  assert.deepEqual(solanaApiKeys, SOLANA_API_KEYS);
  assert.deepEqual(scriptArrayKeys("API_CRON_OWNER_KEYS"), SOLANA_KEYPAIR_KEYS);
  assert.ok(
    scriptArrayKeys("MANAGED_KEYS").includes('"${API_CRON_OWNER_KEYS[@]}"'),
    "signing keys must be managed so an inherited value is cleared",
  );
});

for (const [environment, service] of [
  ["preview", "gogocash-api-preview"],
  ["production", "gogocash-api"],
]) {
  test(`apply --dry-run > routes every Solana setting and the RPC secret to ${service}`, () => {
    const values = SOLANA_API_KEYS.map(
      (_, index) => `solana-${environment}-${index}-must-not-leak`,
    );
    const result = runApply({
      file: envFile(
        SOLANA_API_KEYS.map((key, index) => `${key}=${values[index]}`).join(
          "\n",
        ),
      ),
      environment,
    });

    assert.equal(result.status, 0, result.output);
    assert.doesNotMatch(result.output, /unmanaged/);
    for (const key of SOLANA_API_KEYS) {
      assert.match(
        result.output,
        new RegExp(`set\\s+${key} -> ${service}(?:\\n|$)`, "m"),
      );
    }
    assert.match(result.output, /preflight value-free plan: 29 variable/);
    for (const value of values)
      assert.doesNotMatch(result.output, new RegExp(value));
  });
}

test("apply > stages preview signing keys on the CRON owner by stdin only", () => {
  const fake = fakeRailwayCli();
  const values = SOLANA_KEYPAIR_KEYS.map(() => throwawayKeypairValue());
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(
        SOLANA_KEYPAIR_KEYS.map((key, index) => `${key}=${values[index]}`).join(
          "\n",
        ),
        "preview",
      ),
      RAILWAY_ENVIRONMENT: "preview",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;
  const setCalls = callLines(fake.callLog).filter((line) =>
    line.includes("<variable> <set>"),
  );
  const apiPreview = RAILWAY_TARGETS.preview.services["gogocash-api-preview"];

  assert.equal(result.status, 0, output);
  assert.equal(setCalls.length, 2);
  SOLANA_KEYPAIR_KEYS.forEach((key, index) => {
    assert.match(
      result.stdout,
      new RegExp(`set\\s+${key} -> gogocash-api-preview`),
    );
    assert.match(setCalls[index], new RegExp(`<${key}>`));
    assert.match(setCalls[index], new RegExp(`<--service> <${apiPreview}>`));
    assert.match(setCalls[index], /<--stdin>/);
  });
  assert.equal(
    (calls.match(/^stdin-bytes=(\d+)$/gm) ?? [])
      .map((line) => line.slice(12))
      .join(),
    values.map((value) => value.length).join(),
    "each signing key must reach the CLI whole, on stdin",
  );
  assert.equal(
    callLines(fake.callLog).filter((line) => line.includes("<redeploy>"))
      .length,
    1,
  );
  for (const value of values) {
    assert.ok(!output.includes(value), "a signing key must never be printed");
    assert.ok(!output.includes(value.slice(1, 40)), "nor any part of it");
  }
});

for (const runMode of ["--dry-run", "mutation"]) {
  test(`apply > refuses production signing keys before any Railway call (${runMode})`, () => {
    // §9: the keypairs live only on the CRON owner. In production that is
    // gogocash-worker, which this helper has no service contract for, and
    // gogocash-api (where API_KEYS go) is the web service.
    const fake = fakeRailwayCli();
    const value = throwawayKeypairValue();
    const result = spawnSync(
      "bash",
      runMode === "--dry-run" ? [script, "--dry-run"] : [script],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: fakeRailwayEnv(fake, {
          ENV_FILE: mutationEnvFile(
            [
              `SOLANA_CLAIM_AUTHORITY_KEYPAIR=${value}`,
              "JWT_SECRET=api-must-not-write",
            ].join("\n"),
            "production",
          ),
          RAILWAY_ENVIRONMENT: "production",
        }),
      },
    );
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.notEqual(result.status, 0);
    assert.match(output, /SOLANA_CLAIM_AUTHORITY_KEYPAIR/);
    assert.match(output, /CRON owner/);
    assert.match(output, /gogocash-worker/);
    assert.equal(
      calls,
      "",
      "production signing keys must fail before every CLI call",
    );
    assert.doesNotMatch(output, /set\s+/);
    assert.doesNotMatch(output, /api-must-not-write/);
    assert.ok(!output.includes(value));
  });
}

for (const [scenario, makeValue] of [
  ["a base58 string", () => "4".repeat(88)],
  [
    "a 32-byte array",
    () => JSON.stringify(Array.from({ length: 32 }, () => 7)),
  ],
  [
    "a 65-byte array",
    () => JSON.stringify(Array.from({ length: 65 }, () => 7)),
  ],
  [
    "a byte above 255",
    () => JSON.stringify([...Array.from({ length: 63 }, () => 7), 256]),
  ],
  [
    "a negative byte",
    () => JSON.stringify([...Array.from({ length: 63 }, () => 7), -1]),
  ],
  [
    "spaced JSON",
    () =>
      JSON.stringify(
        Array.from({ length: 64 }, () => 7),
        null,
        1,
      ),
  ],
]) {
  test(`apply > refuses a signing key given as ${scenario} before any Railway call`, () => {
    const fake = fakeRailwayCli();
    const value = makeValue().replaceAll("\n", "");
    const result = spawnSync("bash", [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: mutationEnvFile(
          `SOLANA_FEE_PAYER_KEYPAIR=${value}`,
          "preview",
        ),
        RAILWAY_ENVIRONMENT: "preview",
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.notEqual(result.status, 0);
    assert.match(output, /SOLANA_FEE_PAYER_KEYPAIR.*64-byte JSON array/);
    assert.match(output, /solana-keypair-to-env\.mjs/);
    assert.equal(calls, "");
    assert.ok(!output.includes(value));
  });
}

test("apply > refuses the local-only SOLANA_WITHDRAW_LOCAL_DEVNET as unmanaged", () => {
  const fake = fakeRailwayCli();
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile("SOLANA_WITHDRAW_LOCAL_DEVNET=true", "preview"),
      RAILWAY_ENVIRONMENT: "preview",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(
    output,
    /unmanaged non-empty key 'SOLANA_WITHDRAW_LOCAL_DEVNET'/,
  );
  assert.equal(calls, "");
});

test("apply --dry-run > routes auth-isolation, postback, and BFF keys to owners", () => {
  const values = [
    "secondary-firebase-must-not-leak",
    "optimise-postback-must-not-leak",
    "accesstrade-postback-must-not-leak",
    "http://gogocash-api.railway.internal:8080",
  ];
  const result = runApply({
    file: envFile(
      [
        `FIREBASE_SECONDARY_PROJECT_ID=${values[0]}`,
        `OPTIMISE_POSTBACK_SECRET=${values[1]}`,
        `ACCESSTRADE_POSTBACK_SECRET=${values[2]}`,
        `API_URL=${values[3]}`,
      ].join("\n"),
    ),
    environment: "production",
  });

  assert.equal(result.status, 0, result.output);
  for (const key of [
    "FIREBASE_SECONDARY_PROJECT_ID",
    "OPTIMISE_POSTBACK_SECRET",
    "ACCESSTRADE_POSTBACK_SECRET",
  ]) {
    assert.match(result.output, new RegExp(`set\\s+${key} -> gogocash-api`));
  }
  assert.match(result.output, /set\s+API_URL -> gogocash-admin/);
  for (const value of values)
    assert.doesNotMatch(result.output, new RegExp(value));
});

test("apply --dry-run > targets the canonical production services", () => {
  const result = runApply({
    file: envFile(
      ["JWT_SECRET=api-test-only", "NEXTAUTH_SECRET=admin-test-only"].join(
        "\n",
      ),
    ),
    environment: "production",
  });

  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /set\s+JWT_SECRET -> gogocash-api(?:\n|$)/);
  assert.match(
    result.output,
    /set\s+NEXTAUTH_SECRET -> gogocash-admin(?:\n|$)/,
  );
  assert.doesNotMatch(result.output, /set\s+\S+ -> @gogocash\/mobile/);
  assert.doesNotMatch(result.output, / -> app-web(?:\n|$)/);
});

test("apply > refuses every production app build-time key before any Railway call", () => {
  const fake = fakeRailwayCli();
  const appKeys = scriptAppBuildKeys();
  const values = appKeys.map(
    (_, index) => `production-build-value-${index}-must-not-leak`,
  );
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(
        appKeys.map((key, index) => `${key}=${values[index]}`).join("\n"),
        "production",
      ),
      RAILWAY_ENVIRONMENT: "production",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /clean exact-source.*railway up --ci/is);
  assert.match(output, /env-manifest.*digest verification/is);
  for (const key of appKeys) assert.match(output, new RegExp(`\\b${key}\\b`));
  assert.equal(calls, "", "app build config must fail before every CLI call");
  for (const value of values) {
    assert.doesNotMatch(output, new RegExp(value));
  }
});

for (const environment of ["production", "preview"]) {
  test(`apply > refuses admin build-time keys in ${environment} before any Railway call`, () => {
    const fake = fakeRailwayCli();
    const values = [
      `${environment}-admin-api-build-value-must-not-leak`,
      `${environment}-admin-app-build-value-must-not-leak`,
    ];
    const result = spawnSync("bash", [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: mutationEnvFile(
          [
            `NEXT_PUBLIC_API_URL=${values[0]}`,
            `NEXT_PUBLIC_APP_URL=${values[1]}`,
            "JWT_SECRET=api-must-not-write",
          ].join("\n"),
          environment,
        ),
        RAILWAY_ENVIRONMENT: environment,
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.notEqual(result.status, 0);
    assert.match(output, /NEXT_PUBLIC_API_URL/);
    assert.match(output, /NEXT_PUBLIC_APP_URL/);
    assert.match(output, /clean exact-source.*railway up --ci/is);
    assert.match(output, /env-manifest.*digest verification/is);
    assert.equal(
      calls,
      "",
      "admin build config must fail before every CLI call",
    );
    assert.doesNotMatch(output, /api-must-not-write/);
    for (const value of values) assert.doesNotMatch(output, new RegExp(value));
  });
}

test("apply --dry-run > targets dedicated preview services only", () => {
  const result = runApply({
    file: envFile(
      ["JWT_SECRET=api-test-only", "NEXTAUTH_SECRET=admin-test-only"].join(
        "\n",
      ),
    ),
    environment: "preview",
  });

  assert.equal(result.status, 0, result.output);
  assert.match(
    result.output,
    /set\s+JWT_SECRET -> gogocash-api-preview(?:\n|$)/,
  );
  assert.match(
    result.output,
    /set\s+NEXTAUTH_SECRET -> gogocash-admin-preview(?:\n|$)/,
  );
  assert.doesNotMatch(result.output, /set\s+\S+ -> gogocash-app-preview/);
  assert.doesNotMatch(result.output, / -> gogocash-api(?:\n|$)/);
  assert.doesNotMatch(result.output, / -> gogocash-admin(?:\n|$)/);
  assert.doesNotMatch(result.output, / -> @gogocash\/mobile(?:\n|$)/);
  assert.doesNotMatch(result.output, / -> app-web(?:\n|$)/);
});

test("apply > stages and redeploys the dedicated preview API and admin only", () => {
  const fake = fakeRailwayCli();
  const values = ["api-test-only", "admin-test-only"];
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(
        [`JWT_SECRET=${values[0]}`, `NEXTAUTH_SECRET=${values[1]}`].join("\n"),
        "preview",
      ),
      RAILWAY_ENVIRONMENT: "preview",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const callsByLine = callLines(fake.callLog);
  const output = `${result.stdout}${result.stderr}${calls}`;
  const target = RAILWAY_TARGETS.preview;

  assert.equal(result.status, 0, output);
  assert.ok(
    result.stdout.indexOf("preflight value-free plan") <
      result.stdout.indexOf("stage  JWT_SECRET"),
    "the complete value-free preflight must finish before the first write",
  );
  assert.ok(
    result.stdout.indexOf("Railway identity preflight verified") <
      result.stdout.indexOf("stage  JWT_SECRET"),
    "the exact remote identity preflight must finish before the first write",
  );
  assert.match(callsByLine[0], /<status>/);
  assert.match(callsByLine[0], new RegExp(`<--project> <${PROJECT_ID}>`));
  assert.match(
    callsByLine[0],
    new RegExp(`<--environment> <${target.environmentId}>`),
  );
  assert.equal(
    callsByLine.filter((line) => line.includes("<variable> <set>")).length,
    2,
  );
  assert.equal(
    callsByLine.filter((line) => line.includes("<redeploy>")).length,
    2,
  );
  for (const serviceId of Object.values(target.services)) {
    assert.equal(
      callsByLine.filter((line) => line.includes(`<--service> <${serviceId}>`))
        .length,
      2,
      `${serviceId} must receive one staged write and one redeploy`,
    );
  }
  assert.deepEqual(
    callsByLine.filter((line) => line.includes("<redeploy>")).map(callService),
    [
      target.services["gogocash-admin-preview"],
      target.services["gogocash-api-preview"],
    ],
  );
  assert.doesNotMatch(
    calls,
    /<--service> <gogocash-app-preview>|<EXPO_PUBLIC_/,
  );
  assert.doesNotMatch(calls, /GOGOCASH_RAILWAY_LANE/);
  for (const value of values) {
    assert.doesNotMatch(output, new RegExp(value.replaceAll(".", "\\.")));
  }
});

// A Railway project owns BOTH lanes, so `railway status --json` legitimately
// enumerates sibling environments. Requiring exactly one edge meant the
// preflight could only ever REJECT — every local green proved it rejects
// correctly, never that it accepts a real target. scripts/railway-config-drift.mjs
// (findEnvironment) and .depot/workflows/pre-deploy-verify.yml already select
// the environment by identity from a multi-edge payload; this aligns the third
// consumer of the same command with them.
test("apply > identity preflight selects the target environment from a multi-environment status", () => {
  const fake = fakeRailwayCli();
  const secret = "sibling-environment-must-not-block";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(`JWT_SECRET=${secret}`, "preview"),
      RAILWAY_ENVIRONMENT: "preview",
      RAILWAY_FAKE_STATUS_JSON: alteredRailwayStatusJson(
        "preview",
        (status) => {
          // A sibling lane Railway would really return alongside the target.
          status.environments.edges.unshift({
            node: {
              id: "d4444444-4444-4444-8444-444444444444",
              name: "production",
              serviceInstances: { edges: [] },
            },
          });
        },
      ),
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.equal(result.status, 0, output);
  assert.match(result.stdout, /Railway identity preflight verified/);
  assert.match(calls, /<variable> <set>/);
  assert.doesNotMatch(output, new RegExp(secret));
});

// The relaxation must not weaken the fence: a status that omits the target
// environment entirely still has to fail closed before any write.
test("apply > identity preflight still rejects a status without the target environment", () => {
  const fake = fakeRailwayCli();
  const secret = "absent-environment-must-not-leak";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(`JWT_SECRET=${secret}`, "preview"),
      RAILWAY_ENVIRONMENT: "preview",
      RAILWAY_FAKE_STATUS_JSON: alteredRailwayStatusJson(
        "preview",
        (status) => {
          status.environments.edges = [
            {
              node: {
                id: "d4444444-4444-4444-8444-444444444444",
                name: "production",
                serviceInstances: { edges: [] },
              },
            },
          ];
        },
      ),
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.doesNotMatch(calls, /<variable> <set>/);
  assert.doesNotMatch(output, new RegExp(secret));
});

test("apply > refuses every preview app build-time variable before any Railway call", () => {
  const { binDir, callLog, setCount, redeployCount } = fakeRailwayCli();
  const appKeys = scriptAppBuildKeys();
  const appValues = appKeys.map(
    (_, index) => `preview-build-value-${index}-must-not-leak`,
  );
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      ENV_FILE: mutationEnvFile(
        [
          "JWT_SECRET=api-must-not-write",
          ...appKeys.map((key, index) => `${key}=${appValues[index]}`),
        ].join("\n"),
        "preview",
      ),
      PATH: `${binDir}:${process.env.PATH}`,
      RAILWAY_ENVIRONMENT: "preview",
      RAILWAY_FAKE_LOG: callLog,
      RAILWAY_FAKE_SET_COUNT: setCount,
      RAILWAY_FAKE_REDEPLOY_COUNT: redeployCount,
    },
  });
  const calls = readFileSync(callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /immutable.*exact-digest image/i);
  assert.match(output, /Depot rebuild.*digest repin/i);
  for (const key of appKeys) assert.match(output, new RegExp(`\\b${key}\\b`));
  assert.equal(calls, "", "preview app config must fail before every CLI call");
  assert.doesNotMatch(output, /api-must-not-write/);
  for (const value of appValues) assert.doesNotMatch(output, new RegExp(value));
});

for (const [control, attemptedValue] of [
  ["ENV_FILE", "/tmp/attacker-values"],
  ["DRY_RUN", "0"],
  ["ENVIRONMENT", "production"],
  ["PROJECT", "attacker-project"],
  ["ROTATION_PRESEED", "1"],
  ["ALLOW_CROSS_ENV_MEDIA", "1"],
  ["RAILWAY_PROJECT", "attacker-project"],
  ["RAILWAY_ENVIRONMENT", "production"],
]) {
  test(`apply > env file cannot override immutable ${control}`, () => {
    const fake = fakeRailwayCli();
    const secret = `${control.toLowerCase()}-secret-must-not-leak`;
    const result = spawnSync("bash", [script, "--dry-run"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: envFile(
          [`${control}=${attemptedValue}`, `JWT_SECRET=${secret}`].join("\n"),
        ),
        RAILWAY_ENVIRONMENT: "preview",
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.notEqual(result.status, 0);
    assert.match(output, new RegExp(`execution control.*${control}`, "i"));
    assert.equal(
      calls,
      "",
      `${control} override must fail before every CLI call`,
    );
    assert.doesNotMatch(output, new RegExp(secret));
  });
}

test("apply > ignores inherited managed variables absent from the env file", () => {
  const fake = fakeRailwayCli();
  const fileSecret = "file-api-value-must-not-leak";
  const ambientAdmin = "ambient-admin-must-not-stage";
  const ambientApp = "ambient-app-must-not-stage";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(`JWT_SECRET=${fileSecret}`, "preview"),
      RAILWAY_ENVIRONMENT: "preview",
      NEXTAUTH_SECRET: ambientAdmin,
      EXPO_PUBLIC_API_URL: ambientApp,
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;
  const variableCalls = callLines(fake.callLog).filter((line) =>
    line.includes("<variable> <set>"),
  );

  assert.equal(result.status, 0, output);
  assert.equal(variableCalls.length, 1);
  assert.match(variableCalls[0], /<JWT_SECRET>/);
  assert.match(
    variableCalls[0],
    new RegExp(
      `<--service> <${RAILWAY_TARGETS.preview.services["gogocash-api-preview"]}>`,
    ),
  );
  assert.doesNotMatch(calls, /<NEXTAUTH_SECRET>|<EXPO_PUBLIC_API_URL>/);
  for (const value of [fileSecret, ambientAdmin, ambientApp]) {
    assert.doesNotMatch(output, new RegExp(value));
  }
});

test("apply > an empty file never consumes an inherited managed secret", () => {
  const fake = fakeRailwayCli();
  const ambient = "ambient-jwt-must-not-stage";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile("", "preview"),
      RAILWAY_ENVIRONMENT: "preview",
      JWT_SECRET: ambient,
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.equal(result.status, 0, output);
  assert.equal(calls, "");
  assert.doesNotMatch(output, new RegExp(ambient));
});

test("apply > xtrace is rejected before the env file can expose a value", () => {
  const fake = fakeRailwayCli();
  const secret = "xtrace-secret-must-never-print";
  const result = spawnSync("bash", ["-x", script, "--dry-run"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: envFile(`JWT_SECRET=${secret}`),
      RAILWAY_ENVIRONMENT: "preview",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /xtrace.*refus/i);
  assert.equal(calls, "");
  assert.doesNotMatch(output, new RegExp(secret));
});

test("apply > env file command syntax is data and never executes", () => {
  const fake = fakeRailwayCli();
  const marker = join(dirname(fake.callLog), "must-not-exist");
  const literalValue = `$(touch ${marker})`;
  const result = spawnSync("bash", [script, "--dry-run"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: envFile(`JWT_SECRET=${literalValue}`),
      RAILWAY_ENVIRONMENT: "preview",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.equal(result.status, 0, output);
  assert.equal(existsSync(marker), false);
  assert.equal(calls, "");
  assert.doesNotMatch(output, /touch|must-not-exist/);
});

test("apply > refuses an unmanaged non-empty key before every CLI call", () => {
  const fake = fakeRailwayCli();
  const value = "unmanaged-value-must-not-leak";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(`UNEXPECTED_SECRET=${value}`, "preview"),
      RAILWAY_ENVIRONMENT: "preview",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /unmanaged non-empty key 'UNEXPECTED_SECRET'/i);
  assert.equal(calls, "");
  assert.doesNotMatch(output, new RegExp(value));
});

test("apply > requires an explicit Railway environment before mutation", () => {
  const fake = fakeRailwayCli();
  const secret = "explicit-target-secret-must-not-leak";
  const env = fakeRailwayEnv(fake, {
    ENV_FILE: mutationEnvFile(`JWT_SECRET=${secret}`, "preview"),
  });
  delete env.RAILWAY_ENVIRONMENT;
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env,
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /explicit RAILWAY_ENVIRONMENT.*preview.*production/is);
  assert.equal(calls, "");
  assert.doesNotMatch(output, new RegExp(secret));
});

test("apply > requires an explicit values-file path before mutation", () => {
  const fake = fakeRailwayCli();
  const env = fakeRailwayEnv(fake, {
    RAILWAY_ENVIRONMENT: "preview",
  });
  delete env.ENV_FILE;
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env,
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /explicit ENV_FILE.*values-file path/i);
  assert.equal(calls, "");
});

test("apply > refuses a mutable Railway project selector before every CLI call", () => {
  const fake = fakeRailwayCli();
  const secret = "project-override-secret-must-not-leak";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(`JWT_SECRET=${secret}`, "preview"),
      RAILWAY_ENVIRONMENT: "preview",
      RAILWAY_PROJECT: "GoGoCash",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /RAILWAY_PROJECT.*immutable project ID/i);
  assert.equal(calls, "");
  assert.doesNotMatch(output, new RegExp(secret));
});

for (const environment of ["production", "preview"]) {
  test(`apply > ${environment} mutation requires a values-file lane marker`, () => {
    const fake = fakeRailwayCli();
    const secret = `${environment}-missing-lane-marker-must-not-leak`;
    const result = spawnSync("bash", [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: envFile(`JWT_SECRET=${secret}`),
        RAILWAY_ENVIRONMENT: environment,
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.notEqual(result.status, 0);
    assert.match(output, /missing GOGOCASH_RAILWAY_LANE/i);
    assert.equal(calls, "");
    assert.doesNotMatch(output, new RegExp(secret));
  });
}

for (const [fileLane, targetLane] of [
  ["production", "preview"],
  ["preview", "production"],
]) {
  test(`apply > refuses ${fileLane} authority values targeting ${targetLane}`, () => {
    const fake = fakeRailwayCli();
    const values = [
      `${fileLane}-mongo-authority-must-not-leak`,
      `${fileLane}-jwt-authority-must-not-leak`,
    ];
    const result = spawnSync("bash", [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: mutationEnvFile(
          [`MONGO_URI=${values[0]}`, `JWT_SECRET=${values[1]}`].join("\n"),
          fileLane,
        ),
        RAILWAY_ENVIRONMENT: targetLane,
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.notEqual(result.status, 0);
    assert.match(output, /values-file lane.*does not match/i);
    assert.equal(calls, "");
    for (const value of values) assert.doesNotMatch(output, new RegExp(value));
  });
}

for (const [scenario, laneLines, expectedError] of [
  [
    "duplicate",
    ["GOGOCASH_RAILWAY_LANE=preview", "GOGOCASH_RAILWAY_LANE=preview"],
    /repeats lane marker/i,
  ],
  [
    "invalid",
    ["GOGOCASH_RAILWAY_LANE=not-a-real-lane"],
    /lane marker must be production or preview/i,
  ],
]) {
  const article = scenario === "invalid" ? "an" : "a";
  test(`apply > refuses ${article} ${scenario} values-file lane marker`, () => {
    const fake = fakeRailwayCli();
    const secret = `${scenario}-lane-secret-must-not-leak`;
    const result = spawnSync("bash", [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: envFile([...laneLines, `JWT_SECRET=${secret}`].join("\n")),
        RAILWAY_ENVIRONMENT: "preview",
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.notEqual(result.status, 0);
    assert.match(output, expectedError);
    assert.equal(calls, "");
    assert.doesNotMatch(output, new RegExp(secret));
  });
}

test("apply > refuses unresolved managed placeholders before every CLI call", () => {
  const fake = fakeRailwayCli();
  const placeholder = "https://<SET_ME_ACCOUNT>.r2.cloudflarestorage.com";
  const secret = "placeholder-neighbor-secret-must-not-leak";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(
        [`R2_ENDPOINT=${placeholder}`, `JWT_SECRET=${secret}`].join("\n"),
        "production",
      ),
      RAILWAY_ENVIRONMENT: "production",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /R2_ENDPOINT.*unresolved placeholder/i);
  assert.equal(calls, "");
  assert.doesNotMatch(output, /SET_ME_ACCOUNT/);
  assert.doesNotMatch(output, new RegExp(secret));
});

for (const [scenario, alterStatus] of [
  ["wrong project ID", (status) => (status.id = "wrong-project-id")],
  [
    "wrong environment ID",
    (status) =>
      (status.environments.edges[0].node.id =
        "00000000-0000-4000-8000-000000000000"),
  ],
  [
    "wrong environment name",
    (status) => (status.environments.edges[0].node.name = "production"),
  ],
  [
    "missing service instance",
    (status) => status.environments.edges[0].node.serviceInstances.edges.pop(),
  ],
  [
    "arbitrary valid UUID service substitution",
    (status) => {
      const substitutedId = "c3333333-3333-4333-8333-333333333333";
      status.services.edges[0].node.id = substitutedId;
      status.environments.edges[0].node.serviceInstances.edges[0].node.serviceId =
        substitutedId;
    },
  ],
  [
    "duplicate service identity",
    (status) => {
      status.services.edges[1].node.id = status.services.edges[0].node.id;
      status.environments.edges[0].node.serviceInstances.edges[1].node.serviceId =
        status.services.edges[0].node.id;
    },
  ],
]) {
  test(`apply > identity preflight rejects ${scenario} before mutation`, () => {
    const fake = fakeRailwayCli();
    const secret = `${scenario.replaceAll(" ", "-")}-must-not-leak`;
    const result = spawnSync("bash", [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: mutationEnvFile(`JWT_SECRET=${secret}`, "preview"),
        RAILWAY_ENVIRONMENT: "preview",
        RAILWAY_FAKE_STATUS_JSON: alteredRailwayStatusJson(
          "preview",
          alterStatus,
        ),
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;
    const lines = callLines(fake.callLog);

    assert.notEqual(result.status, 0);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /<status>/);
    assert.match(lines[0], new RegExp(`<--project> <${PROJECT_ID}>`));
    assert.doesNotMatch(calls, /<variable> <set>|<redeploy>/);
    assert.match(
      output,
      /Railway identity preflight.*no variables were staged/is,
    );
    assert.doesNotMatch(output, new RegExp(secret));
  });
}

test("apply > a first-set failure reports zero staged keys and never redeploys", () => {
  const fake = fakeRailwayCli();
  const value = "first-failure-secret-must-not-leak";
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(`JWT_SECRET=${value}`, "preview"),
      RAILWAY_ENVIRONMENT: "preview",
      RAILWAY_FAKE_FAIL_SET_AT: "1",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.equal((calls.match(/<variable> <set>/g) ?? []).length, 1);
  assert.doesNotMatch(calls, /<redeploy>/);
  assert.match(output, /No key was confirmed staged/i);
  assert.match(output, /No redeploy was attempted/i);
  assert.doesNotMatch(output, new RegExp(value));
});

for (const [signal, expectedStatus] of [
  ["INT", 130],
  ["TERM", 143],
]) {
  test(`apply > ${signal} during staging reports partial state and never redeploys`, () => {
    const fake = fakeRailwayCli();
    const values = [
      `${signal}-first-secret-must-not-leak`,
      `${signal}-second-secret-must-not-leak`,
    ];
    const result = spawnSync("bash", [script], {
      cwd: repoRoot,
      encoding: "utf8",
      env: fakeRailwayEnv(fake, {
        ENV_FILE: mutationEnvFile(
          [`JWT_SECRET=${values[0]}`, `JWT_ADMIN_SECRET=${values[1]}`].join(
            "\n",
          ),
          "preview",
        ),
        RAILWAY_ENVIRONMENT: "preview",
        RAILWAY_FAKE_SIGNAL_SET_AT: "2",
        RAILWAY_FAKE_SIGNAL: signal,
      }),
    });
    const calls = readFileSync(fake.callLog, "utf8");
    const output = `${result.stdout}${result.stderr}${calls}`;

    assert.equal(result.status, expectedStatus, output);
    assert.equal((calls.match(/<variable> <set>/g) ?? []).length, 2);
    assert.doesNotMatch(calls, /<redeploy>/);
    assert.match(output, new RegExp(`interrupted by ${signal}.*staging`, "is"));
    assert.match(output, /staged.*JWT_SECRET.*gogocash-api-preview/is);
    assert.match(output, /No redeploy was attempted/i);
    assert.match(output, /full safe rerun/i);
    for (const value of values) assert.doesNotMatch(output, new RegExp(value));
  });
}

test("apply > a second-set failure reports staged keys and never redeploys", () => {
  const fake = fakeRailwayCli();
  const values = ["first-secret-must-not-leak", "second-secret-must-not-leak"];
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(
        [`JWT_SECRET=${values[0]}`, `JWT_ADMIN_SECRET=${values[1]}`].join("\n"),
        "preview",
      ),
      RAILWAY_ENVIRONMENT: "preview",
      RAILWAY_FAKE_FAIL_SET_AT: "2",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.notEqual(result.status, 0);
  assert.equal((calls.match(/<variable> <set>/g) ?? []).length, 2);
  assert.doesNotMatch(calls, /<redeploy>/);
  assert.match(
    output,
    /staging failed.*JWT_ADMIN_SECRET.*gogocash-api-preview/i,
  );
  assert.match(output, /staged.*JWT_SECRET.*gogocash-api-preview/is);
  assert.match(output, /No redeploy was attempted/i);
  assert.match(output, /full safe rerun/i);
  for (const value of values) assert.doesNotMatch(output, new RegExp(value));
});

test("apply > production runtime redeploy order is admin then API", () => {
  const fake = fakeRailwayCli();
  const values = [
    "api-order-value-must-not-leak",
    "admin-order-value-must-not-leak",
  ];
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(
        [`JWT_SECRET=${values[0]}`, `NEXTAUTH_SECRET=${values[1]}`].join("\n"),
        "production",
      ),
      RAILWAY_ENVIRONMENT: "production",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;
  const redeploys = callLines(fake.callLog)
    .filter((line) => line.includes("<redeploy>"))
    .map(callService);

  assert.equal(result.status, 0, output);
  assert.deepEqual(redeploys, [
    RAILWAY_TARGETS.production.services["gogocash-admin"],
    RAILWAY_TARGETS.production.services["gogocash-api"],
  ]);
  assert.doesNotMatch(calls, /@gogocash\/mobile|<EXPO_PUBLIC_/);
  for (const value of values) assert.doesNotMatch(output, new RegExp(value));
});

test("apply > partial redeploy failure reports completed services truthfully", () => {
  const fake = fakeRailwayCli();
  const values = [
    "api-partial-value-must-not-leak",
    "admin-partial-value-must-not-leak",
  ];
  const result = spawnSync("bash", [script], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: mutationEnvFile(
        [`JWT_SECRET=${values[0]}`, `NEXTAUTH_SECRET=${values[1]}`].join("\n"),
        "production",
      ),
      RAILWAY_ENVIRONMENT: "production",
      RAILWAY_FAKE_FAIL_REDEPLOY_AT: "2",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;
  const redeploys = callLines(fake.callLog)
    .filter((line) => line.includes("<redeploy>"))
    .map(callService);

  assert.notEqual(result.status, 0);
  assert.deepEqual(redeploys, [
    RAILWAY_TARGETS.production.services["gogocash-admin"],
    RAILWAY_TARGETS.production.services["gogocash-api"],
  ]);
  assert.match(output, /redeploy failed.*gogocash-api/i);
  assert.match(output, /completed before failure.*gogocash-admin/is);
  assert.match(output, /deployment state is partial/i);
  assert.doesNotMatch(output, /No redeploy was attempted/i);
  assert.doesNotMatch(calls, /@gogocash\/mobile|<EXPO_PUBLIC_/);
  for (const value of values) assert.doesNotMatch(output, new RegExp(value));
});

test("apply --dry-run > refuses an environment without a service contract", () => {
  const result = runApply({
    file: envFile("JWT_SECRET=must-not-apply"),
    environment: "dev",
  });

  assert.notEqual(result.status, 0);
  assert.match(result.output, /environment must be preview or production/i);
  assert.doesNotMatch(result.output, /set\s+/);
  assert.doesNotMatch(result.output, /must-not-apply/);
});

test("template > .env.railway.production.example > remains shell-sourceable", () => {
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
  ]) {
    assert.match(result.output, new RegExp(`set\\s+${key} -> gogocash-api`));
  }
  // #1707 — removed with the dead legacy conversion chain. Staging it again
  // would reprovision a credential that must no longer exist anywhere.
  assert.doesNotMatch(result.output, /set\s+INVOLVE_SECRET_OLD/);
  assert.doesNotMatch(result.output, /set\s+JWT_SECRET/);
  assert.doesNotMatch(result.output, /set\s+JWT_ADMIN_SECRET/);
  assert.doesNotMatch(result.output, /test-only|must-not-apply/);
});

test("rotation preseed > missing a dependency fails before writes", () => {
  // #1707 — this used to omit INVOLVE_SECRET_OLD, which is no longer required
  // and would now pass. Omit a key that is still part of the contract so the
  // guard is actually exercised.
  const result = runPreseed(
    envFile(
      [
        "ANALYTICS_ACTOR_HMAC_SECRET=analytics-test-only",
        "MEDIA_UPLOAD_SIGNING_SECRET=media-test-only",
      ].join("\n"),
    ),
  );

  assert.notEqual(result.status, 0);
  assert.match(result.output, /INVOLVE_SECRET/);
  assert.doesNotMatch(result.output, /set\s+/);
});

test("rotation preseed > passes values on stdin, suppresses partial deploys, then redeploys once", () => {
  const fake = fakeRailwayCli();
  const secretValues = [
    "analytics-test-only",
    "media-test-only",
    "current-test-only",
  ];
  const file = mutationEnvFile(
    [
      `ANALYTICS_ACTOR_HMAC_SECRET=${secretValues[0]}`,
      `MEDIA_UPLOAD_SIGNING_SECRET=${secretValues[1]}`,
      `INVOLVE_SECRET=${secretValues[2]}`,
    ].join("\n"),
    "production",
  );

  const result = spawnSync("bash", [script, "--rotation-preseed"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: fakeRailwayEnv(fake, {
      ENV_FILE: file,
      RAILWAY_ENVIRONMENT: "production",
    }),
  });
  const calls = readFileSync(fake.callLog, "utf8");
  const output = `${result.stdout}${result.stderr}${calls}`;

  assert.equal(result.status, 0, output);
  assert.equal((calls.match(/<variable> <set>/g) ?? []).length, 3);
  assert.equal((calls.match(/<redeploy>/g) ?? []).length, 1);
  assert.equal((calls.match(/<--stdin>/g) ?? []).length, 3);
  assert.equal((calls.match(/<--skip-deploys>/g) ?? []).length, 3);
  for (const value of secretValues) {
    assert.doesNotMatch(output, new RegExp(value));
  }
});
