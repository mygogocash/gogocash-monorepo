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
  type WorkerEnv,
} from "./config.ts";
import { ApiContainerController } from "./container-controller.ts";

interface FakeContainerHarness {
  state: DurableObjectState;
  startCalls: ContainerStartOptions[];
  timeoutCalls: number[];
  portCalls: Array<{ url: string; method: string; headers: Headers }>;
  setRunning(value: boolean): void;
}

function createFakeHarness(
  portHandler: (url: string, init?: RequestInit) => Promise<Response>,
  initiallyRunning = false,
): FakeContainerHarness {
  let running = initiallyRunning;
  const startCalls: ContainerStartOptions[] = [];
  const timeoutCalls: number[] = [];
  const portCalls: Array<{ url: string; method: string; headers: Headers }> = [];

  const container: DurableObjectContainer = {
    get running() {
      return running;
    },
    start(options = {}) {
      running = true;
      startCalls.push(options);
    },
    async destroy() {
      running = false;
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
    async blockConcurrencyWhile<T>(cb: () => Promise<T>) {
      return cb();
    },
  };

  return {
    state,
    startCalls,
    timeoutCalls,
    portCalls,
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

test("re-applies inactivity timeout if Durable Object restarts while container is already running", async () => {
  const harness = createFakeHarness(
    async () => new Response("ok", { status: 200 }),
    true,
  );
  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv(),
  );

  const res = await controller.fetch(
    new Request("https://api-preview.gogocash.co/health"),
  );
  assert.equal(res.status, 200);
  assert.equal(harness.startCalls.length, 0);
  assert.equal(harness.timeoutCalls.length, 1);
});

test("keepWarm boots stopped container and reports running=true", async () => {
  const harness = createFakeHarness(
    async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
  );
  const controller = new ApiContainerController(
    harness.state,
    validPostgresEnv(),
  );

  const first = await controller.keepWarm();
  assert.deepEqual(first, { running: true, bootedNow: true });

  const second = await controller.keepWarm();
  assert.deepEqual(second, { running: true, bootedNow: false });
  assert.equal(harness.startCalls.length, 1);
});
