import { ForbiddenException } from '@nestjs/common';

import type { AdminGeoAccess } from './admin-geo-scope';
import type { AdminScopeService } from './admin-scope.service';

/**
 * #5862 R-L7 (security hunt, 8 Nov 2026): the admin's country access, or a
 * refusal. A controller whose scope service is not wired used to answer as
 * head office (`HQ_ACCESS`), so a wiring mistake opened every market to every
 * admin, the money routes and "Delete personal data" among them. It now
 * refuses with 403 instead, before the service is called.
 *
 * No code: a 403 without a code tells a money client to keep its request key
 * (`gogocash-money-write`, section 3), since nothing was read or written.
 */
export const ADMIN_SCOPE_UNAVAILABLE_MESSAGE =
  'Your country access could not be checked, so nothing was read or changed. Try again in a few minutes.';

export async function requireAdminAccess(
  adminScope: Pick<AdminScopeService, 'resolveFromRequest'> | undefined,
  req: Parameters<AdminScopeService['resolveFromRequest']>[0],
): Promise<AdminGeoAccess> {
  if (!adminScope) {
    throw new ForbiddenException(ADMIN_SCOPE_UNAVAILABLE_MESSAGE);
  }
  return adminScope.resolveFromRequest(req);
}
