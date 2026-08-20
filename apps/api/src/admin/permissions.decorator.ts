import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'admin-permissions:required';

/**
 * Extra capability check for routes that already declare `@Roles(...)`.
 * Pair with `RolesGuard` (applied after `AuthAdminGuard`).
 *
 * Built-in ranks that already meet `@Roles` still pass without this list.
 * Built-in ranks that fail `@Roles` still fail — catalog strings do not
 * let `admin` skip a `superadmin` floor. Custom role ids fail rank (they
 * normalize to viewer), so this is the path that lets a catalog permission
 * through — every listed string must be present.
 *
 * Example:
 *   @UseGuards(AuthAdminGuard, RolesGuard)
 *   @Roles('approver')
 *   @RequirePermission('withdraw:approve')
 *   async approveWithdraw(...) {}
 */
export const RequirePermission = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
