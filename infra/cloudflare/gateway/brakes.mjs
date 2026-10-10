// Edge brakes (program P2/W0: "brakes return the exact Nest 503 for the
// WITHDRAWAL* and MINIPAY_ENABLED route sets"). Brake-only: an engaged brake
// refuses a route Nest would also refuse under the matching env switch; the
// gateway can never open anything Nest has closed, and Nest's own switches
// stay in force. State lives in ControlPlaneDO (control-plane.mjs).
//
// Every Nest brake is a ServiceUnavailableException thrown inside the service,
// so Nest answers it after auth and validation; an edge brake answers first.
// A caller with no token or a bad body therefore gets the 503 here where Nest
// would answer 401, 428 or 400. That is the cost of braking at the edge; the
// status, message and envelope are Nest's.

export const BRAKE_NAMES = Object.freeze(["withdrawals", "withdrawal_requests", "withdrawal_settlements", "minipay"]);

/** All brakes released: the state when ControlPlaneDO has never been written. */
export const RELEASED = Object.freeze({
  withdrawals: false,
  withdrawal_requests: false,
  withdrawal_settlements: false,
  minipay: false,
});

// Messages exactly as apps/api/src/withdraw/withdraw-gate.ts and
// apps/api/src/common/minipay-gate.ts throw them.
export const BRAKE_MESSAGES = Object.freeze({
  requests: "Withdrawal requests are temporarily paused. Please try again shortly.",
  settlements: "Withdrawal settlement is temporarily paused. Please try again shortly.",
  minipay: "MiniPay is not available on this environment.",
});

/**
 * The checks each braked op runs, in the order Nest runs them; the first
 * engaged one answers. `when` narrows a check to part of the route's traffic.
 */
export const BRAKE_ROUTES = Object.freeze({
  "POST /withdraw/signature": [{ gate: "settlements" }],
  "POST /withdraw": [{ gate: "requests" }, { gate: "settlements" }],
  "POST /withdraw/request-manual": [{ gate: "minipay" }, { gate: "requests" }],
  "POST /withdraw/bank-transfer": [{ gate: "requests" }],
  "PATCH /withdraw/{id}/mark-paid": [{ gate: "settlements" }],
  "PATCH /withdraw/{id}/approve": [{ gate: "settlements" }],
  // Nest brakes only a move to approved or paid (admin.service.ts); reject,
  // return and the other statuses stay open.
  "PATCH /admin/update-request-withdraw": [{ gate: "settlements", when: "approved-or-paid" }],
  "GET /auth/siwe-nonce": [{ gate: "minipay" }],
  "POST /auth/minipay-siwe": [{ gate: "minipay" }],
  "POST /auth/identities/minipay/link": [{ gate: "minipay" }],
});

/** Mirrors the env semantics: the master withdrawal brake closes both halves. */
export function gateEngaged(gate, state) {
  if (gate === "requests") return state.withdrawals || state.withdrawal_requests;
  if (gate === "settlements") return state.withdrawals || state.withdrawal_settlements;
  if (gate === "minipay") return state.minipay;
  return false;
}

/** Validates brake state from storage or a control request. */
export function parseBrakeState(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const state = {};
  for (const name of BRAKE_NAMES) {
    if (typeof value[name] !== "boolean") return null;
    state[name] = value[name];
  }
  return state;
}

/** apps/api/src/common/sanitise-log-url.ts, byte for byte. */
export function sanitiseUrl(url) {
  const separator = url.indexOf("?");
  if (separator === -1) return url;
  const path = url.slice(0, separator);
  const query = url.slice(separator + 1);
  if (!query) return path;
  return `${path}?${query
    .split("&")
    .map((pair) => `${pair.split("=", 1)[0]}=[redacted]`)
    .join("&")}`;
}

function allowedCorsOrigin(request, env) {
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
 * redacted). CORS is echoed for the origins the API allows, so the app can
 * read the message; nothing may cache a brake.
 */
export function brakeResponse(request, url, message, env, now = new Date()) {
  const body = JSON.stringify({
    statusCode: 503,
    message,
    timestamp: now.toISOString(),
    path: sanitiseUrl(`${url.pathname}${url.search}`),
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

async function movesToApprovedOrPaid(request) {
  const type = request.headers.get("content-type") ?? "";
  let status;
  if (type.includes("application/json")) {
    status = (await request.clone().json())?.status;
  } else {
    status = (await request.clone().formData()).get("status");
  }
  const next = typeof status === "string" ? status.trim().toLowerCase() : "";
  return next === "approved" || next === "paid";
}

/**
 * The message to refuse with, or null to forward. A body the brake cannot
 * read while its brake is engaged is refused: an engaged brake fails closed.
 */
export async function brakeMessageFor(op, request, state) {
  const checks = BRAKE_ROUTES[op];
  if (!checks || !state) return null;
  for (const check of checks) {
    if (!gateEngaged(check.gate, state)) continue;
    if (check.when === "approved-or-paid") {
      let applies;
      try {
        applies = await movesToApprovedOrPaid(request);
      } catch {
        applies = true;
      }
      if (!applies) continue;
    }
    return BRAKE_MESSAGES[check.gate];
  }
  return null;
}

// Brake state per isolate, refreshed at most every BRAKE_CACHE_MS: the brake
// drill must see the 503 within 10 s of engaging (P2 exit).
export const BRAKE_CACHE_MS = 5_000;
let cached = null;

/** Test seam and post-write refresh. */
export function forgetBrakeState() {
  cached = null;
}

/**
 * Current brake state, or null when no control plane is bound (brakes
 * unavailable, forward as before). If ControlPlaneDO cannot be read, the last
 * state this isolate saw is kept; with none, the gateway forwards and Nest's
 * own env switches remain the brake.
 */
export async function readBrakeState(env, now = Date.now()) {
  if (!env.CONTROL_PLANE) return null;
  if (cached && now - cached.at < BRAKE_CACHE_MS) return cached.state;
  try {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName("control"));
    const state = parseBrakeState(await stub.getBrakes()) ?? RELEASED;
    cached = { at: now, state };
    return state;
  } catch {
    console.error("gateway: control plane unreadable; keeping the last brake state");
    return cached?.state ?? null;
  }
}
