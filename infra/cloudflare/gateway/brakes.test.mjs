import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { sanitiseLogUrl } from "../../../apps/api/src/common/sanitise-log-url.ts";
import { sanitiseLogUrl as edgeKitSanitiseLogUrl } from "../../../packages/edge-kit/src/redact.ts";
import manifestJson from "../../../packages/api-contract/route-manifest.json" with { type: "json" };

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
import { forwardForAdmin, handleRequest, matchRoute, MISSING_BRAKE_OPS } from "./gateway.mjs";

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
  let hang = null;
  const stub = {
    async getBrakes() {
      calls.get += 1;
      if (failing) throw new Error("synthetic DO failure");
      const snapshot = { ...state }; // what the read saw when it started
      if (hang) await hang;
      return snapshot;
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
    hangUntil(promise) {
      hang = promise;
    },
    store(next) {
      state = next;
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

test("brake sets > the gateway knows every braked op, and no API route sits under /__control", () => {
  assert.deepEqual(MISSING_BRAKE_OPS, []);
  assert.equal(manifestJson.routes.some((route) => route.path.toLowerCase().startsWith("/__control")), false);
});

test("brake sets > each message is the one Nest throws, read from the API source", () => {
  const read = (path) => readFileSync(new URL(`../../../apps/api/src/${path}`, import.meta.url), "utf8");
  const withdrawGate = read("withdraw/withdraw-gate.ts");
  assert.ok(withdrawGate.includes(`'${BRAKE_MESSAGES.requests}'`), "withdrawal requests message");
  assert.ok(withdrawGate.includes(`'${BRAKE_MESSAGES.settlements}'`), "withdrawal settlement message");
  assert.ok(read("common/minipay-gate.ts").includes(`'${BRAKE_MESSAGES.minipay}'`), "MiniPay message");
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

test("brakes > given the admin status route under a settlement brake > then every status change is held and the body is never read", async () => {
  const env = { CONTROL_PLANE: controlPlane({ withdrawal_settlements: true }).namespace };
  for (const status of ["approved", "paid", "rejected", "returned"]) {
    const body = new FormData();
    body.set("status", status);
    assert.equal((await send("PATCH", "/admin/update-request-withdraw", env, { body })).response.status, 503, status);
  }
  // A body that throws when read proves the brake decides without it.
  const poisoned = new ReadableStream({
    pull() {
      throw new Error("the brake must not read the body");
    },
  });
  const held = await send("PATCH", "/admin/update-request-withdraw", env, { body: poisoned, duplex: "half" });
  assert.equal(held.response.status, 503);
  assert.equal((await held.response.json()).message, BRAKE_MESSAGES.settlements);
  // Released: the request and its body go to the origin untouched.
  const released = { CONTROL_PLANE: controlPlane().namespace };
  assert.equal((await send("PATCH", "/admin/update-request-withdraw", released, { body: "status=approved" })).forwarded, true);
});

test("brakes > given the admin's AdminUpstream path > then the same brakes apply, and /__control is refused", async () => {
  const env = { CONTROL_PLANE: controlPlane({ withdrawal_settlements: true }).namespace, ORIGIN_BASE: "https://origin.example.test" };
  forgetBrakeState();
  const { calls, fetchImpl } = origin();
  const approve = await forwardForAdmin(
    new Request("https://admin-api.invalid/withdraw/66f000000000000000000001/approve", { method: "PATCH", body: "{}" }),
    "203.0.113.7",
    env,
    fetchImpl,
  );
  assert.equal(approve.status, 503);
  assert.equal((await approve.json()).message, BRAKE_MESSAGES.settlements);
  const control = await forwardForAdmin(new Request("https://admin-api.invalid/__control/brakes"), "203.0.113.7", env, fetchImpl);
  assert.equal(control.status, 503);
  const stats = await forwardForAdmin(new Request("https://admin-api.invalid/admin/dashboard/stats"), "203.0.113.7", env, fetchImpl);
  assert.equal(stats.status, 200);
  assert.equal(calls.length, 1, "only the unbraked data call reached the origin");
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

test("brake state > given a write while a read is in flight > then the stale read is not cached", async () => {
  const plane = controlPlane({ withdrawals: false });
  const env = { CONTROL_PLANE: plane.namespace };
  forgetBrakeState();
  let resume;
  plane.hangUntil(new Promise((resolve) => (resume = resolve)));
  const stale = readBrakeState(env, 0);
  plane.store({ ...RELEASED, withdrawals: true });
  forgetBrakeState(); // what the control endpoint does after a write
  plane.hangUntil(null);
  resume();
  await stale;
  assert.deepEqual(await readBrakeState(env, 1), { ...RELEASED, withdrawals: true });
});

test("brake state > given a stored state missing a brake > then the engaged ones stay engaged", async () => {
  const plane = controlPlane();
  plane.store({ withdrawals: true });
  forgetBrakeState();
  assert.deepEqual(await readBrakeState({ CONTROL_PLANE: plane.namespace }, 0), { ...RELEASED, withdrawals: true });
});

test("brake state > given a control plane that hangs > then the read times out to the last state and backs off", async () => {
  const plane = controlPlane({ withdrawals: true });
  const env = { CONTROL_PLANE: plane.namespace };
  forgetBrakeState();
  await readBrakeState(env, 0);
  plane.hangUntil(new Promise(() => {}));
  const started = Date.now();
  assert.deepEqual(await readBrakeState(env, BRAKE_CACHE_MS), { ...RELEASED, withdrawals: true });
  assert.ok(Date.now() - started < 3_000, "the read gives up within its timeout");
  const calls = plane.calls.get;
  const original = console.error;
  console.error = () => {};
  try {
    await readBrakeState(env, BRAKE_CACHE_MS + 1);
  } finally {
    console.error = original;
  }
  assert.equal(plane.calls.get, calls, "no second read inside the backoff window");
});

test("brake state > given a control plane that never answers and nothing cached > then one timed-out read per window, not one per request", async () => {
  const plane = controlPlane({ withdrawals: true });
  const env = { CONTROL_PLANE: plane.namespace };
  forgetBrakeState();
  plane.hangUntil(new Promise(() => {}));
  const original = console.error;
  console.error = () => {};
  try {
    const t0 = 2_000_000;
    const started = Date.now();
    assert.equal(await readBrakeState(env, t0), null, "nothing to keep, so the gateway forwards");
    assert.ok(Date.now() - started < 3_000, "the first read gives up within its timeout");
    assert.equal(await readBrakeState(env, t0 + 1), null, "a request 1 ms later answers at once");
    assert.equal(plane.calls.get, 1, "the failure is remembered for the window");
    forgetBrakeState();
    assert.equal(await readBrakeState(env, t0 + 2), null);
    assert.equal(plane.calls.get, 2, "a write drops the remembered failure, so the next read goes to the plane");
    plane.hangUntil(null);
    assert.deepEqual(await readBrakeState(env, t0 + 2 + BRAKE_CACHE_MS), { ...RELEASED, withdrawals: true });
    assert.equal(plane.calls.get, 3, "the window ends and the recovered plane is read again");
  } finally {
    console.error = original;
  }
});

test("sanitiseUrl > given a corpus of URLs > then it agrees with the API's sanitiseLogUrl", () => {
  for (const url of ["/x", "/x?", "/x?a=1&b", "/x?token=a=b", "/x?=v", "/x?a&&b=", "/x?a=1#f", "/p%20q?x=%2F", "?only", "/x?a=1?b=2", ""]) {
    assert.equal(sanitiseUrl(url), sanitiseLogUrl(url), url);
  }
});

test("sanitiseUrl > is edge-kit's sanitiseLogUrl, the one Workers implementation", () => {
  assert.equal(sanitiseUrl, edgeKitSanitiseLogUrl);
});

// No-fork guard (P1 item 7): the gateway takes its sanitiser from edge-kit, and
// no other source under infra/cloudflare may split a query or write "=[redacted]"
// itself. The listing runs from the repository root, so a wrong working
// directory fails instead of passing.
test("sanitiseUrl > no source under infra/cloudflare re-implements the sanitiser", () => {
  const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  const sources = execFileSync("git", ["ls-files", "--", "infra/cloudflare"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((path) => /\.(?:ts|mts|js|mjs)$/.test(path) && !/\.(?:spec|test)\.[cm]?[jt]s$/.test(path));
  assert.ok(sources.includes("infra/cloudflare/gateway/brakes.mjs"), "the listing must include brakes.mjs");
  const COPY = /\.split\(\s*["'`]=["'`]\s*,\s*1\s*\)|=\[redacted\]/;
  const copies = sources.filter((path) => {
    const code = readFileSync(join(ROOT, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
    return COPY.test(code);
  });
  assert.deepEqual(copies, []);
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

test("access jwt > given a storm of made-up kids > then the certs endpoint is refetched at most once a minute", async () => {
  clearAccessKeyCache();
  const keys = jwks();
  const now = Date.now();
  await verifyAccessJwt(await token(), { teamDomain: TEAM, audience: AUD, fetchImpl: keys.fetchImpl, now });
  for (let i = 0; i < 50; i += 1) {
    await assert.rejects(
      verifyAccessJwt(await token({}, { kid: `junk-${i}` }), { teamDomain: TEAM, audience: AUD, fetchImpl: keys.fetchImpl, now: now + i }),
      { code: "ACCESS_KEY_UNKNOWN" },
    );
  }
  assert.equal(keys.calls.length, 2, "one initial fetch and one refetch for the first unknown kid");
});

test("access jwt > given the certs endpoint failing after a good fetch > then the held keys keep working", async () => {
  clearAccessKeyCache();
  let up = true;
  const fetchImpl = async () => (up ? Response.json({ keys: [publicJwk] }) : new Response("down", { status: 503 }));
  const now = Date.now();
  await verifyAccessJwt(await token(), { teamDomain: TEAM, audience: AUD, fetchImpl, now });
  up = false;
  await assert.rejects(verifyAccessJwt(await token({}, { kid: "junk" }), { teamDomain: TEAM, audience: AUD, fetchImpl, now: now + 1 }));
  const claims = await verifyAccessJwt(await token(), { teamDomain: TEAM, audience: AUD, fetchImpl, now: now + 2 });
  assert.equal(claims.email, "ops@example.test");
  // Past the key TTL with the endpoint still down: the held keys still verify.
  const later = await token({ exp: Math.floor(now / 1000) + 3600 });
  await verifyAccessJwt(later, { teamDomain: TEAM, audience: AUD, fetchImpl, now: now + 11 * 60 * 1000 });
});

test("access jwt > given the certs fetch > then it uses options workerd accepts: manual redirects and a timeout", async () => {
  clearAccessKeyCache();
  const seen = [];
  const fetchImpl = async (target, init) => {
    seen.push(init);
    return Response.json({ keys: [publicJwk] });
  };
  await verifyAccessJwt(await token(), { teamDomain: TEAM, audience: AUD, fetchImpl });
  // workerd refuses redirect "error" with a TypeError, which broke every check.
  assert.equal(seen[0].redirect, "manual");
  assert.ok(seen[0].signal instanceof AbortSignal);
});

test("access jwt > given a cold cache and a failing certs endpoint > then failures back off instead of fetching per request", async () => {
  clearAccessKeyCache();
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    throw new TypeError("network down");
  };
  const now = Date.now();
  for (let i = 0; i < 10; i += 1) {
    await assert.rejects(
      verifyAccessJwt(await token(), { teamDomain: TEAM, audience: AUD, fetchImpl, now: now + i }),
      { code: "ACCESS_KEYS_UNAVAILABLE" },
      "a runtime fetch error reads as unavailable keys, never as a bad token",
    );
  }
  assert.equal(fetches, 1);
});

test("access jwt > given a malformed key beside a good one, and a string aud > then verification still works", async () => {
  clearAccessKeyCache();
  const fetchImpl = async () => Response.json({ keys: [{ kty: "RSA", kid: "broken", n: "!!", e: "AQAB" }, publicJwk] });
  const claims = await verifyAccessJwt(await token({ aud: AUD }), { teamDomain: TEAM, audience: AUD, fetchImpl });
  assert.equal(claims.aud, AUD);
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
  for (const path of [
    "/__control/brakes",
    "/%5F_control/brakes",
    "/%5f%5fcontrol/brakes",
    "/%255F_control/brakes",
    "//__control/brakes",
    "/__CONTROL/brakes",
    "/__control%2Fbrakes",
    "/__control",
    "/__control%ZZ",
    "/%5F_control/brakes%ZZ",
    "/__controlx",
    // Nine levels of encoding of "_": still decoding after eight rounds.
    `/%${"25".repeat(9)}5F_control/brakes`,
  ]) {
    const { response, forwarded } = await send("POST", path, env, { body: JSON.stringify({ withdrawals: true }) });
    assert.equal(response.status, 401, path);
    assert.deepEqual(await response.json(), { error: "unauthorized" }, `${path}: no reason given`);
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
    new Request(`${ORIGIN}/__control/brakes`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ withdrawals: true }),
    }),
    env,
    keys.fetchImpl,
  );
  assert.equal(engage.status, 200);
  assert.deepEqual((await engage.json()).brakes, { ...RELEASED, withdrawals: true });
  assert.deepEqual(plane.calls.set, [{ change: { withdrawals: true }, actor: "ops@example.test" }]);

  // An Access service token carries common_name and an empty sub.
  const service = await handleControl(
    new Request(`${ORIGIN}/__control/brakes`, {
      method: "POST",
      headers: { "cf-access-jwt-assertion": await token({ email: undefined, sub: "", common_name: "drill-bot.access" }), "content-type": "application/json" },
      body: JSON.stringify({ minipay: true }),
    }),
    env,
    keys.fetchImpl,
  );
  assert.equal(service.status, 200);
  assert.equal(plane.calls.set[1].actor, "drill-bot.access");

  // The write dropped the cached state, so this isolate brakes immediately.
  const { fetchImpl } = origin();
  const braked = await handleRequest(new Request(`${ORIGIN}/withdraw`, { method: "POST", body: "{}" }), env, fetchImpl);
  assert.equal(braked.status, 503);
});

test("control > given the certs endpoint unreachable > then 503 unavailable, not a 401 that blames the token", async () => {
  clearAccessKeyCache();
  const env = controlEnv(controlPlane());
  const fetchImpl = async () => {
    throw new TypeError("Invalid redirect value");
  };
  const response = await handleControl(new Request(`${ORIGIN}/__control/brakes`, { headers: { "cf-access-jwt-assertion": await token() } }), env, fetchImpl);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "unavailable" });
});

test("control > given a bad change, method or path > then 400, 405 or 404 and nothing is written", async () => {
  clearAccessKeyCache();
  const plane = controlPlane();
  const env = controlEnv(plane);
  const keys = jwks();
  const headers = { "cf-access-jwt-assertion": await token() };
  const call = (method, path, body, extra = { "content-type": "application/json" }) =>
    handleControl(new Request(`${ORIGIN}${path}`, { method, headers: { ...headers, ...extra }, body }), env, keys.fetchImpl).then((r) => r.status);
  assert.equal(await call("POST", "/__control/brakes", "{}"), 400);
  assert.equal(await call("POST", "/__control/brakes", JSON.stringify({ withdrawals: "yes" })), 400);
  assert.equal(await call("POST", "/__control/brakes", JSON.stringify({ everything: true })), 400);
  assert.equal(await call("POST", "/__control/brakes", "not json"), 400);
  assert.equal(await call("DELETE", "/__control/brakes"), 405);
  // Cross-site writes: no JSON content type, or a browser saying cross-site.
  assert.equal(await call("POST", "/__control/brakes", JSON.stringify({ withdrawals: false }), { "content-type": "text/plain" }), 415);
  assert.equal(await call("POST", "/__control/brakes", JSON.stringify({ withdrawals: false }), {}), 415);
  assert.equal(
    await call("POST", "/__control/brakes", JSON.stringify({ withdrawals: false }), { "content-type": "application/json", "sec-fetch-site": "cross-site" }),
    403,
  );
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
  store.set("brakes", { withdrawals: "corrupt", minipay: true });
  assert.deepEqual(await plane.getBrakes(), { ...RELEASED, minipay: true }, "only a literal true engages; other brakes keep their state");
});
