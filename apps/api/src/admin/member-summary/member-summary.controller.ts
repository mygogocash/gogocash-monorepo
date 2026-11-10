import {
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Param,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ADMIN_V2_MEMBER_SUMMARY_READ_ACTION,
  type AdminV2MemberSummary,
} from '@gogocash/contracts';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminMcpRead } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MemberSummaryService } from './member-summary.service';

/**
 * #5708 (S18 slice 3, founder decision Q7 of 7 Nov 2026): one member's
 * summary for the read tool `get_member_summary`, which the admin's
 * in-page WebMCP agent and the remote Admin MCP share. No admin page reads
 * it. Reads only.
 *
 * - `viewer` and up with no permission, so a custom role is refused.
 *   Admin MCP readable. The agent budget (22 calls a minute per admin's
 *   agents, across tabs) and then 60 a minute per client.
 * - Country admins and region leads read a member in their own markets.
 *   A missing market counts as Thailand. A member in any other market
 *   gets the same 404 as a missing id, so their existence is not revealed.
 *   An admin whose countries resolve to none is 403 before anything is read.
 * - No head-office fallback: without the country-scope or access-log
 *   service it refuses, so it can never read every country, or read
 *   unlogged.
 * - The answer is `adminV2MemberSummary`: money cut to 2 decimals,
 *   Bangkok days, and no name, email, phone, national id, address, bank,
 *   account number, wallet address, token or device id.
 * - One access-log entry (`member.summary_viewed`, the market the read was
 *   held to, the member id as the only subject, `via: webmcp` for the
 *   in-page agent) before the summary is sent. The entry does not carry the
 *   summary. If it cannot be written, the read fails.
 */
@ApiTags('Members')
@Controller('admin/members')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MemberSummaryController {
  constructor(
    private readonly memberSummary: MemberSummaryService,
    @Optional() private readonly adminScope?: AdminScopeService,
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  @UseGuards(WebMcpBudgetGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Roles('viewer')
  @AdminMcpRead()
  @Get(':id/summary')
  async getOne(
    @Param('id') id: string,
    @Req() req?: Request,
  ): Promise<AdminV2MemberSummary> {
    requireAdminActor(req);
    if (!this.adminScope || !this.adminActivity) {
      throw new ForbiddenException(
        'The member summary is unavailable right now.',
      );
    }
    const access = await this.adminScope.resolveFromRequest(req ?? {});
    const read = await this.memberSummary.getOne(id, access);
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_MEMBER_SUMMARY_READ_ACTION,
      entity_type: 'user',
      entity_id: read.summary.id,
      summary: 'Viewed a member summary',
      market: read.heldMarket,
      result: [{ user_id: read.summary.id }],
      subjectField: 'user_id',
    });
    return read.summary;
  }
}
