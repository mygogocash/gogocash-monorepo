import { MIN_EPOCH_MS } from "../hs-jwt.ts";
import { verifyAdminAccess, type AdminSessionEnv } from "../nest-claims.ts";
import { adminRequestUser, type AdminRequestUser, type AdminRow, type AdminRowRead } from "./admin-session.ts";
import { sanitisedErrorBody } from "./envelope.ts";
import { maintenanceGuard, type MaintenanceEnv, type RouteMaintenance } from "./maintenance.ts";
import { NestHttpException, unauthorizedException } from "./nest-exception.ts";
import { assertOperationAllowed, type AdminOperationMarks, type AdminWriteEnv } from "./operation-allowed.ts";
import { rolesGuard, type CustomAdminRoleLookup, type RolesGuardRoute } from "./roles.ts";

/**
 * The API's guard pipeline for a role-gated admin op, in Nest's order:
 * MaintenanceGuard (global), AuthAdminGuard (token checks, the admin row,
 * assertOperationAllowed), then RolesGuard; a refusal is rendered by the
 * SanitisedExceptionFilter. No I/O of its own: the admin row and custom roles
 * are read through the injected functions. A Worker's optional afterSession
 * check runs between the row checks and assertOperationAllowed.
 *
 * Some controllers repeat AuthAdminGuard after RolesGuard (top-brands,
 * landing-rails, banners). The repeat reads the same row and decides the
 * same way, so it is not run twice here; only a revocation landing between
 * the two reads could tell them apart.
 */

/** What the pipeline needs to know about the op: the route's decorators and module wiring. */
export interface AdminOpMeta extends AdminOperationMarks, RolesGuardRoute {
  /** The route manifest's `maintenance` value. */
  readonly maintenance: RouteMaintenance;
  /** The route manifest's `guards`, in order: the guards Nest runs for the route. */
  readonly guards: readonly string[];
  /** The route's `@MoneyApproval` (the manifest's admin.money_approval), or null. */
  readonly moneyApproval: "route" | "handler" | null;
  /** The route is `@Public()`: not admin-authenticated, which the pipeline does not model. */
  readonly isPublic: boolean;
}

/** The only guards the port runs: AuthAdminGuard, then RolesGuard (a repeat of either is the same check). */
const MODELLED_GUARDS: ReadonlySet<string> = new Set(["AuthAdminGuard", "RolesGuard"]);

/**
 * Whether the port models the Nest pipeline of this op. Anything else (an extra
 * guard, a rate limit, @MoneyApproval, @Public(), no RolesGuard) would be decided
 * by rank alone here, so the port answers 500 for it instead of an allow.
 */
export function isModelledAdminOp(op: AdminOpMeta): boolean {
  return (
    Array.isArray(op.guards) &&
    op.guards[0] === "AuthAdminGuard" &&
    op.guards.includes("RolesGuard") &&
    op.guards.every((guard) => MODELLED_GUARDS.has(guard)) &&
    op.moneyApproval === null &&
    op.isPublic === false
  );
}

export type AdminAuthzEnv = AdminSessionEnv & AdminWriteEnv & MaintenanceEnv;

export interface AuthorizeAdminRequestInput {
  readonly method: string;
  /** The request URL as Express sees it (path and query), for the error body's `path`. */
  readonly url: string;
  /** The Authorization header, or null when absent. */
  readonly authorization: string | null | undefined;
  readonly op: AdminOpMeta;
  readonly env: AdminAuthzEnv;
  /** JWT_ADMIN_SECRET. */
  readonly adminSecret: string;
  /** The current time in epoch milliseconds. Any other value is a caller bug, and the port answers 500 rather than skip expiry. */
  readonly nowMs: number;
  /**
   * The error body's `timestamp` (ISO text), placed before `path` as the filter places it.
   * Omit it for a body to compare against a recorded one.
   */
  readonly timestamp?: string;
  /**
   * useradmins.findOne by _id, given as lowercase hex (the token's `sub` as
   * an ObjectId). Resolves to null when there is no row; rejects when the read
   * fails, or when the data cannot be trusted (a stale bridge), which the API
   * answers with 503.
   */
  readonly readAdmin: (adminId: string) => Promise<AdminRow | null>;
  /** admin_roles.findOne({roleId, system: false}); a rejection is a 500, as in the API. */
  readonly readCustomRole: CustomAdminRoleLookup;
  /**
   * The Worker's own check after AuthAdminGuard's post-read checks and before
   * assertOperationAllowed: the admin read-model's freshness gate (W1 Gate-1
   * Q5). It throws a NestHttpException (503) to refuse. It may be async: it
   * is awaited, so a rejection refuses exactly as the same throw does (any
   * other error is a 500), never an allow. Nest has no such step, so the
   * golden matrix never sets it.
   */
  readonly afterSession?: (user: AdminRequestUser) => void | Promise<void>;
}

export type AdminAuthzResult =
  | {
      readonly outcome: "deny";
      readonly status: number;
      /** The filter's body: `timestamp` only when the caller passed one, before `path`. */
      readonly body: Record<string, unknown>;
      /** Headers the guard set (lowercase names): Retry-After on a maintenance refusal. */
      readonly headers: Record<string, string>;
    }
  | {
      readonly outcome: "allow";
      /** request.user as the API's guards leave it, JSON-serialised. */
      readonly user: Record<string, unknown>;
    };

export async function authorizeAdminRequest(input: AuthorizeAdminRequestInput): Promise<AdminAuthzResult> {
  try {
    // Refusals below are the API's; these two are the port's own fail-closed checks (a 500 with no detail).
    if (!isModelledAdminOp(input.op)) throw new Error("authorizeAdminRequest: the op's guards or decorators are not modelled by the port");
    if (!Number.isFinite(input.nowMs) || input.nowMs <= MIN_EPOCH_MS) {
      throw new Error("authorizeAdminRequest: nowMs must be epoch milliseconds");
    }

    maintenanceGuard(input.env, input.op.maintenance);

    const access = await verifyAdminAccess(input.authorization, input.adminSecret, input.env, input.nowMs);
    if (access.decision === "unauthorized") throw unauthorizedException(access.message);

    let read: AdminRowRead;
    try {
      read = { ok: true, row: await input.readAdmin(access.adminId.toLowerCase()) };
    } catch {
      read = { ok: false };
    }
    const user = adminRequestUser(access, read);
    await input.afterSession?.(user);
    assertOperationAllowed(input.method, access.channel, input.op, input.env);

    await rolesGuard(user, input.op, input.readCustomRole);
    return { outcome: "allow", user: JSON.parse(JSON.stringify(user)) as Record<string, unknown> };
  } catch (exception) {
    const body = sanitisedErrorBody(exception, input.url, input.timestamp);
    return {
      outcome: "deny",
      status: body.statusCode as number,
      body,
      headers: exception instanceof NestHttpException ? { ...exception.headers } : {},
    };
  }
}
