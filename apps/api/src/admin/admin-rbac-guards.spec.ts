import 'reflect-metadata';
import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AdminController } from './admin.controller';
import { ROLES_KEY } from './roles.decorator';
import { IS_PUBLIC_KEY } from './public.decorator';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { RolesGuard } from './roles.guard';
import { WalletsController } from './wallets/wallets.controller';
import { WithdrawController } from 'src/withdraw/withdraw.controller';
import { AdminPointGrantController } from 'src/point/admin-point-grant.controller';
import { PointController } from 'src/point/point.controller';
import { OfferController } from 'src/offer/offer.controller';
import { AdminProductAccessController } from 'src/product-access/admin-product-access.controller';
import { RateLimitGuard, RATE_LIMIT_KEY } from 'src/auth/rate-limit.guard';
import { MemberLookupController } from './member-lookup/member-lookup.controller';
import { AdminLookupController } from './lookup/admin-lookup.controller';
import { UniversalSearchController } from './universal-search/universal-search.controller';
import { HQ_ACCESS } from './scope/admin-geo-scope';
import { AdminSupportAiController } from 'src/support-ai/admin-support-ai.controller';
import { AdminSupportInboxController } from 'src/support-inbox/admin-support-inbox.controller';
import { AdminSupportInboxNotesController } from 'src/support-inbox/admin-support-inbox-notes.controller';
import { CreditScoresController } from './credit-scores/credit-scores.controller';
import { MembershipController } from './membership/membership.controller';
import { ReferralsController } from './referrals/referrals.controller';
import { WithdrawFeeCouponsController } from './withdraw-fee-coupons/withdraw-fee-coupons.controller';
import { AdminMarketAvailabilityController } from 'src/market-availability/admin-market-availability.controller';
import { FindCampaignController } from './find-campaign/find-campaign.controller';
import { BrandMatchController } from './brand-match/brand-match.controller';
import { BrandJoinController } from './brand-grouping/brand-join.controller';
import { BrandGroupingController } from './brand-grouping/brand-grouping.controller';
import { CategoryOrderController } from './category-order/category-order.controller';
import { SearchController } from './search/search.controller';
import { DiscoverController } from './discover/discover.controller';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { ADMIN_MCP_READ_KEY, ADMIN_MCP_WRITE_KEY } from './admin-mcp-write';
import { BrandController } from 'src/brand/brand.controller';
import { AdminCountriesWithRegionsController } from 'src/countries/admin-countries-with-regions.controller';
import { BrandPagesController } from './brand-pages/brand-pages.controller';
import { AdminCatalogController } from 'src/catalog/catalog.controller';
import { AdminGoGoPassController } from './gogopass/admin-gogopass.controller';
import { MemberMergeController } from './member-merge/member-merge.controller';
import { MemberMergeSwitchGuard } from './member-merge/member-merge-switch';
import { RewardGiveController } from './rewards/reward-give.controller';
import { MONEY_APPROVAL_KEY } from './money-approval';
import { AdminEmailsController } from 'src/notification-campaign/admin-emails.controller';
import { NotificationCampaignAdminController } from 'src/notification-campaign/notification-campaign-admin.controller';
import { MemberActivityController } from './member-activity/member-activity.controller';
import { AdminEmailCountsController } from 'src/notification-campaign/admin-email-counts.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { MemberSummaryController } from './member-summary/member-summary.controller';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import {
  AdminProblemReportsController,
  PROBLEM_REPORT_RATE_LIMIT,
} from 'src/problem-report/admin-problem-reports.controller';
import { thrownBy } from 'src/test-support/thrown-by';

/**
 * Pins the admin-controller authorization contract so a future edit that drops
 * a guard fails CI instead of silently re-opening a route. (Phase 0 RBAC fix.)
 */
const proto = AdminController.prototype as unknown as Record<string, unknown>;
const GUARDS_METADATA = '__guards__';

function rolesOf(method: string): string[] {
  return (
    (Reflect.getMetadata(ROLES_KEY, proto[method] as object) as string[]) ?? []
  );
}
function permissionsOf(method: string): string[] {
  return (
    (Reflect.getMetadata(
      PERMISSIONS_KEY,
      proto[method] as object,
    ) as string[]) ?? []
  );
}
function isPublic(method: string): boolean {
  return Reflect.getMetadata(IS_PUBLIC_KEY, proto[method] as object) === true;
}

describe('AdminController RBAC wiring', () => {
  it('protects the controller class with AuthAdminGuard by default (fail-closed)', () => {
    const guards =
      (Reflect.getMetadata(GUARDS_METADATA, AdminController) as unknown[]) ??
      [];
    expect(guards).toContain(AuthAdminGuard);
  });

  describe("superadmin-only routes require @Roles('superadmin')", () => {
    for (const method of ['update', 'remove', 'register']) {
      it(`${method}`, () => {
        expect(rolesOf(method)).toContain('superadmin');
      });
    }

    it('invite stays approver+ so region leads can mint country users', () => {
      expect(rolesOf('invite')).toContain('approver');
      expect(rolesOf('invite')).not.toContain('superadmin');
    });

    // #5438 slice 3: accepting a held partner currency saves the caps, so it
    // takes the program save's tier: superadmin, no catalog permission (a
    // custom role cannot pass it), not on the Admin MCP, AuthAdminGuard on
    // the handler as `update-offer/:id` has it.
    it('acceptOfferPartnerCurrency is superadmin only, off the MCP (#5438)', () => {
      expect(rolesOf('acceptOfferPartnerCurrency')).toEqual(['superadmin']);
      expect(permissionsOf('acceptOfferPartnerCurrency')).toEqual([]);
      expect(
        Reflect.getMetadata(
          ADMIN_MCP_WRITE_KEY,
          proto.acceptOfferPartnerCurrency as object,
        ),
      ).toBeUndefined();
      expect(isPublic('acceptOfferPartnerCurrency')).toBe(false);
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          proto.acceptOfferPartnerCurrency as object,
        ),
      ).toContain(AuthAdminGuard);
    });

    it.each(['createRole', 'updateRole', 'deleteRole'])(
      '%s is superadmin + adminUsers:manage (#4262)',
      (method) => {
        expect(rolesOf(method)).toContain('superadmin');
        expect(permissionsOf(method)).toContain('adminUsers:manage');
      },
    );
  });

  describe('public routes are @Public (token/credential authenticated, no admin JWT)', () => {
    for (const method of [
      'login',
      'acceptInvite',
      'forgotPassword',
      'resetPassword',
    ]) {
      it(`${method}`, () => {
        expect(isPublic(method)).toBe(true);
      });
    }
  });
});

/**
 * #3113 slice C — founder decision Q1 (2026-10-03): only the Accountant role
 * (`withdraw:approve`) approves withdrawals and money grants. Owner/superadmin
 * and the Admin tier lose that right once WITHDRAW_APPROVAL_ACCOUNTANT_ONLY is
 * the literal '1'; unset or any other value keeps today's rank-based gates.
 *
 * Runs the REAL RolesGuard against the REAL route metadata, so dropping the
 * decorator from a route — or the guard reverting to rank-before-permission —
 * fails here.
 */
describe('#3113 accountant-only money approval', () => {
  const FLAG = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
  const savedFlag = process.env[FLAG];
  afterEach(() => {
    if (savedFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = savedFlag;
  });

  type Routed = { prototype: object };
  const MONEY_ROUTES: Array<[string, Routed, string]> = [
    ['PATCH /withdraw/:id/approve', WithdrawController, 'approveWithdraw'],
    ['PATCH /withdraw/:id/mark-paid', WithdrawController, 'markPaid'],
    [
      'PATCH /withdraw/admin/add-reward-conversion',
      WithdrawController,
      'adminAddRewardConversion',
    ],
    [
      'POST /withdraw/create-conversion-reward',
      WithdrawController,
      'createConversionReward',
    ],
    [
      'POST /withdraw/distribute-quest-rank',
      WithdrawController,
      'distributeQuestRank',
    ],
    ['POST /point/admin-create-point', PointController, 'adminCreatePoint'],
    ['POST /point/admin-point-grants', AdminPointGrantController, 'create'],
    [
      'POST /point/admin-point-grants/:id/approve',
      AdminPointGrantController,
      'approve',
    ],
    ['POST /admin/wallets/:userId/adjust', WalletsController, 'adjust'],
    ['POST /admin/rewards/give', RewardGiveController, 'give'],
    [
      'POST /admin/rewards/scheduled/:id/cancel',
      RewardGiveController,
      'cancel',
    ],
    ['POST /admin/rewards/key-release', RewardGiveController, 'releaseKey'],
  ];

  /** Routes where only some bodies move money; the handler makes the call. */
  const BODY_DEPENDENT_ROUTES: Array<[string, Routed, string]> = [
    [
      'PATCH /admin/update-request-withdraw',
      AdminController,
      'updateRequestWithdraw',
    ],
    [
      'POST /admin/wallets/cashback-request/:conversionId',
      WalletsController,
      'resolveCashbackRequest',
    ],
  ];

  function contextFor(
    controller: Routed,
    method: string,
    user: Record<string, unknown>,
  ): { ctx: ExecutionContext; request: Record<string, unknown> } {
    const request: Record<string, unknown> = { user };
    const handler = (controller.prototype as Record<string, unknown>)[
      method
    ] as () => unknown;
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => handler,
      getClass: () => controller,
    } as unknown as ExecutionContext;
    return { ctx, request };
  }

  const guard = new RolesGuard(new Reflector());
  const superadmin = { sub: 'owner-1', role: 'superadmin' };
  const superAdminUiVocab = { sub: 'owner-2', role: 'super_admin' };
  const adminTier = { sub: 'admin-1', role: 'approver' };
  const accountant = { sub: 'acct-1', role: 'accountant' };

  const run = (controller: Routed, method: string, user: object) => {
    const { ctx } = contextFor(controller, method, { ...user });
    return guard.canActivate(ctx);
  };

  describe("flag on (literal '1')", () => {
    beforeEach(() => {
      process.env[FLAG] = '1';
    });

    it.each(MONEY_ROUTES)(
      '%s: superadmin without withdraw:approve gets 403',
      (_label, controller, method) => {
        for (const user of [superadmin, superAdminUiVocab]) {
          expect(() => run(controller, method, user)).toThrow(
            ForbiddenException,
          );
        }
      },
    );

    it.each(MONEY_ROUTES)(
      '%s: the Admin tier without withdraw:approve gets 403',
      (_label, controller, method) => {
        expect(() => run(controller, method, adminTier)).toThrow(
          ForbiddenException,
        );
      },
    );

    it.each(MONEY_ROUTES)(
      '%s: the Accountant passes',
      (_label, controller, method) => {
        expect(run(controller, method, accountant)).toBe(true);
      },
    );

    it('names the Accountant role in the 403 without echoing the caller role', () => {
      const error = thrownBy(() =>
        run(WithdrawController, 'approveWithdraw', superadmin),
      );
      expect(error).toBeInstanceOf(ForbiddenException);
      const message = (error as ForbiddenException).message;
      expect(message).toMatch(/Accountant role/);
      expect(message).not.toMatch(/superadmin/i);
    });
  });

  describe('flag off: today’s behaviour exactly', () => {
    it.each([
      ['unset', undefined],
      ['empty', ''],
      ['"0"', '0'],
      ['"true"', 'true'],
      ['" 1" (padded)', ' 1'],
      ['"1 " (padded)', '1 '],
    ])('%s keeps superadmin approval on every money route', (_l, value) => {
      if (value === undefined) delete process.env[FLAG];
      else process.env[FLAG] = value;
      for (const [, controller, method] of MONEY_ROUTES) {
        expect(run(controller, method, superadmin)).toBe(true);
      }
    });

    it.each(MONEY_ROUTES)(
      '%s: the Accountant can already act before the flip',
      (_label, controller, method) => {
        delete process.env[FLAG];
        expect(run(controller, method, accountant)).toBe(true);
      },
    );

    it('keeps the Admin tier on approve/mark-paid and off the superadmin grants', () => {
      delete process.env[FLAG];
      expect(run(WithdrawController, 'approveWithdraw', adminTier)).toBe(true);
      expect(run(WithdrawController, 'markPaid', adminTier)).toBe(true);
      expect(() => run(WalletsController, 'adjust', adminTier)).toThrow(
        ForbiddenException,
      );
      expect(() =>
        run(WithdrawController, 'createConversionReward', adminTier),
      ).toThrow(ForbiddenException);
    });
  });

  describe('body-dependent money routes', () => {
    it.each(BODY_DEPENDENT_ROUTES)(
      '%s: the guard still admits superadmin with the flag on (the handler decides)',
      (_label, controller, method) => {
        process.env[FLAG] = '1';
        expect(run(controller, method, superadmin)).toBe(true);
        expect(run(controller, method, accountant)).toBe(true);
      },
    );

    const updateRequestWithdraw = (
      AdminController.prototype as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >
    ).updateRequestWithdraw;

    async function callUpdateRequestWithdraw(
      user: object,
      status: string,
    ): Promise<{ result: Promise<unknown>; service: jest.Mock }> {
      const { ctx, request } = contextFor(
        AdminController,
        'updateRequestWithdraw',
        { ...user },
      );
      await guard.canActivate(ctx);
      const service = jest.fn().mockResolvedValue({ ok: true });
      const self = { adminService: { updateRequestWithdraw: service } };
      const result = updateRequestWithdraw.call(
        self,
        undefined,
        { id: '507f1f77bcf86cd799439011', status },
        request,
      );
      return { result, service };
    }

    // `returned` (#3113) releases money that was already paid out back to the
    // member's Available balance, so it is a money approval like approved/paid.
    const MONEY_STATUSES = ['approved', 'paid', 'returned', ' Returned '];

    it.each(MONEY_STATUSES)(
      'PATCH /admin/update-request-withdraw → %p: superadmin gets 403 with the flag on and nothing is written',
      async (status) => {
        process.env[FLAG] = '1';
        const { result, service } = await callUpdateRequestWithdraw(
          superadmin,
          status,
        );
        await expect(result).rejects.toBeInstanceOf(ForbiddenException);
        expect(service).not.toHaveBeenCalled();
      },
    );

    it.each(MONEY_STATUSES)(
      'PATCH /admin/update-request-withdraw → %p: the Admin tier gets 403 with the flag on and nothing is written',
      async (status) => {
        process.env[FLAG] = '1';
        const { result, service } = await callUpdateRequestWithdraw(
          adminTier,
          status,
        );
        await expect(result).rejects.toBeInstanceOf(ForbiddenException);
        expect(service).not.toHaveBeenCalled();
      },
    );

    it.each(MONEY_STATUSES)(
      'PATCH /admin/update-request-withdraw → %p: superadmin is allowed with the flag off',
      async (status) => {
        delete process.env[FLAG];
        const { result, service } = await callUpdateRequestWithdraw(
          superadmin,
          status,
        );
        await expect(result).resolves.toEqual({ ok: true });
        expect(service).toHaveBeenCalledTimes(1);
      },
    );

    it.each(MONEY_STATUSES)(
      'PATCH /admin/update-request-withdraw → %p: the Admin tier keeps today’s access with the flag off',
      async (status) => {
        delete process.env[FLAG];
        const { result, service } = await callUpdateRequestWithdraw(
          adminTier,
          status,
        );
        await expect(result).resolves.toEqual({ ok: true });
        expect(service).toHaveBeenCalledTimes(1);
      },
    );

    it.each([...MONEY_STATUSES, 'rejected'])(
      'PATCH /admin/update-request-withdraw → %p: the Accountant is allowed with the flag on',
      async (status) => {
        process.env[FLAG] = '1';
        const { result, service } = await callUpdateRequestWithdraw(
          accountant,
          status,
        );
        await expect(result).resolves.toEqual({ ok: true });
        expect(service).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['rejected', 'awaiting_payout_details', 'pending'])(
      'PATCH /admin/update-request-withdraw → %s: non-approval work stays with the Admin tier when the flag is on',
      async (status) => {
        process.env[FLAG] = '1';
        const { result, service } = await callUpdateRequestWithdraw(
          adminTier,
          status,
        );
        await expect(result).resolves.toEqual({ ok: true });
        expect(service).toHaveBeenCalledTimes(1);
      },
    );

    it('fails closed when the handler runs without the guard having vouched for the caller', async () => {
      process.env[FLAG] = '1';
      const service = jest.fn();
      await expect(
        updateRequestWithdraw.call(
          { adminService: { updateRequestWithdraw: service } },
          undefined,
          { id: '507f1f77bcf86cd799439011', status: 'approved' },
          { user: { ...accountant } },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(service).not.toHaveBeenCalled();
    });

    const resolveCashbackRequest = (
      WalletsController.prototype as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >
    ).resolveCashbackRequest;

    async function callResolveCashback(user: object, action: string) {
      const { ctx, request } = contextFor(
        WalletsController,
        'resolveCashbackRequest',
        { ...user },
      );
      await guard.canActivate(ctx);
      const service = jest.fn().mockResolvedValue({ ok: true });
      const self = {
        walletsService: { resolveCashbackRequest: service },
        resolveAccess: () => Promise.resolve(undefined),
      };
      const result = resolveCashbackRequest.call(
        self,
        '507f1f77bcf86cd799439011',
        { action },
        request,
      );
      return { result, service };
    }

    it('POST cashback-request approve: superadmin gets 403 with the flag on', async () => {
      process.env[FLAG] = '1';
      const { result, service } = await callResolveCashback(
        superadmin,
        'approve',
      );
      await expect(result).rejects.toBeInstanceOf(ForbiddenException);
      expect(service).not.toHaveBeenCalled();
    });

    it('POST cashback-request reject stays with superadmin when the flag is on', async () => {
      process.env[FLAG] = '1';
      const { result, service } = await callResolveCashback(
        superadmin,
        'reject',
      );
      await expect(result).resolves.toEqual({ ok: true });
      expect(service).toHaveBeenCalledTimes(1);
    });

    it('POST cashback-request approve: the Accountant is allowed with the flag on, superadmin with it off', async () => {
      process.env[FLAG] = '1';
      const acct = await callResolveCashback(accountant, 'approve');
      await expect(acct.result).resolves.toEqual({ ok: true });
      delete process.env[FLAG];
      const owner = await callResolveCashback(superadmin, 'approve');
      await expect(owner.result).resolves.toEqual({ ok: true });
    });
  });

  describe('least privilege for the Accountant outside money approval', () => {
    it.each([undefined, '1'])(
      'flag %s: cannot reach the contact-rewrite flow that shares withdraw:approve',
      (value) => {
        if (value === undefined) delete process.env[FLAG];
        else process.env[FLAG] = value;
        expect(() =>
          run(WithdrawController, 'updateWithdrawUser', accountant),
        ).toThrow(ForbiddenException);
        expect(() =>
          run(WithdrawController, 'createRewardList', accountant),
        ).toThrow(ForbiddenException);
      },
    );

    it('cannot assign admin roles', () => {
      expect(() => run(AdminController, 'update', accountant)).toThrow(
        ForbiddenException,
      );
    });

    it('reads like a viewer', () => {
      expect(run(WalletsController, 'findOne', accountant)).toBe(true);
    });
  });
});

/**
 * #4066 (D20, decided 25 Oct 2026): the admin "Delete personal data" route
 * schedules a member's account deletion. Super Admin only, checked with the
 * REAL RolesGuard on the REAL route metadata, so dropping the decorator
 * fails here.
 */
describe('POST /withdraw/delete-user-data is Super Admin only (#4066)', () => {
  const guard = new RolesGuard(new Reflector());
  const handler = () =>
    (WithdrawController.prototype as unknown as Record<string, object>)
      .deleteUserData;
  const run = (user: Record<string, unknown>) => {
    const request: Record<string, unknown> = { user };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: handler,
      getClass: () => WithdrawController,
    } as unknown as ExecutionContext;
    return guard.canActivate(ctx);
  };

  it('carries AuthAdminGuard and RolesGuard on the route', () => {
    expect(handler()).toBeDefined();
    const guards =
      (Reflect.getMetadata(GUARDS_METADATA, handler()) as unknown[]) ?? [];
    expect(guards).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it('lets a Super Admin through', () => {
    expect(run({ sub: 'owner-1', role: 'superadmin' })).toBe(true);
  });

  it.each(['approver', 'support', 'viewer', 'accountant'])(
    'refuses %s',
    (role) => {
      expect(() => run({ sub: `${role}-1`, role })).toThrow(ForbiddenException);
    },
  );
});

/**
 * #4363 (BE-05): GET /admin/members/lookup is support and up, plus the
 * built-in Accountant. The REAL RolesGuard on the REAL route metadata admits
 * every built-in rank at `viewer` and refuses a custom role (there is no
 * permission list to pass with); the REAL handler then refuses `viewer`, and a
 * session with no role, before the scope, the read or the log.
 */
describe('GET /admin/members/lookup is support and up, plus the Accountant (#4363)', () => {
  const FLAG = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
  const savedFlag = process.env[FLAG];
  afterEach(() => {
    if (savedFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = savedFlag;
  });

  const guard = new RolesGuard(new Reflector());

  async function attempt(user: Record<string, unknown>) {
    const request: Record<string, unknown> = { user };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => MemberLookupController.prototype.lookup,
      getClass: () => MemberLookupController,
    } as unknown as ExecutionContext;
    await guard.canActivate(ctx);
    const lookup = jest.fn().mockResolvedValue({
      response: { member: null, ambiguous: false },
      matchedIds: [],
    });
    const resolveFromRequest = jest.fn().mockResolvedValue(HQ_ACCESS);
    const appendRead = jest.fn().mockResolvedValue(undefined);
    const controller = new MemberLookupController(
      { lookup } as never,
      { appendRead } as never,
      { resolveFromRequest } as never,
    );
    const result = controller.lookup(
      { q: 'somchai@example.com' },
      request as never,
    );
    return { result, lookup, resolveFromRequest, appendRead };
  }

  it('carries AuthAdminGuard, RolesGuard and RateLimitGuard', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MemberLookupController),
    ).toEqual([AuthAdminGuard, RolesGuard, RateLimitGuard]);
  });

  it.each([
    'superadmin',
    'super_admin',
    'approver',
    'admin',
    'support',
    'editor',
    'accountant',
  ])('admits %s', async (role) => {
    const { result, lookup } = await attempt({ sub: `${role}-1`, role });
    await expect(result).resolves.toEqual({ member: null, ambiguous: false });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['viewer', { sub: 'viewer-1', role: 'viewer' }],
    ['a session with no role', { sub: 'legacy-1' }],
  ])(
    'refuses %s in the handler, before the scope, the read or the log',
    async (_label, user) => {
      const { result, lookup, resolveFromRequest, appendRead } =
        await attempt(user);
      await expect(result).rejects.toBeInstanceOf(ForbiddenException);
      expect(resolveFromRequest).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(appendRead).not.toHaveBeenCalled();
    },
  );

  it.each(['ops_custom', 'custom-role-1'])(
    'refuses the custom role %s at the guard, whatever it holds',
    async (role) => {
      await expect(
        attempt({
          sub: `${role}-1`,
          role,
          permissions: ['users:view', 'withdraw:approve'],
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it.each([undefined, '1'])(
    'admits the Accountant whatever WITHDRAW_APPROVAL_ACCOUNTANT_ONLY is (%p)',
    async (value) => {
      if (value === undefined) delete process.env[FLAG];
      else process.env[FLAG] = value;
      const { result } = await attempt({ sub: 'acct-1', role: 'accountant' });
      await expect(result).resolves.toEqual({ member: null, ambiguous: false });
    },
  );
});

/**
 * #4361 (BE-02): a list summary takes its list's guards. Checked with the REAL
 * RolesGuard on the REAL route metadata, so a summary is never wider (or
 * narrower) than the rows it counts.
 */
describe('BE-02 list summaries carry their list guards (#4361)', () => {
  type Routed = { prototype: object };
  const SUMMARIES: Array<[string, Routed, string, string]> = [
    [
      'GET /admin/referral-payouts/summary',
      ReferralsController,
      'listPayoutsSummary',
      'listPayouts',
    ],
    [
      'GET /admin/credit-scores/summary',
      CreditScoresController,
      'summary',
      'findAll',
    ],
    [
      'GET /admin/customer-inbox/summary',
      AdminSupportInboxController,
      'summary',
      'list',
    ],
    [
      'GET /admin/list-mycashback-users/summary',
      AdminController,
      'listMyCashbackUsersSummary',
      'listMyCashbackUsersGet',
    ],
    [
      'GET /admin/product-access/summary',
      AdminProductAccessController,
      'summary',
      'list',
    ],
    [
      'GET /admin/withdraw-fee-coupons/summary',
      WithdrawFeeCouponsController,
      'summary',
      'list',
    ],
    [
      'GET /admin/market-availability/summary',
      AdminMarketAvailabilityController,
      'summary',
      'read',
    ],
    [
      'GET /admin/conversion-all/summary',
      AdminController,
      'getConversionAllSummary',
      'getConversionAll',
    ],
  ];
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (controller: Routed, method: string) =>
    (controller.prototype as Record<string, object>)[method];
  const run = (
    controller: Routed,
    method: string,
    user: Record<string, unknown>,
  ) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(controller, method),
      getClass: () => controller,
    } as unknown as ExecutionContext);

  it.each(SUMMARIES)(
    '%s declares the same roles, permission and guards as its list',
    (_label, controller, summary, list) => {
      expect(handlerOf(controller, summary)).toBeDefined();
      for (const key of [
        ROLES_KEY,
        PERMISSIONS_KEY,
        GUARDS_METADATA,
        ADMIN_MCP_READ_KEY,
        ADMIN_MCP_WRITE_KEY,
        RATE_LIMIT_KEY,
      ]) {
        expect(
          Reflect.getMetadata(key, handlerOf(controller, summary)),
        ).toEqual(Reflect.getMetadata(key, handlerOf(controller, list)));
      }
      expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
        AuthAdminGuard,
        RolesGuard,
      ]);
    },
  );

  it.each(SUMMARIES)(
    '%s lets every built-in admin role read, like its list',
    (_label, controller, summary) => {
      for (const role of [
        'viewer',
        'support',
        'approver',
        'superadmin',
        'accountant',
      ]) {
        expect(run(controller, summary, { sub: `${role}-1`, role })).toBe(true);
      }
    },
  );

  it('the referral payouts summary refuses a custom role, like the ledger', () => {
    for (const method of ['listPayoutsSummary', 'listPayouts']) {
      expect(() =>
        run(ReferralsController, method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('the inbox summary admits a custom role only with inbox:view, like the list', () => {
    for (const method of ['summary', 'list']) {
      expect(
        run(AdminSupportInboxController, method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toBe(true);
      expect(() =>
        run(AdminSupportInboxController, method, {
          sub: 'custom-2',
          role: 'brand_editor',
          permissions: ['brands:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('the credit-score summary refuses a custom role, like the list', () => {
    for (const method of ['summary', 'findAll']) {
      expect(() =>
        run(CreditScoresController, method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('the product access summary refuses a custom role, like the list', () => {
    for (const method of ['summary', 'list']) {
      expect(() =>
        run(AdminProductAccessController, method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('the product access summary is not readable through the admin MCP, like the list', () => {
    for (const method of ['summary', 'list']) {
      const handler = handlerOf(AdminProductAccessController, method);
      expect(handler).toBeDefined();
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    }
  });

  it('the fee coupons summary refuses a custom role, even one that manages coupons, like the list', () => {
    for (const method of ['summary', 'list']) {
      expect(() =>
        run(WithdrawFeeCouponsController, method, {
          sub: 'custom-1',
          role: 'coupon_manager',
          permissions: ['coupon:manage'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('the markets summary refuses a custom role, like the list', () => {
    for (const method of ['summary', 'read']) {
      expect(() =>
        run(AdminMarketAvailabilityController, method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('the markets summary is readable through the admin MCP, like the list', () => {
    for (const method of ['summary', 'read']) {
      expect(
        Reflect.getMetadata(
          ADMIN_MCP_READ_KEY,
          handlerOf(AdminMarketAvailabilityController, method),
        ),
      ).toBe(true);
    }
  });

  it('the conversion counts refuse a custom role, even one that views conversions, like the list', () => {
    for (const method of ['getConversionAllSummary', 'getConversionAll']) {
      expect(() =>
        run(AdminController, method, {
          sub: 'custom-1',
          role: 'conversion_reader',
          permissions: ['conversion:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('the conversion counts are readable through the admin MCP, like the list', () => {
    for (const method of ['getConversionAllSummary', 'getConversionAll']) {
      const handler = handlerOf(AdminController, method);
      expect(handler).toBeDefined();
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBe(true);
    }
  });

  it('the MyCashback users summary refuses a custom role, like the list', () => {
    for (const method of [
      'listMyCashbackUsersSummary',
      'listMyCashbackUsersGet',
    ]) {
      expect(() =>
        run(AdminController, method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

/**
 * #4361 (BE-02 slice 6): the category summary takes the category list's
 * guards. OfferController has no class guards, so the BE-02 table above
 * (which pins class guards) cannot hold it: each handler carries
 * AuthAdminGuard and RolesGuard itself, and this block pins the handler
 * metadata, with the REAL RolesGuard.
 */
describe('BE-02 category summary carries the category list guards (#4361)', () => {
  const summary = 'getAdminCategoryListSummary';
  const list = 'getAdminCategoryList';
  const handlerOf = (method: string) =>
    (OfferController.prototype as unknown as Record<string, object>)[method];
  const guard = new RolesGuard(new Reflector());
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => OfferController,
    } as unknown as ExecutionContext);

  it('declares the same roles, permission, guards, MCP keys and rate limit as the list', () => {
    expect(handlerOf(summary)).toBeDefined();
    for (const key of [
      ROLES_KEY,
      PERMISSIONS_KEY,
      GUARDS_METADATA,
      ADMIN_MCP_READ_KEY,
      ADMIN_MCP_WRITE_KEY,
      RATE_LIMIT_KEY,
    ]) {
      expect(Reflect.getMetadata(key, handlerOf(summary))).toEqual(
        Reflect.getMetadata(key, handlerOf(list)),
      );
    }
  });

  it('is gated on its own handler: AuthAdminGuard and RolesGuard at viewer, MCP-readable', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, OfferController),
    ).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handlerOf(summary))).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(summary))).toEqual([
      'viewer',
    ]);
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handlerOf(summary))).toBe(
      true,
    );
  });

  it('lets every built-in admin role read, like the list', () => {
    for (const method of [summary, list]) {
      for (const role of [
        'viewer',
        'support',
        'approver',
        'superadmin',
        'accountant',
      ]) {
        expect(run(method, { sub: `${role}-1`, role })).toBe(true);
      }
    }
  });

  it('refuses a custom role, like the list', () => {
    for (const method of [summary, list]) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'brand_editor',
          permissions: ['brands:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

/**
 * #4195 BE-30: the unpaid list takes the paid ledger's guards. Checked with
 * the REAL RolesGuard on the REAL route metadata, so dropping `@Roles('viewer')`
 * from `listUnpaid` (or widening it) fails here.
 */
describe('BE-30 unpaid list carries viewer like the paid ledger (#4195)', () => {
  type Routed = { prototype: object };
  const controller: Routed = ReferralsController;
  const unpaid = 'listUnpaid';
  const paid = 'listPayouts';
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (controller.prototype as Record<string, object>)[method];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => ReferralsController,
    } as unknown as ExecutionContext);

  it('GET /admin/referral-unpaid declares the same roles, permission and guards as GET /admin/referral-payouts', () => {
    expect(handlerOf(unpaid)).toBeDefined();
    for (const key of [
      ROLES_KEY,
      PERMISSIONS_KEY,
      GUARDS_METADATA,
      ADMIN_MCP_READ_KEY,
      ADMIN_MCP_WRITE_KEY,
      RATE_LIMIT_KEY,
    ]) {
      expect(Reflect.getMetadata(key, handlerOf(unpaid))).toEqual(
        Reflect.getMetadata(key, handlerOf(paid)),
      );
    }
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(unpaid))).toEqual([
      'viewer',
    ]);
  });

  it('lets every built-in admin role read, like the paid ledger', () => {
    for (const method of [unpaid, paid]) {
      for (const role of [
        'viewer',
        'support',
        'approver',
        'superadmin',
        'accountant',
      ]) {
        expect(run(method, { sub: `${role}-1`, role })).toBe(true);
      }
    }
  });

  it('refuses a custom role, like the paid ledger', () => {
    for (const method of [unpaid, paid]) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

describe('BE-25 score history carries the audit read guards (#3480)', () => {
  type Routed = { prototype: object };
  const controller: Routed = CreditScoresController;
  const history = 'getScoreHistory';
  const audit = 'getAudit';
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (controller.prototype as Record<string, object>)[method];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => CreditScoresController,
    } as unknown as ExecutionContext);

  it('GET /admin/credit-scores/:userId/history declares the same roles, permission and guards as GET /admin/credit-scores/:userId/audit', () => {
    expect(handlerOf(history)).toBeDefined();
    for (const key of [
      ROLES_KEY,
      PERMISSIONS_KEY,
      GUARDS_METADATA,
      ADMIN_MCP_READ_KEY,
      ADMIN_MCP_WRITE_KEY,
      RATE_LIMIT_KEY,
    ]) {
      expect(Reflect.getMetadata(key, handlerOf(history))).toEqual(
        Reflect.getMetadata(key, handlerOf(audit)),
      );
    }
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(history))).toEqual([
      'viewer',
    ]);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, CreditScoresController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it('lets every built-in admin role read, like the audit', () => {
    for (const method of [history, audit]) {
      for (const role of [
        'viewer',
        'support',
        'approver',
        'superadmin',
        'accountant',
      ]) {
        expect(run(method, { sub: `${role}-1`, role })).toBe(true);
      }
    }
  });

  it('refuses a custom role, like the audit', () => {
    for (const method of [history, audit]) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

/**
 * #3478 (BE-25): the member sign-ins read carries the member billing read's
 * guards: `viewer` on the handler, AuthAdminGuard and RolesGuard from the
 * class, and no permission, rate limit or MCP key on either. Checked with
 * the REAL RolesGuard on the REAL route metadata.
 */
describe('BE-25 member sign-ins carry the billing read guards (#3478)', () => {
  const signIns = 'signIns';
  const billing = 'billing';
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (MemberActivityController.prototype as unknown as Record<string, object>)[
      method
    ];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => MemberActivityController,
    } as unknown as ExecutionContext);

  it('GET /admin/members/:userId/sign-ins declares the same roles, permission, guards, MCP keys and rate limit as GET /admin/members/:userId/billing', () => {
    expect(handlerOf(signIns)).toBeDefined();
    for (const key of [
      ROLES_KEY,
      PERMISSIONS_KEY,
      GUARDS_METADATA,
      ADMIN_MCP_READ_KEY,
      ADMIN_MCP_WRITE_KEY,
      RATE_LIMIT_KEY,
    ]) {
      expect(Reflect.getMetadata(key, handlerOf(signIns))).toEqual(
        Reflect.getMetadata(key, handlerOf(billing)),
      );
    }
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(signIns))).toEqual([
      'viewer',
    ]);
    expect(
      Reflect.getMetadata(ADMIN_MCP_READ_KEY, handlerOf(signIns)),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(ADMIN_MCP_READ_KEY, MemberActivityController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MemberActivityController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it('lets every built-in admin role read, like the billing read', () => {
    for (const method of [signIns, billing]) {
      for (const role of [
        'viewer',
        'support',
        'approver',
        'superadmin',
        'accountant',
      ]) {
        expect(run(method, { sub: `${role}-1`, role })).toBe(true);
      }
    }
  });

  it('refuses a custom role, whatever it holds, like the billing read', () => {
    for (const method of [signIns, billing]) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'ops_custom',
          permissions: ['users:view', 'withdraw:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

/**
 * #5723 slice 2.4: the member's Messages tab is Super Admin only, as the
 * member emails on Campaigns are (#4232 decision 2): `superadmin` on the
 * handler, AuthAdminGuard and RolesGuard from the class, no permission (so no
 * custom role is admitted), no rate limit and no MCP key, like the sign-ins
 * read beside it. Checked with the REAL RolesGuard on the REAL route metadata.
 */
describe('Member Messages tab is Super Admin only (#5723 slice 2.4)', () => {
  const guard = new RolesGuard(new Reflector());
  const handler = (
    MemberActivityController.prototype as unknown as Record<string, object>
  ).messages;
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => MemberActivityController,
    } as unknown as ExecutionContext);

  it('GET /admin/members/:userId/messages declares superadmin, the class guards and nothing else', () => {
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['superadmin']);
    for (const key of [
      PERMISSIONS_KEY,
      GUARDS_METADATA,
      ADMIN_MCP_READ_KEY,
      ADMIN_MCP_WRITE_KEY,
      RATE_LIMIT_KEY,
    ]) {
      expect(Reflect.getMetadata(key, handler)).toBeUndefined();
    }
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MemberActivityController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it('lets a Super Admin read', () => {
    expect(run({ sub: 'superadmin-1', role: 'superadmin' })).toBe(true);
  });

  it('refuses every built-in role below Super Admin, the Accountant and a missing role', () => {
    for (const role of ['viewer', 'support', 'approver', 'accountant']) {
      expect(() => run({ sub: `${role}-1`, role })).toThrow(ForbiddenException);
    }
    expect(() => run({ sub: 'nobody-1' })).toThrow(ForbiddenException);
  });

  it('refuses a custom role, whatever it holds', () => {
    expect(() =>
      run({
        sub: 'custom-1',
        role: 'ops_custom',
        permissions: ['users:view', 'notification:view', 'notification:manage'],
      }),
    ).toThrow(ForbiddenException);
  });
});

/**
 * #3890: Find campaign takes Create brand's bar (`support` + brands:manage).
 * Checked with the REAL RolesGuard on the REAL route metadata.
 */
describe('BE-26 Find campaign carries Create brand guards (#3890)', () => {
  const findHandler = (
    FindCampaignController.prototype as unknown as Record<string, object>
  ).find;
  const createHandler = (
    BrandController.prototype as unknown as Record<string, object>
  ).create;
  const guard = new RolesGuard(new Reflector());
  const runFind = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => findHandler,
      getClass: () => FindCampaignController,
    } as unknown as ExecutionContext);

  it('POST /admin/find-campaign declares support + brands:manage like POST /brand', () => {
    expect(findHandler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, findHandler)).toEqual(
      Reflect.getMetadata(ROLES_KEY, createHandler),
    );
    expect(Reflect.getMetadata(PERMISSIONS_KEY, findHandler)).toEqual(
      Reflect.getMetadata(PERMISSIONS_KEY, createHandler),
    );
    expect(Reflect.getMetadata(ROLES_KEY, findHandler)).toEqual(['support']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, findHandler)).toEqual([
      'brands:manage',
    ]);
  });

  it('lets support and up with brands:manage through', () => {
    expect(
      runFind({
        sub: 'support-1',
        role: 'support',
        permissions: ['brands:manage'],
      }),
    ).toBe(true);
    expect(
      runFind({
        sub: 'super-1',
        role: 'superadmin',
        permissions: ['brands:manage'],
      }),
    ).toBe(true);
  });

  it('refuses a viewer and a custom role without brands:manage', () => {
    expect(() => runFind({ sub: 'viewer-1', role: 'viewer' })).toThrow(
      ForbiddenException,
    );
    expect(() =>
      runFind({
        sub: 'custom-1',
        role: 'inbox_reader',
        permissions: ['inbox:view'],
      }),
    ).toThrow(ForbiddenException);
  });
});

/**
 * #5486 slice B: the brand match per country and the Create new duplicate
 * check carry Find's Create brand bar. Checked with the REAL RolesGuard on
 * the REAL route metadata.
 */
describe('Brand match carries the Create brand guards (#5486 slice B)', () => {
  const matchHandler = (
    BrandMatchController.prototype as unknown as Record<string, object>
  ).match;
  const findHandler = (
    FindCampaignController.prototype as unknown as Record<string, object>
  ).find;
  const guard = new RolesGuard(new Reflector());
  const runMatch = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => matchHandler,
      getClass: () => BrandMatchController,
    } as unknown as ExecutionContext);

  it('POST /admin/brand-match declares support + brands:manage like POST /admin/find-campaign', () => {
    expect(matchHandler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, matchHandler)).toEqual(
      Reflect.getMetadata(ROLES_KEY, findHandler),
    );
    expect(Reflect.getMetadata(PERMISSIONS_KEY, matchHandler)).toEqual(
      Reflect.getMetadata(PERMISSIONS_KEY, findHandler),
    );
    expect(Reflect.getMetadata(ROLES_KEY, matchHandler)).toEqual(['support']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, matchHandler)).toEqual([
      'brands:manage',
    ]);
  });

  it('lets support and up with brands:manage through', () => {
    expect(
      runMatch({
        sub: 'support-1',
        role: 'support',
        permissions: ['brands:manage'],
      }),
    ).toBe(true);
    expect(
      runMatch({
        sub: 'super-1',
        role: 'superadmin',
        permissions: ['brands:manage'],
      }),
    ).toBe(true);
  });

  it('refuses a viewer and a custom role without brands:manage', () => {
    expect(() => runMatch({ sub: 'viewer-1', role: 'viewer' })).toThrow(
      ForbiddenException,
    );
    expect(() =>
      runMatch({
        sub: 'custom-1',
        role: 'inbox_reader',
        permissions: ['inbox:view'],
      }),
    ).toThrow(ForbiddenException);
  });
});

/**
 * #5486 slice C: the join and its Undo move a partner link into or out of a
 * brand, so they carry brand grouping's bar: superadmin, no catalog
 * permission. Checked with the REAL RolesGuard on the REAL route metadata.
 */
describe('Brand join carries the brand grouping guards (#5486 slice C)', () => {
  const joinProto = BrandJoinController.prototype as unknown as Record<
    string,
    object
  >;
  const applyHandler = (
    BrandGroupingController.prototype as unknown as Record<string, object>
  ).apply;
  const guard = new RolesGuard(new Reflector());
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => joinProto[method],
      getClass: () => BrandJoinController,
    } as unknown as ExecutionContext);

  it.each(['join', 'undo'])(
    'POST %s declares superadmin and no permission, like POST /admin/brand-grouping',
    (method) => {
      expect(joinProto[method]).toBeDefined();
      expect(Reflect.getMetadata(ROLES_KEY, joinProto[method])).toEqual(
        Reflect.getMetadata(ROLES_KEY, applyHandler),
      );
      expect(Reflect.getMetadata(ROLES_KEY, joinProto[method])).toEqual([
        'superadmin',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, joinProto[method]),
      ).toBeUndefined();
      expect(Reflect.getMetadata('__guards__', BrandJoinController)).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
    },
  );

  it.each(['join', 'undo'])('%s lets a Super Admin through', (method) => {
    expect(run(method, { sub: 'super-1', role: 'superadmin' })).toBe(true);
  });

  it.each(['join', 'undo'])(
    '%s refuses an approver, a support admin with brands:manage and a custom role',
    (method) => {
      expect(() => run(method, { sub: 'appr-1', role: 'approver' })).toThrow(
        ForbiddenException,
      );
      expect(() =>
        run(method, {
          sub: 'support-1',
          role: 'support',
          permissions: ['brands:manage'],
        }),
      ).toThrow(ForbiddenException);
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'catalog_editor',
          permissions: ['brands:manage'],
        }),
      ).toThrow(ForbiddenException);
    },
  );
});

/**
 * #3971: Brands list summary takes the list's viewer bar (market check is in
 * the service). Checked with the REAL RolesGuard on the REAL route metadata.
 */
describe('Brands list summary carries the list viewer bar (#3971)', () => {
  const brandPagesProto = BrandPagesController.prototype as unknown as Record<
    string,
    object
  >;
  const summaryHandler = brandPagesProto.summary;
  const listHandler = brandPagesProto.list;
  const guard = new RolesGuard(new Reflector());
  const runSummary = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => summaryHandler,
      getClass: () => BrandPagesController,
    } as unknown as ExecutionContext);

  it('GET /admin/brand-pages/summary declares viewer like GET /admin/brand-pages', () => {
    expect(summaryHandler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, summaryHandler)).toEqual(
      Reflect.getMetadata(ROLES_KEY, listHandler),
    );
    expect(Reflect.getMetadata(ROLES_KEY, summaryHandler)).toEqual(['viewer']);
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, summaryHandler),
    ).toBeUndefined();
  });

  it('lets a viewer and support through', () => {
    expect(runSummary({ sub: 'viewer-1', role: 'viewer' })).toBe(true);
    expect(runSummary({ sub: 'support-1', role: 'support' })).toBe(true);
  });
});

/**
 * #4537: the program order save takes the main-link save's roles (superadmin
 * only, no permission). Checked with the REAL RolesGuard on the REAL route
 * metadata, so widening it to another role fails here.
 */
describe('Brand program order save is superadmin like the main-link save (#4537)', () => {
  const brandPagesProto = BrandPagesController.prototype as unknown as Record<
    string,
    object
  >;
  const orderHandler = brandPagesProto.setOrder;
  const mainLinkHandler = brandPagesProto.setMainLink;
  const guard = new RolesGuard(new Reflector());
  const runOrder = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => orderHandler,
      getClass: () => BrandPagesController,
    } as unknown as ExecutionContext);

  it('PUT /admin/brand-pages/:brandId/:country/order declares superadmin like PUT .../main-link', () => {
    expect(orderHandler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, orderHandler)).toEqual(
      Reflect.getMetadata(ROLES_KEY, mainLinkHandler),
    );
    expect(Reflect.getMetadata(ROLES_KEY, orderHandler)).toEqual([
      'superadmin',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, orderHandler)).toBeUndefined();
  });

  it('lets a Super Admin through', () => {
    expect(runOrder({ sub: 'super-1', role: 'superadmin' })).toBe(true);
  });

  it.each(['approver', 'support', 'viewer', 'accountant'])(
    'refuses %s',
    (role) => {
      expect(() => runOrder({ sub: `${role}-1`, role })).toThrow(
        ForbiddenException,
      );
    },
  );
});

/**
 * #4246 BE-14: GET /point/admin-quest/:id/live-scoring is every admin role
 * (`viewer`). Checked with the REAL RolesGuard on the REAL route metadata so
 * dropping `@Roles('viewer')` (or narrowing it) fails here. `score-status`
 * stays Super Admin.
 */
describe('BE-14 live-scoring is viewer like the quest list (#4246)', () => {
  type Routed = { prototype: object };
  const controller: Routed = PointController;
  const live = 'getQuestLiveScoring';
  const list = 'getAdminQuestOpen';
  const scoreStatus = 'getQuestProvisionalScoreStatus';
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (controller.prototype as Record<string, object>)[method];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => PointController,
    } as unknown as ExecutionContext);

  it('GET /point/admin-quest/:id/live-scoring declares viewer like GET /point/admin-get-quest', () => {
    expect(handlerOf(live)).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(live))).toEqual(
      Reflect.getMetadata(ROLES_KEY, handlerOf(list)),
    );
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(live))).toEqual(['viewer']);
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(scoreStatus))).toEqual([
      'superadmin',
    ]);
  });

  it('lets every built-in admin role read', () => {
    for (const role of [
      'viewer',
      'support',
      'approver',
      'superadmin',
      'accountant',
    ]) {
      expect(run(live, { sub: `${role}-1`, role })).toBe(true);
    }
  });

  it('refuses a custom role', () => {
    expect(() =>
      run(live, {
        sub: 'custom-1',
        role: 'quest_reader',
        permissions: ['users:view'],
      }),
    ).toThrow(ForbiddenException);
  });
});

/**
 * #4216: category order and search clash-check take Create brand's bar
 * (`support` + brands:manage). Checked with the REAL RolesGuard.
 */
describe('BE-16 category order and search clash-check guards (#4216)', () => {
  const orderHandler = (
    CategoryOrderController.prototype as unknown as Record<string, object>
  ).saveOrder;
  const clashHandler = (
    SearchController.prototype as unknown as Record<string, object>
  ).clashCheck;
  const createHandler = (
    BrandController.prototype as unknown as Record<string, object>
  ).create;
  const guard = new RolesGuard(new Reflector());
  const run = (
    handler: object,
    Class: unknown,
    user: Record<string, unknown>,
  ) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => Class,
    } as unknown as ExecutionContext);

  it('PUT /admin/category-order declares support + brands:manage like POST /brand', () => {
    expect(orderHandler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, orderHandler)).toEqual(
      Reflect.getMetadata(ROLES_KEY, createHandler),
    );
    expect(Reflect.getMetadata(PERMISSIONS_KEY, orderHandler)).toEqual([
      'brands:manage',
    ]);
  });

  it('POST /admin/search/rules/clash-check declares support + brands:manage', () => {
    expect(clashHandler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, clashHandler)).toEqual(['support']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, clashHandler)).toEqual([
      'brands:manage',
    ]);
  });

  it('lets support with brands:manage through both routes', () => {
    const user = {
      sub: 'support-1',
      role: 'support',
      permissions: ['brands:manage'],
    };
    expect(run(orderHandler, CategoryOrderController, user)).toBe(true);
    expect(run(clashHandler, SearchController, user)).toBe(true);
  });

  it('refuses a viewer on both routes', () => {
    const user = { sub: 'viewer-1', role: 'viewer' };
    expect(() => run(orderHandler, CategoryOrderController, user)).toThrow(
      ForbiddenException,
    );
    expect(() => run(clashHandler, SearchController, user)).toThrow(
      ForbiddenException,
    );
  });
});

/**
 * #4255: shop link-name check is a viewer catalog read (no write permission).
 */
describe('GET /admin/catalog/shops/slug-check (#4255)', () => {
  const handler = AdminCatalogController.prototype.checkShopSlug;

  it('inherits viewer from AdminCatalogController with no extra permission', () => {
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, AdminCatalogController)).toEqual([
      'viewer',
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
  });
});

/**
 * #4365 (BE-26): the brand country list save takes the brand save's bar
 * (`support` + brands:manage), and the shop slug check the brand list's
 * viewer bar. Checked with the REAL RolesGuard on the REAL route metadata.
 */
describe('Brand country list and shop slug check guards (#4365)', () => {
  const proto = BrandController.prototype as unknown as Record<string, object>;
  const guard = new RolesGuard(new Reflector());
  const run = (handler: object, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => BrandController,
    } as unknown as ExecutionContext);

  it('PUT /brand/:id/countries declares support + brands:manage like PATCH /brand/:id', () => {
    expect(proto.setCountries).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.setCountries)).toEqual(
      Reflect.getMetadata(ROLES_KEY, proto.update),
    );
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.setCountries)).toEqual(
      Reflect.getMetadata(PERMISSIONS_KEY, proto.update),
    );
    expect(Reflect.getMetadata(ROLES_KEY, proto.setCountries)).toEqual([
      'support',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.setCountries)).toEqual([
      'brands:manage',
    ]);
  });

  it('lets support with brands:manage set the countries, and refuses a viewer', () => {
    expect(
      run(proto.setCountries, {
        sub: 'support-1',
        role: 'support',
        permissions: ['brands:manage'],
      }),
    ).toBe(true);
    expect(() =>
      run(proto.setCountries, { sub: 'viewer-1', role: 'viewer' }),
    ).toThrow(ForbiddenException);
  });

  it('GET /brand/shop-slug-check declares viewer like GET /brand, with no permission', () => {
    expect(proto.checkShopSlug).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.checkShopSlug)).toEqual(
      Reflect.getMetadata(ROLES_KEY, proto.list),
    );
    expect(Reflect.getMetadata(ROLES_KEY, proto.checkShopSlug)).toEqual([
      'viewer',
    ]);
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, proto.checkShopSlug),
    ).toBeUndefined();
    expect(run(proto.checkShopSlug, { sub: 'viewer-1', role: 'viewer' })).toBe(
      true,
    );
  });

  // Review round 2, finding L3: the picker read is pinned here too.
  it('GET /admin/countries-with-regions sits behind the admin guards and lets a viewer read it', () => {
    const handler = AdminCountriesWithRegionsController.prototype.list;
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminCountriesWithRegionsController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    const read = (user: Record<string, unknown>) =>
      guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
        getHandler: () => handler,
        getClass: () => AdminCountriesWithRegionsController,
      } as unknown as ExecutionContext);
    expect(read({ sub: 'viewer-1', role: 'viewer' })).toBe(true);
  });

  it('declares the shop slug check before GET /brand/:id, so the path is not read as a brand id', () => {
    const names = Object.getOwnPropertyNames(BrandController.prototype);
    expect(names.indexOf('checkShopSlug')).toBeGreaterThan(-1);
    expect(names.indexOf('checkShopSlug')).toBeLessThan(
      names.indexOf('findOne'),
    );
  });
});

/**
 * #5127: Discover reads are viewer + brands:view (the SearchController split,
 * #279); every write stays support + brands:manage.
 */
describe('Discover admin read/write split (#5127)', () => {
  const proto = DiscoverController.prototype as unknown as Record<
    string,
    object
  >;
  const guard = new RolesGuard(new Reflector());
  const run = (handler: object, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => DiscoverController,
    } as unknown as ExecutionContext);
  const writes = ['reorderItems', 'addItem', 'updateItem', 'deleteItem'];

  it('lets a viewer with brands:view read the sections', () => {
    expect(
      run(proto.getSections, {
        sub: 'v-1',
        role: 'viewer',
        permissions: ['brands:view'],
      }),
    ).toBe(true);
  });

  it('lets a custom role read only with brands:view (#5133 L4c)', () => {
    expect(
      run(proto.getSections, {
        sub: 'c-1',
        role: 'custom-x',
        permissions: ['brands:view'],
      }),
    ).toBe(true);
    expect(() =>
      run(proto.getSections, {
        sub: 'c-1',
        role: 'custom-x',
        permissions: ['brands:manage'],
      }),
    ).toThrow(ForbiddenException);
    expect(() =>
      run(proto.getSections, { sub: 'c-1', role: 'custom-x', permissions: [] }),
    ).toThrow(ForbiddenException);
  });

  it('refuses a viewer and a custom role on a route with no own @Roles (#5133 L2)', () => {
    const unannotated = {};
    expect(() =>
      run(unannotated, {
        sub: 'v-1',
        role: 'viewer',
        permissions: ['brands:view'],
      }),
    ).toThrow(ForbiddenException);
    expect(() =>
      run(unannotated, { sub: 'c-1', role: 'custom-x', permissions: [] }),
    ).toThrow(ForbiddenException);
  });

  it('refuses a viewer on every write and admits support with brands:manage', () => {
    for (const name of writes) {
      expect(() => run(proto[name], { sub: 'v-1', role: 'viewer' })).toThrow(
        ForbiddenException,
      );
      expect(
        run(proto[name], {
          sub: 's-1',
          role: 'support',
          permissions: ['brands:manage'],
        }),
      ).toBe(true);
    }
  });
});

/**
 * #4209 (BE-10): the three GoGoPass admin reads are `viewer`, like the member
 * billing read (`GET /admin/members/:userId/billing`). Checked with the REAL
 * RolesGuard on the REAL route metadata: every built-in rank reads, a custom
 * role is refused (there is no permission list to pass with), and none of the
 * three is reachable through the admin MCP.
 */
describe('BE-10 GoGoPass admin reads are viewer, not MCP (#4209)', () => {
  type Routed = { prototype: object };
  const controller: Routed = AdminGoGoPassController;
  const methods = ['summary', 'members', 'member'] as const;
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (controller.prototype as Record<string, object>)[method];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => AdminGoGoPassController,
    } as unknown as ExecutionContext);

  it('declares viewer, AuthAdminGuard and RolesGuard, no permission, no MCP key and no rate limit', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminGoGoPassController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    for (const target of [AdminGoGoPassController, ...methods.map(handlerOf)]) {
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, target)).toBeUndefined();
      expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, target)).toBeUndefined();
    }
    for (const method of methods) {
      expect(handlerOf(method)).toBeDefined();
      expect(Reflect.getMetadata(ROLES_KEY, handlerOf(method))).toEqual([
        'viewer',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, handlerOf(method)),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(RATE_LIMIT_KEY, handlerOf(method)),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(GUARDS_METADATA, handlerOf(method)),
      ).toBeUndefined();
    }
  });

  it('lets every built-in admin role read', () => {
    for (const method of methods) {
      for (const role of [
        'viewer',
        'support',
        'approver',
        'superadmin',
        'accountant',
      ]) {
        expect(run(method, { sub: `${role}-1`, role })).toBe(true);
      }
    }
  });

  it('refuses a custom role, whatever it holds', () => {
    for (const method of methods) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'ops_custom',
          permissions: ['users:view', 'withdraw:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

/**
 * #4336 slice A: merging two member accounts is Super Admin only. Both routes
 * declare `superadmin` on the handler, behind AuthAdminGuard and RolesGuard at
 * the class; the write also carries the switch guard, so it refuses while
 * MEMBER_MERGE_ENABLED is off before any body check. Checked with the REAL
 * RolesGuard: every built-in rank below Super Admin (the Accountant
 * included) and any custom role is refused, and neither route is reachable
 * through the admin MCP.
 */
describe('BE-09 member merge routes are Super Admin only, not MCP (#4336)', () => {
  type Routed = { prototype: object };
  const controller: Routed = MemberMergeController;
  const methods = ['preview', 'merge'] as const;
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (controller.prototype as Record<string, object>)[method];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => MemberMergeController,
    } as unknown as ExecutionContext);

  it('declares superadmin on each handler, the class guards, and no permission or MCP key', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, MemberMergeController)).toEqual(
      [AuthAdminGuard, RolesGuard],
    );
    for (const target of [MemberMergeController, ...methods.map(handlerOf)]) {
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, target)).toBeUndefined();
      expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, target)).toBeUndefined();
    }
    for (const method of methods) {
      expect(handlerOf(method)).toBeDefined();
      expect(Reflect.getMetadata(ROLES_KEY, handlerOf(method))).toEqual([
        'superadmin',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, handlerOf(method)),
      ).toBeUndefined();
    }
    expect(
      Reflect.getMetadata(GUARDS_METADATA, handlerOf('preview')),
    ).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handlerOf('merge'))).toEqual([
      MemberMergeSwitchGuard,
    ]);
  });

  it('lets a Super Admin through and refuses every other built-in role', () => {
    for (const method of methods) {
      expect(run(method, { sub: 'owner-1', role: 'superadmin' })).toBe(true);
      for (const role of ['viewer', 'support', 'approver', 'accountant']) {
        expect(() => run(method, { sub: `${role}-1`, role })).toThrow(
          ForbiddenException,
        );
      }
    }
  });

  it('refuses a custom role, whatever it holds', () => {
    for (const method of methods) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'ops_custom',
          permissions: ['users:view', 'adminUsers:manage', 'withdraw:approve'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

/**
 * #4364 (BE-23): the conversion list CSV export. `support` and up, like the
 * transactions and Platform activity exports (a bulk export is not a
 * read-only viewer's list), 10 a minute, and not MCP-readable. Checked with
 * the REAL RolesGuard on the REAL route metadata.
 */
describe('Conversion list export guards (#4364)', () => {
  const handler = proto.exportConversionList as object;
  const guard = new RolesGuard(new Reflector());
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => AdminController,
    } as unknown as ExecutionContext);

  it('declares support, the rate limit at 10 a minute, and no MCP access', () => {
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['support']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 10,
    });
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
  });

  it('lets support and up through', () => {
    for (const role of [
      'support',
      'editor',
      'approver',
      'admin',
      'superadmin',
      'super_admin',
    ]) {
      expect(run({ sub: `${role}-1`, role })).toBe(true);
    }
  });

  it('refuses a viewer, the Accountant, a session with no role and a custom role', () => {
    for (const user of [
      { sub: 'viewer-1', role: 'viewer' },
      { sub: 'acct-1', role: 'accountant' },
      { sub: 'legacy-1' },
      {
        sub: 'custom-1',
        role: 'ops_custom',
        permissions: ['users:view', 'conversion:manage'],
      },
    ]) {
      expect(() => run(user)).toThrow(ForbiddenException);
    }
  });
});

/**
 * #4361 (BE-02, page 26): the membership summary takes the membership list's
 * guards: the class's AuthAdminGuard, RolesGuard and `superadmin`. The BE-02
 * table above cannot hold it (its second test lets every built-in role
 * read). Checked with the REAL RolesGuard on the REAL route metadata.
 */
describe('the membership summary carries its list guards (#4361)', () => {
  const guard = new RolesGuard(new Reflector());
  const summary = 'getMembersSummary';
  const list = 'getMembers';
  const handlerOf = (method: string) =>
    (MembershipController.prototype as unknown as Record<string, object>)[
      method
    ];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => MembershipController,
    } as unknown as ExecutionContext);

  it('declares the same roles, permission, guards, MCP keys and rate limit as the list', () => {
    expect(handlerOf(summary)).toBeDefined();
    for (const key of [
      ROLES_KEY,
      PERMISSIONS_KEY,
      GUARDS_METADATA,
      ADMIN_MCP_READ_KEY,
      ADMIN_MCP_WRITE_KEY,
      RATE_LIMIT_KEY,
    ]) {
      expect(Reflect.getMetadata(key, handlerOf(summary))).toEqual(
        Reflect.getMetadata(key, handlerOf(list)),
      );
    }
    expect(Reflect.getMetadata(GUARDS_METADATA, MembershipController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, MembershipController)).toEqual([
      'superadmin',
    ]);
  });

  it('lets a superadmin read, like the list', () => {
    for (const method of [summary, list]) {
      expect(run(method, { sub: 'super-1', role: 'superadmin' })).toBe(true);
    }
  });

  it.each(['viewer', 'support', 'approver', 'accountant'])(
    'refuses %s, like the list',
    (role) => {
      for (const method of [summary, list]) {
        expect(() => run(method, { sub: `${role}-1`, role })).toThrow(
          ForbiddenException,
        );
      }
    },
  );

  it('refuses a custom role, like the list', () => {
    for (const method of [summary, list]) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'inbox_reader',
          permissions: ['inbox:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });
});

/**
 * #5723 (email slice 2.3), checked with the REAL RolesGuard: the 30-day email
 * counts are a catalog-level read, `viewer` + `notification:view` (a custom
 * role needs the permission), 10 a minute per admin and 40 per address, not
 * MCP-allowlisted. Head office only is the handler's check (403
 * EMAIL_COUNTS_COUNTRY_SCOPED), pinned in admin-email-counts.http.spec.ts.
 */
describe('Email counts carry the catalog read guards (#5723 slice 2.3)', () => {
  const guard = new RolesGuard(new Reflector());
  const handler = (
    AdminEmailCountsController.prototype as unknown as Record<string, object>
  ).counts;
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => AdminEmailCountsController,
    } as unknown as ExecutionContext);

  it('declares viewer + notification:view, the class guards, a per-admin rate limit and no MCP key', () => {
    expect(handler).toBeDefined();
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminEmailCountsController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      'notification:view',
    ]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 10,
      authenticatedPrincipal: { maxPerClient: 40 },
    });
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });

  it('lets every built-in rank read, and a custom role only with notification:view', () => {
    for (const role of [
      'viewer',
      'accountant',
      'support',
      'editor',
      'approver',
      'admin',
      'superadmin',
      'super_admin',
    ]) {
      expect(run({ sub: `${role}-1`, role })).toBe(true);
    }
    expect(
      run({
        sub: 'custom-1',
        role: 'ops_custom',
        permissions: ['notification:view'],
      }),
    ).toBe(true);
    expect(() =>
      run({ sub: 'custom-2', role: 'ops_custom', permissions: ['inbox:view'] }),
    ).toThrow(ForbiddenException);
    expect(() => run({ sub: 'unknown-1', role: 'not-a-role' })).toThrow(
      ForbiddenException,
    );
  });
});

/**
 * #4232 BE-18, checked with the REAL RolesGuard:
 * - Send back (POST /admin/notification-campaigns/:id/send-back) has the same
 *   access as Approve: Admin (approver) and above, or a custom role holding
 *   notification:approve. Viewer, Editor (support) and the Accountant are
 *   refused, and so is a custom role that can only manage campaigns.
 * - Member emails (GET /admin/emails/members) are Super Admin only (page 50,
 *   decision 2): every lower built-in rank and any custom role is refused,
 *   whatever it holds.
 */
describe('BE-18 campaign Send back and member emails (#4232)', () => {
  type Routed = { prototype: object };
  const guard = new RolesGuard(new Reflector());
  const run = (
    controller: Routed,
    method: string,
    user: Record<string, unknown>,
  ) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () =>
        (controller.prototype as Record<string, object>)[method],
      getClass: () => controller,
    } as unknown as ExecutionContext);

  it('lets Admin and Super Admin send a campaign back, and refuses lower ranks', () => {
    for (const role of ['approver', 'admin', 'superadmin', 'super_admin']) {
      expect(
        run(NotificationCampaignAdminController, 'sendBack', {
          sub: `${role}-1`,
          role,
        }),
      ).toBe(true);
    }
    for (const role of ['viewer', 'support', 'editor', 'accountant']) {
      expect(() =>
        run(NotificationCampaignAdminController, 'sendBack', {
          sub: `${role}-1`,
          role,
        }),
      ).toThrow(ForbiddenException);
    }
  });

  it('lets a custom role send back only with notification:approve', () => {
    expect(
      run(NotificationCampaignAdminController, 'sendBack', {
        sub: 'custom-1',
        role: 'ops_custom',
        permissions: ['notification:view', 'notification:approve'],
      }),
    ).toBe(true);
    expect(() =>
      run(NotificationCampaignAdminController, 'sendBack', {
        sub: 'custom-2',
        role: 'ops_custom',
        permissions: ['notification:view', 'notification:manage'],
      }),
    ).toThrow(ForbiddenException);
  });

  it('keeps member emails to Super Admin', () => {
    for (const role of ['superadmin', 'super_admin']) {
      expect(
        run(AdminEmailsController, 'members', { sub: `${role}-1`, role }),
      ).toBe(true);
    }
    for (const role of [
      'viewer',
      'support',
      'approver',
      'admin',
      'accountant',
    ]) {
      expect(() =>
        run(AdminEmailsController, 'members', { sub: `${role}-1`, role }),
      ).toThrow(ForbiddenException);
    }
    expect(() =>
      run(AdminEmailsController, 'members', {
        sub: 'custom-1',
        role: 'ops_custom',
        permissions: ['notification:view', 'notification:manage'],
      }),
    ).toThrow(ForbiddenException);
  });

  it('leaves the email catalog and ops routing as viewer reads', () => {
    for (const method of ['catalog', 'opsRouting']) {
      expect(
        run(AdminEmailsController, method, { sub: 'viewer-1', role: 'viewer' }),
      ).toBe(true);
    }
  });

  // #5723 (email slice 2.2): the preview renders fixed sample values, never a
  // member, so anyone who reads the catalog may preview: every built-in rank,
  // and a custom role only with notification:view. 30 a minute per admin.
  it('opens the email preview to every built-in rank and to a custom role with notification:view', () => {
    for (const role of [
      'viewer',
      'accountant',
      'support',
      'editor',
      'approver',
      'admin',
      'superadmin',
      'super_admin',
    ]) {
      expect(
        run(AdminEmailsController, 'preview', { sub: `${role}-1`, role }),
      ).toBe(true);
    }
    expect(
      run(AdminEmailsController, 'preview', {
        sub: 'custom-1',
        role: 'ops_custom',
        permissions: ['notification:view'],
      }),
    ).toBe(true);
    expect(() =>
      run(AdminEmailsController, 'preview', {
        sub: 'custom-2',
        role: 'ops_custom',
        permissions: ['inbox:view'],
      }),
    ).toThrow(ForbiddenException);
    const handler = (
      AdminEmailsController.prototype as unknown as Record<string, object>
    ).preview;
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      'notification:view',
    ]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 30,
      authenticatedPrincipal: { maxPerClient: 120 },
    });
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });
});

/**
 * #4273 (BE-08, page 12): the v2 inbox's chat-state writes carry exactly the
 * guards of today's reply route: `support` + `inbox:manage` on the inbox
 * class guards, no admin MCP key. Checked with the REAL RolesGuard.
 */
describe('BE-08 inbox chat-state writes carry the reply guards (#4273)', () => {
  const methods = [
    'markUnread',
    'setFollowing',
    'setAlerts',
    'block',
    'unblock',
  ] as const;
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (
      AdminSupportInboxController.prototype as unknown as Record<string, object>
    )[method];
  const run = (method: string, user: Record<string, unknown>) => {
    try {
      return guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
        getHandler: () => handlerOf(method),
        getClass: () => AdminSupportInboxController,
      } as unknown as ExecutionContext);
    } catch (error) {
      if (error instanceof ForbiddenException) return 'refused';
      throw error;
    }
  };

  it.each(methods)(
    '%s declares support + inbox:manage and no MCP key, like send',
    (method) => {
      expect(handlerOf(method)).toBeDefined();
      expect(Reflect.getMetadata(ROLES_KEY, handlerOf(method))).toEqual([
        'support',
      ]);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handlerOf(method))).toEqual([
        'inbox:manage',
      ]);
      for (const key of [
        ROLES_KEY,
        PERMISSIONS_KEY,
        GUARDS_METADATA,
        ADMIN_MCP_READ_KEY,
        ADMIN_MCP_WRITE_KEY,
        RATE_LIMIT_KEY,
      ]) {
        expect(Reflect.getMetadata(key, handlerOf(method))).toEqual(
          Reflect.getMetadata(key, handlerOf('send')),
        );
      }
    },
  );

  it.each(methods)('%s admits and refuses exactly whom send does', (method) => {
    const users: Array<Record<string, unknown>> = [
      { sub: 'viewer-1', role: 'viewer' },
      { sub: 'support-1', role: 'support' },
      { sub: 'approver-1', role: 'approver' },
      { sub: 'superadmin-1', role: 'superadmin' },
      { sub: 'accountant-1', role: 'accountant' },
      { sub: 'c-1', role: 'inbox_agent', permissions: ['inbox:manage'] },
      { sub: 'c-2', role: 'inbox_reader', permissions: ['inbox:view'] },
    ];
    for (const user of users) {
      expect(run(method, user)).toEqual(run('send', user));
    }
    expect(run(method, { sub: 'viewer-1', role: 'viewer' })).toBe('refused');
    expect(run(method, { sub: 'support-1', role: 'support' })).toBe(true);
    expect(
      run(method, {
        sub: 'c-2',
        role: 'inbox_reader',
        permissions: ['inbox:view'],
      }),
    ).toBe('refused');
  });
});

/**
 * #5301 / #5326: founder decisions of 2 Nov 2026. A setting that applies to
 * every country is changed by a head-office Super Admin only; a region lead
 * and a country team see it read only. Each write keeps its role gate (the
 * REAL RolesGuard on the REAL route metadata), and the handler then refuses
 * any scope but head office before the service is reached. The reads keep
 * their roles.
 */
describe('Global settings are head office only (#5301, #5326)', () => {
  type Routed = { prototype: object };
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (controller: Routed, method: string) =>
    (controller.prototype as Record<string, object>)[method];
  const run = (
    controller: Routed,
    method: string,
    user: Record<string, unknown>,
  ) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(controller, method),
      getClass: () => controller,
    } as unknown as ExecutionContext);

  const TH_ONLY = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const SEA_REGION = {
    scope: { kind: 'region', regionIds: ['sea'] },
    countrySet: ['TH', 'VN'],
  };
  const REFUSAL = {
    code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
    message:
      'This setting applies to every country, so only head office can change it. Nothing was saved.',
  };
  const req = { user: { sub: 'super-1', role: 'superadmin' } };
  const scopeOf = (access: unknown) => ({
    resolveFromRequest: async () => access,
  });

  /** Each write, the service call it guards, and how to call it. */
  const writes: Array<{
    route: string;
    controller: Routed;
    method: string;
    call: (access: unknown) => { write: jest.Mock; result: Promise<unknown> };
  }> = [
    {
      route: 'PUT /admin/credit-scores/config',
      controller: CreditScoresController,
      method: 'updateConfig',
      call: (access) => {
        const write = jest.fn(async () => ({ saved: true }));
        const controller = new CreditScoresController(
          { updateConfig: write } as never,
          {} as never,
          scopeOf(access) as never,
        );
        return {
          write,
          result: controller.updateConfig({ max_score: 900 }, req as never),
        };
      },
    },
    {
      route: 'PATCH /admin/product-access/:product',
      controller: AdminProductAccessController,
      method: 'setMode',
      call: (access) => {
        const write = jest.fn(async () => ({ product: 'spend', mode: 'off' }));
        const controller = new AdminProductAccessController(
          { setMode: write } as never,
          {} as never,
          {} as never,
          scopeOf(access) as never,
        );
        return {
          write,
          result: controller.setMode('spend', { mode: 'off' }, req as never),
        };
      },
    },
    {
      route: 'PUT /admin/problem-reports/email',
      controller: AdminProblemReportsController,
      method: 'updateEmail',
      call: (access) => {
        const write = jest.fn(async () => ({
          previous: null,
          current: { email: 'ops@gogocash.co', updated_at: null },
        }));
        const controller = new AdminProblemReportsController(
          { setEmail: write } as never,
          { append: jest.fn(async () => undefined) } as never,
          scopeOf(access) as never,
        );
        return {
          write,
          result: controller.updateEmail(
            { email: 'ops@gogocash.co' },
            req as never,
          ),
        };
      },
    },
    {
      route: 'PATCH /point/admin-referral-programme',
      controller: PointController,
      method: 'saveReferralProgramme',
      call: (access) => {
        const write = jest.fn(async () => ({ saved: true }));
        const controller = new PointController(
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          { save: write } as never,
          scopeOf(access) as never,
        );
        return {
          write,
          result: controller.saveReferralProgramme(
            { cash_tag_en: 'Invite a friend' } as never,
            req as never,
          ),
        };
      },
    },
  ];

  it.each(writes)(
    '$route stays Super Admin only behind AuthAdminGuard and RolesGuard',
    ({ controller, method }) => {
      expect(handlerOf(controller, method)).toBeDefined();
      expect(
        Reflect.getMetadata(ROLES_KEY, handlerOf(controller, method)),
      ).toEqual(['superadmin']);
      const guards = [
        ...((Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[]) ??
          []),
        ...((Reflect.getMetadata(
          GUARDS_METADATA,
          handlerOf(controller, method),
        ) as unknown[]) ?? []),
      ];
      expect(guards).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
      expect(
        run(controller, method, { sub: 'super-1', role: 'superadmin' }),
      ).toBe(true);
      for (const role of ['viewer', 'support', 'approver', 'accountant']) {
        expect(() =>
          run(controller, method, { sub: `${role}-1`, role }),
        ).toThrow(ForbiddenException);
      }
    },
  );

  it.each(writes)(
    '$route refuses a region lead and a Thailand-scoped Super Admin with the allowlisted code, before the write',
    async ({ call }) => {
      for (const access of [SEA_REGION, TH_ONLY]) {
        const { write, result } = call(access);

        const error = await result.then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(ForbiddenException);
        expect((error as ForbiddenException).getResponse()).toEqual(REFUSAL);
        expect(write).not.toHaveBeenCalled();
      }
    },
  );

  it.each(writes)('$route still lets head office write', async ({ call }) => {
    const { write, result } = call(HQ_ACCESS);
    await expect(result).resolves.toBeDefined();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('keeps the reads at their roles: the set-up and product list are viewer, the wording read is Super Admin', () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        handlerOf(CreditScoresController, 'getConfig'),
      ),
    ).toEqual(['viewer']);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        handlerOf(AdminProductAccessController, 'list'),
      ),
    ).toEqual(['viewer']);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        handlerOf(PointController, 'getReferralProgrammeForAdmin'),
      ),
    ).toEqual(['superadmin']);
  });
});

/**
 * #4922: the Markets switch (close new sign-ups, pause withdrawals) names one
 * country per change, so it is that country's switch, not a setting that
 * applies to every country: rule 25 (R130, R138) does not make it head office
 * only. It stays Super Admin only (the REAL RolesGuard on the REAL route
 * metadata), and the handler hands the service the scope it resolved from
 * this very request, after the admin identity; the service refuses a country
 * outside that scope (market-availability.country-write.http.spec.ts).
 */
describe('The Markets switch: Super Admin rank, then the admin’s own countries (#4922)', () => {
  const guard = new RolesGuard(new Reflector());
  const handler = AdminMarketAvailabilityController.prototype.update;
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => AdminMarketAvailabilityController,
    } as unknown as ExecutionContext);
  const VN_ONLY = {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: ['VN'],
  };
  const dto = { market: 'VN', withdrawalsEnabled: false };

  it('PATCH /admin/market-availability stays Super Admin only behind AuthAdminGuard and RolesGuard', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['superadmin']);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminMarketAvailabilityController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(run({ sub: 'super-1', role: 'superadmin' })).toBe(true);
    for (const role of ['viewer', 'support', 'approver', 'accountant']) {
      expect(() => run({ sub: `${role}-1`, role })).toThrow(ForbiddenException);
    }
    expect(() =>
      run({
        sub: 'custom-1',
        role: 'market_operator',
        permissions: ['adminUsers:manage'],
      }),
    ).toThrow(ForbiddenException);
  });

  it('hands the service the scope resolved from this very request', async () => {
    const req = { user: { sub: 'super-1', role: 'superadmin' } };
    const applyPatch = jest.fn(async (..._args: unknown[]) => ({}));
    const scope = {
      resolveFromRequest: jest.fn(async (asked: unknown) =>
        asked === req ? VN_ONLY : HQ_ACCESS,
      ),
    };
    const controller = new AdminMarketAvailabilityController(
      { applyPatch } as never,
      {} as never,
      scope as never,
    );

    await controller.update(dto as never, req as never);

    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(applyPatch).toHaveBeenCalledTimes(1);
    const [sent, actor, access] = applyPatch.mock.calls[0];
    expect(sent).toBe(dto);
    expect(actor).toMatchObject({ id: 'super-1' });
    expect(access).toBe(VN_ONLY);
  });

  it('refuses a session with no admin identity (401) before the scope is read', async () => {
    const applyPatch = jest.fn();
    const scope = { resolveFromRequest: jest.fn(async () => HQ_ACCESS) };
    const controller = new AdminMarketAvailabilityController(
      { applyPatch } as never,
      {} as never,
      scope as never,
    );

    await expect(
      controller.update(
        dto as never,
        { user: { role: 'superadmin' } } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    expect(applyPatch).not.toHaveBeenCalled();
  });

  it('refuses with 403 and never reaches the service when there is no scope service', async () => {
    const applyPatch = jest.fn();
    const controller = new AdminMarketAvailabilityController(
      { applyPatch } as never,
      {} as never,
    );

    await expect(
      controller.update(
        dto as never,
        { user: { sub: 'super-1', role: 'superadmin' } } as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(applyPatch).not.toHaveBeenCalled();
  });
});

/**
 * #4971 (BE-19): the invite code search names members (each friend who joined
 * through the code), so it takes GET /admin/referrals' bar: `viewer`, the same
 * guards and its rate limit, and not MCP-readable. Checked with the REAL
 * RolesGuard on the REAL route metadata.
 */
describe('BE-19 invite code search carries the referral list guards (#4971)', () => {
  const search = 'getInviteCodeJourneys';
  const list = 'findAll';
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (ReferralsController.prototype as unknown as Record<string, object>)[
      method
    ];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => ReferralsController,
    } as unknown as ExecutionContext);

  it('GET /admin/referral-funnel/journeys declares the same roles, permission, guards, MCP keys and rate limit as GET /admin/referrals', () => {
    expect(handlerOf(search)).toBeDefined();
    for (const key of [
      ROLES_KEY,
      PERMISSIONS_KEY,
      GUARDS_METADATA,
      ADMIN_MCP_READ_KEY,
      ADMIN_MCP_WRITE_KEY,
      RATE_LIMIT_KEY,
    ]) {
      expect(Reflect.getMetadata(key, handlerOf(search))).toEqual(
        Reflect.getMetadata(key, handlerOf(list)),
      );
    }
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(search))).toEqual([
      'viewer',
    ]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handlerOf(search))).toEqual([
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handlerOf(search))).toEqual({
      windowMs: 60_000,
      max: 60,
    });
    expect(
      Reflect.getMetadata(ADMIN_MCP_READ_KEY, handlerOf(search)),
    ).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, ReferralsController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
  });

  it('lets every built-in admin role search, like the referral list', () => {
    for (const method of [search, list]) {
      for (const role of [
        'viewer',
        'support',
        'approver',
        'superadmin',
        'accountant',
      ]) {
        expect(run(method, { sub: `${role}-1`, role })).toBe(true);
      }
    }
  });

  it('refuses a custom role, whatever it holds, like the referral list', () => {
    for (const method of [search, list]) {
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'ops_custom',
          permissions: ['users:view', 'referrals:view'],
        }),
      ).toThrow(ForbiddenException);
    }
  });

  function attempt(
    user: Record<string, unknown> | undefined,
    withScope = true,
  ) {
    const getInviteCodeJourneys = jest.fn().mockResolvedValue({
      answer: {
        code: 'GG7N2K',
        window_days: 90,
        since: '2026-08-05T05:00:00.000Z',
        total: 0,
        total_capped: false,
        journeys: [],
      },
      inviterId: null,
    });
    const appendRead = jest.fn().mockResolvedValue(undefined);
    const resolveFromRequest = jest.fn().mockResolvedValue(HQ_ACCESS);
    const controller = new ReferralsController(
      { getInviteCodeJourneys } as never,
      { appendRead } as never,
      withScope ? ({ resolveFromRequest } as never) : undefined,
    );
    const result = controller.getInviteCodeJourneys(
      { code: 'GG7N2K' },
      (user ? { user } : {}) as never,
    );
    return { result, getInviteCodeJourneys, appendRead, resolveFromRequest };
  }

  it('refuses a session with no admin identity before the scope, the read or the log', async () => {
    const { result, getInviteCodeJourneys, appendRead, resolveFromRequest } =
      attempt(undefined);
    await expect(result).rejects.toBeInstanceOf(UnauthorizedException);
    expect(resolveFromRequest).not.toHaveBeenCalled();
    expect(getInviteCodeJourneys).not.toHaveBeenCalled();
    expect(appendRead).not.toHaveBeenCalled();
  });

  it('refuses without the scope service rather than reading as head office', async () => {
    const { result, getInviteCodeJourneys, appendRead } = attempt(
      { sub: 'viewer-1', email: 'ops@gogocash.co', role: 'viewer' },
      false,
    );
    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
    expect(getInviteCodeJourneys).not.toHaveBeenCalled();
    expect(appendRead).not.toHaveBeenCalled();
  });
});

/**
 * #3504 S1 (BE-12): the reward list. Super Admin with money approval, as the
 * single Create Reward; head office, the switch and the actor header are
 * checked in the handler and the service. Not MCP-readable or writable.
 */
describe('BE-12 reward list give is Super Admin with money approval, not MCP (#3504)', () => {
  const handler = (
    RewardGiveController.prototype as unknown as Record<string, object>
  ).give;
  const guard = new RolesGuard(new Reflector());
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => RewardGiveController,
    } as unknown as ExecutionContext);
  const FLAG = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
  const savedFlag = process.env[FLAG];
  afterEach(() => {
    if (savedFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = savedFlag;
  });

  it('declares the class guards, superadmin and money approval on the handler, and no permission or MCP key', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RewardGiveController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['superadmin']);
    expect(Reflect.getMetadata(MONEY_APPROVAL_KEY, handler)).toBe('route');
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    for (const target of [RewardGiveController, handler]) {
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, target)).toBeUndefined();
      expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, target)).toBeUndefined();
    }
  });

  it('with the accountant-only flag unset, lets a Super Admin and the Accountant through and refuses every other role', () => {
    delete process.env[FLAG];
    expect(run({ sub: 'owner-1', role: 'superadmin' })).toBe(true);
    expect(run({ sub: 'acct-1', role: 'accountant' })).toBe(true);
    for (const role of ['viewer', 'support', 'approver']) {
      expect(() => run({ sub: `${role}-1`, role })).toThrow(ForbiddenException);
    }
    expect(() =>
      run({ sub: 'custom-1', role: 'ops_custom', permissions: ['users:view'] }),
    ).toThrow(ForbiddenException);
  });
});

/**
 * #3504 S2b (BE-12): cancelling a later payout. The give's guard: Super
 * Admin with money approval; head office and the actor header are checked
 * in the handler and the service. Not MCP-readable or writable.
 */
describe('BE-12 cancel of a later payout is Super Admin with money approval, not MCP (#3504)', () => {
  const handler = (
    RewardGiveController.prototype as unknown as Record<string, object>
  ).cancel;
  const guard = new RolesGuard(new Reflector());
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => RewardGiveController,
    } as unknown as ExecutionContext);
  const FLAG = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
  const savedFlag = process.env[FLAG];
  afterEach(() => {
    if (savedFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = savedFlag;
  });

  it('declares superadmin and money approval on the handler, and no permission or MCP key', () => {
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['superadmin']);
    expect(Reflect.getMetadata(MONEY_APPROVAL_KEY, handler)).toBe('route');
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });

  it('with the accountant-only flag unset, lets a Super Admin and the Accountant through and refuses every other role', () => {
    delete process.env[FLAG];
    expect(run({ sub: 'owner-1', role: 'superadmin' })).toBe(true);
    expect(run({ sub: 'acct-1', role: 'accountant' })).toBe(true);
    for (const role of ['viewer', 'support', 'approver']) {
      expect(() => run({ sub: `${role}-1`, role })).toThrow(ForbiddenException);
    }
    expect(() =>
      run({ sub: 'custom-1', role: 'ops_custom', permissions: ['users:view'] }),
    ).toThrow(ForbiddenException);
  });
});

/**
 * #5484: releasing a reward key the server refused. The give's guard: Super
 * Admin with money approval (the Accountant only while
 * WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1); the actor header, head office and
 * "never the admin who asked" are checked in the handler and the service.
 * Not MCP-readable or writable.
 */
describe('#5484 reward key release is Super Admin with money approval, not MCP', () => {
  const handler = (
    RewardGiveController.prototype as unknown as Record<string, object>
  ).releaseKey;
  const guard = new RolesGuard(new Reflector());
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => RewardGiveController,
    } as unknown as ExecutionContext);
  const FLAG = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
  const savedFlag = process.env[FLAG];
  afterEach(() => {
    if (savedFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = savedFlag;
  });

  it('declares superadmin and money approval on the handler, and no permission or MCP key', () => {
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['superadmin']);
    expect(Reflect.getMetadata(MONEY_APPROVAL_KEY, handler)).toBe('route');
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });

  it('with the accountant-only flag unset, lets a Super Admin and the Accountant through and refuses every other role', () => {
    delete process.env[FLAG];
    expect(run({ sub: 'owner-1', role: 'superadmin' })).toBe(true);
    expect(run({ sub: 'acct-1', role: 'accountant' })).toBe(true);
    for (const role of ['viewer', 'support', 'approver']) {
      expect(() => run({ sub: `${role}-1`, role })).toThrow(ForbiddenException);
    }
    expect(() =>
      run({ sub: 'custom-1', role: 'ops_custom', permissions: ['users:view'] }),
    ).toThrow(ForbiddenException);
  });

  it('with the accountant-only flag on, only the Accountant passes', () => {
    process.env[FLAG] = '1';
    expect(run({ sub: 'acct-1', role: 'accountant' })).toBe(true);
    expect(() => run({ sub: 'owner-1', role: 'superadmin' })).toThrow(
      ForbiddenException,
    );
  });
});

/**
 * #4273 slice 2 (BE-08, page 12): notes for admins and saved replies carry
 * the inbox's role and permission: reads as the chat list (`viewer` +
 * `inbox:view`), writes as the reply (`support` + `inbox:manage`), the inbox
 * class guards, no admin MCP key and no rate limit. The list and its counts
 * now carry their own rate limit; these routes do not. Checked with the REAL
 * RolesGuard.
 */
describe('BE-08 inbox notes and saved replies carry the inbox guards (#4273)', () => {
  const reads = ['listNotes', 'listSavedReplies'] as const;
  const writes = [
    'addNote',
    'deleteNote',
    'addSavedReply',
    'updateSavedReply',
    'deleteSavedReply',
  ] as const;
  const guard = new RolesGuard(new Reflector());
  const handler = (controller: object, method: string) =>
    (controller as { prototype: Record<string, object> }).prototype[method];
  const run = (
    controller: object,
    method: string,
    user: Record<string, unknown>,
  ) => {
    try {
      return guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
        getHandler: () => handler(controller, method),
        getClass: () => controller,
      } as unknown as ExecutionContext);
    } catch (error) {
      if (error instanceof ForbiddenException) return 'refused';
      throw error;
    }
  };
  const users: Array<Record<string, unknown>> = [
    { sub: 'viewer-1', role: 'viewer' },
    { sub: 'support-1', role: 'support' },
    { sub: 'approver-1', role: 'approver' },
    { sub: 'superadmin-1', role: 'superadmin' },
    { sub: 'accountant-1', role: 'accountant' },
    { sub: 'c-1', role: 'inbox_agent', permissions: ['inbox:manage'] },
    { sub: 'c-2', role: 'inbox_reader', permissions: ['inbox:view'] },
  ];

  it('sits behind the inbox class guards', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminSupportInboxNotesController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it.each([
    ...reads.map((method) => [method, 'list'] as const),
    ...writes.map((method) => [method, 'send'] as const),
  ])(
    '%s declares what %s declares, and admits and refuses exactly whom it does',
    (method, like) => {
      expect(handler(AdminSupportInboxNotesController, method)).toBeDefined();
      // The list's method guard and budget stay on the list and the counts.
      if (like === 'list') {
        expect(
          Reflect.getMetadata(
            GUARDS_METADATA,
            handler(AdminSupportInboxNotesController, method),
          ),
        ).toBeUndefined();
        expect(
          Reflect.getMetadata(
            RATE_LIMIT_KEY,
            handler(AdminSupportInboxNotesController, method),
          ),
        ).toBeUndefined();
      }
      for (const key of [
        ROLES_KEY,
        PERMISSIONS_KEY,
        ...(like === 'list' ? [] : [GUARDS_METADATA, RATE_LIMIT_KEY]),
        ADMIN_MCP_READ_KEY,
        ADMIN_MCP_WRITE_KEY,
        MONEY_APPROVAL_KEY,
      ]) {
        expect([
          key,
          Reflect.getMetadata(
            key,
            handler(AdminSupportInboxNotesController, method),
          ),
        ]).toEqual([
          key,
          Reflect.getMetadata(key, handler(AdminSupportInboxController, like)),
        ]);
      }
      for (const user of users) {
        expect([
          user.sub,
          run(AdminSupportInboxNotesController, method, user),
        ]).toEqual([user.sub, run(AdminSupportInboxController, like, user)]);
      }
    },
  );

  it('a viewer and an inbox:view role read notes and replies but never change them', () => {
    for (const user of [
      { sub: 'viewer-1', role: 'viewer' },
      { sub: 'c-2', role: 'inbox_reader', permissions: ['inbox:view'] },
    ]) {
      for (const method of reads) {
        expect(run(AdminSupportInboxNotesController, method, user)).toBe(true);
      }
      for (const method of writes) {
        expect(run(AdminSupportInboxNotesController, method, user)).toBe(
          'refused',
        );
      }
    }
    for (const method of writes) {
      expect(
        run(AdminSupportInboxNotesController, method, {
          sub: 'support-1',
          role: 'support',
        }),
      ).toBe(true);
    }
  });
});

/**
 * Support AI stage 3: GET and POST /admin/customer-inbox/:threadId/ai-draft.
 * The read admits exactly whom the chat view admits; the request exactly
 * whom send admits, plus its own rate limit after the class guards. Checked
 * with the REAL RolesGuard on the REAL route metadata.
 */
describe('the inbox AI draft routes carry the chat view and send guards (support AI stage 3)', () => {
  const guard = new RolesGuard(new Reflector());
  const handler = (controller: object, method: string) =>
    (controller as { prototype: Record<string, object> }).prototype[method];
  const run = (
    controller: object,
    method: string,
    user: Record<string, unknown>,
  ) => {
    try {
      return guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
        getHandler: () => handler(controller, method),
        getClass: () => controller,
      } as unknown as ExecutionContext);
    } catch (error) {
      if (error instanceof ForbiddenException) return 'refused';
      throw error;
    }
  };
  const users: Array<Record<string, unknown>> = [
    { sub: 'viewer-1', role: 'viewer' },
    { sub: 'support-1', role: 'support' },
    { sub: 'approver-1', role: 'approver' },
    { sub: 'superadmin-1', role: 'superadmin' },
    { sub: 'accountant-1', role: 'accountant' },
    { sub: 'c-1', role: 'inbox_agent', permissions: ['inbox:manage'] },
    { sub: 'c-2', role: 'inbox_reader', permissions: ['inbox:view'] },
    { sub: 'c-3', role: 'brand_editor', permissions: ['brands:view'] },
    { sub: 'c-4', role: 'unknown_custom' },
  ];

  it('sits behind the inbox class guards', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminSupportAiController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it.each([
    ['latest', 'get'],
    ['request', 'send'],
  ] as const)('%s admits and refuses exactly whom %s does', (method, like) => {
    for (const key of [ROLES_KEY, PERMISSIONS_KEY]) {
      expect([
        key,
        Reflect.getMetadata(key, handler(AdminSupportAiController, method)),
      ]).toEqual([
        key,
        Reflect.getMetadata(key, handler(AdminSupportInboxController, like)),
      ]);
    }
    for (const user of users) {
      expect([user.sub, run(AdminSupportAiController, method, user)]).toEqual([
        user.sub,
        run(AdminSupportInboxController, like, user),
      ]);
    }
  });

  it('rate limits the draft request per admin and is not on the admin MCP', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        handler(AdminSupportAiController, 'request'),
      ),
    ).toEqual([RateLimitGuard]);
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        handler(AdminSupportAiController, 'request'),
      ),
    ).toEqual({
      windowMs: 60_000,
      max: 10,
      authenticatedPrincipal: { maxPerClient: 40 },
    });
    for (const method of ['latest', 'request']) {
      for (const key of [ADMIN_MCP_READ_KEY, ADMIN_MCP_WRITE_KEY]) {
        expect(
          Reflect.getMetadata(key, handler(AdminSupportAiController, method)),
        ).toBeUndefined();
      }
    }
  });

  it('lets a viewer read a draft but never ask for one', () => {
    const viewer = { sub: 'viewer-1', role: 'viewer' };
    expect(run(AdminSupportAiController, 'latest', viewer)).toBe(true);
    expect(run(AdminSupportAiController, 'request', viewer)).toBe('refused');
  });
});

/**
 * #5708 S18 slice 1: GET /admin/dashboard/numbers, the read behind the
 * WebMCP and Admin MCP tool `get_dashboard_numbers`. Viewer and up, no
 * permission a custom role could pass on, Admin MCP readable and never
 * writable, the agent budget and then the route's own limit of 60 a minute,
 * after the class's sign-in and role guards. Checked with the REAL
 * RolesGuard on the REAL route metadata.
 */
describe('GET /admin/dashboard/numbers is a viewer read for the admin agent (#5708)', () => {
  const handler = DashboardController.prototype.getNumbers;
  const guard = new RolesGuard(new Reflector());
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => DashboardController,
    } as unknown as ExecutionContext);

  it('runs the sign-in and role guards, then the agent budget, then the rate limit', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, DashboardController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      WebMcpBudgetGuard,
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 60,
    });
  });

  it('declares viewer and no permission', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
  });

  it('is readable through the admin MCP, and never as a write', () => {
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });

  it.each([
    'viewer',
    'accountant',
    'support',
    'editor',
    'approver',
    'admin',
    'superadmin',
    'super_admin',
  ])('admits %s', (role) => {
    expect(run({ sub: `${role}-1`, role })).toBe(true);
  });

  it('counts a session with no role as a viewer', () => {
    expect(run({ sub: 'legacy-1' })).toBe(true);
  });

  it('refuses a custom role, whatever it holds', () => {
    expect(() =>
      run({
        sub: 'custom-1',
        role: 'marketing_ops',
        permissions: ['dashboard:view', 'conversion:view', 'withdraw:approve'],
      }),
    ).toThrow(ForbiddenException);
  });

  it('leaves the other dashboard reads as they were: no budget, no limit, not MCP readable', () => {
    for (const name of ['getStats', 'getSummary', 'getInsights'] as const) {
      const other = DashboardController.prototype[name];
      expect(Reflect.getMetadata(GUARDS_METADATA, other)).toBeUndefined();
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, other)).toBeUndefined();
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, other)).toBeUndefined();
      expect(Reflect.getMetadata(ROLES_KEY, other)).toEqual(['viewer']);
    }
  });
});

/**
 * #5708 S18 slice 3: GET /admin/members/:id/summary, the read behind the
 * WebMCP and Admin MCP tool `get_member_summary`. Viewer and up, no
 * permission a custom role could pass on, Admin MCP readable and never
 * writable, the agent budget and then the route's own limit of 60 a minute,
 * after the class's sign-in and role guards. Checked with the REAL
 * RolesGuard on the REAL route metadata.
 */
describe('GET /admin/members/:id/summary is a viewer read for the admin agent (#5708)', () => {
  const handler = MemberSummaryController.prototype.getOne;
  const guard = new RolesGuard(new Reflector());
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => MemberSummaryController,
    } as unknown as ExecutionContext);

  it('runs the sign-in and role guards, then the agent budget, then the rate limit', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MemberSummaryController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      WebMcpBudgetGuard,
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 60,
    });
  });

  it('declares viewer and no permission', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
  });

  it('is readable through the admin MCP, and never as a write', () => {
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });

  it.each([
    'viewer',
    'accountant',
    'support',
    'editor',
    'approver',
    'admin',
    'superadmin',
    'super_admin',
  ])('admits %s', (role) => {
    expect(run({ sub: `${role}-1`, role })).toBe(true);
  });

  it('counts a session with no role as a viewer', () => {
    expect(run({ sub: 'legacy-1' })).toBe(true);
  });

  it('refuses a custom role, whatever it holds', () => {
    expect(() =>
      run({
        sub: 'custom-1',
        role: 'marketing_ops',
        permissions: ['member:view', 'withdraw:view', 'withdraw:approve'],
      }),
    ).toThrow(ForbiddenException);
  });
});

/**
 * #5862 P-L4: POST /admin/universal-search, the linked search with the text in
 * the body, beside the GET older admin builds still send. Both are `viewer`
 * on the REAL RolesGuard with every linked screen's read permission, share
 * one per-admin budget, and are never readable through the admin MCP.
 */
describe('GET and POST /admin/universal-search are viewer plus every linked screen read permission (#5862)', () => {
  const guard = new RolesGuard(new Reflector());
  const ALL_FOUR = [
    'conversion:view',
    'users:view',
    'withdraw:view',
    'brands:view',
  ];
  const handlers = {
    GET: UniversalSearchController.prototype.search,
    POST: UniversalSearchController.prototype.searchByBody,
  } as const;
  const run = (
    handler: (typeof handlers)[keyof typeof handlers],
    user: Record<string, unknown>,
  ): boolean | 'refused' => {
    try {
      return guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
        getHandler: () => handler,
        getClass: () => UniversalSearchController,
      } as unknown as ExecutionContext) as boolean;
    } catch (error) {
      if (error instanceof ForbiddenException) return 'refused';
      throw error;
    }
  };

  it('carries AuthAdminGuard, RolesGuard and RateLimitGuard on the class', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, UniversalSearchController),
    ).toEqual([AuthAdminGuard, RolesGuard, RateLimitGuard]);
  });

  it.each(Object.entries(handlers))(
    '%s declares viewer, the four read permissions and the shared per-admin budget, with no MCP key',
    (_method, handler) => {
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual(ALL_FOUR);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
        key: 'admin-universal-search',
        windowMs: 60_000,
        max: 60,
        authenticatedPrincipal: { maxPerClient: 240 },
      });
      expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
    },
  );

  it.each([
    'superadmin',
    'super_admin',
    'approver',
    'admin',
    'support',
    'editor',
    'viewer',
    'accountant',
  ])('admits the built-in %s on both', (role) => {
    expect(run(handlers.GET, { sub: `${role}-1`, role })).toBe(true);
    expect(run(handlers.POST, { sub: `${role}-1`, role })).toBe(true);
  });

  it('admits a custom role holding all four on both, and refuses one missing any', () => {
    for (const handler of Object.values(handlers)) {
      expect(
        run(handler, { sub: 'c-1', role: 'ops_custom', permissions: ALL_FOUR }),
      ).toBe(true);
      for (const missing of ALL_FOUR) {
        expect([
          missing,
          run(handler, {
            sub: 'c-2',
            role: 'ops_custom',
            permissions: ALL_FOUR.filter((p) => p !== missing),
          }),
        ]).toEqual([missing, 'refused']);
      }
    }
  });
});

/**
 * #5796 slice 2: POST /admin/lookup, the command palette's member and record
 * lookup. `viewer` on the REAL RolesGuard with every linked screen's read
 * permission, so a built-in rank passes and a custom role needs all four, as
 * the universal search. Rate limited per signed-in admin, and never readable
 * through the admin MCP.
 */
describe('POST /admin/lookup is viewer plus every linked screen read permission (#5796)', () => {
  const guard = new RolesGuard(new Reflector());
  const handler = AdminLookupController.prototype.lookup;
  const run = (user: Record<string, unknown>): boolean | 'refused' => {
    try {
      return guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
        getHandler: () => handler,
        getClass: () => AdminLookupController,
      } as unknown as ExecutionContext) as boolean;
    } catch (error) {
      if (error instanceof ForbiddenException) return 'refused';
      throw error;
    }
  };
  const ALL_FOUR = [
    'conversion:view',
    'users:view',
    'withdraw:view',
    'brands:view',
  ];

  it('carries AuthAdminGuard, RolesGuard and RateLimitGuard on the class', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminLookupController)).toEqual(
      [AuthAdminGuard, RolesGuard, RateLimitGuard],
    );
  });

  it('declares viewer, the four read permissions and a per-admin budget, with no MCP key', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual(ALL_FOUR);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 60,
      authenticatedPrincipal: { maxPerClient: 240 },
    });
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });

  it.each([
    'superadmin',
    'super_admin',
    'approver',
    'admin',
    'support',
    'editor',
    'viewer',
    'accountant',
  ])('admits the built-in %s', (role) => {
    expect(run({ sub: `${role}-1`, role })).toBe(true);
  });

  it('admits a custom role holding all four, and refuses one missing any', () => {
    expect(run({ sub: 'c-1', role: 'ops_custom', permissions: ALL_FOUR })).toBe(
      true,
    );
    for (const missing of ALL_FOUR) {
      expect([
        missing,
        run({
          sub: 'c-2',
          role: 'ops_custom',
          permissions: ALL_FOUR.filter((p) => p !== missing),
        }),
      ]).toEqual([missing, 'refused']);
    }
  });
});

/**
 * #5710 E7: Send to Super Admin. The REAL RolesGuard on the REAL route
 * metadata. The send and the availability read are open to every built-in
 * role (`viewer` is the floor); the address is a Super Admin's to read and
 * head office's to write (that write is also in the table above). No catalog
 * permission, so no custom role passes any of them; none is on the Admin MCP.
 */
describe('Send to Super Admin: who may reach each route (#5710 E7)', () => {
  const guard = new RolesGuard(new Reflector());
  const handlerOf = (method: string) =>
    (
      AdminProblemReportsController.prototype as unknown as Record<
        string,
        object
      >
    )[method];
  const run = (method: string, user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handlerOf(method),
      getClass: () => AdminProblemReportsController,
    } as unknown as ExecutionContext);
  const ROLES = ['viewer', 'support', 'approver', 'accountant', 'superadmin'];

  it.each([
    ['POST /admin/problem-reports', 'send', ['viewer']],
    ['GET /admin/problem-reports/availability', 'availability', ['viewer']],
    ['GET /admin/problem-reports/email', 'readEmail', ['superadmin']],
    ['PUT /admin/problem-reports/email', 'updateEmail', ['superadmin']],
  ] as const)('%s declares its floor: %j', (_route, method, floor) => {
    expect(handlerOf(method)).toBeDefined();
    expect(Reflect.getMetadata(ROLES_KEY, handlerOf(method))).toEqual([
      ...floor,
    ]);
  });

  it.each(['send', 'availability'])(
    '%s lets every built-in role in and refuses a custom role',
    (method) => {
      for (const role of ROLES) {
        expect(run(method, { sub: `${role}-1`, role })).toBe(true);
      }
      expect(() =>
        run(method, {
          sub: 'custom-1',
          role: 'market_operator',
          permissions: ['adminUsers:manage', 'notification:view'],
        }),
      ).toThrow(ForbiddenException);
    },
  );

  it.each(['readEmail', 'updateEmail'])('%s is Super Admin only', (method) => {
    expect(run(method, { sub: 'super-1', role: 'superadmin' })).toBe(true);
    for (const role of ['viewer', 'support', 'approver', 'accountant']) {
      expect(() => run(method, { sub: `${role}-1`, role })).toThrow(
        ForbiddenException,
      );
    }
  });

  it('guards the class with AuthAdminGuard then RolesGuard, in that order', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminProblemReportsController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it('puts the rate limit after the sign-in and the role on the send, and nowhere else', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, handlerOf('send'))).toEqual([
      RateLimitGuard,
    ]);
    for (const method of ['availability', 'readEmail', 'updateEmail']) {
      expect(
        Reflect.getMetadata(GUARDS_METADATA, handlerOf(method)),
      ).toBeUndefined();
    }
  });

  it('allows 5 an hour per admin, bucketed by the admin, not by the address alone', () => {
    const options = Reflect.getMetadata(RATE_LIMIT_KEY, handlerOf('send'));
    expect(options).toEqual({
      windowMs: 3_600_000,
      max: 5,
      key: 'admin:problem-reports',
      authenticatedPrincipal: { maxPerClient: 30 },
    });
    expect(options).toBe(PROBLEM_REPORT_RATE_LIMIT);
  });

  it('is on no catalog permission and not on the Admin MCP', () => {
    for (const method of ['send', 'availability', 'readEmail', 'updateEmail']) {
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, handlerOf(method)),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(ADMIN_MCP_READ_KEY, handlerOf(method)),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handlerOf(method)),
      ).toBeUndefined();
    }
  });
});
