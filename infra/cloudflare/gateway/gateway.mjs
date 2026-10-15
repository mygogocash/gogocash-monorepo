// gogocash-gateway: pass-through stage (migration program P2/W0). The Worker
// entry is worker.mjs; this module holds the logic so it can export helpers
// (a Worker's main module may only export handlers).
//
// Sits on the API hostnames and forwards every request to the NestJS origin
// unchanged, except for the headers the origin must be able to trust:
// - client-IP headers a caller could forge are dropped and rebuilt from
//   Cloudflare's own `cf-connecting-ip` (pinned into x-real-ip and
//   x-forwarded-for);
// - the edge-proof header (`CF_EDGE_HEADER`, default x-edge-auth) is dropped
//   and re-injected from the CF_EDGE_SECRET Worker secret, which is how
//   apps/api's rate-limit guard tells edge traffic from direct-to-origin
//   traffic.
//
// Bodies are streamed through untouched, so signed webhooks and postbacks
// stay byte-identical; redirects are not followed; there are no retries.
//
// Each request is resolved to its op with the API's own Express matching
// rules (packages/api-contract). Brake-only kill switches (brakes.mjs, state
// in ControlPlaneDO) can refuse the WITHDRAWAL* and MINIPAY route sets, and the
// W1 write freeze (maintenance.mjs) refuses the W1 writes; the /__control
// surface (control-plane.mjs) engages and releases them. Per-op routing to
// Workers comes with the first op that moves.
import manifestJson from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import wavesJson from "../../../packages/api-contract/waves.json" with { type: "json" };
import { parseRouteManifest } from "../../../packages/api-contract/src/manifest.ts";
import { createRouteMatcher } from "../../../packages/api-contract/src/matcher.ts";
import { parseWaves } from "../../../packages/api-contract/src/waves.ts";

import { BRAKE_ROUTES, brakeMessageFor, brakeResponse, readBrakeState } from "./brakes.mjs";
import { handleControl, isControlRequest } from "./control-plane.mjs";
import { freezeOps, freezeStatus, maintenanceResponse } from "./maintenance.mjs";

export const GATEWAY_SERVICE = "gogocash-gateway";

const manifest = parseRouteManifest(manifestJson);
// Throws at load on a bad waves file, so the upload fails rather than runs.
const waves = parseWaves(wavesJson, manifest);

/** Resolves a request to its op exactly as the API's Express router does. */
export const matchRoute = createRouteMatcher(manifest);

/**
 * Braked ops the route manifest no longer has: a Nest rename would otherwise
 * stop a brake silently. The proof reports it, and brakes.test.mjs fails.
 */
export const MISSING_BRAKE_OPS = Object.freeze(
  Object.keys(BRAKE_ROUTES).filter((op) => !manifest.routes.some((route) => route.op === op)),
);

/** op → brake name: the W1 writes Nest refuses under maintenance, each held by its wave's brake. */
export const FREEZE_OPS = freezeOps(manifest, waves);

/** One control-plane read per request, however many checks ask for the brake state. */
function memoisedBrakes(env) {
  let read = null;
  return () => (read ??= readBrakeState(env));
}

/**
 * The brake check every way into the gateway runs: the public route and the
 * admin's AdminUpstream binding. Returns the refusal to send, or null. The
 * control plane is read only when the op is braked (BRAKE_ROUTES or FREEZE_OPS).
 */
async function brakeFor(request, url, env, match, brakes) {
  if (match.kind !== "op") return null;
  const op = match.route.op;
  if (Object.hasOwn(BRAKE_ROUTES, op)) {
    const message = brakeMessageFor(op, await brakes());
    return message ? brakeResponse(request, url, message, env) : null;
  }
  const brake = FREEZE_OPS.get(op);
  if (brake && (await brakes())?.[brake] === true) {
    return maintenanceResponse(request, url, env, freezeStatus(match.route));
  }
  return null;
}
export const PROOF_PATH = "/__gateway/proof";
export const DEFAULT_EDGE_HEADER = "x-edge-auth";
const EDGE_HEADER_PATTERN = /^[a-z0-9-]{1,64}$/;

/** Client-supplied headers that claim an identity or a path through a proxy. */
export const SPOOFABLE_HEADERS = Object.freeze([
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
]);

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export async function handleRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  if (url.pathname === PROOF_PATH) return proof(env);
  if (isControlRequest(url)) return handleControl(request, env);

  const braked = await brakeFor(request, url, env, matchRoute(request.method, url.pathname), memoisedBrakes(env));
  if (braked) return braked;

  const edgeHeader = (env.CF_EDGE_HEADER ?? DEFAULT_EDGE_HEADER).trim().toLowerCase();
  if (!EDGE_HEADER_PATTERN.test(edgeHeader)) {
    // A misconfigured header name must never let a caller's value through.
    return new Response("Gateway misconfigured", { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  const target = originUrl(url, env);
  if (new URL(target).origin !== expectedOrigin(url, env)) {
    // Unreachable with originUrl as written; a second lock on the edge secret.
    return new Response("Gateway refused", { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const headers = rebuildHeaders(request.headers, edgeHeader, env.CF_EDGE_SECRET);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return fetchImpl(target, {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: "manual",
  });
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_CHARACTERS = /^[0-9a-f:.]+$/i;

/**
 * A literal IPv4 or IPv6 address, as Cloudflare puts in cf-connecting-ip.
 * IPv6 goes through the URL parser's strict address grammar, which refuses
 * forms like `:::`, `a:b`, `1.2.3.4:80` and zone ids.
 */
export function isClientIp(value) {
  if (typeof value !== "string") return false;
  if (IPV4.test(value)) return true;
  if (!value.includes(":") || !IPV6_CHARACTERS.test(value)) return false;
  try {
    return new URL(`http://[${value}]/`).hostname !== "[::]";
  } catch {
    return false;
  }
}

/**
 * Headers the admin path never forwards. The admin BFF strips them already,
 * but the gateway injects the edge secret, so it enforces the boundary
 * itself: no browser cookie, no Cloudflare or Next.js internal header, and
 * no cf-connecting-ip (a Worker cannot set it; the origin reads the pinned
 * x-real-ip and x-forwarded-for).
 */
function isAdminPrivateHeader(lower) {
  return lower === "cookie" || lower.startsWith("cf-") || lower.startsWith("x-middleware-");
}

function refuse(message) {
  return new Response(message, { status: 503, headers: { "Cache-Control": "no-store" } });
}

/**
 * The admin Worker's real-data upstream (preview runbook D2, phase 2). The
 * admin Worker calls this over a service binding (the AdminUpstream
 * entrypoint in worker.mjs), so the public route never reaches it. The admin
 * Worker passes the staff member's IP from its own inbound cf-connecting-ip;
 * it is pinned into x-real-ip and x-forwarded-for exactly as handleRequest
 * does for public traffic. A missing or malformed IP is refused rather than
 * replaced with the Worker's own address, which would merge every staff
 * member into one rate-limit bucket.
 */
export async function forwardForAdmin(request, clientIp, env, fetchImpl = fetch) {
  const ip = typeof clientIp === "string" ? clientIp.trim() : "";
  if (!isClientIp(ip)) return refuse("Admin upstream refused: no client IP");
  if (!env.ORIGIN_BASE) return refuse("Admin upstream misconfigured: no origin");

  const edgeHeader = (env.CF_EDGE_HEADER ?? DEFAULT_EDGE_HEADER).trim().toLowerCase();
  if (!EDGE_HEADER_PATTERN.test(edgeHeader)) return refuse("Gateway misconfigured");

  const url = new URL(request.url);
  // The control surface is never an admin data call.
  if (isControlRequest(url)) return refuse("Admin upstream refused: not an API path");
  const braked = await brakeFor(request, url, env, matchRoute(request.method, url.pathname), memoisedBrakes(env));
  if (braked) return braked;

  const target = originUrl(url, env);
  if (new URL(target).origin !== new URL(env.ORIGIN_BASE).origin) {
    return refuse("Admin upstream refused: target is not the origin");
  }
  const inbound = new Headers();
  for (const [name, value] of request.headers) {
    if (!isAdminPrivateHeader(name.toLowerCase())) inbound.append(name, value);
  }
  const headers = rebuildHeaders(inbound, edgeHeader, env.CF_EDGE_SECRET, ip);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return fetchImpl(target, {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: "manual",
  });
}

/**
 * On a Worker Route the origin is the same hostname (a same-zone subrequest
 * goes to the origin, not back to the Worker). ORIGIN_BASE overrides it with
 * the preview origin.
 *
 * The path is set with the pathname setter, never resolved as a reference:
 * `new URL("//evil.example/x", base)` is https://evil.example/x, so a caller
 * could otherwise send the request (and the edge secret) to any host. With
 * the setter the host is fixed and the origin answers the odd path itself.
 */
export function originUrl(url, env) {
  if (!env.ORIGIN_BASE) return url.toString();
  const target = new URL(new URL(env.ORIGIN_BASE).origin);
  target.pathname = url.pathname;
  target.search = url.search;
  return target.toString();
}

/** The host every forwarded request must go to. */
function expectedOrigin(url, env) {
  return env.ORIGIN_BASE ? new URL(env.ORIGIN_BASE).origin : url.origin;
}

/** @param clientIp overrides the inbound cf-connecting-ip (the admin path). */
export function rebuildHeaders(incoming, edgeHeader, edgeSecret, clientIp) {
  const headers = new Headers();
  for (const [name, value] of incoming) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || SPOOFABLE_HEADERS.includes(lower) || lower === edgeHeader) continue;
    headers.append(name, value);
  }
  const client = (clientIp ?? incoming.get("cf-connecting-ip"))?.trim();
  if (client) {
    headers.set("x-real-ip", client);
    headers.set("x-forwarded-for", client);
  }
  const secret = typeof edgeSecret === "string" ? edgeSecret.trim() : "";
  if (secret) headers.set(edgeHeader, secret);
  return headers;
}

function proof(env) {
  const body = {
    service: GATEWAY_SERVICE,
    stage: "pass-through",
    brakes: !env.CONTROL_PLANE ? "unavailable" : MISSING_BRAKE_OPS.length > 0 ? "degraded" : "available",
    revision: env.DEPLOY_REVISION ?? "unknown",
    edgeSecretConfigured: Boolean(typeof env.CF_EDGE_SECRET === "string" && env.CF_EDGE_SECRET.trim()),
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
