import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { AccessJwtError, clearAccessKeyCache, verifyAccessJwt } from "./access-jwt.mjs";
import {
  BRAKE_CACHE_MS,
  BRAKE_MESSAGES,
  BRAKE_ROUTES,
  forgetBrakeState,
  readBrakeState,
  RELEASED,
  sanitiseUrl,
} from "./brakes.mjs";
import { handleControl } from "./control-plane.mjs";
import { handleRequest, matchRoute } from "./gateway.mjs";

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
const TEAM = "gogocash-test.cloudflareaccess.com";
const AUD = "synthetic-audience-tag";

function controlPlane(initial = {}) {
  let state = { ...RELEASED, ...initial };
  const calls = { get: 0, set: [] };
  let failing = false;
  const stub = {
    async getBrakes() {
      calls.get += 1;
      if (failing) throw new Error("synthetic DO failure");
      return { ...state };
    },
    async setBrakes(change, actor) {
      calls.set.push({ change, actor });
      state = { ...state, ...change };
      return { ...state };
    },
    async lastChange() {
      return null;
    },
  };
  return {
    calls,
    fail(value = true) {
      failing = value;
    },
    namespace: { idFromName: (name) => name, get: () => stub },
  };
}

function origin() {
  const calls = [];
  const fetchImpl = async (target, init) => {
    calls.push({ target, init });
    return new Response("from origin", { status: 200 });
  };
  return { calls, fetchImpl };
}

async function send(method, path, env, init = {}) {
  forgetBrakeState();
  const { calls, fetchImpl } = origin();
  const response = await handleRequest(new Request(`${ORIGIN}${path}`, { method, ...init }), env, fetchImpl);
  return { response, forwarded: calls.length > 0 };
}

test("brake sets > every braked op is a real route, and its concrete path resolves to it", () => {
  for (const op of Object.keys(BRAKE_ROUTES)) {
    const [method, path] = op.split(" ");
    const concrete = path.replace(/\{[A-Za-z0-9_]+\}/g, "66f000000000000000000001");
    const match = matchRoute(method, concrete);
    assert.equal(match.kind, "op", op);
    assert.equal(match.route.op, op);
  }
});

test("brakes > given no control plane or every brake released > then traffic is forwarded untouched", async () => {
  for (const env of [{}, { CONTROL_PLANE: controlPlane().namespace }]) {
    const { response, forwarded } = await send("POST", "/withdraw", env, { body: "{}" });
    assert.equal(response.status, 200);
    assert.equal(forwarded, true);
  }
});

test("brakes > given the master withdrawal brake > then each route answers with Nest's own message, in Nest's order", async () => {
  const env = { CONTROL_PLANE: controlPlane({ withdrawals: true }).namespace };
  const cases = [
    ["POST", "/withdraw", BRAKE_MESSAGES.requests],
    ["POST", "/withdraw/signature", BRAKE_MESSAGES.settlements],
    ["POST", "/withdraw/request-manual", BRAKE_MESSAGES.requests],
    ["POST", "/withdraw/bank-transfer", BRAKE_MESSAGES.requests],
    ["PATCH", "/withdraw/66f000000000000000000001/mark-paid", BRAKE_MESSAGES.settlements],
    ["PATCH", "/withdraw/66f000000000000000000001/approve", BRAKE_MESSAGES.settlements],
  ];
  for (const [method, path, message] of cases) {
    const { response, forwarded } = await send(method, path, env, { body: "{}" });
    assert.equal(response.status, 503, `${method} ${path}`);
    assert.equal(forwarded, false, `${method} ${path} never reaches the origin`);
    assert.equal((await response.json()).message, message, `${method} ${path}`);
  }
  // MiniPay is unrelated to the withdrawal brakes.
  assert.equal((await send("GET", "/auth/siwe-nonce?address=0xabc", env)).forwarded, true);
});

test("brakes > given one half braked > then only that half refuses, and POST /withdraw checks requests first", async () => {
  const settlements = { CONTROL_PLANE: controlPlane({ withdrawal_settlements: true }).namespace };
  assert.equal((await (await send("POST", "/withdraw", settlements, { body: "{}" })).response.json()).message, BRAKE_MESSAGES.settlements);
  assert.equal((await send("POST", "/withdraw/bank-transfer", settlements, { body: "{}" })).forwarded, true);

  const both = { CONTROL_PLANE: controlPlane({ withdrawal_requests: true, withdrawal_settlements: true }).namespace };
  assert.equal((await (await send("POST", "/withdraw", both, { body: "{}" })).response.json()).message, BRAKE_MESSAGES.requests);
});

test("brakes > given MiniPay braked > then its routes refuse, and request-manual names MiniPay before requests", async () => {
  const env = { CONTROL_PLANE: controlPlane({ minipay: true, withdrawals: true }).namespace };
  for (const [method, path] of [
    ["GET", "/auth/siwe-nonce?address=0xabc"],
    ["POST", "/auth/minipay-siwe"],
    ["POST", "/auth/identities/minipay/link"],
    ["POST", "/withdraw/request-manual"],
  ]) {
    const { response } = await send(method, path, env, method === "GET" ? {} : { body: "{}" });
    assert.equal(response.status, 503, path);
    assert.equal((await response.json()).message, BRAKE_MESSAGES.minipay, path);
  }
  const head = await send("HEAD", "/auth/siwe-nonce", env);
  assert.equal(head.response.status, 503);
  assert.equal(await head.response.text(), "");
});

test("brakes > given the 503 > then it is Nest's envelope: key order, sanitised path, no caching", async () => {
  const env = { CONTROL_PLANE: controlPlane({ withdrawals: true }).namespace };
  const { response } = await send("POST", "/withdraw?token=secret&b", env, { body: "{}" });
  const text = await response.text();
  assert.match(text, /^\{"statusCode":503,"message":"[^"]+","timestamp":"\d{4}-\d\d-\d\dT[^"]+Z","path":"\/withdraw\?token=\[redacted\]&b=\[redacted\]"\}$/);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(text, /secret/);
});

test("brakes > given Express's own matching > then case and one trailing slash are braked like Nest routes them", async () => {
  const env = { CONTROL_PLANE: controlPlane({ withdrawals: true }).namespace };
  for (const path of ["/Withdraw", "/withdraw/", "/WITHDRAW/BANK-TRANSFER/"]) {
    assert.equal((await send("POST", path, env, { body: "{}" })).response.status, 503, path);
  }
  // Two trailing slashes match no route in Express, so the origin answers.
  assert.equal((await send("POST", "/withdraw//", env, { body: "{}" })).forwarded, true);
});

test("brakes > given the admin status route > then only a move to approved or paid is braked, and an unreadable body fails closed", async () => {
  const env = { CONTROL_PLANE: controlPlane({ withdrawal_settlements: true }).namespace };
  const form = (status) => {
    const body = new FormData();
    body.set("id", "66f000000000000000000001");
    body.set("status", status);
    return { body };
  };
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", env, form(" Approved "))).response.status, 503);
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", env, form("paid"))).response.status, 503);
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", env, form("rejected"))).forwarded, true);
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", env, form("returned"))).forwarded, true);
  const json = { headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "PAID" }) };
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", env, json)).response.status, 503);
  const broken = { headers: { "content-type": "application/json" }, body: "{not json" };
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", env, broken)).response.status, 503);
  // A body read to decide is still forwarded byte-identical.
  forgetBrakeState();
  const seen = [];
  const keep = async (target, init) => {
    seen.push(new Uint8Array(await new Response(init.body).arrayBuffer()));
    return new Response("ok");
  };
  const payload = JSON.stringify({ id: "66f000000000000000000001", status: "rejected", note: "ไม่ผ่าน" });
  await handleRequest(
    new Request(`${ORIGIN}/admin/update-request-withdraw`, { method: "PATCH", headers: { "content-type": "application/json" }, body: payload }),
    env,
    keep,
  );
  assert.equal(new TextDecoder().decode(seen[0]), payload);
  // Released: the body is never read.
  const released = { CONTROL_PLANE: controlPlane().namespace };
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", released, broken)).forwarded, true);
});

test("brakes > given a browser origin > then CORS is echoed only for the configured origins", async () => {
  const env = { CONTROL_PLANE: controlPlane({ withdrawals: true }).namespace, BRAKE_CORS_ORIGINS: "https://app.example.test, https://admin.example.test" };
  const allowed = (await send("POST", "/withdraw", env, { body: "{}", headers: { origin: "https://app.example.test" } })).response;
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://app.example.test");
  assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
  assert.equal(allowed.headers.get("vary"), "Origin");
  const other = (await send("POST", "/withdraw", env, { body: "{}", headers: { origin: "https://evil.example" } })).response;
  assert.equal(other.headers.get("access-control-allow-origin"), null);
});

test("brake state > given repeated reads > then the control plane is read at most once per cache window, and only for braked ops", async () => {
  const plane = controlPlane({ withdrawals: true });
  const env = { CONTROL_PLANE: plane.namespace };
  forgetBrakeState();
  const t0 = 1_000_000;
  await readBrakeState(env, t0);
  await readBrakeState(env, t0 + BRAKE_CACHE_MS - 1);
  assert.equal(plane.calls.get, 1);
  await readBrakeState(env, t0 + BRAKE_CACHE_MS);
  assert.equal(plane.calls.get, 2);
  assert.ok(BRAKE_CACHE_MS <= 5_000, "the brake drill needs the 503 within 10 s");

  const quiet = controlPlane({ withdrawals: true });
  await send("GET", "/health", { CONTROL_PLANE: quiet.namespace });
  assert.equal(quiet.calls.get, 0, "ordinary traffic never touches the control plane");
});

test("brake state > given the control plane fails > then the last state is kept, and with none the gateway forwards", async () => {
  const plane = controlPlane({ withdrawals: true });
  const env = { CONTROL_PLANE: plane.namespace };
  forgetBrakeState();
  assert.deepEqual(await readBrakeState(env, 0), { ...RELEASED, withdrawals: true });
  plane.fail();
  assert.deepEqual(await readBrakeState(env, BRAKE_CACHE_MS * 3), { ...RELEASED, withdrawals: true });
  forgetBrakeState();
  assert.equal(await readBrakeState(env, 0), null);
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal((await send("POST", "/withdraw", env, { body: "{}" })).forwarded, true);
  } finally {
    console.error = original;
  }
});

test("sanitiseUrl > given query strings > then it matches the API's sanitiseLogUrl", () => {
  assert.equal(sanitiseUrl("/x"), "/x");
  assert.equal(sanitiseUrl("/x?"), "/x");
  assert.equal(sanitiseUrl("/x?a=1&b"), "/x?a=[redacted]&b=[redacted]");
  assert.equal(sanitiseUrl("/x?token=a=b"), "/x?token=[redacted]");
});

// Access tokens signed by a throwaway key pair.
const keyPair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "kid-1" };
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

async function token(claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "kid-1", ...header }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: `https://${TEAM}`, exp: now + 300, email: "ops@example.test", ...claims }));
  const signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, keyPair.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(signature))}`;
}

function jwks() {
  const calls = [];
  const fetchImpl = async (target) => {
    calls.push(String(target));
    return Response.json({ keys: [publicJwk] });
  };
  return { calls, fetchImpl };
}

test("access jwt > given a valid token > then its claims come back; keys are fetched from the team domain and cached", async () => {
  clearAccessKeyCache();
  const keys = jwks();
  const claims = await verifyAccessJwt(await token(), { teamDomain: TEAM, audience: AUD, fetchImpl: keys.fetchImpl });
  assert.equal(claims.email, "ops@example.test");
  await verifyAccessJwt(await token(), { teamDomain: TEAM, audience: AUD, fetchImpl: keys.fetchImpl });
  assert.deepEqual(keys.calls, [`https://${TEAM}/cdn-cgi/access/certs`]);
});

test("access jwt > given a token that is wrong in any way > then it is refused with a value-free code", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases = [
    ["ACCESS_TOKEN_MISSING", null],
    ["ACCESS_TOKEN_MALFORMED", "a.b"],
    ["ACCESS_TOKEN_MALFORMED", await token({}, { alg: "none" })],
    ["ACCESS_AUDIENCE_MISMATCH", await token({ aud: ["another-app"] })],
    ["ACCESS_ISSUER_MISMATCH", await token({ iss: "https://other.cloudflareaccess.com" })],
    ["ACCESS_TOKEN_EXPIRED", await token({ exp: now - 600 })],
    ["ACCESS_TOKEN_NOT_YET_VALID", await token({ nbf: now + 600 })],
    ["ACCESS_KEY_UNKNOWN", await token({}, { kid: "kid-unknown" })],
  ];
  const valid = await token();
  const [head, body] = valid.split(".");
  const forged = `${head}.${b64url(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), email: "admin@example.test" }))}.${valid.split(".")[2]}`;
  cases.push(["ACCESS_SIGNATURE_INVALID", forged]);
  for (const [code, value] of cases) {
    clearAccessKeyCache();
    await assert.rejects(
      verifyAccessJwt(value, { teamDomain: TEAM, audience: AUD, fetchImpl: jwks().fetchImpl }),
      (error) => error instanceof AccessJwtError && error.code === code,
      code,
    );
  }
  await assert.rejects(verifyAccessJwt(valid, { teamDomain: "evil.example", audience: AUD }), { code: "ACCESS_NOT_CONFIGURED" });
});

const controlEnv = (plane) => ({ ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, CONTROL_PLANE: plane.namespace });

test("control > given no Access configuration > then /__control does not exist and never reaches the origin", async () => {
  for (const env of [{}, { CONTROL_PLANE: controlPlane().namespace }, { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD }]) {
    const { response, forwarded } = await send("GET", "/__control/brakes", env);
    assert.equal(response.status, 404);
    assert.equal(forwarded, false);
  }
});

test("control > given path variants of /__control without a token > then each meets the token check, never the origin", async () => {
  const env = controlEnv(controlPlane());
  for (const path of ["/__control/brakes", "/%5F_control/brakes", "/%5f%5fcontrol/brakes", "//__control/brakes", "/__CONTROL/brakes", "/__control%2Fbrakes", "/__control"]) {
    const { response, forwarded } = await send("POST", path, env, { body: JSON.stringify({ withdrawals: true }) });
    assert.equal(response.status, 401, path);
    assert.equal(forwarded, false, path);
  }
});

test("control > given a verified staff token > then GET reads and POST engages, recording the actor, with the next request braked at once", async () => {
  clearAccessKeyCache();
  const plane = controlPlane();
  const env = controlEnv(plane);
  const keys = jwks();
  const headers = { "cf-access-jwt-assertion": await token() };

  const read = await handleControl(new Request(`${ORIGIN}/__control/brakes`, { headers }), env, keys.fetchImpl);
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).brakes, RELEASED);

  await readBrakeState(env); // warm this isolate's cache with "released"
  const engage = await handleControl(
    new Request(`${ORIGIN}/__control/brakes`, { method: "POST", headers, body: JSON.stringify({ withdrawals: true }) }),
    env,
    keys.fetchImpl,
  );
  assert.equal(engage.status, 200);
  assert.deepEqual((await engage.json()).brakes, { ...RELEASED, withdrawals: true });
  assert.deepEqual(plane.calls.set, [{ change: { withdrawals: true }, actor: "ops@example.test" }]);

  // The write dropped the cached state, so this isolate brakes immediately.
  const { fetchImpl } = origin();
  const braked = await handleRequest(new Request(`${ORIGIN}/withdraw`, { method: "POST", body: "{}" }), env, fetchImpl);
  assert.equal(braked.status, 503);
});

test("control > given a bad change, method or path > then 400, 405 or 404 and nothing is written", async () => {
  clearAccessKeyCache();
  const plane = controlPlane();
  const env = controlEnv(plane);
  const keys = jwks();
  const headers = { "cf-access-jwt-assertion": await token() };
  const call = (method, path, body) =>
    handleControl(new Request(`${ORIGIN}${path}`, { method, headers, body }), env, keys.fetchImpl).then((r) => r.status);
  assert.equal(await call("POST", "/__control/brakes", "{}"), 400);
  assert.equal(await call("POST", "/__control/brakes", JSON.stringify({ withdrawals: "yes" })), 400);
  assert.equal(await call("POST", "/__control/brakes", JSON.stringify({ everything: true })), 400);
  assert.equal(await call("POST", "/__control/brakes", "not json"), 400);
  assert.equal(await call("DELETE", "/__control/brakes"), 405);
  assert.equal(await call("GET", "/__control/other"), 404);
  assert.deepEqual(plane.calls.set, []);
});

test("ControlPlaneDO > given partial changes > then they merge over released, and the last change is recorded", async () => {
  const { ControlPlaneDO } = await import("./control-plane-do.mjs");
  const store = new Map();
  const ctx = { storage: { get: async (key) => store.get(key), put: async (key, value) => void store.set(key, value) } };
  const plane = new ControlPlaneDO(ctx, {});
  assert.deepEqual(await plane.getBrakes(), RELEASED);
  assert.deepEqual(await plane.setBrakes({ withdrawals: true, ignored: true, minipay: "yes" }, "ops@example.test"), { ...RELEASED, withdrawals: true });
  assert.deepEqual(await plane.setBrakes({ minipay: true }, "ops@example.test"), { ...RELEASED, withdrawals: true, minipay: true });
  assert.equal((await plane.lastChange()).actor, "ops@example.test");
  store.set("brakes", { withdrawals: "corrupt" });
  assert.deepEqual(await plane.getBrakes(), RELEASED, "unreadable storage reads as released, never as a half-parsed state");
});
