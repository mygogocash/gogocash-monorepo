import type { AdminV2EmailCountsResponse } from '@gogocash/contracts';
import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { AdminEmailCountsService } from './admin-email-counts.service';

/**
 * #5723 (email slice 2.3): Transactional emails' 30-day counts, on a
 * controller of its own beside `AdminEmailsController` (same path prefix,
 * same class guards). `viewer` + `notification:view`, like the catalog; head
 * office only in the service (403 EMAIL_COUNTS_COUNTRY_SCOPED). Counts only,
 * no member data, so no access-log row.
 *
 * #5813: the answer also carries the skip counter's numbers, by reason, as
 * additive fields (`skipped_by_reason`, `skips_since`); the route, its guards,
 * its roles and its budget are unchanged.
 */
@ApiTags('Admin emails')
@Controller('admin/emails')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminEmailCountsController {
  constructor(
    private readonly emailCounts: AdminEmailCountsService,
    // Required, not @Optional: a missing scope must fail loudly, never fall
    // back to head office.
    private readonly adminScope: AdminScopeService,
  ) {}

  // Two aggregates over the delivery ledgers per read, so a per-admin budget
  // (10 a minute) and a per-address ceiling for an office behind one NAT.
  @Get('counts')
  @Roles('viewer')
  @RequirePermission('notification:view')
  @UseGuards(RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    authenticatedPrincipal: { maxPerClient: 40 },
  })
  @ApiOperation({
    summary:
      'Per message and channel, the last 30 Bangkok days of both delivery ledgers: sent, failed by kind, rows with no outcome and the last sent time, and, once the skip counter is set up, sends skipped by reason. Head office only; no member data.',
  })
  async counts(@Req() req: Request): Promise<AdminV2EmailCountsResponse> {
    const access = await this.adminScope.resolveFromRequest(req);
    return this.emailCounts.counts(access);
  }
}
