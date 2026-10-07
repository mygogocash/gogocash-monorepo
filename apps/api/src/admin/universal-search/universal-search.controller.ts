import {
  Controller,
  Get,
  Optional,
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
import { AdminMcpRead } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { UniversalSearchService } from './universal-search.service';

/**
 * #3132 / #3127 H1 — one admin search box: order number, partner record,
 * claim or member → linked chain (read-only).
 */
@ApiTags('Admin Universal Search')
@Controller('admin/universal-search')
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@RateLimit({ windowMs: 60_000, max: 60 })
@Roles('viewer')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class UniversalSearchController {
  constructor(
    private readonly universalSearch: UniversalSearchService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  @Get()
  @AdminMcpRead()
  async search(
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    const result = await this.universalSearch.search(
      q,
      { limit: Number(limit) || undefined },
      access,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'universal_search.viewed',
      entity_type: 'universal_search',
      summary: 'Universal admin search',
      search: q,
      result: { data: result.members },
      subjectField: '_id',
    });
    return result;
  }
}
