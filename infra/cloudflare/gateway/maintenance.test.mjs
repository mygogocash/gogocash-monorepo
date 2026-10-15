import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

import { BRAKE_NAMES, BRAKE_ROUTES, forgetBrakeState, RELEASED } from "./brakes.mjs";
import { clearAccessKeyCache } from "./access-jwt.mjs";
import { handleControl } from "./control-plane.mjs";
import { FREEZE_OPS, forwardForAdmin, handleRequest } from "./gateway.mjs";
import {
  freezeOps,
  freezeStatus,
  MAINTENANCE_MESSAGE,
  MAINTENANCE_RETRY_AFTER_SECONDS,
  maintenanceResponse,
  WAVE_FREEZE_BRAKES,
} from "./maintenance.mjs";
import {
  isMaintenanceRefusal,
  MAINTENANCE_RETRY_AFTER_MAX_SECONDS,
} from "../../../packages/contracts/src/maintenance.ts";

// Node cannot load the Workers runtime module; a stub base class stands in for
// DurableObject so ControlPlaneDO can be exercised directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: `data:text/javascript,${encodeURIComponent(
          "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export class WorkerEntrypoint {}",
        )}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const ORIGIN = "https://api.example.test";
const ADMIN = "https://admin-api.invalid";
const ORIGIN_BASE = "https://origin.example.test";
const TEAM = "gogocash-test.cloudflareaccess.com";
const AUD = "synthetic-audience-tag";
const ID = "66f000000000000000000001";
const SUBSTITUTIONS = { "{id}": ID, "{target}": "home", "{market}": "TH" };

// The 17 W1 writes Nest refuses under maintenance (M1 pins them; the test below
// derives the same set again from the committed JSON).
const PINNED_REFUSALS = [
  "DELETE /admin/flash-sales/{id}",
  "PATCH /admin/app-chrome",
  "PATCH /admin/auth-provider-availability",
  "PATCH /admin/market-availability",
  "POST /admin/app-open-popups/media",
  "POST /admin/banner-all-brand-page",
  "POST /admin/banner-home",
  "POST /admin/banner-specific-page/{target}",
  "POST /admin/countries",
  "POST /admin/flash-sales",
  "POST /admin/floating-widget/media",
  "PUT /admin/app-open-popups",
  "PUT /admin/flash-sales/{id}",
  "PUT /admin/floating-widget/{market}",
  "PUT /admin/home-layout",
  "PUT /admin/landing-rails",
  "PUT /admin/top-brands",
];

const manifest = JSON.parse(readFileSync(new URL("../../../packages/api-contract/route-manifest.json", import.meta.url), "utf8"));
const waves = JSON.parse(readFileSync(new URL("../../../packages/api-contract/waves.json", import.meta.url), "utf8"));
const rows = new Map(manifest.routes.map((route) => [route.op, route]));

/** A write's method and concrete path, with each {param} substituted. */
function concrete(op) {
  const [method, path] = op.split(" ");
  return [method, path.replace(/\{[A-Za-z0-9_]+\}/g, (name) => SUBSTITUTIONS[name])];
}

/** A control plane stub that records reads and writes, as brakes.test.mjs does. */
function plane(initial = {}) {
  const state = { ...RELEASED, ...initial };
  const calls = { get: 0, set: [] };
  const stub = {
    async getBrakes() {
      calls.get += 1;
      return { ...state };
    },
    async setBrakes(change, actor) {
      calls.set.push({ change, actor });
      Object.assign(state, change);
      return { ...state };
    },
    async lastChange() {
      return null;
    },
  };
  return { calls, namespace: { idFromName: (name) => name, get: () => stub } };
}

function originRecorder() {
  const calls = [];
  const fetchImpl = async (target, init) => {
    calls.push({ target: String(target), init });
    return new Response("from origin", { status: 200 });
  };
  return { calls, fetchImpl };
}

async function viaGateway(method, url, env, init = {}) {
  forgetBrakeState();
  const { calls, fetchImpl } = originRecorder();
  const response = await handleRequest(new Request(url, { method, ...init }), env, fetchImpl);
  return { response, calls };
}

async function viaAdminUpstream(method, path, env, init = {}) {
  forgetBrakeState();
  const { calls, fetchImpl } = originRecorder();
  const response = await forwardForAdmin(new Request(`${ADMIN}${path}`, { method, ...init }), "203.0.113.7", env, fetchImpl);
  return { response, calls };
}

const JSON_WRITE = { body: "{}", headers: { "content-type": "application/json" } };

// A throwaway key pair signs the staff token, as brakes.test.mjs does.
const keyPair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "kid-1" };
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

async function staffToken() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "kid-1" }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: `https://${TEAM}`, exp: now + 300, email: "ops@example.test" }));
  const signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, keyPair.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(signature))}`;
}

const certs = async () => Response.json({ keys: [publicJwk] });

// --- The freeze set (M1) ---------------------------------------------------

test("freeze set > given the committed manifest and W1 > then the brake holds exactly the 17 refusals, each under w1_freeze", () => {
  const w1 = waves.waves.W1.ops;
  const refused = w1.filter((op) => rows.get(op).maintenance === "refuse");
  assert.deepEqual([...refused].sort(), [...PINNED_REFUSALS].sort());
  assert.deepEqual([...FREEZE_OPS.keys()].sort(), [...PINNED_REFUSALS].sort());
  assert.ok([...FREEZE_OPS.values()].every((brake) => brake === "w1_freeze"));
  for (const op of w1) {
    const { maintenance } = rows.get(op);
    assert.ok(maintenance === "allow" || maintenance === "refuse", `${op} is ${maintenance}: W1 has no clickout or exempt op`);
    if (op.startsWith("GET ")) assert.equal(maintenance, "allow", op);
  }
  for (const op of FREEZE_OPS.keys()) assert.equal(Object.hasOwn(BRAKE_ROUTES, op), false, `${op} is also in BRAKE_ROUTES`);
  for (const brake of Object.values(WAVE_FREEZE_BRAKES)) assert.ok(BRAKE_NAMES.includes(brake), brake);
});

test("freeze status > given the manifest's maintenance values > then refuse is 503, clickout 504, and allow and exempt are not frozen", () => {
  assert.equal(freezeStatus({ maintenance: "refuse" }), 503);
  assert.equal(freezeStatus({ maintenance: "clickout" }), 504);
  assert.equal(freezeStatus({ maintenance: "allow" }), null);
  assert.equal(freezeStatus({ maintenance: "exempt" }), null);
});

test("freeze set > given a synthetic wave > then only its refusals and clickouts are mapped, under the wave's brake", () => {
  const syntheticManifest = {
    routes: [
      { op: "PUT /x", maintenance: "refuse" },
      { op: "GET /x", maintenance: "allow" },
      { op: "POST /y", maintenance: "clickout" },
      { op: "POST /z", maintenance: "exempt" },
    ],
  };
  const syntheticWaves = { waves: { W1: { domain: "d", ops: ["GET /x", "POST /y", "POST /z", "PUT /x"] } } };
  const mapped = [...freezeOps(syntheticManifest, syntheticWaves).entries()].sort();
  assert.deepEqual(mapped, [
    ["POST /y", "w1_freeze"],
    ["PUT /x", "w1_freeze"],
  ]);
});

// --- The control names (M2) ------------------------------------------------

test("control names > given the two new brakes > then they are the last names, released by default, and only a literal true engages them", async () => {
  assert.deepEqual(BRAKE_NAMES.slice(-2), ["w1_freeze", "force_nest"]);
  assert.equal(RELEASED.w1_freeze, false);
  assert.equal(RELEASED.force_nest, false);
  const { ControlPlaneDO } = await import("./control-plane-do.mjs");
  const store = new Map();
  const ctx = { storage: { get: async (key) => store.get(key), put: async (key, value) => void store.set(key, value) } };
  const durable = new ControlPlaneDO(ctx, {});
  assert.deepEqual(await durable.setBrakes({ w1_freeze: true }, "ops@example.test"), { ...RELEASED, w1_freeze: true });
  assert.equal((await durable.setBrakes({ force_nest: "yes" }, "ops@example.test")).force_nest, false);
  assert.equal((await durable.getBrakes()).force_nest, false);
  assert.equal((await durable.getBrakes()).w1_freeze, true);
});

test("control names > given a verified staff token > then w1_freeze engages, and force_nest with a non-boolean is refused with nothing written", async () => {
  clearAccessKeyCache();
  const plane0 = plane();
  const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, CONTROL_PLANE: plane0.namespace };
  const headers = { "cf-access-jwt-assertion": await staffToken(), "content-type": "application/json" };
  const engaged = await handleControl(
    new Request(`${ORIGIN}/__control/brakes`, { method: "POST", headers, body: JSON.stringify({ w1_freeze: true }) }),
    env,
    certs,
  );
  assert.equal(engaged.status, 200);
  assert.equal((await engaged.json()).brakes.w1_freeze, true);
  const refused = await handleControl(
    new Request(`${ORIGIN}/__control/brakes`, { method: "POST", headers, body: JSON.stringify({ force_nest: "yes" }) }),
    env,
    certs,
  );
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, "invalid_change");
  assert.equal(plane0.calls.set.length, 1, "only the valid change was written");
});

// --- Behaviour of the freeze (M3, M4, M7 to M10) ----------------------------

test("freeze > given no control plane, or every brake released > then all 17 writes reach the origin on both paths", async () => {
  for (const env of [{ ORIGIN_BASE }, { ORIGIN_BASE, CONTROL_PLANE: plane().namespace }]) {
    for (const op of PINNED_REFUSALS) {
      const [method, path] = concrete(op);
      const pub = await viaGateway(method, `${ORIGIN}${path}`, env, JSON_WRITE);
      assert.equal(pub.calls.length, 1, `${op} reaches the origin on the public route`);
      assert.equal(pub.response.status, 200, op);
      const admin = await viaAdminUpstream(method, path, env, JSON_WRITE);
      assert.equal(admin.calls.length, 1, `${op} reaches the origin on AdminUpstream`);
    }
  }
});

test("freeze > given w1_freeze engaged > then each of the 17 writes answers Nest's 503 on both paths, and nothing is called", async () => {
  const env = { ORIGIN_BASE, CONTROL_PLANE: plane({ w1_freeze: true }).namespace };
  for (const op of PINNED_REFUSALS) {
    const [method, path] = concrete(op);
    for (const result of [await viaGateway(method, `${ORIGIN}${path}`, env, JSON_WRITE), await viaAdminUpstream(method, path, env, JSON_WRITE)]) {
      assert.equal(result.calls.length, 0, `${op}: nothing is called`);
      assert.equal(result.response.status, 503, op);
      assert.equal(JSON.parse(await result.response.text()).code, "MAINTENANCE", op);
    }
  }
});

test("freeze > given the refusal > then the body is Nest's envelope with the query redacted, and the headers are Nest's", async () => {
  const env = { ORIGIN_BASE, CONTROL_PLANE: plane({ w1_freeze: true }).namespace, BRAKE_CORS_ORIGINS: "https://app.example.test" };
  const { response, calls } = await viaGateway("PUT", `${ORIGIN}/admin/home-layout?market=TH&token=synthetic-token`, env, {
    ...JSON_WRITE,
    headers: { "content-type": "application/json", origin: "https://app.example.test" },
  });
  assert.equal(calls.length, 0);
  assert.equal(response.status, 503);
  const text = await response.text();
  assert.equal(
    text.replace(/"timestamp":"[^"]+"/, '"timestamp":"T"'),
    `{"statusCode":503,"message":${JSON.stringify(MAINTENANCE_MESSAGE)},"code":"MAINTENANCE","retry_after_seconds":300,"timestamp":"T","path":"/admin/home-layout?market=[redacted]&token=[redacted]"}`,
  );
  assert.match(text, /"timestamp":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"/);
  assert.doesNotMatch(text, /synthetic-token/);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("retry-after"), "300");
  assert.equal(response.headers.get("vary"), "Origin");
  assert.equal(response.headers.get("access-control-allow-origin"), "https://app.example.test");
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
  assert.equal(isMaintenanceRefusal(response.status, JSON.parse(text).code), true);
});

test("freeze > given an origin that is not a configured CORS origin > then no CORS header is echoed", async () => {
  const env = { ORIGIN_BASE, CONTROL_PLANE: plane({ w1_freeze: true }).namespace, BRAKE_CORS_ORIGINS: "https://app.example.test" };
  const { response } = await viaGateway("PUT", `${ORIGIN}/admin/home-layout`, env, {
    ...JSON_WRITE,
    headers: { "content-type": "application/json", origin: "https://evil.example" },
  });
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  assert.equal(response.headers.get("vary"), "Origin");
});

test("freeze > given w1_freeze engaged > then reads, HEAD and an OPTIONS preflight are forwarded", async () => {
  const env = { ORIGIN_BASE, CONTROL_PLANE: plane({ w1_freeze: true }).namespace };
  for (const [method, path] of [
    ["GET", "/admin/home-layout"],
    ["GET", "/home-layout"],
    ["HEAD", "/home-layout"],
    ["OPTIONS", "/admin/home-layout"],
  ]) {
    const { calls, response } = await viaGateway(method, `${ORIGIN}${path}`, env);
    assert.equal(calls.length, 1, `${method} ${path} is forwarded`);
    assert.equal(response.status, 200, `${method} ${path} answers the origin's status`);
  }
});

test("freeze > given w1_freeze engaged > then path variants that parse to a W1 write are braked, and the others reach the origin with their exact path", async () => {
  const env = { ORIGIN_BASE, CONTROL_PLANE: plane({ w1_freeze: true }).namespace };
  for (const [method, path] of [
    ["PUT", "/ADMIN/HOME-LAYOUT/"],
    ["PUT", "/admin/flash-sales/%5F"],
    ["PUT", "/x/%2e%2e/admin/home-layout"],
    ["PUT", "/x\\..\\admin\\home-layout"],
  ]) {
    const { response, calls } = await viaGateway(method, `${ORIGIN}${path}`, env, JSON_WRITE);
    assert.equal(calls.length, 0, `${path} is braked`);
    assert.equal(response.status, 503, path);
  }
  for (const [method, path] of [
    ["PUT", "//admin/home-layout"],
    ["PUT", "/admin/home-layout//"],
    ["PUT", "/%61dmin/home-layout"],
    ["DELETE", "/admin/flash-sales/%E0%A4%A"],
  ]) {
    const { calls } = await viaGateway(method, `${ORIGIN}${path}`, env, JSON_WRITE);
    assert.equal(calls.length, 1, `${path} reaches the origin`);
    assert.equal(calls[0].target, `${ORIGIN_BASE}${path}`, `${path} keeps its exact path`);
  }
});

test("freeze > given a poisoned body on a W1 write > then it still answers 503, because the body is never read", async () => {
  const env = { ORIGIN_BASE, CONTROL_PLANE: plane({ w1_freeze: true }).namespace };
  const poisoned = new ReadableStream({
    pull() {
      throw new Error("the freeze must not read the body");
    },
  });
  const { response, calls } = await viaGateway("PUT", `${ORIGIN}/admin/home-layout`, env, { body: poisoned, duplex: "half" });
  assert.equal(calls.length, 0);
  assert.equal(response.status, 503);
});

test("freeze > given an engaged plane > then ordinary reads make no control-plane read, and a W1 write makes one", async () => {
  const control = plane({ w1_freeze: true });
  const env = { ORIGIN_BASE, CONTROL_PLANE: control.namespace };
  await viaGateway("GET", `${ORIGIN}/health`, env);
  await viaGateway("GET", `${ORIGIN}/home-layout`, env);
  assert.equal(control.calls.get, 0, "reads never touch the control plane");
  await viaGateway("PUT", `${ORIGIN}/admin/home-layout`, env, JSON_WRITE);
  assert.equal(control.calls.get, 1, "a W1 write reads it once");
});

test("freeze > given a clickout status > then the same envelope answers 504, and nothing else changes", () => {
  const request = new Request(`${ORIGIN}/involve/xtra-click?x=1`, { method: "POST", body: "{}" });
  const response = maintenanceResponse(request, new URL(request.url), {}, 504, new Date("2026-10-15T00:00:00.000Z"));
  assert.equal(response.status, 504);
  assert.equal(response.headers.get("retry-after"), String(MAINTENANCE_RETRY_AFTER_SECONDS));
});

// --- Parity with every other copy of the refusal (M6) ----------------------

test("parity > given the copies in Nest, the kernel and the contract > then the message, status, code and default retry agree", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const guard = read("../../../apps/api/src/common/maintenance.guard.ts");
  assert.ok(guard.includes(`'${MAINTENANCE_MESSAGE}'`), "Nest's guard sends the same message");
  assert.ok(guard.includes("'Retry-After'"), "Nest's guard sends Retry-After");
  assert.ok(read("../../../apps/api/src/common/maintenance-mode.ts").includes("const DEFAULT_RETRY_AFTER_SECONDS = 300;"));
  const kernel = read("../../../packages/workers-kernel/src/admin/maintenance.ts");
  assert.ok(kernel.includes(`export const MAINTENANCE_MESSAGE = "${MAINTENANCE_MESSAGE}";`), "the kernel's copy of the message");
  assert.ok(kernel.includes("const DEFAULT_RETRY_AFTER_SECONDS = 300;"), "the kernel's copy of the default");
  assert.equal(MAINTENANCE_RETRY_AFTER_SECONDS, 300);
  assert.ok(MAINTENANCE_RETRY_AFTER_SECONDS <= MAINTENANCE_RETRY_AFTER_MAX_SECONDS);
  const gatewayMaintenance = read("maintenance.mjs");
  assert.ok(gatewayMaintenance.includes('from "../../../packages/contracts/src/maintenance.ts"'), "the status and code come from the contract");
  assert.ok(gatewayMaintenance.includes("MAINTENANCE_HTTP_STATUS"));
  assert.ok(gatewayMaintenance.includes("MAINTENANCE_ERROR_CODE"));
});
