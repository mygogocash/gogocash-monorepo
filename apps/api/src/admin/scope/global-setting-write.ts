import { ForbiddenException } from '@nestjs/common';

import { canMutateGlobalBrand } from './admin-geo-scope';
import type { AdminScopeService } from './admin-scope.service';

/**
 * #5301: founder decision of 2 Nov 2026 (batch item 1, option A). A setting
 * that applies to every country is changed only by an admin with worldwide
 * scope; a country team sees it read-only. The settings are the referral
 * offer card (`PATCH /point/admin-referral-programme`), a paid product's
 * access mode (`PATCH /admin/product-access/:product`) and the credit-score
 * set-up (`PUT /admin/credit-scores/config`).
 *
 * The rule is the Fee structure page's: `canMutateGlobal` on the admin side,
 * `canMutateGlobalBrand` here. Head office and a region lead pass; a country
 * scope is refused. The code is on the client allowlist
 * (`feature-error-codes.ts`), and the admin shows the message as written.
 *
 * Fails closed: with no scope service the write is refused rather than read
 * as head office, and a scope read that throws stops the write.
 */
const GLOBAL_SETTING_COUNTRY_SCOPED = 'GLOBAL_SETTING_COUNTRY_SCOPED';

export async function requireGlobalSettingWrite(
  adminScope: Pick<AdminScopeService, 'resolveFromRequest'> | undefined,
  req: Parameters<AdminScopeService['resolveFromRequest']>[0],
): Promise<void> {
  if (!adminScope) {
    throw new ForbiddenException({
      message: 'This setting cannot be changed right now. Nothing was saved.',
    });
  }
  const access = await adminScope.resolveFromRequest(req);
  if (canMutateGlobalBrand(access.scope.kind)) return;
  throw new ForbiddenException({
    code: GLOBAL_SETTING_COUNTRY_SCOPED,
    message:
      'This setting applies to every country, so a country team cannot change it. Nothing was saved.',
  });
}
