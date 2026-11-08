import {
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ADMIN_V2_DASHBOARD_DEFAULT_RANGE,
  ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION,
  adminV2DashboardNumbers,
  type AdminV2DashboardNumbers,
} from '@gogocash/contracts';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminMcpRead } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { DashboardService } from './dashboard.service';
import {
  DashboardInsightsQueryDto,
  DashboardNumbersQueryDto,
} from './dto/dashboard-query.dto';

@ApiTags('Dashboard')
@Controller('admin/dashboard')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    @Optional() private readonly adminScope?: AdminScopeService,
    // #5708: only the dashboard numbers read writes an access-log entry.
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(undefined);
  }

  @Roles('viewer')
  @Get('stats')
  getStats(@Req() req?: Request) {
    return this.resolveAccess(req).then((access) =>
      access
        ? this.dashboardService.getStats(access)
        : this.dashboardService.getStats(),
    );
  }

  @Roles('viewer')
  @Get('summary')
  getSummary(@Req() req?: Request) {
    return this.resolveAccess(req).then((access) =>
      access
        ? this.dashboardService.getSummary(access)
        : this.dashboardService.getSummary(),
    );
  }

  @Roles('viewer')
  @Get('insights')
  getInsights(@Query() query: DashboardInsightsQueryDto, @Req() req?: Request) {
    return this.resolveAccess(req).then((access) =>
      this.dashboardService.getInsights(
        query.range,
        access ?? HQ_ACCESS,
        query.market,
        // #4366: GoGoCash's share only when the request asks for it.
        { share: query.include === 'share' },
      ),
    );
  }

  /**
   * #5708 (S18 slice 1, founder decision Q7 of 7 Nov 2026): the Platform
   * dashboard's headline numbers for the read tool `get_dashboard_numbers`,
   * which the admin's in-page WebMCP agent and the remote Admin MCP share.
   * No admin page reads it. Reads only.
   *
   * - `viewer` and up with no permission, so a custom role is refused.
   *   Admin MCP readable. The agent budget (22 calls a minute per admin's
   *   agents, across tabs) and then 60 a minute per client.
   * - The insights read for the same range and market, never with the
   *   share, held to the admin's countries there (`insightsCountrySet`): a
   *   market outside them, or no country at all, is 403 before anything is
   *   read. `adminV2DashboardNumbers` keeps only the members, conversions
   *   and withdrawal queue, which those countries narrow.
   * - No head-office fallback: without the country-scope or access-log
   *   service it refuses, so it can never read every country, or read
   *   unlogged.
   * - One access-log entry (`dashboard.numbers_viewed`, the market asked
   *   for, `via: webmcp` for the in-page agent) before the numbers are sent;
   *   if it cannot be written, the read fails.
   */
  @UseGuards(WebMcpBudgetGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Roles('viewer')
  @AdminMcpRead()
  @Get('numbers')
  async getNumbers(
    @Query() query: DashboardNumbersQueryDto,
    @Req() req?: Request,
  ): Promise<AdminV2DashboardNumbers> {
    requireAdminActor(req);
    if (!this.adminScope || !this.adminActivity) {
      throw new ForbiddenException(
        'The dashboard numbers are unavailable right now.',
      );
    }
    const access = await this.adminScope.resolveFromRequest(req ?? {});
    const range = query.range ?? ADMIN_V2_DASHBOARD_DEFAULT_RANGE;
    const market = query.market ? query.market.toUpperCase() : null;
    const insights = await this.dashboardService.getInsights(
      range,
      access,
      market ?? undefined,
      { share: false },
    );
    const numbers = adminV2DashboardNumbers(insights, range, market);
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION,
      entity_type: 'dashboard',
      summary: 'Viewed the dashboard numbers',
      ...(market ? { market } : {}),
    });
    return numbers;
  }
}
