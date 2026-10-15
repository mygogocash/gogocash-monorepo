// The edge write-freeze brake (W1 migration, plan §9.2). It answers Nest's exact
// MAINTENANCE refusal for the writes Nest refuses under maintenance mode, whoever
// owns the op, so a write cannot land while the switch is frozen. Loads under
// Node: it does not import cloudflare:workers.
import {
  MAINTENANCE_CLICKOUT_HTTP_STATUS,
  MAINTENANCE_ERROR_CODE,
  MAINTENANCE_HTTP_STATUS,
} from "../../../packages/contracts/src/maintenance.ts";
import { allowedCorsOrigin, sanitiseUrl } from "./brakes.mjs";

/** Nest's message, byte for byte (apps/api/src/common/maintenance.guard.ts). */
export const MAINTENANCE_MESSAGE = "GoGoCash is having a short maintenance break. Please try again in a few minutes.";

/** Nest's default Retry-After (apps/api/src/common/maintenance-mode.ts). */
export const MAINTENANCE_RETRY_AFTER_SECONDS = 300;

/**
 * The brake that holds each wave's refusals at the edge. A wave without an entry
 * cannot have a write routed to a Worker (routing.mjs, GR3).
 */
export const WAVE_FREEZE_BRAKES = Object.freeze({ W1: "w1_freeze" });

/** The status a route is refused with, or null when it is not frozen (allow, exempt). */
export function freezeStatus(route) {
  if (route.maintenance === "refuse") return MAINTENANCE_HTTP_STATUS;
  if (route.maintenance === "clickout") return MAINTENANCE_CLICKOUT_HTTP_STATUS;
  return null;
}

/** op → brake name, for every op of a wave in WAVE_FREEZE_BRAKES that Nest refuses under maintenance. */
export function freezeOps(manifest, waves) {
  const rows = new Map(manifest.routes.map((route) => [route.op, route]));
  const frozen = new Map();
  for (const [wave, brake] of Object.entries(WAVE_FREEZE_BRAKES)) {
    for (const op of waves.waves[wave]?.ops ?? []) {
      const route = rows.get(op);
      if (route && freezeStatus(route) !== null) frozen.set(op, brake);
    }
  }
  return frozen;
}

/**
 * Nest's SanitisedExceptionFilter envelope for a maintenance refusal: the keys in
 * Nest's order, the query values redacted as the API's sanitiseLogUrl does, and
 * Retry-After. CORS is echoed only for BRAKE_CORS_ORIGINS, and nothing caches it.
 */
export function maintenanceResponse(request, url, env, status, now = new Date()) {
  const body = JSON.stringify({
    statusCode: status,
    message: MAINTENANCE_MESSAGE,
    code: MAINTENANCE_ERROR_CODE,
    retry_after_seconds: MAINTENANCE_RETRY_AFTER_SECONDS,
    timestamp: now.toISOString(),
    path: sanitiseUrl(`${url.pathname}${url.search}`),
  });
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Retry-After": String(MAINTENANCE_RETRY_AFTER_SECONDS),
  });
  const origin = allowedCorsOrigin(request, env);
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  headers.set("Vary", "Origin");
  return new Response(request.method === "HEAD" ? null : body, { status, headers });
}
