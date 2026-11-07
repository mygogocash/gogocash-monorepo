import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Patch,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AdminMcpRead } from '../admin/admin-mcp-write';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { WebMcpBudgetGuard } from '../auth/webmcp-budget.guard';
import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { UpdateMarketAvailabilityDto } from './dto/update-market-availability.dto';
import { MarketAvailabilityService } from './market-availability.service';
import { MarketsSummaryService } from './markets-summary.service';

/** The words `requireGlobalSettingWrite` uses when the scope cannot be read. */
const MARKET_SWITCH_UNAVAILABLE =
  'This setting cannot be changed right now. Nothing was saved.';

/**
 * The admin surface for market launch state and per-market payout brakes.
 *
 * Admin-only, with no public counterpart: unlike the login matrix, no
 * unauthenticated client needs to read which markets are open, so there is no
 * reason to expose a second unguarded controller.
 */
@ApiTags('Admin Market Availability')
@Controller('admin/market-availability')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminMarketAvailabilityController {
  constructor(
    private readonly availabilityService: MarketAvailabilityService,
    private readonly summaryService: MarketsSummaryService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /*
   * #4361: the scope of the market counts. A session with no admin identity
   * is refused first (401). Without the scope service, or when the scope
   * cannot be read, the call fails: nothing is counted as head office.
   */
  private async requireMarketsSummaryAccess(
    req: Request,
  ): Promise<AdminGeoAccess> {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The market counts are unavailable right now.',
      );
    }
    return this.adminScope.resolveFromRequest(req);
  }

  /*
   * #4922: the scope of a market switch. Each change names one country, so a
   * country or region admin may change only their own (the service checks
   * the country). The handler refuses a session with no admin identity
   * first (401). Without the scope service the change is refused, and a
   * scope read that fails stops it: nothing is read as head office.
   */
  private async requireMarketWriteAccess(
    req: Request,
  ): Promise<AdminGeoAccess> {
    if (!this.adminScope) {
      throw new ForbiddenException(MARKET_SWITCH_UNAVAILABLE);
    }
    return this.adminScope.resolveFromRequest(req);
  }

  /** Resolved state plus recorded rows. Reveals no secret, so read tier. */
  @Get()
  @Roles('viewer')
  @AdminMcpRead()
  @UseGuards(WebMcpBudgetGuard)
  read() {
    return this.availabilityService.getView();
  }

  /*
   * #4361 (BE-02, page 71): the counts for the Markets confirm pop-ups, per
   * country the list shows (`MarketsSummaryService.summary`). The list's
   * guards exactly: `viewer` and readable through the admin MCP, with no
   * permission, no rate limit and no read row, and the browser agent's budget
   * (#5706 L1). Unlike the list, each admin
   * gets its own countries only; head office gets every one. No query is
   * read, as the list reads none.
   */
  @Get('summary')
  @Roles('viewer')
  @AdminMcpRead()
  @UseGuards(WebMcpBudgetGuard)
  async summary(@Req() req: Request) {
    const access = await this.requireMarketsSummaryAccess(req);
    return this.summaryService.summary(access, new Date());
  }

  /**
   * Change one market's state.
   *
   * `superadmin` because both flags are money-path controls: closing a market
   * stops accounts being placed in it, and pulling the brake stops every
   * withdrawal request that market can file. The service refuses to close the
   * home market with 409 regardless of role — that invariant is not a
   * permission, so no role can spend it.
   *
   * #4922: rank is not scope. A Super Admin assigned to some countries
   * changes only those; any other country is refused with 403
   * (`ADMIN_GEO_OUT_OF_SCOPE`) before anything is read, saved or logged.
   * Head office changes every country.
   */
  @Patch()
  @Roles('superadmin')
  async update(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: UpdateMarketAvailabilityDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    const access = await this.requireMarketWriteAccess(req);
    return this.availabilityService.applyPatch(dto, actor, access);
  }
}
