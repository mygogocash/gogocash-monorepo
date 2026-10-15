// Edge brakes (program P2/W0: "brakes return the exact Nest 503 for the
// WITHDRAWAL* and MINIPAY_ENABLED route sets"). Brake-only: an engaged brake
// refuses requests and can never open anything Nest has closed; Nest's own
// env switches stay in force. State lives in ControlPlaneDO
// (control-plane-do.mjs).
//
// What an edge brake binds: traffic through this gateway, meaning the public
// API host and the admin's AdminUpstream binding. A caller that reaches the
// origin another way (the Railway admin over Railway's private network, or a
// direct call to the origin) is braked by Nest's env switches only. Engage
// both in an incident.
//
// Every Nest brake is a ServiceUnavailableException thrown inside the service,
// so Nest answers it after auth and validation; an edge brake answers first.
// A caller with no token or a bad body therefore gets the 503 here where Nest
// would answer 401, 428 or 400. That is the cost of braking at the edge; the
// status, message and envelope are Nest's.
import { sanitiseLogUrl } from "../../../packages/edge-kit/src/redact.ts";

// `w1_freeze` refuses the W1 writes Nest refuses under maintenance (maintenance.mjs).
// `force_nest` is not a refusal: it sends Worker-owned ops to Nest (routing.mjs, GR3).
export const BRAKE_NAMES = Object.freeze([
  "withdrawals",
  "withdrawal_requests",
  "withdrawal_settlements",
  "minipay",
  "w1_freeze",
  "force_nest",
]);

/** All brakes released: the state when ControlPlaneDO has never been written. */
export const RELEASED = Object.freeze({
  withdrawals: false,
  withdrawal_requests: false,
  withdrawal_settlements: false,
  minipay: false,
  w1_freeze: false,
  force_nest: false,
});

// Messages exactly as apps/api/src/withdraw/withdraw-gate.ts and
// apps/api/src/common/minipay-gate.ts throw them (brakes.test.mjs reads those
// files to keep the two in step).
export const BRAKE_MESSAGES = Object.freeze({
  requests: "Withdrawal requests are temporarily paused. Please try again shortly.",
  settlements: "Withdrawal settlement is temporarily paused. Please try again shortly.",
  minipay: "MiniPay is not available on this environment.",
});

/**
 * The checks each braked op runs, in the order Nest runs them; the first
 * engaged one answers. Ops are spelled as packages/api-contract names them;
 * the gateway reports any that the route manifest no longer has.
 */
export const BRAKE_ROUTES = Object.freeze({
  "POST /withdraw/signature": ["settlements"],
  "POST /withdraw": ["requests", "settlements"],
  "POST /withdraw/request-manual": ["minipay", "requests"],
  "POST /withdraw/bank-transfer": ["requests"],
  "PATCH /withdraw/{id}/mark-paid": ["settlements"],
  "PATCH /withdraw/{id}/approve": ["settlements"],
  // Stricter than Nest, which brakes only a move to approved or paid. The
  // status sits in a multipart or urlencoded body that the edge cannot parse
  // exactly as busboy and qs do, so an engaged settlement brake holds every
  // admin status change on this route, and the body is never read.
  "PATCH /admin/update-request-withdraw": ["settlements"],
  "GET /auth/siwe-nonce": ["minipay"],
  "POST /auth/minipay-siwe": ["minipay"],
  "POST /auth/identities/minipay/link": ["minipay"],
});

/** Mirrors the env semantics: the master withdrawal brake closes both halves. */
export function gateEngaged(gate, state) {
  if (gate === "requests") return state.withdrawals || state.withdrawal_requests;
  if (gate === "settlements") return state.withdrawals || state.withdrawal_settlements;
  if (gate === "minipay") return state.minipay;
  return false;
}

/**
 * Brake state from storage: only a literal `true` engages a brake, and a
 * missing or unreadable key reads as released for that brake alone, so a
 * brake added later never releases the ones already engaged.
 */
export function parseBrakeState(value) {
  const source = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  const state = {};
  for (const name of BRAKE_NAMES) state[name] = source[name] === true;
  return state;
}

/** The message to refuse with, or null to forward. */
export function brakeMessageFor(op, state) {
  if (!state || !Object.hasOwn(BRAKE_ROUTES, op)) return null;
  const gate = BRAKE_ROUTES[op].find((candidate) => gateEngaged(candidate, state));
  return gate ? BRAKE_MESSAGES[gate] : null;
}

// The gateway's URL sanitiser is edge-kit's (apps/api's, byte for byte), the one
// Workers implementation, so the Worker never bundles API source. The tests
// import this name, and brakes.test.mjs checks it agrees with the API's on a corpus.
export { sanitiseLogUrl as sanitiseUrl };

export function allowedCorsOrigin(request, env) {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  const allowed = (env.BRAKE_CORS_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

/**
 * Nest's SanitisedExceptionFilter envelope for a ServiceUnavailableException:
 * statusCode, message, timestamp, path (the forwarded URL, query values
 * redacted as the API's sanitiseLogUrl does). CORS is echoed for the origins in
 * BRAKE_CORS_ORIGINS, so the app can read the message; nothing may cache it.
 */
export function brakeResponse(request, url, message, env, now = new Date()) {
  const body = JSON.stringify({
    statusCode: 503,
    message,
    timestamp: now.toISOString(),
    path: sanitiseLogUrl(`${url.pathname}${url.search}`),
  });
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  const origin = allowedCorsOrigin(request, env);
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  headers.set("Vary", "Origin");
  return new Response(request.method === "HEAD" ? null : body, { status: 503, headers });
}

// Brake state per isolate, refreshed at most every BRAKE_CACHE_MS: the brake
// drill must see the 503 within 10 s of engaging (P2 exit).
export const BRAKE_CACHE_MS = 5_000;
export const BRAKE_READ_TIMEOUT_MS = 1_000;
let cached = null;
let generation = 0;

/** After a write, and as a test seam: the next read goes to ControlPlaneDO. */
export function forgetBrakeState() {
  cached = null;
  generation += 1;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("control plane read timed out")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Current brake state, or null when no control plane is bound (brakes
 * unavailable, forward as before). If ControlPlaneDO cannot be read in time,
 * the last state this isolate saw is kept for another cache window; with
 * none, the gateway forwards and Nest's own env switches remain the brake.
 */
export async function readBrakeState(env, now = Date.now()) {
  if (!env.CONTROL_PLANE) return null;
  if (cached && now - cached.at < BRAKE_CACHE_MS) return cached.state;
  const started = generation;
  try {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName("control"));
    const state = parseBrakeState(await withTimeout(stub.getBrakes(), BRAKE_READ_TIMEOUT_MS));
    // A write during this read made the result stale: use it, don't keep it.
    if (generation === started) cached = { at: now, state };
    return state;
  } catch {
    console.error("gateway: control plane unreadable; keeping the last brake state");
    // Keep the last state for one more window. With none, remember the failure
    // (null: forward, and Nest's own switches remain the brake) for the same
    // window, so a hanging control plane costs one timed-out read per window,
    // not one per request. A write during this read (forgetBrakeState) wins.
    const state = cached ? cached.state : null;
    if (generation === started) cached = { at: now, state };
    return state;
  }
}
