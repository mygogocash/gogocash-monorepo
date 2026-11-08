import {
  ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE,
  ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
  adminV2AdminUpdateConflict,
} from '@gogocash/contracts';
import { ConflictException } from '@nestjs/common';

import { parseAdminGeoScope } from './scope/admin-geo-scope';

/**
 * #5705 (founder decision, 7 Nov 2026): the 409s PATCH /admin/:id answers
 * when the page's read is older than the stored row. The page sends the role
 * and countries it read as `expectedRole` and `expectedScope`; another Super
 * Admin's change between that read and this save makes them differ, and the
 * save writes nothing. On the SanitisedExceptionFilter allowlist
 * (FEATURE_ERROR_CODES), with the words from packages/contracts.
 */
const ADMIN_ROLE_CHANGED = 'ADMIN_ROLE_CHANGED';
const ADMIN_SCOPE_CHANGED = 'ADMIN_SCOPE_CHANGED';

/**
 * Refuses the save when an expected role or expected countries were sent
 * and the stored row no longer holds them. Run it on the row the save's
 * transaction read, after the country gate (an admin outside the target's
 * countries gets that 403, never a hint of the role) and before anything is
 * written. Left out or null, there is no check.
 */
export function assertAdminSaveNotStale(
  stored: { role?: unknown; scope?: unknown },
  expected: { expectedRole?: string | null; expectedScope?: unknown },
): void {
  const conflict = adminV2AdminUpdateConflict(
    { role: stored.role, scope: parseAdminGeoScope(stored.scope) },
    {
      expectedRole: expected.expectedRole,
      expectedScope:
        expected.expectedScope == null
          ? null
          : parseAdminGeoScope(expected.expectedScope),
    },
  );
  if (conflict === ADMIN_ROLE_CHANGED) {
    throw new ConflictException({
      code: ADMIN_ROLE_CHANGED,
      message: ADMIN_V2_ADMIN_ROLE_CHANGED_MESSAGE,
    });
  }
  if (conflict === ADMIN_SCOPE_CHANGED) {
    throw new ConflictException({
      code: ADMIN_SCOPE_CHANGED,
      message: ADMIN_V2_ADMIN_SCOPE_CHANGED_MESSAGE,
    });
  }
}
