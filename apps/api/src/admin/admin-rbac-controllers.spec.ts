import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { ROLES_KEY } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { WalletsController } from './wallets/wallets.controller';
import { CreditScoresController } from './credit-scores/credit-scores.controller';
import { MissingOrdersController } from './missing-orders/missing-orders.controller';
import { ReferralsController } from './referrals/referrals.controller';
import { ReferralAttributionRepairController } from './referrals/referral-attribution-repair.controller';
import { TransactionsController } from './transactions/transactions.controller';
import { SubscriptionsController } from './subscriptions/subscriptions.controller';
import { MembershipController } from './membership/membership.controller';
import { DiscoverController } from './discover/discover.controller';
import { CommissionManagementController } from './commission-management/commission-management.controller';
import { SearchController } from './search/search.controller';
import { AdminController } from './admin.controller';
import { PointController } from 'src/point/point.controller';
import { OfferController } from 'src/offer/offer.controller';
import { BrandController } from 'src/brand/brand.controller';
import { PolicyController } from 'src/policy/policy.controller';
import { AdminNotificationController } from './notifications/admin-notification.controller';
import { WithdrawController } from 'src/withdraw/withdraw.controller';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { TrackingLivenessController } from './tracking-liveness/tracking-liveness.controller';
import { FlashSaleAdminController } from 'src/flash-sale/flash-sale-admin.controller';
import { FloatingWidgetAdminController } from 'src/floating-widget/floating-widget-admin.controller';
import { TrackingLinksController } from './tracking-links/tracking-links.controller';
import { BrandGroupingController } from './brand-grouping/brand-grouping.controller';
import { BrandJoinController } from './brand-grouping/brand-join.controller';
import { AdminMoneyOperationsController } from './money-operations/admin-money-operations.controller';
import { ShopLinksController } from './shop-links/shop-links.controller';
import { FeatureStatusController } from './feature-status/feature-status.controller';
import { RejectionReasonsAdminController } from './rejection-reasons/rejection-reasons-admin.controller';
import { UniversalSearchController } from './universal-search/universal-search.controller';
import { MemberActivityController } from './member-activity/member-activity.controller';
import { MemberLookupController } from './member-lookup/member-lookup.controller';
import { AdminLookupController } from './lookup/admin-lookup.controller';
import { AdminGoGoPassController } from './gogopass/admin-gogopass.controller';
import { UntaggedOrdersAdminController } from './untagged-orders/untagged-orders-admin.controller';
import { ShopOrdersWatchAdminController } from './shop-orders-watch/shop-orders-watch-admin.controller';
import { ProgrammeRulesController } from 'src/programme-rules/programme-rules.controller';
import { PartnerListsController } from './partner-lists/partner-lists.controller';
import { RewardsController } from './rewards/rewards.controller';
import { RewardGiveController } from './rewards/reward-give.controller';

const GUARDS = '__guards__';
const rolesOnMethod = (C: unknown, m: string): string[] => {
  const proto = (C as { prototype: Record<string, unknown> }).prototype;
  return (Reflect.getMetadata(ROLES_KEY, proto[m] as object) as string[]) ?? [];
};
const permissionsOnMethod = (C: unknown, m: string): string[] => {
  const proto = (C as { prototype: Record<string, unknown> }).prototype;
  return (
    (Reflect.getMetadata(PERMISSIONS_KEY, proto[m] as object) as string[]) ?? []
  );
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
 * Regression guard for the Phase-1 server-side RBAC rollout. If a future edit
 * removes RolesGuard or a @Roles tier from a money/sensitive admin route, this
 * fails CI instead of silently re-opening it to any authenticated admin.
 */
describe('Admin money/sensitive controllers enforce roles', () => {
  const sensitiveControllers = [
    WalletsController,
    CreditScoresController,
    MissingOrdersController,
    ReferralsController,
    ReferralAttributionRepairController,
    TransactionsController,
    SubscriptionsController,
    MembershipController,
    DiscoverController,
    SearchController,
    CommissionManagementController,
    TrackingLivenessController,
    TrackingLinksController,
    BrandGroupingController,
    // #5486 slice C: the join with Undo.
    BrandJoinController,
    AdminMoneyOperationsController,
    ShopLinksController,
    FeatureStatusController,
    RejectionReasonsAdminController,
    UniversalSearchController,
    // #3477: one member's money history.
    MemberActivityController,
    // #4363: the member lookup the v2 pages share.
    MemberLookupController,
    // #5796: the command palette's member and record lookup.
    AdminLookupController,
    // #4209: the GoGoPass pilot members, their waivers and bonus points.
    AdminGoGoPassController,
    UntaggedOrdersAdminController,
    // #3133 F2: the saved shop-orders-watch runs, head office only.
    ShopOrdersWatchAdminController,
    ProgrammeRulesController,
    // #3112: accepting a smaller partner list as the new baseline.
    PartnerListsController,
    // #3483, #4177 and #4178: the Rewards history, its totals and the Given by list.
    RewardsController,
    // #3504 S1: giving a list of rewards.
    RewardGiveController,
  ];

  it('all attach RolesGuard at the class level', () => {
    for (const C of sensitiveControllers) {
      expect(classGuards(C)).toContain(RolesGuard);
    }
  });

  it('per-route money tiers are declared', () => {
    expect(rolesOnMethod(WalletsController, 'adjust')).toContain('superadmin');
    expect(rolesOnMethod(WalletsController, 'freeze')).toContain('approver');
    expect(rolesOnMethod(WalletsController, 'unfreeze')).toContain('approver');
    expect(rolesOnMethod(CreditScoresController, 'updateConfig')).toContain(
      'superadmin',
    );
    expect(rolesOnMethod(CreditScoresController, 'override')).toContain(
      'approver',
    );
    // #3115: MissingOrdersController has no approve or reject any more; only
    // the partner's own record decides a claim.
    expect(
      (MissingOrdersController.prototype as unknown as Record<string, unknown>)
        .approve,
    ).toBeUndefined();
    expect(
      (MissingOrdersController.prototype as unknown as Record<string, unknown>)
        .reject,
    ).toBeUndefined();
    // #3503: Submit is one-way and nobody is assigned a claim, so neither the
    // undo nor the assign route exists to guard.
    for (const method of ['unsubmit', 'assign']) {
      expect(
        (
          MissingOrdersController.prototype as unknown as Record<
            string,
            unknown
          >
        )[method],
      ).toBeUndefined();
    }
    /*
     * ReferralsController's `approve` and `updateConfig` are gone (#2604). Both
     * were dead: approve acted on a Point row nothing creates any more, and the
     * config wrote a singleton no engine read. What is left on that controller
     * is read-only, and its `viewer` bar is asserted below with the other reads.
     */
    expect(rolesOnMethod(TransactionsController, 'flagTransaction')).toContain(
      'approver',
    );
    for (const method of [
      'findAll',
      'listPayouts',
      'getUserSummary',
      'getReceipt',
      'getInsights',
    ]) {
      expect(rolesOnMethod(ReferralsController, method)).toContain('viewer');
    }
    // Adding a missing inviter changes who earns from whom (#2608). Founder
    // decision D17: applying a repair, and undoing it, is superadmin only,
    // with no permission a custom role could use to get below it. History
    // and preview write nothing and stay `viewer`.
    for (const method of ['apply', 'undo']) {
      expect(
        rolesOnMethod(ReferralAttributionRepairController, method),
      ).toEqual(['superadmin']);
      expect(
        permissionsOnMethod(ReferralAttributionRepairController, method),
      ).toEqual([]);
    }
    for (const method of ['history', 'preview']) {
      expect(
        rolesOnMethod(ReferralAttributionRepairController, method),
      ).toContain('viewer');
    }
    expect(rolesOnMethod(TrackingLivenessController, 'list')).toContain(
      'viewer',
    );
    expect(rolesOnMethod(TrackingLivenessController, 'probe')).toContain(
      'approver',
    );
    expect(permissionsOnMethod(TrackingLivenessController, 'probe')).toContain(
      'brands:manage',
    );
    expect(rolesOnMethod(TrackingLivenessController, 'unhide')).toContain(
      'approver',
    );
    expect(rolesOnMethod(TrackingLivenessController, 'catalogSync')).toContain(
      'superadmin',
    );
    expect(
      rolesOnMethod(TrackingLivenessController, 'clearOverride'),
    ).toContain('superadmin');
  });

  // Grouping links into a brand changes the name, logo and cover customers see
  // on every grouped link (#2875). Every route, reads included, stays at
  // superadmin, and no catalog permission can lower that bar.
  it('brand grouping routes are superadmin with no catalog permission', () => {
    for (const method of ['list', 'preview', 'apply', 'undo']) {
      expect(rolesOnMethod(BrandGroupingController, method)).toEqual([
        'superadmin',
      ]);
      expect(permissionsOnMethod(BrandGroupingController, method)).toEqual([]);
    }
  });

  // #5486 slice C: the join moves a partner link into a brand, and its Undo
  // out of it, so both keep grouping's bar.
  it('brand join routes are superadmin with no catalog permission', () => {
    for (const method of ['join', 'undo']) {
      expect(rolesOnMethod(BrandJoinController, method)).toEqual([
        'superadmin',
      ]);
      expect(permissionsOnMethod(BrandJoinController, method)).toEqual([]);
    }
  });

  // Money and attribution decisions from the admin (#2889). Writes sit at
  // the tier of the action they replace; the month-wide Involve apply is
  // superadmin with no permission a custom role could use to get below it.
  it('money-operation routes keep their tiers', () => {
    const C = AdminMoneyOperationsController;
    expect(rolesOnMethod(C, 'listHeld')).toEqual(['viewer']);
    // #3108 slice 3: read-only, HQ-only in the service, no permission.
    expect(rolesOnMethod(C, 'listUnclaimed')).toEqual(['viewer']);
    expect(permissionsOnMethod(C, 'listUnclaimed')).toEqual([]);
    for (const method of [
      'previewHeld',
      'decideHeld',
      'previewInvolveRefresh',
      // #3103: changes who a held untagged Involve order is credited to.
      'previewClaimAttach',
      'claimAttach',
      // #5211: page 22's IDs box, the floor of the single-ID re-read.
      'previewInvolveRereadIds',
      'applyInvolveRereadIds',
    ]) {
      expect(rolesOnMethod(C, method)).toEqual(['approver']);
      expect(permissionsOnMethod(C, method)).toEqual(['conversion:manage']);
    }
    for (const method of [
      'listStranded',
      'previewMyCashback',
      'adjudicateMyCashback',
    ]) {
      expect(rolesOnMethod(C, method)).toEqual(['approver']);
      expect(permissionsOnMethod(C, method)).toEqual(['withdraw:approve']);
    }
    expect(rolesOnMethod(C, 'applyInvolveRefresh')).toEqual(['superadmin']);
    expect(permissionsOnMethod(C, 'applyInvolveRefresh')).toEqual([]);
    expect(classGuards(C)).toEqual([AuthAdminGuard, RolesGuard]);
  });

  // #3131: the unsorted rejection-note list is a read at `viewer`; saving a
  // type for a note changes how later rejected orders are typed, so it sits
  // at the conversion-decision tier.
  it('rejection-reason routes keep their tiers', () => {
    const C = RejectionReasonsAdminController;
    expect(rolesOnMethod(C, 'listUnmapped')).toEqual(['viewer']);
    expect(permissionsOnMethod(C, 'listUnmapped')).toEqual([]);
    expect(rolesOnMethod(C, 'mapNote')).toEqual(['approver']);
    expect(permissionsOnMethod(C, 'mapNote')).toEqual(['conversion:manage']);
    expect(classGuards(C)).toEqual([AuthAdminGuard, RolesGuard]);
  });

  // #3130: the weekly untagged-order counts are a read at `viewer`, like the
  // held-conversion list; the controller refuses anyone below head office.
  it('untagged-order counts are a viewer read', () => {
    const C = UntaggedOrdersAdminController;
    expect(rolesOnMethod(C, 'weekly')).toEqual(['viewer']);
    expect(permissionsOnMethod(C, 'weekly')).toEqual([]);
    expect(rolesOnMethod(C, 'getSettings')).toEqual(['viewer']);
    expect(permissionsOnMethod(C, 'getSettings')).toEqual([]);
    expect(rolesOnMethod(C, 'patchSettings')).toEqual(['approver']);
    expect(permissionsOnMethod(C, 'patchSettings')).toEqual([
      'conversion:manage',
    ]);
    expect(classGuards(C)).toEqual([AuthAdminGuard, RolesGuard]);
  });

  // #3133 F2: the saved shop-orders-watch runs are a read at `viewer`; the
  // controller refuses anyone below head office.
  it('shop orders watch runs are a viewer read', () => {
    const C = ShopOrdersWatchAdminController;
    expect(rolesOnMethod(C, 'list')).toEqual(['viewer']);
    expect(permissionsOnMethod(C, 'list')).toEqual([]);
    expect(classGuards(C)).toEqual([AuthAdminGuard, RolesGuard]);
  });

  // #3483, #4177 and #4178: the Rewards history, its totals and the Given by
  // list are reads at `viewer` with no permission; the service applies the
  // country scope.
  it('rewards history, totals and Given by list are viewer reads', () => {
    const C = RewardsController;
    for (const method of ['listHistory', 'summary', 'listGivers']) {
      expect(rolesOnMethod(C, method)).toEqual(['viewer']);
      expect(permissionsOnMethod(C, method)).toEqual([]);
    }
    expect(classGuards(C)).toEqual([AuthAdminGuard, RolesGuard]);
  });

  // #3130 slice D: a programme's rules record decides whether it may go live,
  // so recording one is superadmin (the "Partner allows cashback" tier) with
  // no catalog permission. The report and one programme's rules are reads.
  it('programme rules: reads are viewer + brands:view, recording is superadmin', () => {
    const C = ProgrammeRulesController;
    expect(rolesOnMethod(C, 'report')).toEqual(['viewer']);
    expect(permissionsOnMethod(C, 'report')).toEqual(['brands:view']);
    expect(rolesOnMethod(C, 'viewForOffer')).toEqual(['viewer']);
    expect(permissionsOnMethod(C, 'viewForOffer')).toEqual(['brands:view']);
    expect(rolesOnMethod(C, 'record')).toEqual(['superadmin']);
    expect(permissionsOnMethod(C, 'record')).toEqual([]);
    expect(classGuards(C)).toEqual([AuthAdminGuard, RolesGuard]);
  });

  // A shop link sets a customer cashback rate and picks the programme whose
  // tracking the order goes through (#2835). Reads are `viewer`; every write,
  // and the Xtra import preview that leads to one, is superadmin with no
  // catalog permission, like the brand pages.
  // #3112 accept this list: the read is viewer; preview and accept move the
  // short-list guard's baseline for a whole partner, so they are superadmin
  // with no permission a custom role could use to get below it.
  it('partner-list routes: read is viewer, preview and accept are superadmin with no permission', () => {
    expect(rolesOnMethod(PartnerListsController, 'status')).toEqual(['viewer']);
    for (const method of ['preview', 'accept']) {
      expect(rolesOnMethod(PartnerListsController, method)).toEqual([
        'superadmin',
      ]);
      expect(permissionsOnMethod(PartnerListsController, method)).toEqual([]);
    }
  });

  it('shop-link routes: reads are viewer, writes superadmin with no catalog permission', () => {
    for (const method of ['list', 'programmes', 'get']) {
      expect(rolesOnMethod(ShopLinksController, method)).toEqual(['viewer']);
      expect(permissionsOnMethod(ShopLinksController, method)).toEqual([]);
    }
    for (const method of [
      'create',
      'update',
      'previewXtraImport',
      'applyXtraImport',
    ]) {
      expect(rolesOnMethod(ShopLinksController, method)).toEqual([
        'superadmin',
      ]);
      expect(permissionsOnMethod(ShopLinksController, method)).toEqual([]);
    }
  });

  // #3132: the universal search returns rows from four screens, so a custom
  // role needs every one of their read permissions; built-in ranks pass on
  // the `viewer` floor.
  // #5862 P-L4: the POST (search in the body) carries the GET's tier.
  it('universal search is viewer plus every linked screen’s read permission', () => {
    for (const method of ['search', 'searchByBody']) {
      expect(rolesOnMethod(UniversalSearchController, method)).toEqual([
        'viewer',
      ]);
      expect(permissionsOnMethod(UniversalSearchController, method)).toEqual([
        'conversion:view',
        'users:view',
        'withdraw:view',
        'brands:view',
      ]);
    }
    expect(classGuards(UniversalSearchController)).toContain(AuthAdminGuard);
  });

  // #3477: the member activity timeline is a member read like list-check-admin.
  it('member activity timeline is a viewer read', () => {
    expect(rolesOnMethod(MemberActivityController, 'list')).toEqual(['viewer']);
    expect(classGuards(MemberActivityController)).toContain(AuthAdminGuard);
  });

  // #4363: `viewer` on the guard with no permission list, so a custom role is
  // refused there; the handler admits support and up and the built-in
  // Accountant (pinned in admin-rbac-guards.spec.ts).
  it('member lookup is a viewer route with no permission list', () => {
    expect(rolesOnMethod(MemberLookupController, 'lookup')).toEqual(['viewer']);
    expect(permissionsOnMethod(MemberLookupController, 'lookup')).toEqual([]);
    expect(classGuards(MemberLookupController)).toContain(AuthAdminGuard);
  });

  // #5796: the palette lookup returns members, partner records, payouts and
  // claims, so a custom role needs every linked screen's read permission, as
  // the universal search does; built-in ranks pass on the `viewer` floor.
  it('palette lookup is viewer plus every linked screen’s read permission', () => {
    expect(rolesOnMethod(AdminLookupController, 'lookup')).toEqual(['viewer']);
    expect(permissionsOnMethod(AdminLookupController, 'lookup')).toEqual([
      'conversion:view',
      'users:view',
      'withdraw:view',
      'brands:view',
    ]);
    expect(classGuards(AdminLookupController)).toContain(AuthAdminGuard);
  });

  // #4209: the GoGoPass admin reads are member reads at the viewer floor,
  // like the member billing read, with no permission list.
  it('GoGoPass summary, list and member are viewer reads with no permission list', () => {
    for (const method of ['summary', 'members', 'member']) {
      expect(rolesOnMethod(AdminGoGoPassController, method)).toEqual([
        'viewer',
      ]);
      expect(permissionsOnMethod(AdminGoGoPassController, method)).toEqual([]);
    }
    expect(classGuards(AdminGoGoPassController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
  });

  it('config controllers carry a class-level minimum tier', () => {
    expect(rolesOnClass(SubscriptionsController)).toContain('superadmin');
    expect(rolesOnClass(MembershipController)).toContain('superadmin');
    // #5133 L2: DiscoverController keeps the fail-closed support default on
    // the class so a future route without its own @Roles is not open to a
    // viewer. Only the read overrides it with viewer + brands:view.
    expect(rolesOnClass(DiscoverController)).toContain('support');
    // SearchController deliberately has NO class-level tier since #279 —
    // reads are viewer-open, writes are support-gated per route
    // (pinned in search/search.controller.spec.ts).
    expect(rolesOnClass(SearchController)).toEqual([]);
    expect(rolesOnClass(CommissionManagementController)).toContain('support');
  });
});

/**
 * Phase 2: routes the Phase-1 pass left unguarded (fail-open to viewer) or
 * under-tiered. RolesGuard is opt-in per route, so an undecorated mutation is
 * reachable by ANY authenticated admin (viewer floor). These assertions pin the
 * closed tiers so a future edit can't silently re-open them.
 */
describe('Admin Phase-2 RBAC gap closures', () => {
  it('AdminController attaches RolesGuard at the class level', () => {
    expect(classGuards(AdminController)).toContain(RolesGuard);
  });

  it('previously-unguarded mutations now require a tier', () => {
    // Homepage "top brands" merchandising (writes the banner config).
    expect(rolesOnMethod(AdminController, 'saveTopBrands')).toContain(
      'approver',
    );
    // Internal case notes — a read-only viewer must not be able to write them.
    expect(rolesOnMethod(MissingOrdersController, 'addNote')).toContain(
      'support',
    );
    // Marking a claim as sent to the partner is case work, like a note:
    // support and up, never a read-only viewer. It is one-way (#3503), so
    // there is no undo route to guard.
    expect(rolesOnMethod(MissingOrdersController, 'submit')).toContain(
      'support',
    );
    expect(permissionsOnMethod(MissingOrdersController, 'submit')).toContain(
      'brands:manage',
    );
    // Dead create() stub — guarded so it cannot be silently implemented open.
    expect(rolesOnMethod(AdminController, 'create')).toContain('superadmin');
  });

  it('offer country-membership is superadmin (tags countries_iso without cloning)', () => {
    expect(
      rolesOnMethod(AdminController, 'patchOfferCountryMembership'),
    ).toContain('superadmin');
  });

  // #6498: any admin who manages brands sets up an upsize. The upsize-only save
  // takes the brand-manage bar; base commission, max cap and tracking link stay
  // on update-offer's superadmin bar.
  it('upsize-only save is open to brand managers (support + brands:manage)', () => {
    expect(methodGuards(AdminController, 'updateOfferUpsize')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(AdminController, 'updateOfferUpsize')).toEqual([
      'support',
    ]);
    expect(permissionsOnMethod(AdminController, 'updateOfferUpsize')).toEqual([
      'brands:manage',
    ]);
  });

  it.each([
    ['super_admin', true],
    ['admin', true],
    ['editor', true],
    ['accountant', false],
    ['viewer', false],
  ])(
    'upsize-only save > given the %s role > then the guard lets it through: %p',
    (role, allowed) => {
      const guard = new RolesGuard(new Reflector());
      const context = {
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
        getHandler: () => AdminController.prototype.updateOfferUpsize,
        getClass: () => AdminController,
      } as unknown as ExecutionContext;
      if (allowed) {
        expect(guard.canActivate(context)).toBe(true);
      } else {
        expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
      }
    },
  );

  it('update-offer is raised to superadmin (edits commission_store/max_cap)', () => {
    expect(rolesOnMethod(AdminController, 'updateOffer')).toContain(
      'superadmin',
    );
    // The raise must REPLACE approver: @Roles(...) passes if the role meets ANY
    // listed tier, so leaving 'approver' in would keep the weaker bar.
    expect(rolesOnMethod(AdminController, 'updateOffer')).not.toContain(
      'approver',
    );
  });

  // #3112 S4: the member-rate check is a read for the brand page warning; it
  // writes nothing, so it sits at the brand read bar.
  it('offer member-rate check is a viewer read with brands:view', () => {
    expect(methodGuards(AdminController, 'getOfferMemberRateCheck')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(AdminController, 'getOfferMemberRateCheck')).toEqual([
      'viewer',
    ]);
    expect(
      permissionsOnMethod(AdminController, 'getOfferMemberRateCheck'),
    ).toEqual(['brands:view']);
  });

  // #3106: the brand terms history is a read for the brand page; it writes
  // nothing, so it sits at the same bar as the member-rate check.
  it('offer terms history is a viewer read with brands:view', () => {
    expect(methodGuards(AdminController, 'getOfferTermsHistory')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(AdminController, 'getOfferTermsHistory')).toEqual([
      'viewer',
    ]);
    expect(
      permissionsOnMethod(AdminController, 'getOfferTermsHistory'),
    ).toEqual(['brands:view']);
  });

  it('quest task updates require superadmin because they edit point economics', () => {
    expect(rolesOnMethod(PointController, 'updateQuestTasks')).toContain(
      'superadmin',
    );
  });

  it('quest reward updates require superadmin because they edit payouts', () => {
    expect(rolesOnMethod(PointController, 'updateQuestRewards')).toContain(
      'superadmin',
    );
  });

  it('quest campaign create and close require superadmin because they control public campaigns', () => {
    expect(rolesOnMethod(PointController, 'createQuest')).toContain(
      'superadmin',
    );
    expect(rolesOnMethod(PointController, 'closeQuest')).toContain(
      'superadmin',
    );
  });

  it('bulk transaction CSV export is restricted to support+', () => {
    expect(rolesOnMethod(TransactionsController, 'exportCsv')).toContain(
      'support',
    );
  });

  it('manual point award route requires authenticated superadmin access', () => {
    expect(methodGuards(PointController, 'savePoint')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(PointController, 'savePoint')).toContain('superadmin');
  });

  it('admin offer inventory is not publicly reachable', () => {
    expect(methodGuards(OfferController, 'findAllAdmin')).toContain(
      AuthAdminGuard,
    );
  });

  // #2842: the full category record (revision, lifecycle, banner) moved off
  // the public list onto this admin read.
  it('admin category list requires an admin session at viewer rank', () => {
    expect(methodGuards(OfferController, 'getAdminCategoryList')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(OfferController, 'getAdminCategoryList')).toEqual([
      'viewer',
    ]);
    expect(methodGuards(OfferController, 'getCategoryList')).toEqual([]);
  });

  it('brand write routes require support+ because they control customer-visible brand records', () => {
    for (const method of ['create', 'update', 'remove']) {
      expect(methodGuards(BrandController, method)).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
      expect(rolesOnMethod(BrandController, method)).toContain('support');
    }
  });

  // #2875: the delete warnings read has the same bar as the delete it warns
  // about (support + brands:manage).
  it('brand delete warnings use the same tier and permission as the delete', () => {
    expect(methodGuards(BrandController, 'deleteWarnings')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(BrandController, 'deleteWarnings')).toEqual(
      rolesOnMethod(BrandController, 'remove'),
    );
    expect(permissionsOnMethod(BrandController, 'deleteWarnings')).toEqual(
      permissionsOnMethod(BrandController, 'remove'),
    );
    expect(permissionsOnMethod(BrandController, 'remove')).toEqual([
      'brands:manage',
    ]);
  });

  // #3981: switching a brand off (and on again) hides it from members like
  // the delete does, so it has the delete's bar (support + brands:manage).
  it('brand switch uses the same tier and permission as the delete', () => {
    expect(methodGuards(BrandController, 'switchBrand')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(BrandController, 'switchBrand')).toEqual(
      rolesOnMethod(BrandController, 'remove'),
    );
    expect(permissionsOnMethod(BrandController, 'switchBrand')).toEqual(
      permissionsOnMethod(BrandController, 'remove'),
    );
  });

  it('affiliate integration routes preserve their stricter money-path tiers', () => {
    for (const method of [
      'listIntegrationCandidates',
      'attachIntegration',
      'updateIntegration',
      'syncIntegration',
      'upsertRoute',
    ]) {
      expect(methodGuards(BrandController, method)).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
      expect(rolesOnMethod(BrandController, method)).toContain('superadmin');
    }
    expect(rolesOnMethod(BrandController, 'stageProductImport')).toContain(
      'support',
    );
    expect(rolesOnMethod(BrandController, 'reviewProductImport')).toContain(
      'approver',
    );
  });

  it('policy category create requires support+ (mutation; a viewer must not mint categories)', () => {
    expect(rolesOnMethod(AdminController, 'createCategory')).toContain(
      'support',
    );
  });

  it('update banner home requires support+ to align with admin banner:manage', () => {
    expect(rolesOnMethod(AdminController, 'updateBannerHome')).toContain(
      'support',
    );
    expect(rolesOnMethod(AdminController, 'updateBannerHome')).not.toContain(
      'superadmin',
    );
  });

  it('update specific page banner requires support+ to align with admin banner:manage', () => {
    expect(
      rolesOnMethod(AdminController, 'updateSpecificPageBanner'),
    ).toContain('support');
    expect(
      rolesOnMethod(AdminController, 'updateSpecificPageBanner'),
    ).not.toContain('superadmin');
  });

  it('create offer requires approver+ to align with admin brands:manage', () => {
    expect(methodGuards(OfferController, 'createOffer')).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
    expect(rolesOnMethod(OfferController, 'createOffer')).toContain('approver');
    expect(rolesOnMethod(OfferController, 'createOffer')).not.toContain(
      'superadmin',
    );
  });

  it('commission fetch-best and deeplink updates require approver+', () => {
    expect(
      rolesOnMethod(CommissionManagementController, 'fetchBest'),
    ).toContain('approver');
    expect(
      rolesOnMethod(CommissionManagementController, 'updateDeeplink'),
    ).toContain('approver');
  });

  it('requires catalog permissions on remaining merchandising writes', () => {
    expect(permissionsOnMethod(AdminController, 'saveTopBrands')).toEqual([
      'brands:manage',
    ]);
    expect(permissionsOnMethod(AdminController, 'saveLandingRails')).toEqual([
      'brands:manage',
    ]);
    expect(permissionsOnMethod(AdminController, 'updateBannerHome')).toEqual([
      'banner:manage',
    ]);
    expect(permissionsOnMethod(AdminController, 'createCategory')).toEqual([
      'brands:manage',
    ]);
    expect(permissionsOnMethod(DiscoverController, 'addItem')).toEqual([
      'brands:manage',
    ]);
    // #5127: viewers with brands:view read the sections; every write stays
    // support + brands:manage.
    expect(rolesOnMethod(DiscoverController, 'getSections')).toEqual([
      'viewer',
    ]);
    expect(permissionsOnMethod(DiscoverController, 'getSections')).toEqual([
      'brands:view',
    ]);
    for (const write of [
      'reorderItems',
      'addItem',
      'updateItem',
      'deleteItem',
    ]) {
      expect(rolesOnMethod(DiscoverController, write)).toEqual(['support']);
      expect(permissionsOnMethod(DiscoverController, write)).toEqual([
        'brands:manage',
      ]);
    }
    expect(permissionsOnMethod(PolicyController, 'upsert')).toEqual([
      'brands:manage',
    ]);
    expect(permissionsOnMethod(PolicyController, 'purge')).toEqual([]);
    expect(permissionsOnMethod(MissingOrdersController, 'submit')).toEqual([
      'brands:manage',
    ]);
    expect(permissionsOnMethod(MissingOrdersController, 'addNote')).toEqual([
      'brands:manage',
    ]);
    expect(
      permissionsOnMethod(
        AdminController,
        'updateConversionDataByConversionId',
      ),
    ).toEqual(['conversion:manage']);
  });

  it('#377: policy authoring routes attach RolesGuard and require support+', () => {
    // upsert and aggregate previously attached only AuthAdminGuard —
    // without RolesGuard they fail open to ANY authenticated admin,
    // including viewer, contradicting the viewer=read-only contract.
    for (const method of ['upsert', 'aggregate']) {
      expect(methodGuards(PolicyController, method)).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
      expect(rolesOnMethod(PolicyController, method)).toContain('support');
    }
  });
});

/**
 * The notification bell is uniformly `viewer` since #1863, but it keeps its own
 * block because the reasoning is worth stating rather than folding into a list.
 *
 * Reads are `viewer`: they surface only ids, offer names and amounts a viewer can
 * already see on /withdraw and /brands. Writes are ALSO `viewer`, because read
 * state is now PER-ADMIN — marking an item read clears only the caller's badge,
 * so it is a personal preference rather than a team-visible mutation.
 *
 * Before #1863 read state was shared and writes required `support`, so that a
 * read-only viewer could not silence the team's queue. That reason disappeared
 * with the shared model. If shared read state ever returns, this tier must rise
 * with it — see the index comment on AdminNotificationReadSchema.
 */
/**
 * v2 Home engagement (design-mix port): Banner › Flash Sale and Banner ›
 * Floating widget. Same RBAC as the other banner surfaces — reads at `viewer`
 * + `banner:view`, writes (including the widget art upload) at `support` +
 * `banner:manage`. RolesGuard fails open on an empty requirement, so every
 * route must carry its tier.
 */
describe('Engagement admin routes keep the banner tiers', () => {
  it.each([[FlashSaleAdminController], [FloatingWidgetAdminController]])(
    '%p attaches both admin guards at the class level',
    (controller) => {
      expect(classGuards(controller)).toEqual([AuthAdminGuard, RolesGuard]);
    },
  );

  it.each([
    [FlashSaleAdminController, 'list', 'viewer', 'banner:view'],
    [FlashSaleAdminController, 'create', 'support', 'banner:manage'],
    [FlashSaleAdminController, 'update', 'support', 'banner:manage'],
    [FlashSaleAdminController, 'remove', 'support', 'banner:manage'],
    [FloatingWidgetAdminController, 'getSet', 'viewer', 'banner:view'],
    [FloatingWidgetAdminController, 'replaceSet', 'support', 'banner:manage'],
    [FloatingWidgetAdminController, 'uploadMedia', 'support', 'banner:manage'],
  ] as const)(
    '%p.%s requires %s and %s',
    (controller, method, role, permission) => {
      expect(rolesOnMethod(controller, method)).toEqual([role]);
      expect(permissionsOnMethod(controller, method)).toEqual([permission]);
    },
  );
});

describe('Admin notification inbox role split', () => {
  it('attaches both admin guards at the class level', () => {
    expect(classGuards(AdminNotificationController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it.each([['list'], ['unreadCount']])(
    'read route %s is viewer-readable',
    (method) => {
      expect(rolesOnMethod(AdminNotificationController, method)).toContain(
        'viewer',
      );
    },
  );

  it.each([['markRead'], ['markAllRead']])(
    'write route %s is viewer-writable, because it only clears the caller badge',
    (method) => {
      expect(rolesOnMethod(AdminNotificationController, method)).toContain(
        'viewer',
      );
    },
  );
});

/**
 * These three routes carried `@UseGuards(AuthAdminGuard)` with no `@Roles(...)`.
 * That combination is not "unrestricted by oversight" — it is actively open:
 * `RolesGuard` fails OPEN on an empty requirement (roles.guard.ts:33), and
 * `AuthAdminGuard` authenticates without ever authorizing. Any authenticated
 * admin down to `viewer` could therefore reach all three.
 *
 * They are the platform's reward-minting surface:
 *   - createRewardList        DELETES and recreates the `quest` reward list,
 *                             i.e. rewrites what every quest winner is paid.
 *   - createConversionReward  mints a conversion (money) for a user.
 *   - adminAddRewardConversion  fires the monthly rank payout run.
 *
 * `superadmin` matches the tier already required of the comparable minting
 * routes — PointController.savePoint (manual point award) and
 * WalletsController.adjust — rather than the `approver` tier used by
 * withdraw approve/mark-paid, which only settles an amount a user already
 * earned. Minting is strictly more powerful than approving.
 */
describe('Withdraw reward-minting routes require superadmin', () => {
  const mintingRoutes = [
    'adminAddRewardConversion',
    'createRewardList',
    'createConversionReward',
  ];

  it.each(mintingRoutes.map((m) => [m]))(
    '%s attaches RolesGuard alongside AuthAdminGuard',
    (method) => {
      expect(methodGuards(WithdrawController, method)).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
    },
  );

  it.each(mintingRoutes.map((m) => [m]))(
    '%s declares a tier, so RolesGuard cannot fail open',
    (method) => {
      const roles = rolesOnMethod(WithdrawController, method);
      expect(roles).toContain('superadmin');
      expect(roles).not.toContain('viewer');
    },
  );
});
