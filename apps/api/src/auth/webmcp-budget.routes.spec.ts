import 'reflect-metadata';

import { AdminActivityController } from 'src/admin/activity/admin-activity.controller';
import { AdminController } from 'src/admin/admin.controller';
import { DashboardController } from 'src/admin/dashboard/dashboard.controller';
import { MemberSummaryController } from 'src/admin/member-summary/member-summary.controller';
import { WithdrawalDetailController } from 'src/admin/withdrawal-detail/withdrawal-detail.controller';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { MissingOrdersController } from 'src/admin/missing-orders/missing-orders.controller';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminMarketAvailabilityController } from 'src/market-availability/admin-market-availability.controller';
import { OfferController } from 'src/offer/offer.controller';
import { PointController } from 'src/point/point.controller';
import { UserController } from 'src/user/user.controller';
import { RateLimitGuard } from './rate-limit.guard';
import { WebMcpBudgetGuard } from './webmcp-budget.guard';

/**
 * #5706 L1: every route behind an admin WebMCP read tool spends the agent's
 * budget. The guard runs after the sign-in and role guards, so it can key on
 * the admin and a refused role spends nothing, and before the route's own
 * rate limit, so an agent call it refuses never spends the page's share. The
 * admin's `toolRoleFloors.test.ts` pins which route each tool reads.
 */
const GUARDS_METADATA = '__guards__';

type Controller = abstract new (...args: never[]) => unknown;

/** The route behind each WebMCP read tool (`packages/admin-mcp` catalog). */
const WEBMCP_ROUTES: Array<[tool: string, Controller, handler: string]> = [
  ['admin_whoami', AdminController, 'getProfile'],
  ['list_offers', OfferController, 'findAllAdmin'],
  ['get_offer', OfferController, 'findOneAdmin'],
  ['search_users', UserController, 'findAll'],
  ['list_conversions', AdminController, 'getConversionAll'],
  ['list_withdrawals', AdminController, 'withdrawAll'],
  ['list_missing_orders', MissingOrdersController, 'findAll'],
  ['list_banners', AdminController, 'getBannerHome'],
  ['list_quests', PointController, 'getAdminQuestOpen'],
  ['list_markets', AdminMarketAvailabilityController, 'read'],
  ['get_fee_rate', AdminController, 'getFeeRate'],
  ['list_activity', AdminActivityController, 'list'],
  // #5708 S18 slice 1: the dashboard numbers.
  ['get_dashboard_numbers', DashboardController, 'getNumbers'],
  // #5708 S18 slice 2: one redacted withdrawal.
  ['get_withdrawal_detail', WithdrawalDetailController, 'getOne'],
  // #5708 S18 slice 3: one redacted member.
  ['get_member_summary', MemberSummaryController, 'getOne'],
];

/** The guards Nest runs for one handler, in order: the class's, then its own. */
function guardsOf(controller: Controller, handler: string): unknown[] {
  const method = (controller.prototype as Record<string, unknown>)[handler];
  expect(typeof method).toBe('function');
  return [
    ...((Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[]) ?? []),
    ...((Reflect.getMetadata(GUARDS_METADATA, method as object) as unknown[]) ??
      []),
  ];
}

describe('WebMcpBudgetGuard on every WebMCP read route (#5706 L1)', () => {
  it('names the 15 read tools', () => {
    expect(WEBMCP_ROUTES).toHaveLength(15);
  });

  it.each(WEBMCP_ROUTES)(
    '%s: after the sign-in and role guards, before the rate limit',
    (_tool, controller, handler) => {
      const guards = guardsOf(controller, handler);
      const budget = guards.indexOf(WebMcpBudgetGuard);

      expect(budget).toBeGreaterThan(-1);
      expect(guards.lastIndexOf(WebMcpBudgetGuard)).toBe(budget);
      expect(guards.indexOf(AuthAdminGuard)).toBeGreaterThan(-1);
      expect(guards.indexOf(AuthAdminGuard)).toBeLessThan(budget);
      expect(guards.indexOf(RolesGuard)).toBeGreaterThan(-1);
      expect(guards.indexOf(RolesGuard)).toBeLessThan(budget);
      const limit = guards.indexOf(RateLimitGuard);
      if (limit !== -1) expect(limit).toBeGreaterThan(budget);
    },
  );
});
