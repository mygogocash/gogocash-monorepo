// The two-IP contract's fixture (P1 step 5): for each way a client IP reaches the API, the headers the
// API's RateLimitGuard receives. The gateway (handleRequest, forwardForAdmin) and admin-mcp's transport
// (apiTransport, exchangeMcpSession) run for real, with fake bindings and a recording origin, so nothing
// leaves the process. The Cloudflare edge is modelled on its documented behaviour, and two UNVERIFIED
// subrequest variants (README:62-69) are applied to the captured gateway output. Documentation addresses
// and synthetic secrets only.
//
// Regenerate after a deliberate change to the gateway or the admin-mcp transport:
//   node infra/cloudflare/gateway/edge-client-ip.fixture.mjs --write
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isEntryPoint, REPO_ROOT } from "../../../scripts/cloudflare-workers.mjs";

import { forwardForAdmin, handleRequest } from "./gateway.mjs";

export const FIXTURE_PATH = "apps/api/src/auth/__fixtures__/edge-client-ip.json";
export const EDGE_SECRET = "synthetic-edge-secret-not-a-real-value";

const ADMIN_MCP_SRC = fileURLToPath(new URL("../../../packages/admin-mcp/src/", import.meta.url));
const ORIGIN_BASE = "https://origin.example.test";
const API_HOST = "https://api.example.test";
const ADMIN_HOST = "https://admin-api.invalid";
/** The address Cloudflare's egress would present if a subrequest rewrote cf-connecting-ip (UNVERIFIED). */
const EGRESS = "2001:db8:cf::1";

// admin-mcp's sources import their siblings with .js specifiers; the .ts files next to them are the code.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(pathToFileURL(ADMIN_MCP_SRC).href) && specifier.endsWith(".js")) {
      const ts = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
      if (fileURLToPath(ts).startsWith(ADMIN_MCP_SRC)) return nextResolve(ts.href, context);
    }
    return nextResolve(specifier, context);
  },
});

/**
 * What a client sends with forged proxy and edge headers. Each request has its own values, so a replay
 * cannot pass by reusing one client's headers for the other.
 */
export function forgedHeaders(index) {
  return {
    "cf-connecting-ip": `198.51.100.${60 + index}`,
    "x-forwarded-for": `198.51.100.${70 + index}`,
    "x-real-ip": `198.51.100.${80 + index}`,
    "true-client-ip": `198.51.100.${90 + index}`,
    forwarded: `for=198.51.100.${100 + index}`,
    "x-edge-auth": `synthetic-guess-${index}`,
  };
}

/**
 * Cloudflare's documented edge behaviour: it overwrites cf-connecting-ip with the client, appends the
 * client to x-forwarded-for (forged entries stay first), and adds its own headers. A Transform Rule
 * (ruleSecret) sets the edge header, overwriting whatever the client sent.
 */
function cloudflareEdge(client, headers, ruleSecret = null) {
  const inbound = new Headers(headers);
  const forwarded = inbound.get("x-forwarded-for");
  inbound.set("cf-connecting-ip", client);
  inbound.set("x-forwarded-for", forwarded ? `${forwarded}, ${client}` : client);
  inbound.set("x-forwarded-proto", "https");
  inbound.set("cf-ray", "synthetic-ray-0001");
  inbound.set("cf-visitor", '{"scheme":"https"}');
  inbound.set("cf-ipcountry", "TH");
  if (ruleSecret !== null) inbound.set("x-edge-auth", ruleSecret);
  return inbound;
}

/** The headers as the origin receives them: lower-case names, sorted. */
function snapshot(headers) {
  const out = {};
  for (const name of [...new Set([...headers.keys()])].sort()) out[name] = headers.get(name);
  return out;
}

/** A recording origin. It answers an exchange with a session token, as admin-mcp expects. */
function origin() {
  const seen = [];
  const fetchImpl = async (_target, init) => {
    seen.push(new Headers(init?.headers));
    return Response.json({ token: "synthetic-session-token" });
  };
  return { seen, fetchImpl };
}

/** Two requests: each from clients[index], with the headers run returns for that index. */
async function requestsFor(clients, run) {
  const requests = [];
  for (const index of [0, 1]) requests.push({ client: clients[index], headers: await run(index, clients[index]) });
  return requests;
}

const JSON_TYPE = { "content-type": "application/json" };
const MOBILE = { ...JSON_TYPE, "user-agent": "synthetic-mobile-app", authorization: "Bearer synthetic-user-token" };
const WEB = {
  ...JSON_TYPE,
  origin: "https://app.example.test",
  cookie: "session=synthetic-browser-session",
  "sec-fetch-site": "same-origin",
  "sec-fetch-mode": "cors",
  "user-agent": "synthetic-browser",
};
const INVOLVE = { "user-agent": "synthetic-involve-server" };
const DEVICE_BODY = '{"deviceId":"synthetic-device"}';
const LOGIN_BODY = '{"email":"synthetic@example.test","password":"synthetic-password"}';

/**
 * The gateway with the edge in front of it. The gateway's env is what it has in this shape; `variant`
 * applies an UNVERIFIED subrequest rewrite to its captured output.
 */
async function viaGateway({ path, method, body, headers, client, rule = EDGE_SECRET, gateway = EDGE_SECRET, edgeHeader, variant }) {
  const sink = origin();
  const env = { ORIGIN_BASE };
  if (gateway !== null) env.CF_EDGE_SECRET = gateway;
  if (edgeHeader !== undefined) env.CF_EDGE_HEADER = edgeHeader;
  const inbound = cloudflareEdge(client, headers, rule);
  await handleRequest(new Request(`${API_HOST}${path}`, { method, body, headers: inbound }), env, sink.fetchImpl);
  const captured = snapshot(sink.seen[0]);
  if (variant === "cf-ip-dropped") delete captured["cf-connecting-ip"];
  if (variant === "cf-ip-egress") captured["cf-connecting-ip"] = EGRESS;
  return captured;
}

/** The edge with a Transform Rule (or without one, when ruleSecret is null), straight to the origin. */
function viaEdge({ headers, client, ruleSecret = EDGE_SECRET }) {
  return snapshot(cloudflareEdge(client, headers, ruleSecret));
}

/** Direct to the origin: nothing rewrites the caller's headers. */
function viaDirect({ headers }) {
  return snapshot(new Headers(headers));
}

/** The admin BFF's call into the gateway's AdminUpstream, with the staff member's IP. */
async function viaAdminBff({ path, method, body, headers, staffIp, env }) {
  const sink = origin();
  await forwardForAdmin(new Request(`${ADMIN_HOST}${path}`, { method, body, headers }), staffIp, env, sink.fetchImpl);
  return snapshot(sink.seen[0]);
}

/** admin-mcp's exchange through the real apiTransport, into the real gateway, behind the gateway binding. */
async function viaAdminMcpBinding({ apiTransport, exchangeMcpSession }, client) {
  const sink = origin();
  const gateway = { fetch: (request) => handleRequest(request, { ORIGIN_BASE, CF_EDGE_SECRET: EDGE_SECRET }, sink.fetchImpl) };
  const fetchImpl = apiTransport({ API_GATEWAY: gateway }, client);
  await exchangeMcpSession({ apiUrl: ADMIN_HOST, accessJwt: "synthetic-access-jwt", fetchImpl });
  return snapshot(sink.seen[0]);
}

/** admin-mcp's exchange with no binding: its own fetch, through the edge with no Transform Rule. */
async function viaAdminMcpDirect({ apiTransport, exchangeMcpSession }, client) {
  const seen = [];
  const recording = async (_target, init) => {
    seen.push(cloudflareEdge(client, init?.headers, undefined));
    return Response.json({ token: "synthetic-session-token" });
  };
  const fetchImpl = apiTransport({}, client) ?? recording;
  await exchangeMcpSession({ apiUrl: ADMIN_HOST, accessJwt: "synthetic-access-jwt", fetchImpl });
  return snapshot(seen[0]);
}

async function loadAdminMcp() {
  const http = await import(pathToFileURL(join(ADMIN_MCP_SRC, "http.ts")).href);
  const client = await import(pathToFileURL(join(ADMIN_MCP_SRC, "client.ts")).href);
  return { apiTransport: http.apiTransport, exchangeMcpSession: client.exchangeMcpSession };
}

const MOBILE_PATH = "/auth/mobile/init";
const MOBILE_REQUEST = (index) => ({ path: MOBILE_PATH, method: "POST", body: DEVICE_BODY, headers: { ...MOBILE, ...forgedHeaders(index) } });
const WEB_REQUEST = (index) => ({ path: "/auth/log-in", method: "POST", body: LOGIN_BODY, headers: { ...WEB, ...forgedHeaders(index) } });
const POSTBACK_PATH = "/involve/postback?token=synthetic-token";
const POSTBACK_REQUEST = (index) => ({ path: POSTBACK_PATH, method: "GET", headers: { ...INVOLVE, ...forgedHeaders(index) } });
const ADMIN_BFF_HEADERS = (index) => ({
  ...JSON_TYPE,
  cookie: "next-auth.session-token=synthetic-browser",
  "cf-ray": "synthetic-ray-0002",
  "x-middleware-subrequest": "middleware",
  ...forgedHeaders(index),
});
const ADMIN_BFF_REQUEST = (index) => ({ path: "/admin/login", method: "POST", body: LOGIN_BODY, headers: ADMIN_BFF_HEADERS(index) });

const CLIENTS = ["203.0.113.10", "203.0.113.11"];
const SAME_CLIENT = ["203.0.113.10", "203.0.113.10"];
const POSTBACK_CLIENTS = ["203.0.113.50", "203.0.113.51"];
const STAFF = ["192.0.2.20", "192.0.2.21"];
const SAME_STAFF = ["192.0.2.20", "192.0.2.20"];
const MCP_CALLERS = ["192.0.2.30", "192.0.2.31"];
const BFF_ENV = { ORIGIN_BASE, CF_EDGE_SECRET: EDGE_SECRET };

/** The owner-approved IDs and shapes; the test pins the ids. */
export async function generateEdgeClientIpFixture() {
  const mcp = await loadAdminMcp();
  const cases = [];
  const add = (item) => cases.push(item);

  add({
    id: "mobile/gateway", path: MOBILE_PATH, shape: "gateway", route: MOBILE_PATH, apiSecret: "set", expect: "per-client",
    requests: await requestsFor(CLIENTS, (i, client) => viaGateway({ ...MOBILE_REQUEST(i), client })),
  });
  add({
    id: "mobile/gateway-cf-ip-dropped", path: MOBILE_PATH, shape: "gateway-cf-ip-dropped", route: MOBILE_PATH, apiSecret: "set", expect: "per-client",
    requests: await requestsFor(CLIENTS, (i, client) => viaGateway({ ...MOBILE_REQUEST(i), client, variant: "cf-ip-dropped" })),
  });
  add({
    id: "mobile/gateway-cf-ip-egress", path: MOBILE_PATH, shape: "gateway-cf-ip-egress", route: MOBILE_PATH, apiSecret: "set", expect: "collapse", collapsedTo: EGRESS,
    requests: await requestsFor(CLIENTS, (i, client) => viaGateway({ ...MOBILE_REQUEST(i), client, variant: "cf-ip-egress" })),
  });
  add({
    id: "mobile/gateway-forged-rotation", path: MOBILE_PATH, shape: "gateway", route: MOBILE_PATH, apiSecret: "set", expect: "same-client",
    requests: await requestsFor(SAME_CLIENT, (i, client) => viaGateway({ ...MOBILE_REQUEST(i), client })),
  });
  add({
    id: "mobile/gateway-no-gateway-secret", path: MOBILE_PATH, shape: "gateway", route: MOBILE_PATH, apiSecret: "set", expect: "shared-unverified",
    requests: await requestsFor(CLIENTS, (i, client) => viaGateway({ ...MOBILE_REQUEST(i), client, gateway: null })),
  });
  add({
    id: "mobile/gateway-secret-rotated", path: MOBILE_PATH, shape: "gateway", route: MOBILE_PATH, apiSecret: "rotated", expect: "shared-unverified",
    requests: await requestsFor(CLIENTS, (i, client) => viaGateway({ ...MOBILE_REQUEST(i), client })),
  });
  add({
    id: "mobile/gateway-mixed-case-header", path: MOBILE_PATH, shape: "gateway", route: MOBILE_PATH, apiSecret: "set", edgeHeaderEnv: "X-Edge-Auth", expect: "shared-unverified",
    knownDivergence: "G19: RateLimitGuard reads CF_EDGE_HEADER without lower-casing it (rate-limit.guard.ts:281), so a mixed-case name never matches; F9 fixes it.",
    requests: await requestsFor(CLIENTS, (i, client) => viaGateway({ ...MOBILE_REQUEST(i), client, edgeHeader: "X-Edge-Auth" })),
  });
  add({
    id: "mobile/transform-rule", path: MOBILE_PATH, shape: "transform-rule", route: MOBILE_PATH, apiSecret: "set", expect: "per-client",
    requests: await requestsFor(CLIENTS, (i, client) => viaEdge({ ...MOBILE_REQUEST(i), client })),
  });
  const mobileNoEdgeHeader = (i) => {
    const { "x-edge-auth": _forged, ...rest } = forgedHeaders(i);
    return { ...MOBILE, ...rest };
  };
  add({
    id: "mobile/direct-forged", path: MOBILE_PATH, shape: "direct", route: MOBILE_PATH, apiSecret: "set", expect: "shared-unverified",
    requests: await requestsFor(CLIENTS, (i) => viaDirect({ headers: mobileNoEdgeHeader(i) })),
  });
  add({
    id: "mobile/direct-guessed-secret", path: MOBILE_PATH, shape: "direct", route: MOBILE_PATH, apiSecret: "set", expect: "shared-unverified",
    requests: await requestsFor(CLIENTS, (i) => viaDirect({ headers: { ...MOBILE, ...forgedHeaders(i) } })),
  });
  add({
    id: "web/gateway", path: "/auth/log-in", shape: "gateway", route: "/auth/log-in", apiSecret: "set", expect: "per-client",
    requests: await requestsFor(CLIENTS, (i, client) => viaGateway({ ...WEB_REQUEST(i), client })),
  });
  add({
    id: "web/transform-rule", path: "/auth/log-in", shape: "transform-rule", route: "/auth/log-in", apiSecret: "set", expect: "per-client",
    requests: await requestsFor(CLIENTS, (i, client) => viaEdge({ ...WEB_REQUEST(i), client })),
  });
  add({
    id: "admin-bff/upstream", path: "/admin/login", shape: "admin-bff", route: "/admin/login", apiSecret: "set", expect: "per-client",
    requests: await requestsFor(STAFF, (i, staffIp) => viaAdminBff({ ...ADMIN_BFF_REQUEST(i), staffIp, env: BFF_ENV })),
  });
  add({
    id: "admin-bff/upstream-secrets-unset", path: "/admin/login", shape: "admin-bff", route: "/admin/login", apiSecret: "unset", expect: "per-client",
    requests: await requestsFor(STAFF, (i, staffIp) => viaAdminBff({ ...ADMIN_BFF_REQUEST(i), staffIp, env: { ORIGIN_BASE } })),
  });
  add({
    id: "admin-bff/forged-rotation", path: "/admin/login", shape: "admin-bff", route: "/admin/login", apiSecret: "set", expect: "same-client",
    requests: await requestsFor(SAME_STAFF, (i, staffIp) => viaAdminBff({ ...ADMIN_BFF_REQUEST(i), staffIp, env: BFF_ENV })),
  });
  add({
    id: "admin-mcp/binding", path: "/admin/session/mcp/exchange", shape: "admin-mcp-binding", route: "/admin/session/mcp/exchange", apiSecret: "set", expect: "per-client",
    requests: await requestsFor(MCP_CALLERS, (_i, client) => viaAdminMcpBinding(mcp, client)),
  });
  add({
    id: "admin-mcp/no-binding", path: "/admin/session/mcp/exchange", shape: "edge-no-rule", route: "/admin/session/mcp/exchange", apiSecret: "set", expect: "shared-unverified",
    requests: await requestsFor(MCP_CALLERS, (_i, client) => viaAdminMcpDirect(mcp, client)),
  });
  add({
    id: "postback/gateway", path: POSTBACK_PATH, shape: "gateway", route: "/involve/postback", apiSecret: "set", expect: "per-client",
    requests: await requestsFor(POSTBACK_CLIENTS, (i, client) => viaGateway({ ...POSTBACK_REQUEST(i), client })),
  });
  add({
    id: "postback/transform-rule", path: POSTBACK_PATH, shape: "transform-rule", route: "/involve/postback", apiSecret: "set", expect: "per-client",
    requests: await requestsFor(POSTBACK_CLIENTS, (i, client) => viaEdge({ ...POSTBACK_REQUEST(i), client })),
  });
  add({
    id: "postback/rule-misses-host", path: POSTBACK_PATH, shape: "edge-no-rule", route: "/involve/postback", apiSecret: "set", expect: "shared-unverified",
    requests: await requestsFor(POSTBACK_CLIENTS, (i, client) => viaEdge({ ...POSTBACK_REQUEST(i), client, ruleSecret: null })),
  });

  return {
    $comment:
      "Generated by infra/cloudflare/gateway/edge-client-ip.fixture.mjs (--write). Each request is the header set the API's RateLimitGuard receives. Documentation addresses and synthetic secrets only. Regenerate after a deliberate change to the gateway or admin-mcp transport, and review the diff.",
    schema: "gogocash.edge-client-ip.v1",
    edgeHeader: "x-edge-auth",
    edgeSecret: EDGE_SECRET,
    cases,
  };
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  if (!process.argv.includes("--write")) {
    process.stderr.write("usage: node infra/cloudflare/gateway/edge-client-ip.fixture.mjs --write\n");
    process.exitCode = 2;
  } else {
    const fixture = await generateEdgeClientIpFixture();
    mkdirSync(join(REPO_ROOT, dirname(FIXTURE_PATH)), { recursive: true });
    writeFileSync(join(REPO_ROOT, FIXTURE_PATH), `${JSON.stringify(fixture, null, 2)}\n`);
    process.stdout.write(`wrote ${FIXTURE_PATH}\n`);
  }
}
