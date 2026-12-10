import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CONTAINER_FORWARDED_ENV_KEYS,
  ContainerEnvError,
  DEFAULT_INSTANCE_NAME,
  MAX_INACTIVITY_TIMEOUT_MS,
  MAX_POOL_SIZE,
  MIN_INACTIVITY_TIMEOUT_MS,
  buildContainerEnv,
  isKeepWarmEnabled,
  normalizeWorkerCommit,
  parseInactivityTimeoutMs,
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

test("wrangler.jsonc stays route-free, secret-free, APAC-constrained, and points at apps/api/Dockerfile", () => {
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
    "checked-in wrangler.jsonc must remain route-free",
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
  assert.equal(container.class_name, "ApiContainer");
  assert.equal(container.scheduling_policy, "default");
  assert.equal(container.instance_type, "standard-1");
  assert.equal(container.image, "../../apps/api/Dockerfile");
  assert.equal(container.image_build_context, "../..");
  assert.deepEqual(container.constraints, { regions: ["APAC"] });

  const resolvedDockerfile = path.resolve(
    PACKAGE_ROOT,
    String(container.image),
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
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
    CRON_ENABLED: "false",
    SCHEDULER_LOCK_ENABLED: "1",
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
  assert.equal(forwarded.RELEASE_COMMIT_SHA, "e9957fdbcc19");
  assert.equal(forwarded.SCHEDULER_LOCK_ENABLED, "1");
  assert.equal("API_CONTAINER" in forwarded, false);
  assert.equal("API_CONTAINER_POOL_SIZE" in forwarded, false);
  assert.equal("UNEXPECTED_INTERNAL_SECRET" in forwarded, false);
  assert.equal(
    CONTAINER_FORWARDED_ENV_KEYS.includes("POSTGRES_URL"),
    true,
  );
});

test("selectInstanceName pins to primary at pool size 1 and shards deterministically when pooled", () => {
  const reqA = new Request("https://api-preview.gogocash.co/health", {
    headers: { "cf-connecting-ip": "203.0.113.10" },
  });
  assert.equal(selectInstanceName(reqA, {}), DEFAULT_INSTANCE_NAME);
  assert.equal(
    selectInstanceName(reqA, { API_CONTAINER_POOL_SIZE: "1" }),
    DEFAULT_INSTANCE_NAME,
  );

  const first = selectInstanceName(reqA, { API_CONTAINER_POOL_SIZE: "3" });
  const second = selectInstanceName(reqA, { API_CONTAINER_POOL_SIZE: "3" });
  assert.match(first, /^api-[0-2]$/);
  assert.equal(first, second);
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
});
