// The gateway's control plane (program P2/W0): ControlPlaneDO
// (control-plane-do.mjs) holds the edge brake state, and /__control/brakes
// reads or changes it. The endpoint verifies the Cloudflare Access token
// itself (program §5, "Internal surfaces"), so a path variant that slips past
// an Access path rule (%5F_control, //__control, upper case) still meets the
// same check, and no /__control request ever reaches the origin.
import { AccessJwtError, verifyAccessJwt } from "./access-jwt.mjs";
import { BRAKE_NAMES, forgetBrakeState } from "./brakes.mjs";

export const CONTROL_PREFIX = "/__control";
export const BRAKES_PATH = "/__control/brakes";

/**
 * The path as the control check sees it: every valid %XX decoded until
 * nothing changes (so %255F and a stray %ZZ cannot hide the prefix),
 * backslashes as slashes, slashes collapsed, lower case. Anything that
 * normalizes under /__control is a control request.
 */
export function controlPath(pathname) {
  let path = pathname;
  for (let round = 0; round < 8; round += 1) {
    const next = path.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === path) return path.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
    path = next;
  }
  // Still decoding after eight rounds: no client needs that, so it is
  // treated as a control request (and meets the token check).
  return CONTROL_PREFIX;
}

/** Any path that normalizes to start with /__control; no API route does. */
export function isControlRequest(url) {
  return controlPath(url.pathname).startsWith(CONTROL_PREFIX);
}

/** The control surface exists only when the plane and both Access settings are bound. */
export function controlConfigured(env) {
  return Boolean(env.CONTROL_PLANE && env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * GET /__control/brakes returns the state; POST applies a partial change,
 * for example {"withdrawals": true}. Unconfigured Access means 404: the
 * surface does not exist until ACCESS_TEAM_DOMAIN and ACCESS_AUD are set.
 */
export async function handleControl(request, env, fetchImpl = fetch) {
  if (!controlConfigured(env)) return json(404, { error: "not_found" });

  let claims;
  try {
    claims = await verifyAccessJwt(request.headers.get("cf-access-jwt-assertion"), {
      teamDomain: env.ACCESS_TEAM_DOMAIN,
      audience: env.ACCESS_AUD,
      fetchImpl,
    });
  } catch (error) {
    // The reason stays out of the response: a caller learns nothing about
    // which check failed. A failure that is not a token verdict is a bug or
    // a runtime refusal, so it is logged (as a constant) rather than passed
    // off as a bad token.
    if (!(error instanceof AccessJwtError)) console.error("gateway: control token check failed unexpectedly");
    const unavailable = error instanceof AccessJwtError && error.code === "ACCESS_KEYS_UNAVAILABLE";
    return unavailable ? json(503, { error: "unavailable" }) : json(401, { error: "unauthorized" });
  }

  const path = new URL(request.url).pathname;
  if (path !== BRAKES_PATH) return json(404, { error: "not_found" });

  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName("control"));
  if (request.method === "GET") {
    return json(200, { brakes: await stub.getBrakes(), last_change: await stub.lastChange() });
  }
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" });

  // Cross-site writes: a JSON content type forces a CORS preflight, which
  // this endpoint never answers with a grant, and a browser that says the
  // request is cross-site is refused outright.
  const mediaType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") return json(415, { error: "json_required" });
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return json(403, { error: "cross_site" });

  let change;
  try {
    change = await request.json();
  } catch {
    return json(400, { error: "invalid_json" });
  }
  if (change === null || typeof change !== "object" || Array.isArray(change)) return json(400, { error: "invalid_change" });
  const keys = Object.keys(change);
  if (keys.length === 0 || keys.some((key) => !BRAKE_NAMES.includes(key) || typeof change[key] !== "boolean")) {
    return json(400, { error: "invalid_change", allowed: BRAKE_NAMES });
  }
  const actor =
    [claims.email, claims.common_name, claims.sub].find((value) => typeof value === "string" && value.trim() !== "") ??
    "unknown";
  const brakes = await stub.setBrakes(change, actor);
  forgetBrakeState();
  return json(200, { brakes });
}
