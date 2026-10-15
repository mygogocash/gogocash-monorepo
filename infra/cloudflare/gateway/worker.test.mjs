import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

import {
  DEFAULT_EDGE_HEADER,
  PROOF_PATH,
  SPOOFABLE_HEADERS,
  forwardForAdmin,
  handleRequest,
  isClientIp,
  originUrl,
  rebuildHeaders,
} from "./gateway.mjs";

// Node cannot load the Workers runtime module; a stub base class stands in
// for WorkerEntrypoint so the entry module's exports can be checked.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: `data:text/javascript,${encodeURIComponent(
          "export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
        )}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const SECRET = "synthetic-edge-secret-not-a-real-value";

function recorder(response = new Response("origin body", { status: 200, headers: { "X-Origin": "1" } })) {
  const calls = [];
  const fetchImpl = async (target, init) => {
    const body = init.body ? new Uint8Array(await new Response(init.body).arrayBuffer()) : null;
    calls.push({ target, init, headers: new Headers(init.headers), body });
    return response;
  };
  return { calls, fetchImpl };
}

test("proof > given /__gateway/proof > then it answers itself, uncached, without calling the origin", async () => {
  const { calls, fetchImpl } = recorder();
  const res = await handleRequest(new Request(`https://api-preview.example.test${PROOF_PATH}`), { DEPLOY_REVISION: "abc123", CF_EDGE_SECRET: SECRET }, fetchImpl);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), { service: "gogocash-gateway", stage: "pass-through", brakes: "unavailable", revision: "abc123", edgeSecretConfigured: true, routing: "off", workerOps: 0, lane: null, control: "unconfigured" });
  assert.equal(calls.length, 0);
  assert.equal(JSON.stringify(await (await handleRequest(new Request(`https://x.test${PROOF_PATH}`), {}, fetchImpl)).json()).includes(SECRET), false);
});

test("headers > given forged client-IP and edge headers > then they are replaced by Cloudflare's client IP and the secret", () => {
  const incoming = new Headers({
    "cf-connecting-ip": "203.0.113.9",
    "x-real-ip": "10.0.0.1",
    "x-forwarded-for": "10.0.0.2, 10.0.0.3",
    "true-client-ip": "10.0.0.4",
    forwarded: "for=10.0.0.5",
    "x-edge-auth": "guessed-by-attacker",
    authorization: "Bearer synthetic-user-token",
    "content-type": "application/json",
  });
  const out = rebuildHeaders(incoming, DEFAULT_EDGE_HEADER, SECRET);
  assert.equal(out.get("x-real-ip"), "203.0.113.9");
  assert.equal(out.get("x-forwarded-for"), "203.0.113.9");
  assert.equal(out.get("true-client-ip"), null);
  assert.equal(out.get("forwarded"), null);
  assert.equal(out.get("x-edge-auth"), SECRET);
  assert.equal(out.get("authorization"), "Bearer synthetic-user-token");
  assert.equal(out.get("content-type"), "application/json");
  assert.equal(out.get("cf-connecting-ip"), "203.0.113.9");
});

test("headers > given no edge secret > then a caller's edge header is dropped and nothing is injected", () => {
  const out = rebuildHeaders(new Headers({ "x-edge-auth": "guess", "cf-connecting-ip": "203.0.113.9" }), DEFAULT_EDGE_HEADER, undefined);
  assert.equal(out.get("x-edge-auth"), null);
  assert.equal(out.get("x-real-ip"), "203.0.113.9");
});

test("headers > given a custom CF_EDGE_HEADER > then that name is the one stripped and injected", async () => {
  const { calls, fetchImpl } = recorder();
  await handleRequest(
    new Request("https://api-preview.example.test/me", { headers: { "X-GoGo-Edge": "forged", "x-edge-auth": "kept-as-ordinary" } }),
    { CF_EDGE_HEADER: "X-GoGo-Edge", CF_EDGE_SECRET: SECRET },
    fetchImpl,
  );
  assert.equal(calls[0].headers.get("x-gogo-edge"), SECRET);
  assert.equal(calls[0].headers.get("x-edge-auth"), "kept-as-ordinary");
});

test("headers > given an invalid header name > then 503 and no origin call", async () => {
  const { calls, fetchImpl } = recorder();
  const res = await handleRequest(new Request("https://api-preview.example.test/me"), { CF_EDGE_HEADER: "bad header\n", CF_EDGE_SECRET: SECRET }, fetchImpl);
  assert.equal(res.status, 503);
  assert.equal(calls.length, 0);
});

test("pass-through > given a signed webhook body > then the origin receives the identical bytes, method and query", async () => {
  const { calls, fetchImpl } = recorder();
  const body = new TextEncoder().encode('{"event":"synthetic","amount":"12.50"}\n');
  await handleRequest(
    new Request("https://api-preview.example.test/revenuecat/webhook?src=test", { method: "POST", body, headers: { "content-type": "application/json", "x-signature": "sha256=synthetic" } }),
    { CF_EDGE_SECRET: SECRET },
    fetchImpl,
  );
  const call = calls[0];
  assert.equal(call.target, "https://api-preview.example.test/revenuecat/webhook?src=test");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.redirect, "manual");
  assert.equal(call.headers.get("x-signature"), "sha256=synthetic");
  assert.deepEqual(call.body, body);
});

test("pass-through > given a 10 MB multipart upload > then the digest is unchanged", async () => {
  const { calls, fetchImpl } = recorder();
  const body = new Uint8Array(10 * 1024 * 1024).map((_, i) => i % 251);
  await handleRequest(
    new Request("https://api-preview.example.test/media/upload", { method: "POST", body, headers: { "content-type": "multipart/form-data; boundary=synthetic" } }),
    {},
    fetchImpl,
  );
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  assert.equal(digest(calls[0].body), digest(body));
});

test("pass-through > given the origin's answer > then status, headers and body come back unchanged", async () => {
  const origin = new Response("partner says ok", { status: 202, headers: { "X-Origin": "1", "Set-Cookie": "refresh=synthetic; HttpOnly" } });
  const { fetchImpl } = recorder(origin);
  const res = await handleRequest(new Request("https://api-preview.example.test/involve/postback?token=t"), {}, fetchImpl);
  assert.equal(res.status, 202);
  assert.equal(res.headers.get("X-Origin"), "1");
  assert.equal(res.headers.get("Set-Cookie"), "refresh=synthetic; HttpOnly");
  assert.equal(await res.text(), "partner says ok");
});

test("origin > given ORIGIN_BASE for a throwaway host > then path and query move onto it", () => {
  const url = new URL("https://gateway-test.example.test/offer?country=TH&page=2");
  assert.equal(originUrl(url, {}), "https://gateway-test.example.test/offer?country=TH&page=2");
  assert.equal(originUrl(url, { ORIGIN_BASE: "https://origin.example.test" }), "https://origin.example.test/offer?country=TH&page=2");
});

test("origin > given a path that parses as another host (//host, /\\host, ///host) > then the target stays on ORIGIN_BASE", async () => {
  // A pathname of //evil.example/x resolved against ORIGIN_BASE with
  // new URL(path, base) is the network-path reference https://evil.example/x:
  // the gateway would carry the caller's request, and the edge secret once
  // it is set, to any host. Cloudflare does not merge the slashes first.
  const base = "https://origin.example.test";
  for (const path of ["//evil.example/x", "/\\evil.example/x", "///evil.example/x", "//evil.example", "/%2F%2Fevil.example/x"]) {
    const url = new URL(`https://api-preview.example.test${path}?q=1`);
    const target = new URL(originUrl(url, { ORIGIN_BASE: base }));
    assert.equal(target.origin, base, `${path} must not leave the origin`);
    assert.equal(`${target.pathname}${target.search}`, `${url.pathname}${url.search}`, `${path} keeps its path for the origin to refuse`);

    const { calls, fetchImpl } = recorder();
    await handleRequest(new Request(url, { headers: { "cf-connecting-ip": "203.0.113.9" } }), { ORIGIN_BASE: base, CF_EDGE_SECRET: SECRET }, fetchImpl);
    assert.equal(new URL(calls[0].target).origin, base, `${path} is fetched from the origin only`);
  }
});

test("origin > given an ORIGIN_BASE with a path > then only its origin is used, as before", () => {
  const url = new URL("https://api-preview.example.test/offer?country=TH");
  assert.equal(originUrl(url, { ORIGIN_BASE: "https://origin.example.test/ignored/" }), "https://origin.example.test/offer?country=TH");
});

test("spoofable list > given the API's client-IP reader > then every header it trusts is rebuilt or stripped", () => {
  const guard = readFileSync(new URL("../../../apps/api/src/auth/rate-limit.guard.ts", import.meta.url), "utf8");
  for (const name of ["x-forwarded-for"]) {
    assert.ok(guard.includes(`'${name}'`), `rate-limit guard still reads ${name}`);
    assert.ok(SPOOFABLE_HEADERS.includes(name));
  }
  assert.ok(guard.includes("'x-edge-auth'"), "the API's default edge header matches the gateway's");
  assert.equal(DEFAULT_EDGE_HEADER, "x-edge-auth");
});

test("entry > given the Worker main module > then it exports only handlers: default, the AdminUpstream entrypoint and ControlPlaneDO", async () => {
  const entry = await import("./worker.mjs");
  assert.deepEqual(Object.keys(entry).sort(), ["AdminUpstream", "ControlPlaneDO", "default"]);
  assert.equal(typeof entry.default.fetch, "function");
  assert.equal(typeof entry.AdminUpstream.prototype.forward, "function");
});

test("admin upstream > given the entrypoint with no ORIGIN_BASE in its env > then it refuses before any fetch", async () => {
  const { AdminUpstream } = await import("./worker.mjs");
  const upstream = new AdminUpstream({}, {});
  const res = await upstream.forward(new Request("https://admin-api.invalid/admin/me"), "203.0.113.7");
  assert.equal(res.status, 503, "no ORIGIN_BASE in env: refused before any fetch");
});

test("admin upstream > given a staff request and IP > then the IP is pinned, spoofed headers dropped and the edge secret injected", async () => {
  const { calls, fetchImpl } = recorder();
  const request = new Request("https://admin-api.invalid/admin/dashboard/stats?range=7d", {
    headers: {
      authorization: "Bearer server-bearer",
      "x-forwarded-for": "198.51.100.66",
      "x-real-ip": "198.51.100.66",
      "true-client-ip": "198.51.100.66",
      "x-edge-auth": "guess",
      cookie: "next-auth.session-token=browser",
      "cf-connecting-ip": "198.51.100.66",
      "cf-access-jwt-assertion": "synthetic-access-jwt",
      "cf-ray": "synthetic-ray",
      "x-middleware-subrequest": "middleware",
    },
  });
  const env = { ORIGIN_BASE: "https://origin.example.test", CF_EDGE_SECRET: SECRET };
  const res = await forwardForAdmin(request, "203.0.113.7", env, fetchImpl);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, "https://origin.example.test/admin/dashboard/stats?range=7d");
  assert.equal(calls[0].headers.get("x-forwarded-for"), "203.0.113.7");
  assert.equal(calls[0].headers.get("x-real-ip"), "203.0.113.7");
  assert.equal(calls[0].headers.get("true-client-ip"), null);
  assert.equal(calls[0].headers.get("x-edge-auth"), SECRET);
  assert.equal(calls[0].headers.get("authorization"), "Bearer server-bearer");
  assert.equal(calls[0].init.redirect, "manual");
  for (const name of ["cookie", "cf-connecting-ip", "cf-access-jwt-assertion", "cf-ray", "x-middleware-subrequest"]) {
    assert.equal(calls[0].headers.get(name), null, `${name} is not forwarded`);
  }
});

test("admin upstream > given a path that parses as another host > then it is fetched from the origin only", async () => {
  for (const path of ["//evil.example/x", "/\\evil.example/x", "///evil.example/x"]) {
    const { calls, fetchImpl } = recorder();
    const res = await forwardForAdmin(
      new Request(`https://admin-api.invalid${path}`),
      "203.0.113.7",
      { ORIGIN_BASE: "https://origin.example.test", CF_EDGE_SECRET: SECRET },
      fetchImpl,
    );
    assert.equal(res.status, 200);
    assert.equal(new URL(calls[0].target).origin, "https://origin.example.test", path);
  }
});

test("admin upstream > given no client IP, a malformed one or no origin > then 503 and nothing is fetched", async () => {
  for (const [ip, env] of [
    [undefined, { ORIGIN_BASE: "https://origin.example.test" }],
    ["", { ORIGIN_BASE: "https://origin.example.test" }],
    ["198.51.100.1, 203.0.113.7", { ORIGIN_BASE: "https://origin.example.test" }],
    ["not-an-ip", { ORIGIN_BASE: "https://origin.example.test" }],
    ["203.0.113.7", {}],
  ]) {
    const { calls, fetchImpl } = recorder();
    const res = await forwardForAdmin(new Request("https://admin-api.invalid/admin/me"), ip, env, fetchImpl);
    assert.equal(res.status, 503, `refused for ${JSON.stringify(ip)}`);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(calls.length, 0);
  }
});

test("admin upstream > given a POST body > then it reaches the origin byte-identical", async () => {
  const { calls, fetchImpl } = recorder();
  const body = JSON.stringify({ email: "ops@example.test", password: "synthetic" });
  await forwardForAdmin(
    new Request("https://admin-api.invalid/admin/login", { method: "POST", body, headers: { "content-type": "application/json" } }),
    "2001:db8::7",
    { ORIGIN_BASE: "https://origin.example.test" },
    fetchImpl,
  );
  assert.equal(new TextDecoder().decode(calls[0].body), body);
  assert.equal(calls[0].headers.get("x-forwarded-for"), "2001:db8::7");
});

test("client IP > given addresses > then only literal IPv4 or IPv6 pass", () => {
  for (const ok of ["203.0.113.7", "2001:db8::7", "::1", "::ffff:203.0.113.7", "2a06:98c0:3600::103"]) assert.equal(isClientIp(ok), true, ok);
  for (const bad of ["", "203.0.113.256", "203.0.113", "a.b.c.d", "203.0.113.7, 198.51.100.1", "localhost", undefined, "1.2.3.4:80", ":::", "a:b", "::", "1::2::3", "fe80::1%eth0", "[::1]"]) {
    assert.equal(isClientIp(bad), false, String(bad));
  }
});

test("config > given wrangler.preview.jsonc > then no exposure, no route and no secret in the file", () => {
  const raw = readFileSync(new URL("./wrangler.preview.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"));
  assert.equal(config.main, "./worker.mjs");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.route, undefined);
  // Logs and traces off: request URLs and headers can carry tokens (program §8).
  assert.deepEqual(config.observability, { enabled: false });
  assert.equal(config.vars?.CF_EDGE_SECRET, undefined);
  assert.doesNotMatch(raw, /CF_EDGE_SECRET"\s*:/);
  // The brake store: one SQLite-backed Durable Object class, bound by name.
  assert.deepEqual(config.durable_objects, { bindings: [{ name: "CONTROL_PLANE", class_name: "ControlPlaneDO" }] });
  assert.deepEqual(config.migrations, [{ tag: "v1-control-plane", new_sqlite_classes: ["ControlPlaneDO"] }]);
});
