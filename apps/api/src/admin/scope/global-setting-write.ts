import { ForbiddenException } from '@nestjs/common';

import { ADMIN_GEO_OUT_OF_SCOPE, type AdminGeoAccess } from './admin-geo-scope';
import type { AdminScopeService } from './admin-scope.service';

/**
 * #5301 and #5326: founder decisions of 2 Nov 2026. A setting that applies to
 * every country is changed by head office only; a region lead and a country
 * team see it read only. The settings are the referral offer card
 * (`PATCH /point/admin-referral-programme`), a paid product's access mode
 * (`PATCH /admin/product-access/:product`) and the credit-score set-up
 * (`PUT /admin/credit-scores/config`).
 *
 * #5366 (founder decision, 3 Nov 2026): the Fee structure's referral bonus
 * (`referral_bonus_percent` on `PATCH /admin/update-fee-rate/:id`) too, since
 * the referral offer falls back to it, and so creating the fee record through
 * that save, since a new record carries a referral bonus. Every other Fee
 * structure field keeps that page's rule: `canMutateGlobalBrand` (and
 * `canMutateGlobal` on the admin side) still lets a region lead through
 * there. The code is on the client allowlist (`feature-error-codes.ts`), and
 * the admin shows the message as written.
 *
 * #5650: adding a country (`POST /admin/countries`) too. It names one country,
 * but a country shows in every market's cockpit and the create adds it to the
 * Southeast Asia region, so every region lead assigned to that region gains
 * it. Same refusal and code, from `requireGlobalSettingWrite` in the handler.
 *
 * Fails closed: with no scope service the write is refused rather than read
 * as head office, and a scope read that throws stops the write.
 */
const GLOBAL_SETTING_COUNTRY_SCOPED = 'GLOBAL_SETTING_COUNTRY_SCOPED';

/** What the refusal says unless the caller gives a more precise reason. */
const ONLY_HEAD_OFFICE =
  'This setting applies to every country, so only head office can change it. Nothing was saved.';

/**
 * The refusal itself, for a caller that already holds the admin's scope (the
 * Fee structure save, #5366): head office goes ahead, anyone else gets 403
 * with the same code. `message` lets that caller give a more precise reason,
 * such as a fee record that holds no referral bonus yet.
 */
export function assertGlobalSettingWrite(
  access: Pick<AdminGeoAccess, 'scope'> | null | undefined,
  message = ONLY_HEAD_OFFICE,
): void {
  if (!access) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
  if (access.scope.kind === 'hq') return;
  throw new ForbiddenException({
    code: GLOBAL_SETTING_COUNTRY_SCOPED,
    message,
  });
}

export async function requireGlobalSettingWrite(
  adminScope: Pick<AdminScopeService, 'resolveFromRequest'> | undefined,
  req: Parameters<AdminScopeService['resolveFromRequest']>[0],
): Promise<void> {
  if (!adminScope) {
    throw new ForbiddenException({
      message: 'This setting cannot be changed right now. Nothing was saved.',
    });
  }
  assertGlobalSettingWrite(await adminScope.resolveFromRequest(req));
}
