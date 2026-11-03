import { ForbiddenException } from '@nestjs/common';

import type { AdminScopeService } from './admin-scope.service';

/**
 * #5301 and #5326: founder decisions of 2 Nov 2026. A setting that applies to
 * every country is changed by head office only; a region lead and a country
 * team see it read only. The settings are the referral offer card
 * (`PATCH /point/admin-referral-programme`), a paid product's access mode
 * (`PATCH /admin/product-access/:product`) and the credit-score set-up
 * (`PUT /admin/credit-scores/config`).
 *
 * This is not the Fee structure page's rule: `canMutateGlobalBrand` (and
 * `canMutateGlobal` on the admin side) still lets a region lead through
 * there. The code is on the client allowlist (`feature-error-codes.ts`), and
 * the admin shows the message as written.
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
  if (access.scope.kind === 'hq') return;
  throw new ForbiddenException({
    code: GLOBAL_SETTING_COUNTRY_SCOPED,
    message:
      'This setting applies to every country, so only head office can change it. Nothing was saved.',
  });
}
