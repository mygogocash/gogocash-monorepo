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
 * The path as the control check sees it: percent-decoded, slashes collapsed,
 * lower case. Anything that normalizes under /__control is a control request.
 */
export function controlPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }
  return decoded.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
}

export function isControlRequest(url) {
  const path = controlPath(url.pathname);
  return path === CONTROL_PREFIX || path.startsWith(`${CONTROL_PREFIX}/`);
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
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.CONTROL_PLANE) return json(404, { error: "not_found" });

  let claims;
  try {
    claims = await verifyAccessJwt(request.headers.get("cf-access-jwt-assertion"), {
      teamDomain: env.ACCESS_TEAM_DOMAIN,
      audience: env.ACCESS_AUD,
      fetchImpl,
    });
  } catch (error) {
    const code = error instanceof AccessJwtError ? error.code : "ACCESS_UNVERIFIED";
    return json(code === "ACCESS_KEYS_UNAVAILABLE" ? 503 : 401, { error: code });
  }

  const path = new URL(request.url).pathname;
  if (path !== BRAKES_PATH) return json(404, { error: "not_found" });

  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName("control"));
  if (request.method === "GET") {
    return json(200, { brakes: await stub.getBrakes(), last_change: await stub.lastChange() });
  }
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" });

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
  const actor = typeof claims.email === "string" ? claims.email : typeof claims.sub === "string" ? claims.sub : "unknown";
  const brakes = await stub.setBrakes(change, actor);
  forgetBrakeState();
  return json(200, { brakes });
}
