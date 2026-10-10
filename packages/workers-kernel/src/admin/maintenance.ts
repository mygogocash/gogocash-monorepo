import {
  MAINTENANCE_CLICKOUT_HTTP_STATUS,
  MAINTENANCE_ERROR_CODE,
  MAINTENANCE_HTTP_STATUS,
  MAINTENANCE_RETRY_AFTER_MAX_SECONDS,
} from "@gogocash/contracts";

import { NestHttpException } from "./nest-exception.ts";

/**
 * The API's global MaintenanceGuard (apps/api/src/common/maintenance.guard.ts:41-71)
 * and its switch (common/maintenance-mode.ts). It runs before every route
 * guard, so a refused write answers 503 even with no token.
 */

export const MAINTENANCE_MESSAGE = "GoGoCash is having a short maintenance break. Please try again in a few minutes.";

const DEFAULT_RETRY_AFTER_SECONDS = 300;

export interface MaintenanceEnv {
  MAINTENANCE_MODE_ENABLED?: string;
  MAINTENANCE_RETRY_AFTER_SECONDS?: string;
}

export interface MaintenanceMode {
  readonly enabled: boolean;
  readonly retryAfterSeconds: number;
}

/** readMaintenanceMode: on only for the literal `1`; retry seconds 1..3600, else 300. */
export function readMaintenanceMode(env: MaintenanceEnv): MaintenanceMode {
  const raw = env.MAINTENANCE_RETRY_AFTER_SECONDS;
  return {
    enabled: env.MAINTENANCE_MODE_ENABLED === "1",
    retryAfterSeconds:
      raw === undefined || !/^[1-9]\d*$/.test(raw) ? DEFAULT_RETRY_AFTER_SECONDS : Math.min(Number(raw), MAINTENANCE_RETRY_AFTER_MAX_SECONDS),
  };
}

/** The route manifest's `maintenance` value: what the guard does to the route while maintenance is on. */
export type RouteMaintenance = "allow" | "refuse" | "clickout" | "exempt";

export interface MaintenanceMarks {
  /** @MaintenanceExempt() */
  readonly exempt?: boolean;
  /** @WritesOnGet() */
  readonly writesOnGet?: boolean;
  /** @AdminWriteOperation() */
  readonly adminWrite?: boolean;
  /** @MaintenanceClickout() */
  readonly clickout?: boolean;
}

/**
 * The guard's decision for a request method and the route's marks, as the
 * route inventory records it (apps/api/src/audit/api-route-inventory.ts
 * routeMaintenance). A route only serves its own method (and HEAD for a GET),
 * so the manifest value is the guard's decision for every request it gets.
 */
export function routeMaintenance(method: string, marks: MaintenanceMarks): RouteMaintenance {
  if (marks.exempt === true) return "exempt";
  const write = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) || marks.writesOnGet === true || marks.adminWrite === true;
  if (!write) return "allow";
  return marks.clickout === true ? "clickout" : "refuse";
}

/**
 * MaintenanceGuard.canActivate: returns when the request may continue, and
 * throws the guard's 503 (504 for click-out) with `Retry-After` otherwise.
 */
export function maintenanceGuard(env: MaintenanceEnv, maintenance: RouteMaintenance): void {
  const mode = readMaintenanceMode(env);
  if (!mode.enabled || maintenance === "exempt" || maintenance === "allow") return;
  throw new NestHttpException(
    { code: MAINTENANCE_ERROR_CODE, message: MAINTENANCE_MESSAGE, retry_after_seconds: mode.retryAfterSeconds },
    maintenance === "clickout" ? MAINTENANCE_CLICKOUT_HTTP_STATUS : MAINTENANCE_HTTP_STATUS,
    { "retry-after": String(mode.retryAfterSeconds) },
  );
}
