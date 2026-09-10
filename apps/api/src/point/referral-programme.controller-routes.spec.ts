import { GUARDS_METADATA } from '@nestjs/common/constants';

import { PointController } from './point.controller';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';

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
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['superadmin']);
  });
});
