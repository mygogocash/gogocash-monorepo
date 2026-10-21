import { ForbiddenException } from '@nestjs/common';
import { ACCOUNTANT_ROLE_ID } from './money-approval';
import {
  roleHasAccess,
  type AdminRole,
} from './user-admin/schemas/user-admin.schema';

/**
 * Who may give which admin role (#3113 slice C).
 *
 * The invite route admits the Admin tier so region leads can mint country
 * users, and accept-invite creates the account with whatever role the token
 * carries. Without a ceiling an Admin could invite a new Super Admin and so
 * bypass the Accountant-only approval rule. So:
 *
 * - Super Admin (either vocabulary) and Accountant are granted only by a
 *   Super Admin. Accountant ranks as viewer for route floors, so rank alone
 *   would let anyone grant it; hence the explicit list.
 * - Every other role follows rank: an actor grants only roles at or below its
 *   own (Admin may invite Admin, Editor, Viewer; never above).
 *
 * Fails CLOSED. An actor with no role, a blank or unranked role, or the
 * Accountant role grants nothing; a target that is not a string, or a role
 * with no rank (unknown or custom id), is refused.
 *
 * Callers pass the database-authoritative role that AuthAdminGuard puts on
 * `req.user` (via `requireAdminActor`), never a value from the request body.
 */
const SUPERADMIN_GRANTED_ROLES: ReadonlySet<string> = new Set([
  'superadmin',
  'super_admin',
  ACCOUNTANT_ROLE_ID,
]);

/** Shown when an admin tries to give a role it may not grant. */
export const ROLE_GRANT_FORBIDDEN_MESSAGE =
  'Only a Super Admin can give the Super Admin or Accountant role, and you can only give roles up to your own. Ask a Super Admin if this person needs more access.';

export function canGrantAdminRole(
  actorRole: string | undefined | null,
  targetRole: unknown,
): boolean {
  if (typeof actorRole !== 'string' || typeof targetRole !== 'string') {
    return false;
  }
  const actor = actorRole.trim();
  // `roleHasAccess` ranks a missing or unknown role as viewer; a grant needs a
  // real ranked role, and the Accountant (viewer rank) gives no roles at all.
  if (actor !== actorRole || actor === ACCOUNTANT_ROLE_ID) return false;
  if (!roleHasAccess(actor, 'viewer')) return false;
  if (SUPERADMIN_GRANTED_ROLES.has(targetRole)) {
    return roleHasAccess(actorRole, 'superadmin');
  }
  return roleHasAccess(actor, targetRole as AdminRole);
}

export function assertCanGrantAdminRole(
  actorRole: string | undefined | null,
  targetRole: unknown,
): void {
  if (!canGrantAdminRole(actorRole, targetRole)) {
    throw new ForbiddenException(ROLE_GRANT_FORBIDDEN_MESSAGE);
  }
}
