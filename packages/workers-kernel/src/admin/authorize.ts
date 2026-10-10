import { verifyAdminAccess, type AdminSessionEnv } from "../nest-claims.ts";
import { adminRequestUser, type AdminRow, type AdminRowRead } from "./admin-session.ts";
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
 * are read through the injected functions.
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
  readonly nowMs: number;
  /**
   * useradmins.findOne by _id, given as lowercase hex (the token's `sub` as
   * an ObjectId). Resolves to null when there is no row; rejects when the read
   * fails, or when the data cannot be trusted (a stale bridge), which the API
   * answers with 503.
   */
  readonly readAdmin: (adminId: string) => Promise<AdminRow | null>;
  /** admin_roles.findOne({roleId, system: false}); a rejection is a 500, as in the API. */
  readonly readCustomRole: CustomAdminRoleLookup;
}

export type AdminAuthzResult =
  | {
      readonly outcome: "deny";
      readonly status: number;
      /** The filter's body without `timestamp`. */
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
    assertOperationAllowed(input.method, access.channel, input.op, input.env);

    await rolesGuard(user, input.op, input.readCustomRole);
    return { outcome: "allow", user: JSON.parse(JSON.stringify(user)) as Record<string, unknown> };
  } catch (exception) {
    const body = sanitisedErrorBody(exception, input.url);
    return {
      outcome: "deny",
      status: body.statusCode as number,
      body,
      headers: exception instanceof NestHttpException ? { ...exception.headers } : {},
    };
  }
}
