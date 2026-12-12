import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CONTAINER_FORWARDED_ENV_KEYS,
  ContainerEnvError,
  DEFAULT_INSTANCE_NAME,
  DEFAULT_INSTANCE_TYPE,
  MAX_INACTIVITY_TIMEOUT_MS,
  MAX_POOL_SIZE,
  MIN_INACTIVITY_TIMEOUT_MS,
  buildContainerEnv,
  computeContainerEnvFingerprint,
  isKeepWarmEnabled,
  listInstanceNames,
  normalizeImageDigest,
  normalizeWorkerCommit,
  parseContainerRole,
  parseInactivityTimeoutMs,
  parseInstanceType,
  parsePoolSize,
  parseReadyTimeoutMs,
  selectInstanceName,
} from "./config.ts";

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function parseJsonc(raw: string): Record<string, unknown> {
  const withoutComments = raw
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
  return JSON.parse(withoutComments) as Record<string, unknown>;
}

test("wrangler.jsonc stays route-free, secret-free, uses durable_object scheduling, and points at apps/api/Dockerfile", () => {
  const raw = fs.readFileSync(
    path.join(PACKAGE_ROOT, "wrangler.jsonc"),
    "utf8",
  );
  const cfg = parseJsonc(raw);

  assert.equal(cfg.workers_dev, false, "must never enable public workers.dev");
  assert.equal(cfg.preview_urls, false, "must never enable preview_urls");
  assert.equal(
    "routes" in cfg,
    false,
    "checked-in wrangler.jsonc must remain route-free (no routes)",
  );
  assert.equal(
    "route" in cfg,
    false,
    "checked-in wrangler.jsonc must remain route-free (no singular route)",
  );
  assert.equal(
    "account_id" in cfg,
    false,
    "checked-in wrangler.jsonc must not hardcode account_id",
  );
  assert.doesNotMatch(
    raw,
    /POSTGRES_URL|MONGO_URI|JWT_SECRET|JWT_ADMIN_SECRET|R2_SECRET_ACCESS_KEY/,
    "checked-in wrangler.jsonc must carry zero secrets",
  );

  const containers = cfg.containers as Array<Record<string, unknown>>;
  assert.equal(Array.isArray(containers) && containers.length === 1, true);
  const container = containers[0];
  assert.equal(container.name, "gogocash-api-preview-do");
  assert.equal(container.class_name, "ApiContainer");
  assert.equal(container.scheduling_policy, "durable_object");
  assert.equal(
    "constraints" in container,
    false,
    "durable_object scheduling policy must not carry deprecated constraints",
  );
  assert.equal(
    "instance_type" in container,
    false,
    "durable_object scheduling policy passes instance size at start() time",
  );
  const images = container.images as Record<string, Record<string, unknown>>;
  assert.equal(images?.api?.dockerfile, "../../apps/api/Dockerfile");
  assert.equal(images?.api?.build_context, "../..");

  const exportsMap = cfg.exports as Record<string, Record<string, unknown>>;
  assert.equal(exportsMap?.ApiContainer?.storage, "sqlite");
  assert.equal(
    exportsMap?.ApiContainer?.container,
    container.name,
    "exports.ApiContainer.container must reference the durable_object container name",
  );

  const vars = cfg.vars as Record<string, unknown>;
  assert.equal(vars?.API_CONTAINER_INSTANCE_TYPE, DEFAULT_INSTANCE_TYPE);

  const resolvedDockerfile = path.resolve(
    PACKAGE_ROOT,
    String(images.api.dockerfile),
  );
  assert.equal(
    fs.existsSync(resolvedDockerfile),
    true,
    `Dockerfile must exist at ${resolvedDockerfile}`,
  );
});

test("buildContainerEnv forwards only allowlisted runtime keys and fails closed when core keys are missing", () => {
  assert.throws(
    () => buildContainerEnv({}),
    (err: unknown) => {
      assert.ok(err instanceof ContainerEnvError);
      assert.deepEqual(err.missingKeys, [
        "DATA_STORE",
        "JWT_SECRET",
        "JWT_ADMIN_SECRET",
      ]);
      return true;
    },
  );

  assert.throws(
    () =>
      buildContainerEnv({
        DATA_STORE: "postgres",
        JWT_SECRET: "jwt-a",
        JWT_ADMIN_SECRET: "jwt-b",
      }),
    (err: unknown) => {
      assert.ok(err instanceof ContainerEnvError);
      assert.deepEqual(err.missingKeys, ["POSTGRES_URL"]);
      return true;
    },
  );

  assert.throws(
    () =>
      buildContainerEnv({
        DATA_STORE: "sqlite",
        JWT_SECRET: "jwt-a",
        JWT_ADMIN_SECRET: "jwt-b",
      }),
    /Unsupported DATA_STORE/,
  );

  const forwarded = buildContainerEnv({
    DATA_STORE: " POSTGRES ",
    POSTGRES_URL: "stub-postgres-url",
    POSTGRES_POOL_SIZE: "8",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
    CRON_ENABLED: "false",
    CONVERSION_UPDATE_GUARD_ENABLED: "1",
    CF_EDGE_HEADER: "x-cf-edge-proof",
    CF_EDGE_SECRET: "stub-cf-edge-secret",
    SCHEDULER_LOCK_ENABLED: "1",
    WITHDRAWALS_ENABLED: "false",
    WITHDRAWAL_SETTLEMENTS_ENABLED: "false",
    PRODUCTION_CLOSED_TEST_MODE: "true",
    MAINTENANCE_WRITES_FROZEN_ENABLED: "1",
    TELEGRAM_BOT_TOKEN: "stub-tg-bot",
    TELEGRAM_LOGIN_BOT_TOKEN: "stub-tg-login-bot",
    WORKER_COMMIT: "e9957fdbcc19",
    // Non-allowlisted Worker control vars & bindings must NEVER enter container env.
    API_CONTAINER: { idFromName: () => "id" },
    API_CONTAINER_POOL_SIZE: "2",
    API_CONTAINER_KEEP_WARM: "1",
    UNEXPECTED_INTERNAL_SECRET: "must-not-forward",
  });

  assert.equal(forwarded.NODE_ENV, "production");
  assert.equal(forwarded.PORT, "8080");
  assert.equal(forwarded.DATA_STORE, "postgres");
  assert.equal(forwarded.POSTGRES_URL, "stub-postgres-url");
  assert.equal(forwarded.POSTGRES_POOL_SIZE, "8");
  assert.equal(forwarded.RELEASE_COMMIT_SHA, "e9957fdbcc19");
  assert.equal(forwarded.CONVERSION_UPDATE_GUARD_ENABLED, "1");
  assert.equal(forwarded.CF_EDGE_HEADER, "x-cf-edge-proof");
  assert.equal(forwarded.CF_EDGE_SECRET, "stub-cf-edge-secret");
  assert.equal(forwarded.SCHEDULER_LOCK_ENABLED, "1");
  assert.equal(forwarded.WITHDRAWALS_ENABLED, "false");
  assert.equal(forwarded.WITHDRAWAL_SETTLEMENTS_ENABLED, "false");
  assert.equal(forwarded.PRODUCTION_CLOSED_TEST_MODE, "true");
  assert.equal(forwarded.MAINTENANCE_WRITES_FROZEN_ENABLED, "1");
  assert.equal(forwarded.TELEGRAM_BOT_TOKEN, "stub-tg-bot");
  assert.equal(forwarded.TELEGRAM_LOGIN_BOT_TOKEN, "stub-tg-login-bot");
  assert.equal("API_CONTAINER" in forwarded, false);
  assert.equal("API_CONTAINER_POOL_SIZE" in forwarded, false);
  assert.equal("UNEXPECTED_INTERNAL_SECRET" in forwarded, false);
  assert.equal(
    CONTAINER_FORWARDED_ENV_KEYS.includes("POSTGRES_URL"),
    true,
  );

  // Unset maintenance switch must stay unset (not defaulted to "1").
  const withoutFreeze = buildContainerEnv({
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
  });
  assert.equal("MAINTENANCE_WRITES_FROZEN_ENABLED" in withoutFreeze, false);
  assert.equal("CLOUDFLARE_GIT_COMMIT_SHA" in forwarded, false);

  // Full 40-hex WORKER_COMMIT populates lowercase CLOUDFLARE_GIT_COMMIT_SHA;
  // CLOUDFLARE_APPLICATION_ID stays runtime-injected only and is never forwarded.
  const fullCommit = "A".repeat(40);
  const attested = buildContainerEnv({
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
    CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: "preview",
    CLOUDFLARE_SERVICE_NAME: "gogocash-worker",
    CLOUDFLARE_APPLICATION_ID: "must-not-override-runtime",
    WORKER_COMMIT: fullCommit,
  });
  assert.equal(attested.CLOUDFLARE_DEPLOYMENT_ENVIRONMENT, "preview");
  assert.equal(attested.CLOUDFLARE_SERVICE_NAME, "gogocash-worker");
  assert.equal(attested.CLOUDFLARE_GIT_COMMIT_SHA, "a".repeat(40));
  assert.equal("CLOUDFLARE_APPLICATION_ID" in attested, false);
  assert.equal(
    (CONTAINER_FORWARDED_ENV_KEYS as readonly string[]).includes(
      "CLOUDFLARE_APPLICATION_ID",
    ),
    false,
    "CLOUDFLARE_APPLICATION_ID must stay runtime-injected by Cloudflare Containers",
  );
});

test("selectInstanceName and listInstanceNames align for single and pooled modes", () => {
  const reqA = new Request("https://api-preview.gogocash.co/health", {
    headers: { "cf-connecting-ip": "203.0.113.10" },
  });
  assert.equal(selectInstanceName(reqA, {}), DEFAULT_INSTANCE_NAME);
  assert.deepEqual(listInstanceNames({}), [DEFAULT_INSTANCE_NAME]);
  assert.equal(
    selectInstanceName(reqA, { API_CONTAINER_POOL_SIZE: "1" }),
    DEFAULT_INSTANCE_NAME,
  );
  assert.deepEqual(listInstanceNames({ API_CONTAINER_POOL_SIZE: "1" }), [
    DEFAULT_INSTANCE_NAME,
  ]);

  const first = selectInstanceName(reqA, { API_CONTAINER_POOL_SIZE: "2" });
  const second = selectInstanceName(reqA, { API_CONTAINER_POOL_SIZE: "2" });
  const poolNames = listInstanceNames({ API_CONTAINER_POOL_SIZE: "2" });
  assert.deepEqual(poolNames, ["api-0", "api-1"]);
  assert.equal(poolNames.includes(first), true);
  assert.equal(first, second);
  // Clamping above MAX_POOL_SIZE keeps keep-warm within wrangler.jsonc max_instances.
  assert.deepEqual(listInstanceNames({ API_CONTAINER_POOL_SIZE: "4" }), [
    "api-0",
    "api-1",
  ]);
});

test("numeric control settings clamp safely and validate worker commits", () => {
  assert.equal(parsePoolSize({ API_CONTAINER_POOL_SIZE: "99" }), MAX_POOL_SIZE);
  assert.equal(parsePoolSize({ API_CONTAINER_POOL_SIZE: "-5" }), 1);
  assert.equal(
    parseInactivityTimeoutMs({ API_CONTAINER_INACTIVITY_TIMEOUT_MS: "10" }),
    MIN_INACTIVITY_TIMEOUT_MS,
  );
  assert.equal(
    parseInactivityTimeoutMs({
      API_CONTAINER_INACTIVITY_TIMEOUT_MS: "999999999",
    }),
    MAX_INACTIVITY_TIMEOUT_MS,
  );
  assert.equal(parseReadyTimeoutMs({ API_CONTAINER_READY_TIMEOUT_MS: "1" }), 5000);
  assert.equal(isKeepWarmEnabled({ API_CONTAINER_KEEP_WARM: "1" }), true);
  assert.equal(isKeepWarmEnabled({ API_CONTAINER_KEEP_WARM: "0" }), false);
  assert.equal(normalizeWorkerCommit("e9957fdbcc"), "e9957fdbcc");
  assert.equal(normalizeWorkerCommit("bad commit!"), null);

  assert.equal(parseInstanceType({}), DEFAULT_INSTANCE_TYPE);
  assert.equal(
    parseInstanceType({ API_CONTAINER_INSTANCE_TYPE: " STANDARD-2 " }),
    "standard-2",
  );
  assert.throws(
    () => parseInstanceType({ API_CONTAINER_INSTANCE_TYPE: "huge" }),
    (err: unknown) =>
      err instanceof ContainerEnvError &&
      err.missingKeys.includes("API_CONTAINER_INSTANCE_TYPE"),
  );

  const validDigest = `sha256:${"a".repeat(64)}`;
  assert.equal(
    normalizeImageDigest(` SHA256:${"A".repeat(64)} `),
    validDigest,
  );
  assert.equal(normalizeImageDigest("latest"), null);
});

test("computeContainerEnvFingerprint incorporates role, instanceType, and imageDigest", async () => {
  const env = buildContainerEnv({
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
  });
  const digestA = `sha256:${"a".repeat(64)}`;
  const digestB = `sha256:${"b".repeat(64)}`;
  const fpA = await computeContainerEnvFingerprint(env, "api", "standard-1", digestA);
  const fpB = await computeContainerEnvFingerprint(env, "api", "standard-1", digestB);
  const fpSized = await computeContainerEnvFingerprint(env, "api", "standard-2", digestA);
  assert.notEqual(fpA, fpB, "image digest change must invalidate fingerprint");
  assert.notEqual(fpA, fpSized, "instance size change must invalidate fingerprint");
});

test("worker container role clamps pool size to 1, forwards production keys, and fails closed on unknown roles", () => {
  assert.equal(parseContainerRole({}), "api");
  assert.equal(parseContainerRole({ API_CONTAINER_ROLE: "worker" }), "worker");
  assert.throws(
    () => parseContainerRole({ API_CONTAINER_ROLE: "scheduler" }),
    (err: unknown) =>
      err instanceof ContainerEnvError &&
      err.missingKeys.includes("API_CONTAINER_ROLE"),
  );
  // Single-owner scheduler invariant: worker role always clamps to 1 instance.
  assert.equal(
    parsePoolSize({
      API_CONTAINER_ROLE: "worker",
      API_CONTAINER_POOL_SIZE: "2",
    }),
    1,
  );
  assert.deepEqual(
    listInstanceNames({
      API_CONTAINER_ROLE: "worker",
      API_CONTAINER_POOL_SIZE: "2",
    }),
    [DEFAULT_INSTANCE_NAME],
  );

  const prodKeys = [
    "FIREBASE_SECONDARY_PROJECT_ID",
    "FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON",
    "POSTHOG_KEY",
    "POSTHOG_LOGS_ENABLED",
    "POSTHOG_TRACING_SAMPLE_RATE",
    "RPC_URL_CELO",
    "CONTRACT_WITHDRAW_ADDRESS_CELO",
    "REVENUECAT_WEBHOOK_HMAC_SECRET",
    "REVENUECAT_ACCEPTED_ENVIRONMENT",
    "ADMOB_REWARDED_AD_UNIT_IDS",
    "REWARDED_ADS_ENABLED",
    "CASHBACK_LOCK_ENABLED",
    "DAILY_POINTS_FENCE_ENABLED",
    "CATALOGUE_DAILY_RUN_ENABLED",
    "REFERRAL_BONUS_SETTLE_ENABLED",
    "TELEGRAM_WEBHOOK_SECRET",
    // #6431: the database status check reads its limit and its kill switch from
    // the process env, and the outside dead man's switch its ping address. A
    // key that is not listed never reaches the container, so the check stays
    // off (or the ping skipped) without any sign of it.
    "POSTGRES_STORAGE_LIMIT_GIB",
    "DATABASE_STATUS_CHECK_ENABLED",
    "OPS_HEARTBEAT_PING_URL",
  ] as const;
  for (const key of prodKeys) {
    assert.equal(
      (CONTAINER_FORWARDED_ENV_KEYS as readonly string[]).includes(key),
      true,
      `production key ${key} must be allowlisted in CONTAINER_FORWARDED_ENV_KEYS`,
    );
  }

  // PRIVATE_KEY_WITHDRAW is scoped strictly to active API deployments — never
  // forwarded to worker containers or when withdrawal brakes are pulled.
  const baseSecretEnv = {
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
    PRIVATE_KEY_WITHDRAW: "stub-signing-key",
  };
  assert.equal(
    buildContainerEnv({ ...baseSecretEnv, API_CONTAINER_ROLE: "api" })
      .PRIVATE_KEY_WITHDRAW,
    "stub-signing-key",
  );
  assert.equal(
    "PRIVATE_KEY_WITHDRAW" in
      buildContainerEnv({ ...baseSecretEnv, API_CONTAINER_ROLE: "worker" }),
    false,
    "worker role must never receive PRIVATE_KEY_WITHDRAW",
  );
  assert.equal(
    "PRIVATE_KEY_WITHDRAW" in
      buildContainerEnv({
        ...baseSecretEnv,
        API_CONTAINER_ROLE: "api",
        WITHDRAWALS_ENABLED: "false",
      }),
    false,
    "API container must drop PRIVATE_KEY_WITHDRAW when WITHDRAWALS_ENABLED=false",
  );
  assert.equal(
    "PRIVATE_KEY_WITHDRAW" in
      buildContainerEnv({
        ...baseSecretEnv,
        API_CONTAINER_ROLE: "api",
        WITHDRAWAL_SETTLEMENTS_ENABLED: "false",
      }),
    false,
    "API container must drop PRIVATE_KEY_WITHDRAW when WITHDRAWAL_SETTLEMENTS_ENABLED=false",
  );
});

// #8973: the API reads these, but neither container received them, so the
// order alerts could not fire after the move to Cloudflare, and the rewarded-ad
// settings fell back to the API's defaults.
test("the order alerts, the no-click pull switch and the rewarded-ad settings reach both container roles", () => {
  const settings = {
    // #3133 order-notice health
    INVOLVE_NOTICE_SILENCE_ALERT_ENABLED: "1",
    OVERDUE_CONFIRMATION_ALERT_ENABLED: "1",
    CONVERSION_SAVE_FAILURE_ALERT_ENABLED: "1",
    // the other opt-in ops alerts in the same block of apps/api/.env.example
    UNTAGGED_ORDER_ALERT_ENABLED: "1",
    UNTAGGED_ORDER_WEEKLY_THRESHOLD: "7",
    PROGRAMME_RULES_ALERT_ENABLED: "1",
    // Involve pulls
    PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED: "1",
    // rewarded ads, beside REWARDED_ADS_ENABLED
    REWARDED_ADS_POINTS: "3",
    REWARDED_ADS_DAILY_CAP: "4",
    REWARDED_ADS_DOUBLE_ENABLED: "1",
    REWARDED_ADS_DOUBLE_MAX_POINTS: "6",
  } as const;
  const core = {
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
  };
  for (const role of ["api", "worker"] as const) {
    const forwarded = buildContainerEnv({
      ...core,
      ...settings,
      API_CONTAINER_ROLE: role,
    });
    for (const [key, value] of Object.entries(settings)) {
      assert.equal(
        forwarded[key],
        value,
        `${key} must reach the ${role} container`,
      );
    }
  }
  // A key the Worker does not set stays unset, so the API's default applies.
  const unset = buildContainerEnv(core);
  for (const key of Object.keys(settings)) {
    assert.equal(key in unset, false, `${key} must stay unset when not set`);
  }
});

// The kill switch for the Involve re-reads (knowledge/delivery/kill-switches.md).
// The API reads it on every run, and stops the re-reads only when it is exactly
// `false`, but neither container received it, so setting it on the Worker could
// not stop the nightly re-read.
test("the Involve reconciliation kill switch reaches both container roles, and stays unset when the Worker does not set it", () => {
  const core = {
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
  };
  for (const role of ["api", "worker"] as const) {
    for (const value of ["false", "true"]) {
      const forwarded = buildContainerEnv({
        ...core,
        API_CONTAINER_ROLE: role,
        INVOLVE_RECONCILIATION_ENABLED: value,
      });
      assert.equal(
        forwarded.INVOLVE_RECONCILIATION_ENABLED,
        value,
        `INVOLVE_RECONCILIATION_ENABLED=${value} must reach the ${role} container`,
      );
    }
    // Not set on the Worker: not set in the container, so the re-reads keep
    // the API's default and run.
    assert.equal(
      "INVOLVE_RECONCILIATION_ENABLED" in
        buildContainerEnv({ ...core, API_CONTAINER_ROLE: role }),
      false,
      `INVOLVE_RECONCILIATION_ENABLED must stay unset in the ${role} container when not set`,
    );
  }
});
