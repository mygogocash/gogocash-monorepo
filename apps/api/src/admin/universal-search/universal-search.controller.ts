import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { roleHasAccess } from '../user-admin/schemas/user-admin.schema';
import { UniversalSearchBodyDto } from './dto/universal-search-body.dto';
import { UniversalSearchQueryDto } from './dto/universal-search-query.dto';
import { UniversalSearchService } from './universal-search.service';

/**
 * The read permission of every screen the search returns rows from: partner
 * records (Conversions), members (Members), payouts (Withdrawals) and claims
 * (Missing Conversions, under Brands). Built-in ranks hold all four; a custom
 * role needs every one, so the search never shows a custom role a record it
 * could not open on its own screen.
 *
 * Compensations are not in this list: they come back only to a built-in rank
 * (see `search`), because their own screens (`GET /admin/rewards` and
 * `GET /admin/wallets/:userId/adjustments`) are viewer-rank routes with no
 * permission list, which every custom role fails.
 */
const UNIVERSAL_SEARCH_PERMISSIONS = [
  'conversion:view',
  'users:view',
  'withdraw:view',
  'brands:view',
] as const;

/**
 * One budget for the GET and the POST (#5862 P-L4), so sending the other
 * method buys no extra searches. The header box searches as the admin types
 * (debounced), so the budget is per signed-in admin, with a wider ceiling per
 * client so admins behind one office address do not share it.
 */
const UNIVERSAL_SEARCH_RATE_LIMIT = {
  key: 'admin-universal-search',
  windowMs: 60_000,
  max: 60,
  authenticatedPrincipal: { maxPerClient: 240 },
};

/**
 * #3132 — one admin search box: a member, partner record, claim, tap or
 * payout, and everything linked to it. Read-only.
 *
 * Country scope comes from the admin's own assignment (`resolveFromRequest`);
 * the scope service is required, never optional, so a wiring mistake fails
 * closed instead of searching every market. Every search is written to the
 * admin access log with the members it returned; if that write fails, the
 * search fails.
 *
 * #5862 P-L4: the admin sends `POST` with the search in the body, so this
 * search's typed email or phone stays out of its request address (the Railway
 * and Cloudflare request logs keep addresses, not bodies). Other admin list
 * reads, such as `GET /user?search=`, still take the text in the address.
 * `GET ?q=` stays for admin builds from before the change, with the same
 * guards, roles, budget and access log.
 */
@ApiTags('Admin Universal Search')
@Controller('admin/universal-search')
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class UniversalSearchController {
  constructor(
    private readonly universalSearch: UniversalSearchService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get()
  @Roles('viewer')
  @RequirePermission(...UNIVERSAL_SEARCH_PERMISSIONS)
  // Handler-level: this budget overrides any class-level @RateLimit, because
  // RateLimitGuard reads the handler's metadata before the class's.
  @RateLimit(UNIVERSAL_SEARCH_RATE_LIMIT)
  async search(@Query() query: UniversalSearchQueryDto, @Req() req: Request) {
    return this.run(query.q, query.limit, req);
  }

  /** #5862 P-L4: the same search with the text in the body. A read: 200. */
  @Post()
  @HttpCode(200)
  @Roles('viewer')
  @RequirePermission(...UNIVERSAL_SEARCH_PERMISSIONS)
  @RateLimit(UNIVERSAL_SEARCH_RATE_LIMIT)
  async searchByBody(
    @Body() body: UniversalSearchBodyDto,
    @Req() req: Request,
  ) {
    return this.run(body.q, body.limit, req);
  }

  private async run(q: string, limit: unknown, req: Request) {
    const access = await this.adminScope.resolveFromRequest(req);
    // The role as RolesGuard reads it, passed through unmodified.
    const role = (req['user'] as { role?: string } | undefined)?.role;
    const result = await this.universalSearch.search(
      q,
      {
        limit,
        includeCompensations: roleHasAccess(role, 'viewer'),
      },
      access,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'universal_search.viewed',
      entity_type: 'universal_search',
      summary:
        'Searched members, partner records, claims, payouts and compensations',
      search: q,
      result: {
        data: result.chains.flatMap((chain) =>
          chain.member ? [chain.member] : [],
        ),
      },
      subjectField: '_id',
    });
    return result;
  }
}
