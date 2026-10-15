import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import manifestJson from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import wavesJson from "../../../packages/api-contract/waves.json" with { type: "json" };
import { parseRouteManifest } from "../../../packages/api-contract/src/manifest.ts";
import { workerFor } from "../../../packages/api-contract/src/owner-workers.ts";
import { ENVIRONMENTS, OWNERS_SCHEMA, parseOwners } from "../../../packages/api-contract/src/owners.ts";
import { parseWaves } from "../../../packages/api-contract/src/waves.ts";
import {
  loadWorkerRegistry,
  OWNER_ENTRYPOINTS,
  parseWranglerJsonc,
  REPO_ROOT,
  serviceBindingProblems,
} from "../../../scripts/cloudflare-workers.mjs";

import { forgetBrakeState, RELEASED } from "./brakes.mjs";
import { FREEZE_OPS, forwardForAdmin, handleRequest, ROUTING_TABLES } from "./gateway.mjs";
import { buildRoutingTables, isBinding, OWNER_BINDINGS, routingFor } from "./routing.mjs";

const ORIGIN = "https://api.example.test";
const ORIGIN_BASE = "https://origin.example.test";
const ADMIN = "https://admin-api.invalid";
const SECRET = "synthetic-edge-secret-not-a-real-value";
const ID = "66f000000000000000000001";

const manifest = parseRouteManifest(manifestJson);
const waves = parseWaves(wavesJson, manifest);
const rows = new Map(manifest.routes.map((route) => [route.op, route]));

/** Waves with a synthetic W2 holding the given ops, so the lane rules can be exercised outside W1. */
function wavesWith(ops) {
  const copy = structuredClone(wavesJson);
  copy.waves.W2 = { domain: "synthetic", ops: [...ops].sort() };
  return parseWaves(copy, manifest);
}

/** An owners file that routes the given ops to workers in one lane, and keeps every other op on nest. */
function ownersFor(lane, ops, defaults = {}) {
  return {
    schema: OWNERS_SCHEMA,
    environments: Object.fromEntries(
      ENVIRONMENTS.map((name) => [name, { default: defaults[name] ?? "nest", ops: name === lane ? ops : {} }]),
    ),
  };
}

function tablesFor(lane, ops, wave = waves, defaults) {
  return buildRoutingTables(manifest, parseOwners(ownersFor(lane, ops, defaults), manifest), wave, FREEZE_OPS);
}

// The W1 S4 shape: GET /home-layout to customer-api, and the two admin ops for the Home layout to admin-api.
const R3_OPS = { "GET /home-layout": "workers", "GET /admin/home-layout": "workers", "PUT /admin/home-layout": "workers" };
const TABLES_R3 = tablesFor("preview", R3_OPS);
const TABLES_WIDE = tablesFor("preview", {
  "GET /home-layout": "workers",
  "GET /admin/home-layout": "workers",
  "PUT /admin/home-layout": "workers",
  "PUT /admin/flash-sales/{id}": "workers",
});

/** A control plane stub that counts reads, as brakes.test.mjs does. */
function plane(initial = {}) {
  const control = { ...RELEASED, ...initial, calls: { get: 0 } };
  const stub = {
    async getBrakes() {
      control.calls.get += 1;
      const { calls, ...state } = control;
      return { ...state };
    },
    async setBrakes() {
      throw new Error("routing reads only");
    },
    async lastChange() {
      return null;
    },
  };
  return {
    calls: control.calls,
    release() {
      for (const name of Object.keys(RELEASED)) control[name] = false;
    },
    namespace: { idFromName: (name) => name, get: () => stub },
  };
}

async function readBody(request) {
  return request.body ? new Uint8Array(await new Response(request.body).arrayBuffer()) : null;
}

/** Fake owner Workers that record what the gateway sends: method, URL, headers, body and IP. */
function fakeWorkers({ customerError, adminError } = {}) {
  const calls = [];
  const record = async (worker, request, clientIp) => {
    calls.push({
      worker,
      method: request.method,
      url: request.url,
      headers: new Headers(request.headers),
      body: await readBody(request),
      clientIp,
    });
  };
  return {
    calls,
    customer: {
      async fetch(request) {
        await record("customer-api", request);
        if (customerError) throw customerError;
        return new Response("from customer", { status: 200, headers: { "X-Owner": "customer-api" } });
      },
    },
    admin: {
      async forward(request, clientIp) {
        await record("admin-api", request, clientIp);
        if (adminError) throw adminError;
        return new Response("from admin", { status: 200, headers: { "X-Owner": "admin-api" } });
      },
    },
  };
}

function originRecorder() {
  const calls = [];
  const fetchImpl = async (target, init) => {
    calls.push({
      target: String(target),
      method: init.method,
      headers: new Headers(init.headers),
      body: init.body ? new Uint8Array(await new Response(init.body).arrayBuffer()) : null,
    });
    return new Response("from origin", { status: 200, headers: { "X-Owner": "origin" } });
  };
  return { calls, fetchImpl };
}

function env(extra = {}) {
  return { ORIGIN_BASE, CF_EDGE_SECRET: SECRET, OWNERS_ENV: "preview", ...extra };
}

async function publicRequest(method, path, environment, tables = TABLES_R3, init = {}) {
  forgetBrakeState();
  const origin = originRecorder();
  const response = await handleRequest(new Request(`${ORIGIN}${path}`, { method, ...init }), environment, origin.fetchImpl, tables);
  return { response, origin: origin.calls };
}

async function adminRequest(method, path, environment, tables = TABLES_R3, init = {}, ip = "203.0.113.9") {
  forgetBrakeState();
  const origin = originRecorder();
  const response = await forwardForAdmin(new Request(`${ADMIN}${path}`, { method, ...init }), ip, environment, origin.fetchImpl, tables);
  return { response, origin: origin.calls };
}

/** Runs fn, returning its result and the console.error lines it wrote. */
async function logged(fn) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  try {
    return { result: await fn(), lines };
  } finally {
    console.error = original;
  }
}

const JSON_WRITE = { body: JSON.stringify({ market: "TH", layout: [] }), headers: { "content-type": "application/json" } };

// --- Which Worker serves an op, and the routing tables (R1 to R5) ---------------

test("routing > given the committed owners.json > then every lane has no Worker op and no problem (the W1 S4 exit pin)", () => {
  for (const lane of ENVIRONMENTS) {
    assert.equal(ROUTING_TABLES[lane].workers.size, 0, lane);
    assert.deepEqual(ROUTING_TABLES[lane].problems, [], lane);
  }
});

test("routing > given the W1 ops and the ingress exceptions > then workerFor names the customer and admin Workers, and none for ingress", () => {
  const w1 = waves.waves.W1.ops;
  const customer = w1.filter((op) => workerFor(rows.get(op)) === "customer-api").sort();
  const admin = w1.filter((op) => workerFor(rows.get(op)) === "admin-api");
  assert.deepEqual(customer, [
    "GET /app-chrome",
    "GET /app-open-popups",
    "GET /auth/provider-availability",
    "GET /countries",
    "GET /flash-sale/current",
    "GET /floating-widget",
    "GET /home-layout",
  ]);
  assert.equal(admin.length, 30);
  assert.equal(workerFor(rows.get("GET /webhooks/facebook-messenger")), "customer-api", "a public route the customer Worker does not serve: only its served-op proof stops it");
  for (const op of ["POST /customer-billing/webhooks/revenuecat", "GET /involve/postback", "POST /partner/v1/events"]) {
    assert.equal(workerFor(rows.get(op)), null, op);
  }
  assert.equal(
    workerFor({ ...rows.get("GET /involve/postback"), classification: "public", guards: ["InvolvePostbackTokenGuard"] }),
    null,
    "an ingress guard is never routed, whatever the classification",
  );
});

test("routing > given a synthetic preview table > then the map names each op's Worker, and staging and production stay empty", () => {
  const tables = TABLES_R3;
  assert.deepEqual(
    [...tables.preview.workers].sort(),
    [
      ["GET /admin/home-layout", "admin-api"],
      ["GET /home-layout", "customer-api"],
      ["PUT /admin/home-layout", "admin-api"],
    ],
  );
  assert.deepEqual(tables.preview.problems, []);
  for (const lane of ["staging", "production"]) {
    assert.equal(tables[lane].workers.size, 0, lane);
    assert.deepEqual(tables[lane].problems, [], lane);
  }
});

test("routing > given a lane with each rule broken > then every problem is reported in order, naming only the lane and the op", () => {
  const defaultWorkers = tablesFor("preview", {}, waves, { preview: "workers" });
  assert.equal(defaultWorkers.preview.problems[0], 'preview: the default is "workers"');
  assert.equal(routingFor({ OWNERS_ENV: "preview" }, defaultWorkers).state, "misconfigured");

  assert.deepEqual(tablesFor("preview", { "GET /health": "workers" }).preview.problems, ["preview: GET /health is in no wave"]);
  assert.deepEqual(tablesFor("preview", { "GET /flash-sale/current": "workers" }).preview.problems, [
    "preview: GET /flash-sale/current carries RateLimitGuard, which no Worker enforces yet",
  ]);

  const w2 = wavesWith(["POST /customer-billing/webhooks/revenuecat"]);
  assert.deepEqual(tablesFor("preview", { "POST /customer-billing/webhooks/revenuecat": "workers" }, w2).preview.problems, [
    "preview: no Worker serves POST /customer-billing/webhooks/revenuecat",
    "preview: POST /customer-billing/webhooks/revenuecat writes, and no freeze brake holds its wave",
  ]);

  const adminWrite = "POST /admin/customer-inbox/{threadId}/link";
  assert.deepEqual(tablesFor("preview", { [adminWrite]: "workers" }, wavesWith([adminWrite])).preview.problems, [
    `preview: ${adminWrite} writes, and no freeze brake holds its wave`,
  ]);

  assert.deepEqual(tablesFor("preview", { "POST /auth/refresh": "workers" }, wavesWith(["POST /auth/refresh"])).preview.problems, [
    "preview: POST /auth/refresh carries RateLimitGuard, which no Worker enforces yet",
    "preview: POST /auth/refresh is exempt from maintenance, so no brake can hold it",
  ]);
});

test("routing > given OWNERS_ENV unset and a routing table > then everything goes to the origin, and no binding is called", async () => {
  const bindings = fakeWorkers();
  const unset = { ORIGIN_BASE, CF_EDGE_SECRET: SECRET, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin };
  const home = await publicRequest("GET", "/home-layout?market=TH", unset);
  assert.equal(home.response.status, 200);
  assert.equal(home.origin.length, 1);
  const put = await publicRequest("PUT", "/admin/home-layout", unset, TABLES_R3, JSON_WRITE);
  assert.equal(put.origin.length, 1);
  assert.equal(bindings.calls.length, 0);
});

// --- Misconfigured lanes, and the decision table (R6 to R13) -------------------

test("routing > given an OWNERS_ENV that is not an exact lane name > then every path answers 503 Gateway misconfigured, and nothing is called", async () => {
  for (const value of ["prod", "", "PREVIEW"]) {
    const bindings = fakeWorkers();
    const environment = env({ OWNERS_ENV: value, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
    for (const [method, path] of [
      ["GET", "/health"],
      ["GET", "/home-layout"],
      ["PUT", "/admin/home-layout"],
    ]) {
      const { result, lines } = await logged(() => publicRequest(method, path, environment, TABLES_R3, method === "PUT" ? JSON_WRITE : {}));
      assert.equal(result.response.status, 503, `${JSON.stringify(value)} ${method} ${path}`);
      assert.equal(await result.response.text(), "Gateway misconfigured");
      assert.equal(result.origin.length, 0, `${JSON.stringify(value)} ${method} ${path}`);
      assert.deepEqual(lines, ["gateway: owner routing misconfigured"]);
    }
    assert.equal(bindings.calls.length, 0);
  }
});

test("routing > given a misconfigured lane and force_nest engaged > then every request reaches the origin", async () => {
  const control = plane({ force_nest: true });
  for (const value of ["prod", ""]) {
    const bindings = fakeWorkers();
    const environment = env({ OWNERS_ENV: value, CONTROL_PLANE: control.namespace, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
    const health = await publicRequest("GET", "/health", environment, TABLES_R3);
    assert.equal(health.origin.length, 1, `${JSON.stringify(value)} /health`);
    const put = await publicRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE);
    assert.equal(put.origin.length, 1, `${JSON.stringify(value)} PUT`);
  }
  assert.equal(control.calls.get > 0, true);
});

test("routing > given an op the lane does not route, a path the matcher does not resolve, or an OPTIONS preflight > then the origin answers", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  assert.equal((await publicRequest("GET", "/countries", environment)).origin.length, 1, "GET /countries is not routed");
  assert.equal((await publicRequest("DELETE", "/admin/flash-sales/%E0%A4%A", environment, TABLES_WIDE)).origin.length, 1, "a bad-request match");
  assert.equal((await publicRequest("OPTIONS", "/home-layout", environment)).origin.length, 1, "an OPTIONS preflight");
  assert.equal((await adminRequest("OPTIONS", "/admin/home-layout", environment)).origin.length, 1, "an OPTIONS preflight on AdminUpstream");
  assert.equal(bindings.calls.length, 0);
});

test("routing > given a Worker-owned op and a missing binding > then 503 with the exact log line, nothing is called, and the proof says misconfigured", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer });
  const { result, lines } = await logged(() => publicRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE));
  assert.equal(result.response.status, 503);
  assert.equal(await result.response.text(), "Gateway misconfigured");
  assert.deepEqual(lines, ["gateway: no binding for the owner Worker"], "the op's own binding is missing, so its answer is refused");
  assert.equal(result.origin.length, 0);
  assert.equal(bindings.calls.length, 0);

  const bound = await publicRequest("PUT", "/admin/home-layout", env({ CUSTOMER_API: bindings.customer, ADMIN_API: { forward: "not callable" } }), TABLES_R3, JSON_WRITE);
  assert.equal(bound.response.status, 503, "a binding whose method is not callable is refused");
  assert.equal(bindings.calls.length, 0);
});

test("routing > given the binding predicate > then an object or function with a callable method is accepted, and nothing else", () => {
  assert.equal(isBinding({ fetch() {} }, "fetch"), true);
  assert.equal(isBinding(Object.assign(() => {}, { fetch() {} }), "fetch"), true, "a function-typed binding with a callable method");
  for (const value of [undefined, null, "fetch", {}, { fetch: 1 }, () => {}]) {
    assert.equal(isBinding(value, "fetch"), false, String(value));
  }
  assert.equal(isBinding({ forward() {} }, "fetch"), false, "the wrong method name");
  assert.deepEqual(OWNER_BINDINGS["customer-api"], { binding: "CUSTOMER_API", entrypoint: null, method: "fetch" });
  assert.deepEqual(OWNER_BINDINGS["admin-api"], { binding: "ADMIN_API", entrypoint: "AdminUpstream", method: "forward" });
});

// --- Worker calls, on both paths (R7 to R12, R17 to R19) ------------------------

test("calls > given GET /home-layout with a query on both paths > then customer-api gets one request with the client IP, and the response comes back unchanged", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const headers = {
    "cf-connecting-ip": "203.0.113.9",
    "x-real-ip": "10.0.0.1",
    "x-forwarded-for": "10.0.0.2",
    "true-client-ip": "10.0.0.4",
    forwarded: "for=10.0.0.5",
    "x-edge-auth": "guess",
    authorization: "Bearer synthetic-user-token",
    cookie: "session=browser",
  };
  const publicResult = await publicRequest("GET", "/home-layout?market=TH", environment, TABLES_R3, { headers });
  assert.equal(publicResult.origin.length, 0);
  assert.equal(bindings.calls.length, 1);
  assert.equal(bindings.calls.length, 1);
  const [call] = bindings.calls;
  assert.equal(call.worker, "customer-api");
  assert.equal(call.url, `${ORIGIN}/home-layout?market=TH`);
  assert.equal(call.headers.get("x-real-ip"), "203.0.113.9");
  assert.equal(call.headers.get("x-forwarded-for"), "203.0.113.9");
  for (const name of ["true-client-ip", "forwarded", "x-edge-auth"]) assert.equal(call.headers.get(name), null, name);
  assert.equal(call.headers.get("authorization"), "Bearer synthetic-user-token");
  assert.equal(call.headers.get("cookie"), "session=browser", "the public route keeps cookie");
  assert.ok(![...call.headers.values()].includes(SECRET), "no header carries the edge secret");
  assert.equal(publicResult.response.status, 200);
  assert.equal(publicResult.response.headers.get("x-owner"), "customer-api");
  assert.equal(await publicResult.response.text(), "from customer");

  bindings.calls.length = 0;
  await adminRequest("GET", "/home-layout?market=TH", environment, TABLES_R3, { headers }, "203.0.113.7");
  assert.equal(bindings.calls.length, 1);
  assert.equal(bindings.calls.length, 1);
  assert.equal(bindings.calls[0].worker, "customer-api");
  assert.equal(bindings.calls[0].headers.get("x-real-ip"), "203.0.113.7");
  assert.equal(bindings.calls[0].headers.get("cookie"), null, "AdminUpstream never forwards cookie");
  assert.equal(bindings.calls[0].headers.get("cf-connecting-ip"), null);
});

test("calls > given PUT /admin/home-layout on both paths > then admin-api gets the body byte for byte and the client IP", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const expected = new TextEncoder().encode(JSON_WRITE.body);
  await publicRequest("PUT", "/admin/home-layout", environment, TABLES_R3, { ...JSON_WRITE, headers: { ...JSON_WRITE.headers, "cf-connecting-ip": "203.0.113.9" } });
  await adminRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE, "203.0.113.9");
  assert.equal(bindings.calls.length, 2);
  for (const call of bindings.calls) {
    assert.equal(call.worker, "admin-api");
    assert.equal(call.clientIp, "203.0.113.9");
    assert.deepEqual(call.body, expected);
  }
});

test("calls > given AdminUpstream carries staff headers > then admin-api gets none of cookie, cf-* or x-middleware-*, and the staff IP is pinned", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  await adminRequest(
    "PUT",
    "/admin/home-layout",
    environment,
    TABLES_R3,
    { ...JSON_WRITE, headers: { "content-type": "application/json", cookie: "next-auth=browser", "cf-ray": "synthetic", "x-middleware-subrequest": "middleware", "x-forwarded-for": "198.51.100.66" } },
    "203.0.113.7",
  );
  assert.equal(bindings.calls.length, 1);
  const [call] = bindings.calls;
  assert.equal(call.worker, "admin-api");
  assert.equal(call.clientIp, "203.0.113.7");
  for (const name of ["cookie", "cf-ray", "x-middleware-subrequest", "cf-connecting-ip"]) assert.equal(call.headers.get(name), null, name);
  assert.equal(call.headers.get("x-real-ip"), "203.0.113.7");
  assert.equal(call.headers.get("x-forwarded-for"), "203.0.113.7");
});

test("calls > given paths that parse to the op or to another path > then the Worker gets the parsed path, and the origin the exact one", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  for (const path of ["/HOME-LAYOUT/", "/x/%2e%2e/home-layout", "/x\\..\\home-layout"]) {
    const before = bindings.calls.length;
    const { origin } = await publicRequest("GET", path, environment, TABLES_WIDE);
    assert.equal(origin.length, 0, path);
    assert.equal(bindings.calls.length, before + 1, path);
  }
  assert.equal(bindings.calls.length, 3);
  assert.equal(bindings.calls.at(-3).url, `${ORIGIN}/HOME-LAYOUT/`);
  assert.equal(bindings.calls.at(-2).url, `${ORIGIN}/home-layout`);
  assert.equal(bindings.calls.at(-1).url, `${ORIGIN}/home-layout`);

  bindings.calls.length = 0;
  for (const [method, path] of [
    ["PUT", "/admin/flash-sales/%5F"],
    ["GET", "/home-layout?x=%5F"],
  ]) {
    const { origin } = await publicRequest(method, path, environment, TABLES_WIDE, method === "PUT" ? JSON_WRITE : {});
    assert.equal(origin.length, 0, path);
  }
  assert.equal(bindings.calls.length, 2);
  assert.equal(bindings.calls[0].url, `${ORIGIN}/admin/flash-sales/%5F`);
  assert.equal(bindings.calls[1].url, `${ORIGIN}/home-layout?x=%5F`);

  for (const [method, path] of [
    ["GET", "//home-layout"],
    ["GET", "/home-layout//"],
    ["GET", "/home%2Dlayout"],
    ["GET", "/%68ome-layout"],
    ["PUT", "//admin/home-layout"],
    ["PUT", "/admin//home-layout"],
    ["PUT", "/%61dmin/home-layout"],
    ["GET", "/admin/banner-specific-page/%2e%2e"],
  ]) {
    const { origin } = await publicRequest(method, path, environment, TABLES_WIDE, method === "PUT" ? JSON_WRITE : {});
    assert.equal(origin.length, 1, `${method} ${path} goes to the origin`);
    const parsed = new URL(`${ORIGIN}${path}`).pathname;
    assert.equal(origin.at(-1)?.target, `${ORIGIN_BASE}${parsed}${new URL(`${ORIGIN}${path}`).search}`, `${method} ${path} keeps its path`);
  }
});

test("calls > given a control path on either path > then nothing is called", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const control = await publicRequest("GET", "/%5F_control/brakes", environment, TABLES_WIDE);
  assert.equal(control.response.status, 404);
  assert.equal(control.origin.length, 0);
  const admin = await adminRequest("GET", "/%5F_control/brakes", environment, TABLES_WIDE);
  assert.equal(admin.response.status, 503);
  assert.equal(admin.origin.length, 0);
  assert.equal(bindings.calls.length, 0);
});

test("calls > given HEAD on a GET op > then customer-api gets a HEAD with no body, and OPTIONS goes to the origin", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  await publicRequest("HEAD", "/home-layout", environment, TABLES_R3);
  assert.equal(bindings.calls.length, 1);
  assert.equal(bindings.calls.length, 1);
  assert.equal(bindings.calls[0].method, "HEAD");
  assert.equal(bindings.calls[0].body, null);
  const options = await publicRequest("OPTIONS", "/home-layout", environment, TABLES_R3);
  assert.equal(options.origin.length, 1);
});

test("calls > given a Worker call that rejects > then 503 Owner unavailable, with the log line and no error text", async () => {
  const bindings = fakeWorkers({ customerError: new Error("synthetic internal detail") });
  const environment = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const { result, lines } = await logged(() => publicRequest("GET", "/home-layout", environment, TABLES_R3));
  assert.equal(result.response.status, 503);
  const text = await result.response.text();
  assert.equal(text, "Owner unavailable");
  assert.doesNotMatch(text, /synthetic internal detail/);
  assert.deepEqual(lines, ["gateway: owner Worker call failed"]);
  assert.equal(result.origin.length, 0);
});

test("calls > given a custom CF_EDGE_HEADER > then the forged header is stripped, nothing is injected, and no value is the secret", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CF_EDGE_HEADER: "X-GoGo-Edge", CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  await publicRequest("GET", "/home-layout", environment, TABLES_R3, { headers: { "x-gogo-edge": "forged-by-client" } });
  await adminRequest("PUT", "/admin/home-layout", environment, TABLES_R3, { ...JSON_WRITE, headers: { "x-gogo-edge": "forged-by-client", "content-type": "application/json" } });
  assert.equal(bindings.calls.length, 2);
  for (const call of bindings.calls) {
    assert.equal(call.headers.get("x-gogo-edge"), null);
    assert.ok(![...call.headers.values()].includes(SECRET));
  }
});

test("calls > given w1_freeze engaged on either path > then the freeze answers Nest's 503 and the Worker is never called", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CONTROL_PLANE: plane({ w1_freeze: true }).namespace, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const publicResult = await publicRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE);
  assert.equal(publicResult.response.status, 503);
  assert.equal((await publicResult.response.json()).code, "MAINTENANCE");
  const adminResult = await adminRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE);
  assert.equal(adminResult.response.status, 503);
  assert.equal(bindings.calls.length, 0);
  assert.equal(publicResult.origin.length + adminResult.origin.length, 0);
});

// --- force_nest, the control plane reads and the proof (R14 to R16, R20, R21) ---

test("force_nest > given the override alone > then Worker-owned ops go to the origin, byte for byte, and no binding is called", async () => {
  const bindings = fakeWorkers();
  const control = plane({ force_nest: true });
  const environment = env({ CONTROL_PLANE: control.namespace, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const put = await publicRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE);
  assert.equal(put.origin.length, 1);
  assert.equal(put.origin.length, 1);
  assert.deepEqual(put.origin[0].body, new TextEncoder().encode(JSON_WRITE.body));
  assert.equal((await publicRequest("GET", "/admin/home-layout", environment, TABLES_R3)).origin.length, 1);
  assert.equal((await publicRequest("HEAD", "/home-layout", environment, TABLES_R3)).origin.length, 1);
  const adminPut = await adminRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE);
  assert.equal(adminPut.origin.length, 1);
  assert.equal(bindings.calls.length, 0);
});

test("force_nest > given the freeze and the override together > then the write is refused and the reads still go to the origin", async () => {
  const bindings = fakeWorkers();
  const environment = env({ CONTROL_PLANE: plane({ w1_freeze: true, force_nest: true }).namespace, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const put = await publicRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE);
  assert.equal(put.response.status, 503);
  assert.equal(put.origin.length, 0);
  assert.equal((await publicRequest("GET", "/home-layout", environment, TABLES_R3)).origin.length, 1);
  assert.equal((await publicRequest("HEAD", "/home-layout", environment, TABLES_R3)).origin.length, 1);
  assert.equal(bindings.calls.length, 0);
});

test("force_nest > given the override released > then requests reach the Worker again", async () => {
  const bindings = fakeWorkers();
  const control = plane({ force_nest: true });
  const environment = env({ CONTROL_PLANE: control.namespace, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  assert.equal((await publicRequest("GET", "/home-layout", environment, TABLES_R3)).origin.length, 1);
  control.release();
  const released = await publicRequest("GET", "/home-layout", environment, TABLES_R3);
  assert.equal(released.origin.length, 0);
  assert.equal(bindings.calls.length, 1);
});

test("force_nest > given a Worker-owned op whose binding is missing or not callable > then both paths reach the origin, with no log line and no call", async () => {
  const bindings = fakeWorkers();
  const control = plane({ force_nest: true });
  const broken = {
    "no binding": env({ CONTROL_PLANE: control.namespace }),
    "ADMIN_API not callable": env({ CONTROL_PLANE: control.namespace, CUSTOMER_API: bindings.customer, ADMIN_API: { forward: "not callable" } }),
    "CUSTOMER_API not callable": env({ CONTROL_PLANE: control.namespace, CUSTOMER_API: { fetch: 1 }, ADMIN_API: bindings.admin }),
  };
  for (const [label, environment] of Object.entries(broken)) {
    const home = await logged(() => publicRequest("GET", "/home-layout", environment, TABLES_R3));
    assert.equal(home.result.origin.length, 1, `${label}: GET /home-layout reaches the origin`);
    assert.deepEqual(home.lines, [], `${label}: no log line`);
    const put = await logged(() => publicRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE));
    assert.equal(put.result.origin.length, 1, `${label}: PUT /admin/home-layout reaches the origin`);
    assert.deepEqual(put.lines, [], `${label}: no log line`);
    const adminGet = await logged(() => publicRequest("GET", "/admin/home-layout", environment, TABLES_R3));
    assert.equal(adminGet.result.origin.length, 1, `${label}: GET /admin/home-layout reaches the origin`);
    assert.deepEqual(adminGet.lines, [], `${label}: no log line`);
    const adminPut = await logged(() => adminRequest("PUT", "/admin/home-layout", environment, TABLES_R3, JSON_WRITE));
    assert.equal(adminPut.result.origin.length, 1, `${label}: AdminUpstream PUT reaches the origin`);
    assert.deepEqual(adminPut.lines, [], `${label}: no log line`);
  }
  assert.equal(bindings.calls.length, 0, "no binding is called");
});

test("control plane > given no plane or a failing one with nothing cached > then requests go to the Worker", async () => {
  const bindings = fakeWorkers();
  const absent = env({ CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  assert.equal((await publicRequest("GET", "/home-layout", absent, TABLES_R3)).origin.length, 0);
  const failing = {
    CONTROL_PLANE: { idFromName: (name) => name, get: () => ({ async getBrakes() { throw new Error("synthetic"); } }) },
  };
  const original = console.error;
  console.error = () => {};
  try {
    forgetBrakeState();
    assert.equal((await publicRequest("GET", "/home-layout", env({ ...failing, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin }), TABLES_R3)).origin.length, 0);
  } finally {
    console.error = original;
  }
  assert.equal(bindings.calls.length, 2);
});

test("control plane > given a plane that never answers > then one timed-out read for the window, and the second request answers without waiting", async () => {
  const bindings = fakeWorkers();
  let reads = 0;
  const stub = { getBrakes: () => ((reads += 1), new Promise(() => {})) };
  const environment = env({ CONTROL_PLANE: { idFromName: (name) => name, get: () => stub }, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin });
  const original = console.error;
  console.error = () => {};
  try {
    forgetBrakeState();
    await handleRequest(new Request(`${ORIGIN}/home-layout`), environment, originRecorder().fetchImpl, TABLES_R3);
    const started = Date.now();
    await handleRequest(new Request(`${ORIGIN}/home-layout`), environment, originRecorder().fetchImpl, TABLES_R3);
    assert.ok(Date.now() - started < 500, "the remembered failure answers at once");
  } finally {
    console.error = original;
  }
  assert.equal(reads, 1);
  assert.equal(bindings.calls.length, 2, "both requests reach customer-api");
});

test("control plane > given OWNERS_ENV preview and the table > then GET /countries makes no control-plane read", async () => {
  const control = plane();
  const bindings = fakeWorkers();
  await publicRequest("GET", "/countries", env({ CONTROL_PLANE: control.namespace, CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin }), TABLES_R3);
  assert.equal(control.calls.get, 0);
});

test("proof > given each routing state > then the proof reports routing, workerOps, lane and control, and makes no control-plane read", async () => {
  const control = plane();
  const bindings = fakeWorkers();
  const proof = async (environment, tables = TABLES_R3) => {
    const response = await handleRequest(new Request(`${ORIGIN}/__gateway/proof`), environment, originRecorder().fetchImpl, tables);
    const body = await response.json();
    return { routing: body.routing, workerOps: body.workerOps, lane: body.lane, control: body.control };
  };
  assert.deepEqual(await proof({}), { routing: "off", workerOps: 0, lane: null, control: "unconfigured" });
  const bothBindings = { CUSTOMER_API: bindings.customer, ADMIN_API: bindings.admin };
  assert.deepEqual(await proof({ OWNERS_ENV: "preview", ...bothBindings }, ROUTING_TABLES), { routing: "nest", workerOps: 0, lane: "preview", control: "unconfigured" });
  assert.deepEqual(await proof({ OWNERS_ENV: "preview", ...bothBindings }), { routing: "workers", workerOps: 3, lane: "preview", control: "unconfigured" });
  assert.deepEqual(await proof({ OWNERS_ENV: "preview", CUSTOMER_API: bindings.customer }), { routing: "misconfigured", workerOps: 0, lane: "preview", control: "unconfigured" }, "no admin binding");
  assert.deepEqual(await proof({ OWNERS_ENV: "PREVIEW", ...bothBindings }), { routing: "misconfigured", workerOps: 0, lane: null, control: "unconfigured" });
  const access = { ACCESS_TEAM_DOMAIN: "gogocash-test.cloudflareaccess.com", ACCESS_AUD: "synthetic-audience-tag" };
  assert.equal((await proof({ ...access, CONTROL_PLANE: control.namespace })).control, "configured");
  assert.equal((await proof({ ACCESS_TEAM_DOMAIN: access.ACCESS_TEAM_DOMAIN, CONTROL_PLANE: control.namespace })).control, "unconfigured");
  assert.equal((await proof({ ACCESS_AUD: access.ACCESS_AUD, CONTROL_PLANE: control.namespace })).control, "unconfigured");
  assert.equal(control.calls.get, 0);
});

/** The gateway's own rule (R21): owners.json, OWNERS_ENV and the owner bindings agree with the registry. */
function gatewayRoutingProblems(config, entry, registry, tables) {
  const problems = [...serviceBindingProblems(config, entry, registry)];
  const lane = entry.lane;
  const workers = new Set(tables[lane].workers.values());
  const ownersVar = config.vars?.OWNERS_ENV;
  if (entry.uploadVars.includes("OWNERS_ENV")) problems.push("OWNERS_ENV must come from the reviewed config, not an upload var");
  if (ownersVar !== undefined && ownersVar !== lane) problems.push(`OWNERS_ENV is ${ownersVar}, but this Worker's lane is ${lane}`);
  if (workers.size > 0 && ownersVar !== lane) problems.push(`OWNERS_ENV must be ${lane} while owners.json routes ops to Workers`);
  for (const worker of workers) {
    const { binding, entrypoint } = OWNER_BINDINGS[worker];
    const target = registry.workers.find((candidate) => candidate.config === `apps/${worker}/wrangler.preview.jsonc` && candidate.lane === lane);
    const service = (config.services ?? []).find((candidate) => candidate.binding === binding);
    if (service === undefined) problems.push(`${binding} is not bound`);
    else if (target === undefined || service.service !== target.name) problems.push(`${binding} must bind the ${worker} Worker`);
    else if ((service.entrypoint ?? null) !== entrypoint) problems.push(`${binding} must use entrypoint ${entrypoint ?? "(default)"}`);
  }
  return problems;
}

test("gateway routing rule > given the committed config and owners.json > then it reports nothing", () => {
  const registry = loadWorkerRegistry();
  const entry = registry.workers.find((worker) => worker.name === "gogocash-gateway-preview");
  const config = parseWranglerJsonc(readFileSync(join(REPO_ROOT, "infra/cloudflare/gateway/wrangler.preview.jsonc"), "utf8"));
  assert.deepEqual(gatewayRoutingProblems(config, entry, registry, ROUTING_TABLES), []);
  const homeLayoutOnly = tablesFor("preview", { "GET /home-layout": "workers" });
  const consistent = {
    ...config,
    vars: { OWNERS_ENV: "preview" },
    services: [
      { binding: "CUSTOMER_API", service: "gogocash-customer-api-preview" },
      { binding: "ADMIN_API", service: "gogocash-admin-api-preview", entrypoint: "AdminUpstream" },
    ],
  };
  assert.deepEqual(gatewayRoutingProblems(consistent, entry, registry, TABLES_R3), [], "consistent config and targets");
  assert.equal(gatewayRoutingProblems(config, entry, registry, homeLayoutOnly).length, 2, "an unset var and an unbound binding");
  assert.ok(gatewayRoutingProblems({ ...consistent, services: [{ binding: "CUSTOMER_API", service: "gogocash-admin-api-preview" }] }, entry, registry, homeLayoutOnly).length >= 1, "a binding to the wrong Worker");
  assert.equal(gatewayRoutingProblems({ ...consistent, services: [{ binding: "ADMIN_API", service: "gogocash-admin-api-preview" }, { binding: "CUSTOMER_API", service: "gogocash-customer-api-preview" }] }, entry, registry, TABLES_R3).some((problem) => problem.includes("entrypoint")), true, "an admin binding without AdminUpstream");
  assert.equal(gatewayRoutingProblems({ ...consistent, vars: { OWNERS_ENV: "production" } }, entry, registry, TABLES_R3).some((problem) => problem.includes("OWNERS_ENV")), true, "OWNERS_ENV for another lane");
  assert.equal(gatewayRoutingProblems(consistent, { ...entry, uploadVars: [...entry.uploadVars, "OWNERS_ENV"] }, registry, TABLES_R3).some((problem) => problem.includes("OWNERS_ENV")), true, "OWNERS_ENV uploaded");
});

test("gateway routing rule > given OWNER_BINDINGS > then the CI caller rule reviews the same owner entrypoints", () => {
  const owners = Object.entries(OWNER_BINDINGS).map(([kind, { entrypoint }]) => [`gogocash-${kind}`, entrypoint]);
  assert.deepEqual(Object.entries(OWNER_ENTRYPOINTS).sort(), owners.sort());
});
