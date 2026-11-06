import { GUARDS_METADATA } from '@nestjs/common/constants';

import { PointController } from './point.controller';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';

/**
 * Who may read and who may write the words on the referral card.
 *
 * The read is deliberately open: the card renders before anyone signs in, and
 * it returns nothing but the offer a member is about to be shown anyway. The
 * WRITE is superadmin, because these sentences are quoted to members as the
 * terms of a payout — the same bar the percentage itself sits behind.
 *
 * Pinned by metadata rather than by an HTTP round trip because the failure this
 * guards against is a guard being dropped in a refactor, which reads as a
 * one-line diff and shows up nowhere else.
 */
describe('referral programme routes > who can reach them', () => {
  it('serves the card copy to a signed-out reader', () => {
    const method = PointController.prototype.getReferralProgramme;
    expect(Reflect.getMetadata(GUARDS_METADATA, method)).toBeUndefined();
  });

  it('keeps the admin read behind an authenticated admin session', () => {
    const method = PointController.prototype.getReferralProgrammeForAdmin;
    expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['superadmin']);
  });

  it('keeps the write at superadmin, like the percentage it describes', () => {
    const method = PointController.prototype.saveReferralProgramme;
    expect(Reflect.getMetadata(GUARDS_METADATA, method)).toEqual([
      AuthAdminGuard,
      RolesGuard,
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['superadmin']);
  });

  /*
   * #3960 round 2 delta N2: since a Pause or Resume with a reason writes a
   * row even when the hold does not move, the save is rate limited, so a
   * loop cannot bury the real flips. No other admin write in this controller
   * has a limit, so it takes the admin endpoint skill's standard one (10 a
   * minute per client, after the admin guards).
   */
  it('rate limits the write at the standard admin limit, after the admin guards (#3960)', () => {
    const method = PointController.prototype.saveReferralProgramme;
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, method)).toEqual({
      windowMs: 60_000,
      max: 10,
    });
  });
});
