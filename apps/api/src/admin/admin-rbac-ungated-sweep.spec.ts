import 'reflect-metadata';
import { ROLES_KEY } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminController } from './admin.controller';
import { AuthController } from 'src/auth/auth.controller';
import { WithdrawController } from 'src/withdraw/withdraw.controller';
import { OfferController } from 'src/offer/offer.controller';
import { InvolveController } from 'src/involve/involve.controller';
import { GoogleDriveController } from 'src/google-drive/google-drive.controller';
import { CommissionsXtraSyncController } from 'src/involve-xtra/commissions-xtra-sync.controller';
import { TasksController } from 'src/tasks/tasks.controller';

const GUARDS = '__guards__';
const rolesOnMethod = (C: unknown, m: string): string[] => {
  const proto = (C as { prototype: Record<string, unknown> }).prototype;
  return (Reflect.getMetadata(ROLES_KEY, proto[m] as object) as string[]) ?? [];
};
const rolesOnClass = (C: unknown): string[] =>
  (Reflect.getMetadata(ROLES_KEY, C as object) as string[]) ?? [];
const classGuards = (C: unknown): unknown[] =>
  (Reflect.getMetadata(GUARDS, C as object) as unknown[]) ?? [];
const methodGuards = (C: unknown, m: string): unknown[] => {
  const proto = (C as { prototype: Record<string, unknown> }).prototype;
  return (Reflect.getMetadata(GUARDS, proto[m] as object) as unknown[]) ?? [];
};

/**
 * Nest runs controller-scoped AND method-scoped guards, so a route is protected
 * if either level supplies the guard. Asserting only on method metadata would
 * report a class-guarded controller (e.g. AdminController) as unprotected.
 */
const effectiveGuards = (C: unknown, m: string): unknown[] => [
  ...classGuards(C),
  ...methodGuards(C, m),
];

/**
 * `Reflector.getAllAndOverride([handler, class])` takes the handler's roles when
 * present and falls back to the class's, so mirror that precedence here.
 */
const effectiveRoles = (C: unknown, m: string): string[] => {
  const own = rolesOnMethod(C, m);
  return own.length > 0 ? own : rolesOnClass(C);
};

/**
 * S3 sweep — the WRITE half of the routes that carried `AuthAdminGuard` with no
 * `@Roles(...)`. `RolesGuard` fails open on an empty requirement
 * (roles.guard.ts:33), so each of these was reachable by any authenticated
 * admin down to `viewer`.
 *
 * Tiering rule applied throughout, derived from the tiers already in the
 * codebase rather than invented here:
 *   viewer     — reads, including POSTs that only query (a body-carrying GET)
 *   support    — customer-support writes that move no money
 *   approver   — writes that touch money, payout details, or account identity
 *   superadmin — writes that change platform-wide economics, affiliate config,
 *                or mint value
 */
describe('S3 sweep — ungated admin WRITE routes now declare a tier', () => {
  const expectTier = (C: unknown, method: string, tier: string) => {
    expect(effectiveGuards(C, method)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(effectiveRoles(C, method)).toContain(tier);
  };

  describe('POSTs that only read are viewer-readable', () => {
    it.each([
      [AdminController, 'getConversionInWithdraw'],
      [AdminController, 'listMyCashbackUsers'],
      [WithdrawController, 'checkWithdrawGGCAdmin'],
      [WithdrawController, 'checkWithdrawMyCashbackAdmin'],
      [WithdrawController, 'listCheckWithdrawAdmin'],
    ] as Array<[unknown, string]>)('%#: %s is viewer', (C, method) => {
      expectTier(C, method, 'viewer');
    });

    // Returns only `{ exists: boolean }` — an existence oracle, no PII.
    it('AuthController.loginAi is viewer', () => {
      expectTier(AuthController, 'loginAi', 'viewer');
    });
  });

  /**
   * `sendUserContactOtp` -> `verifyUserContactOtp` -> `updateWithdrawUser` is
   * ONE flow that rewrites a customer's email/mobile. The OTP is delivered to
   * the *new* address, so it does not constrain an admin who supplied that
   * address: the flow is an account-takeover primitive, and takeover leads to
   * the withdraw path. All three carry the same tier — splitting them would
   * leave a tier that can start the flow but not finish it.
   */
  describe('the contact-change flow requires approver, as one unit', () => {
    it.each([
      ['sendUserContactOtp'],
      ['verifyUserContactOtp'],
      ['updateWithdrawUser'],
    ])('%s is approver', (method) => {
      expectTier(WithdrawController, method, 'approver');
    });
  });

  // archiveCoupon (DELETE /offer/coupons/:id) in this same controller already
  // requires approver. Editing a coupon must not be cheaper than deleting one.
  it('OfferController.updateCoupon matches archiveCoupon at approver', () => {
    expectTier(OfferController, 'updateCoupon', 'approver');
    expect(rolesOnMethod(OfferController, 'archiveCoupon')).toContain(
      'approver',
    );
  });

  describe('affiliate configuration requires superadmin', () => {
    it.each([['syncCampaigns'], ['syncShops']])('Xtra %s', (method) => {
      expectTier(CommissionsXtraSyncController, method, 'superadmin');
    });

    it.each([['update'], ['remove']])('Involve %s', (method) => {
      expectTier(InvolveController, method, 'superadmin');
    });
  });

  /**
   * GoogleDriveController pushes bytes to Drive, outside the sanctioned R2 +
   * Image Resizing pipeline. Its own header comment records that no frontend
   * calls it (0 references), so a class-level superadmin costs nothing and
   * closes all seven routes at once.
   */
  it('GoogleDriveController is superadmin at the class level', () => {
    expect(classGuards(GoogleDriveController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnClass(GoogleDriveController)).toContain('superadmin');
  });

  /**
   * TasksController's routes are GETs that MUTATE — they are break-glass
   * triggers for the scheduled jobs, including the monthly rank payout
   * (update-conversions-reward) and conversion payment status
   * (update-conversions-paid-to-approved).
   *
   * `isFirebaseCronSecret` is not a second gate: the controller's own header
   * records that FIREBASE_API_KEY is a PUBLIC client key, which is why the
   * routes were put behind an admin JWT in the first place. That JWT was the
   * only real control, and RolesGuard failing open meant every tier down to
   * viewer could fire these jobs.
   *
   * superadmin matches CommissionsXtraSyncController, the other break-glass
   * trigger surface.
   */
  it('TasksController is superadmin at the class level', () => {
    expect(classGuards(TasksController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnClass(TasksController)).toContain('superadmin');
  });

  it.each([
    ['addConversionReward'],
    ['changeConversionPaid'],
    ['updateConversions'],
    ['updateOffers'],
    ['updatePoints'],
    ['updateStatusConversionIsPending'],
    ['getSpacialPointNextRound'],
    ['reconcileConversions'],
  ])('TasksController.%s inherits superadmin', (method) => {
    expect(effectiveRoles(TasksController, method)).toContain('superadmin');
    expect(effectiveRoles(TasksController, method)).not.toContain('viewer');
  });
});
