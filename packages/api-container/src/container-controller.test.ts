import assert from "node:assert/strict";
import test from "node:test";

import type {
  ContainerStartOptions,
  DurableObjectContainer,
  DurableObjectState,
} from "cloudflare:workers";

import {
  CONTAINER_COMMIT_HEADER,
  CONTAINER_STATUS_PATH,
  buildContainerEnv,
  computeContainerEnvFingerprint,
  type WorkerEnv,
} from "./config.ts";
import { ApiContainerController } from "./container-controller.ts";

interface FakeContainerHarness {
  state: DurableObjectState;
  startCalls: ContainerStartOptions[];
  destroyCalls: Array<string | undefined>;
  timeoutCalls: number[];
  portCalls: Array<{ url: string; method: string; headers: Headers }>;
  storageMap: Map<string, unknown>;
  setRunning(value: boolean): void;
}

function createFakeHarness(
  portHandler: (url: string, init?: RequestInit) => Promise<Response>,
  initiallyRunning = false,
  initialStorage: Record<string, unknown> = {},
  images?: Readonly<Record<string, unknown>>,
): FakeContainerHarness {
  let running = initiallyRunning;
  const startCalls: ContainerStartOptions[] = [];
  const destroyCalls: Array<string | undefined> = [];
  const timeoutCalls: number[] = [];
  const portCalls: Array<{ url: string; method: string; headers: Headers }> = [];
  const storageMap = new Map<string, unknown>(Object.entries(initialStorage));

  const container: DurableObjectContainer = {
    get running() {
      return running;
    },
    ...(images !== undefined ? { images } : {}),
    start(options = {}) {
      running = true;
      startCalls.push(options);
    },
    async destroy(reason?: string) {
      running = false;
      destroyCalls.push(reason);
    },
    async setInactivityTimeout(timeoutMs: number) {
      timeoutCalls.push(timeoutMs);
    },
    getTcpPort() {
      return {
        async fetch(input: RequestInfo | URL, init?: RequestInit) {
          const url = typeof input === "string" ? input : input.toString();
          portCalls.push({
            url,
            method: init?.method ?? "GET",
            headers: new Headers(init?.headers),
          });
          return portHandler(url, init);
        },
      };
    },
  };

  const state: DurableObjectState = {
    container,
    storage: {
      async get<T = unknown>(key: string) {
        return storageMap.get(key) as T | undefined;
      },
      async put<T = unknown>(key: string, value: T) {
        storageMap.set(key, value);
      },
    },
    async blockConcurrencyWhile<T>(cb: () => Promise<T>) {
      return cb();
    },
  };

  return {
    state,
    startCalls,
    destroyCalls,
    timeoutCalls,
    portCalls,
    storageMap,
    setRunning(value: boolean) {
      running = value;
    },
  };
}

function validPostgresEnv(overrides: WorkerEnv = {}): WorkerEnv {
  return {
    DATA_STORE: "postgres",
    POSTGRES_URL: "stub-postgres-url",
    JWT_SECRET: "stub-jwt-secret",
    JWT_ADMIN_SECRET: "stub-admin-jwt-secret",
    WORKER_COMMIT: "e9957fdbcc19",
    ...overrides,
  };
}

test("GET /__container/status reports value-free state without starting a stopped container", async () => {
  const harness = createFakeHarness(async () => new Response("ok"));
  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv(),
  );

  const res = await controller.fetch(
    new Request(`https://api-preview.gogocash.co${CONTAINER_STATUS_PATH}`),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get(CONTAINER_COMMIT_HEADER), "e9957fdbcc19");
  assert.equal(harness.startCalls.length, 0);

  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.running, false);
  assert.equal(body.bootCount, 0);
  assert.equal(body.workerCommit, "e9957fdbcc19");
  assert.equal(JSON.stringify(body).includes("stub-jwt-secret"), false);
});

test("cold start boots container, retries /health until 200, and forwards request with sanitized proxy headers", async () => {
  let healthAttempts = 0;
  let clockMs = 1_765_334_400_000;

  const harness = createFakeHarness(async (url) => {
    if (url.endsWith("/health")) {
      healthAttempts += 1;
      if (healthAttempts < 3) {
        throw new Error("ECONNREFUSED");
      }
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv(),
    {
      retryGapMs: 10,
      clock: {
        now: () => clockMs,
        sleep: async (ms) => {
          clockMs += ms;
        },
      },
    },
  );

  const req = new Request(
    "https://api-preview.gogocash.co/offer/deployment-proof?check=1",
    {
      method: "GET",
      headers: {
        "cf-connecting-ip": "198.51.100.7",
        "x-forwarded-for": "192.0.2.1",
        connection: "keep-alive, x-custom-hop",
        "x-custom-hop": "drop-me",
        authorization: "Bearer token-value",
      },
    },
  );

  const res = await controller.fetch(req);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get(CONTAINER_COMMIT_HEADER), "e9957fdbcc19");
  assert.equal(harness.startCalls.length, 1);
  assert.equal(harness.startCalls[0].enableInternet, true);
  assert.equal(harness.startCalls[0].env?.PORT, "8080");
  assert.equal(harness.startCalls[0].env?.DATA_STORE, "postgres");
  assert.equal(healthAttempts, 3);
  assert.equal(harness.timeoutCalls.length, 1);

  const forwarded = harness.portCalls.at(-1);
  assert.ok(forwarded);
  assert.equal(
    forwarded.url,
    "http://container/offer/deployment-proof?check=1",
  );
  assert.equal(
    forwarded.headers.get("x-forwarded-host"),
    "api-preview.gogocash.co",
  );
  assert.equal(forwarded.headers.get("x-forwarded-proto"), "https");
  assert.equal(
    forwarded.headers.get("x-forwarded-for"),
    "192.0.2.1, 198.51.100.7",
  );
  assert.equal(forwarded.headers.get("authorization"), "Bearer token-value");
  assert.equal(forwarded.headers.get("connection"), null);
  assert.equal(forwarded.headers.get("x-custom-hop"), null);
});

test("fails closed with structured 503 when required env secrets are missing", async () => {
  const harness = createFakeHarness(async () => new Response("ok"));
  const controller = new ApiContainerController(harness.state, {
    DATA_STORE: "postgres",
    WORKER_COMMIT: "e9957fdbcc19",
  });

  const res = await controller.fetch(
    new Request("https://api-preview.gogocash.co/health"),
  );
  assert.equal(res.status, 503);
  assert.equal(harness.startCalls.length, 0);
  const body = (await res.json()) as {
    error: string;
    missingKeys: string[];
  };
  assert.equal(body.error, "CONTAINER_ENV_INCOMPLETE");
  assert.deepEqual(body.missingKeys, [
    "POSTGRES_URL",
    "JWT_SECRET",
    "JWT_ADMIN_SECRET",
  ]);
});

test("re-verifies /health and re-applies inactivity timeout if Durable Object restarts while container runs with the same env fingerprint", async () => {
  const env = validPostgresEnv();
  const fp = await computeContainerEnvFingerprint(buildContainerEnv(env));
  const harness = createFakeHarness(
    async () => new Response("ok", { status: 200 }),
    true,
    { env_fingerprint: fp },
  );
  const controller = new ApiContainerController(harness.state, env);

  const res = await controller.fetch(
    new Request("https://api-preview.gogocash.co/offer/deployment-proof"),
  );
  assert.equal(res.status, 200);
  assert.equal(harness.destroyCalls.length, 0);
  assert.equal(harness.startCalls.length, 0);
  assert.equal(harness.timeoutCalls.length, 1);
  assert.equal(harness.portCalls[0]?.url, "http://container/health");
  assert.equal(
    harness.portCalls[1]?.url,
    "http://container/offer/deployment-proof",
  );
});

test("destroys and restarts a running container when a redeploy changes safety brakes or env config", async () => {
  const previousEnv = validPostgresEnv({ WITHDRAWALS_ENABLED: "true" });
  const previousFp = await computeContainerEnvFingerprint(
    buildContainerEnv(previousEnv),
  );
  const nextEnv = validPostgresEnv({ WITHDRAWALS_ENABLED: "false" });

  const harness = createFakeHarness(
    async () => new Response("ok", { status: 200 }),
    true,
    { env_fingerprint: previousFp },
  );
  const controller = new ApiContainerController(harness.state, nextEnv);

  const res = await controller.fetch(
    new Request("https://api-preview.gogocash.co/withdraw"),
  );
  assert.equal(res.status, 200);
  assert.equal(harness.destroyCalls.length, 1);
  assert.equal(harness.startCalls.length, 1);
  assert.equal(harness.startCalls[0]?.env?.WITHDRAWALS_ENABLED, "false");
  assert.notEqual(harness.storageMap.get("env_fingerprint"), previousFp);
});

test("does not bypass readiness after a failed /health boot while container.running stays true", async () => {
  let allowHealthy = false;
  let clockMs = 1_765_334_400_000;
  let forwardedRequests = 0;

  const harness = createFakeHarness(async (url) => {
    if (url.endsWith("/health")) {
      return new Response(
        JSON.stringify({ status: allowHealthy ? "ok" : "error" }),
        { status: allowHealthy ? 200 : 503 },
      );
    }
    forwardedRequests += 1;
    return new Response("ok", { status: 200 });
  });

  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv({ API_CONTAINER_READY_TIMEOUT_MS: "5000" }),
    {
      retryGapMs: 2500,
      clock: {
        now: () => clockMs,
        sleep: async (ms) => {
          clockMs += ms;
        },
      },
    },
  );

  const first = await controller.fetch(
    new Request("https://api-preview.gogocash.co/users"),
  );
  assert.equal(first.status, 503);
  assert.equal(forwardedRequests, 0);

  // Even though container.running is now true, a second request while /health
  // still fails must NOT forward traffic.
  const second = await controller.fetch(
    new Request("https://api-preview.gogocash.co/users"),
  );
  assert.equal(second.status, 503);
  assert.equal(forwardedRequests, 0);

  // Once /health passes, readiness succeeds and forwards traffic.
  allowHealthy = true;
  const third = await controller.fetch(
    new Request("https://api-preview.gogocash.co/users"),
  );
  assert.equal(third.status, 200);
  assert.equal(forwardedRequests, 1);
});

test("bounds hung /health probes by the remaining readiness timeout budget", async () => {
  let clockMs = 1_765_334_400_000;
  let aborted = false;

  const harness = createFakeHarness(async (_url, init) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      });
    });
  });

  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv({ API_CONTAINER_READY_TIMEOUT_MS: "5000" }),
    {
      retryGapMs: 500,
      clock: {
        now: () => clockMs,
        sleep: async (ms) => {
          clockMs += ms;
        },
        setTimer: (ms, onFire) => {
          let cancelled = false;
          queueMicrotask(() => {
            if (!cancelled) {
              clockMs += ms;
              onFire();
            }
          });
          return () => {
            cancelled = true;
          };
        },
      },
    },
  );

  const res = await controller.fetch(
    new Request("https://api-preview.gogocash.co/users"),
  );
  assert.equal(res.status, 503);
  assert.equal(aborted, true);
});

test("keepWarm boots stopped container, pings /health on subsequent warm ticks to reset inactivity timer, and reports running=true", async () => {
  const harness = createFakeHarness(
    async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
  );
  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv(),
  );

  const first = await controller.keepWarm();
  assert.deepEqual(first, { running: true, bootedNow: true });
  assert.equal(harness.portCalls.length, 1);
  assert.equal(harness.portCalls[0]?.url, "http://container/health");

  const second = await controller.keepWarm();
  assert.deepEqual(second, { running: true, bootedNow: false });
  assert.equal(harness.startCalls.length, 1);
  assert.equal(
    harness.portCalls.length,
    2,
    "warm keepWarm tick must still ping /health to reset Cloudflare's inactivity timer",
  );
  assert.equal(harness.portCalls[1]?.url, "http://container/health");
});

test("worker role boots dist/worker entrypoint via keepWarm and refuses public HTTP traffic with 404", async () => {
  const harness = createFakeHarness(async (url) => {
    if (url.endsWith("/health")) {
      return new Response(
        JSON.stringify({ status: "ok", role: "worker" }),
        { status: 200 },
      );
    }
    throw new Error(`unexpected port fetch: ${url}`);
  });
  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv({
      API_CONTAINER_ROLE: "worker",
      CRON_ENABLED: "true",
      SCHEDULER_LOCK_ENABLED: "1",
    }),
  );

  // Public API paths must return 404 without starting or proxying to the worker container.
  const blocked = await controller.fetch(
    new Request("https://worker.gogocash.co/offer"),
  );
  assert.equal(blocked.status, 404);
  assert.deepEqual(await blocked.json(), {
    error: "WORKER_HTTP_DISABLED",
    message: "Worker container does not serve public HTTP routes",
  });
  assert.equal(harness.startCalls.length, 0);

  // keepWarm boots the dist/worker entrypoint and verifies /health.
  const warmed = await controller.keepWarm();
  assert.deepEqual(warmed, { running: true, bootedNow: true });
  assert.equal(harness.startCalls.length, 1);
  assert.deepEqual(harness.startCalls[0]?.entrypoint, [
    "node",
    "-r",
    "/app/apps/api/dist/analytics/tracing.bootstrap.js",
    "/app/apps/api/dist/worker",
  ]);

  // /__container/status stays value-free and reports role=worker.
  const statusRes = await controller.fetch(
    new Request("https://worker.gogocash.co/__container/status"),
  );
  assert.equal(statusRes.status, 200);
  const statusJson = (await statusRes.json()) as Record<string, unknown>;
  assert.equal(statusJson.role, "worker");
  assert.equal(statusJson.instanceType, "standard-1");
  assert.equal(statusJson.running, true);
});

test("durable_object containers pass managed image handle and instance type to start(), recycle on image digest change, and fail closed if api image is missing", async () => {
  const imageHandle = { kind: "ContainerImage", ref: "api-v1" };
  const digestA = `sha256:${"a".repeat(64)}`;
  const digestB = `sha256:${"b".repeat(64)}`;

  const harness = createFakeHarness(
    async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
    false,
    {},
    { api: imageHandle },
  );
  const controllerA = new ApiContainerController(
    harness.state,
    validPostgresEnv({
      API_CONTAINER_INSTANCE_TYPE: "standard-1",
      API_CONTAINER_IMAGE_DIGEST: digestA,
    }),
  );

  const resA = await controllerA.fetch(
    new Request("https://api-cf-prod.gogocash.co/health"),
  );
  assert.equal(resA.status, 200);
  assert.equal(harness.startCalls.length, 1);
  assert.equal(harness.startCalls[0]?.image, imageHandle);
  assert.equal(harness.startCalls[0]?.instance, "standard-1");

  // Redeploying a new image digest on the same running container recycles it.
  const controllerB = new ApiContainerController(
    harness.state,
    validPostgresEnv({
      API_CONTAINER_INSTANCE_TYPE: "standard-1",
      API_CONTAINER_IMAGE_DIGEST: digestB,
    }),
  );
  const resB = await controllerB.fetch(
    new Request("https://api-cf-prod.gogocash.co/health"),
  );
  assert.equal(resB.status, 200);
  assert.equal(harness.destroyCalls.length, 1);
  assert.equal(harness.startCalls.length, 2);
  assert.equal(harness.startCalls[1]?.image, imageHandle);
  assert.equal(harness.startCalls[1]?.instance, "standard-1");

  // Missing `api` key on a Durable Object-managed container binding fails closed.
  const missingImgHarness = createFakeHarness(
    async () => new Response("ok", { status: 200 }),
    false,
    {},
    {},
  );
  const brokenController = new ApiContainerController(
    missingImgHarness.state,
    validPostgresEnv(),
  );
  const resMissing = await brokenController.fetch(
    new Request("https://api-cf-prod.gogocash.co/health"),
  );
  assert.equal(resMissing.status, 503);
  assert.equal(missingImgHarness.startCalls.length, 0);
  const missingBody = (await resMissing.json()) as {
    error: string;
    missingKeys: string[];
  };
  assert.equal(missingBody.error, "CONTAINER_ENV_INCOMPLETE");
  assert.deepEqual(missingBody.missingKeys, ["API_CONTAINER_IMAGE"]);
});
