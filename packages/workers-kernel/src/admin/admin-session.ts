import { ADMIN_INVALID, type AdminAccessDecision } from "../nest-claims.ts";
import { serviceUnavailableException, unauthorizedException } from "./nest-exception.ts";

/**
 * AuthAdminGuard after its database read (apps/api/src/admin/jwt-auth-admin.guard.ts:182-241).
 * `verifyAdminAccess` (nest-claims.ts) covers everything before the read; this
 * takes its `needs_db` decision and the read's result, applies the guard's
 * remaining checks in order, and builds `request.user`.
 */

export const ADMIN_SESSION_UNAVAILABLE = "Admin session verification is temporarily unavailable.";

/**
 * The admin row as the guard's raw-driver findOne returns it, projected to
 * email, username, role, session_version and scope. `_id` is the id's hex
 * text. Values are kept as stored: the guard copies role and scope as is.
 */
export interface AdminRow {
  readonly _id: string;
  readonly email?: unknown;
  readonly username?: unknown;
  readonly role?: unknown;
  readonly session_version?: unknown;
  readonly scope?: unknown;
}

/** The result of `useradmins.findOne({_id})`: the row, null when there is none, or a failed read. */
export type AdminRowRead = { readonly ok: true; readonly row: AdminRow | null } | { readonly ok: false };

type NeedsAdminRow = Extract<AdminAccessDecision, { decision: "needs_db" }>;

/** request.user as AuthAdminGuard sets it. */
export type AdminRequestUser = Record<string, unknown> & {
  readonly sub: string;
  readonly role: unknown;
  readonly scope: unknown;
  readonly session_version: unknown;
};

/**
 * The guard's post-read checks, in its order: a failed read is 503, a missing
 * row is 401, then the token's session_version (safe integer >= 0, absent
 * reads 0) must strictly equal the row's (absent or null reads 0), else 401.
 * Throws the guard's exception; returns request.user, whose sub, email,
 * username, role, session_version and scope come from the row, not the token.
 */
export function adminRequestUser(access: NeedsAdminRow, read: AdminRowRead): AdminRequestUser {
  if (!read.ok) throw serviceUnavailableException(ADMIN_SESSION_UNAVAILABLE);
  const admin = read.row;
  if (!admin) throw unauthorizedException(ADMIN_INVALID);

  const currentSessionVersion = admin.session_version ?? 0;
  // `access.sessionVersion` is null when the token's value is not a safe integer >= 0.
  if (access.sessionVersion === null || access.sessionVersion !== currentSessionVersion) {
    throw unauthorizedException(ADMIN_INVALID);
  }

  return {
    ...access.claims,
    // String(ObjectId) is lowercase hex.
    sub: String(admin._id).toLowerCase(),
    email: admin.email,
    username: admin.username,
    role: admin.role,
    session_version: currentSessionVersion,
    scope: admin.scope,
  };
}
