// Owner routing (migration P2): which Worker serves each op that owners.json gives
// to "workers", and whether a request can reach it. Loads under Node: it does not
// import cloudflare:workers. Inert while owners.json routes nothing and OWNERS_ENV
// is unset.
import { ENVIRONMENTS, resolveOwner } from "../../../packages/api-contract/src/owners.ts";
import { workerFor } from "../../../packages/api-contract/src/owner-workers.ts";
import { waveOf } from "../../../packages/api-contract/src/waves.ts";

import { freezeStatus } from "./maintenance.mjs";

/**
 * The service binding each Worker is reached through. customer-api answers its own
 * fetch; admin-api is reached through its AdminUpstream entrypoint, whose forward
 * also takes the staff member's IP.
 */
export const OWNER_BINDINGS = Object.freeze({
  "customer-api": Object.freeze({ binding: "CUSTOMER_API", entrypoint: null, method: "fetch" }),
  "admin-api": Object.freeze({ binding: "ADMIN_API", entrypoint: "AdminUpstream", method: "forward" }),
});

/**
 * Whether a binding can be called: an object or a function whose method is callable.
 * An RPC stub answers any property, so a bare truthy check would accept it (the same
 * rule apps/admin's isAdminUpstreamBinding applies).
 */
export function isBinding(value, method) {
  return (typeof value === "object" || typeof value === "function") && value !== null && typeof value[method] === "function";
}

/**
 * Per lane: the ops routed to a Worker (op → Worker) and the problems that make the
 * lane misconfigured. A problem names only the lane and the op. An unroutable op is
 * never in the map, so it cannot reach a Worker.
 */
export function buildRoutingTables(manifest, owners, waves, freezeOps) {
  const tables = {};
  for (const lane of ENVIRONMENTS) {
    const problems = [];
    const workers = new Map();
    if (owners.environments[lane].default === "workers") problems.push(`${lane}: the default is "workers"`);
    for (const route of manifest.routes) {
      const { op } = route;
      if (resolveOwner(owners, lane, op) !== "workers") continue;
      if (waveOf(waves, op) === null) problems.push(`${lane}: ${op} is in no wave`);
      const worker = workerFor(route);
      if (worker === null) problems.push(`${lane}: no Worker serves ${op}`);
      else workers.set(op, worker);
      if (route.guards.includes("RateLimitGuard")) {
        problems.push(`${lane}: ${op} carries RateLimitGuard, which no Worker enforces yet`);
      }
      if (freezeStatus(route) !== null && !freezeOps.has(op)) {
        problems.push(`${lane}: ${op} writes, and no freeze brake holds its wave`);
      }
      if (route.maintenance === "exempt") {
        problems.push(`${lane}: ${op} is exempt from maintenance, so no brake can hold it`);
      }
    }
    tables[lane] = Object.freeze({ workers, problems: Object.freeze(problems) });
  }
  return Object.freeze(tables);
}

/**
 * Where routing stands for the environment. Off when OWNERS_ENV is unset. Misconfigured
 * when it is anything but an exact lane name (no trim, case-sensitive), or the lane has
 * a problem. Otherwise on, with the lane's Worker ops.
 */
export function routingFor(env, tables) {
  if (env.OWNERS_ENV === undefined) return { state: "off", lane: null };
  const lane = ENVIRONMENTS.includes(env.OWNERS_ENV) ? env.OWNERS_ENV : null;
  if (lane === null || tables[lane].problems.length > 0) return { state: "misconfigured", lane };
  return { state: "on", lane, workers: tables[lane].workers };
}
