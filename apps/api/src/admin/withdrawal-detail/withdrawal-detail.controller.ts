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
  ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION,
  type AdminV2WithdrawalDetail,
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
import { WithdrawalDetailService } from './withdrawal-detail.service';

/**
 * #5708 (S18 slice 2, founder decision Q7 of 7 Nov 2026): one withdrawal
 * request for the read tool `get_withdrawal_detail`, which the admin's
 * in-page WebMCP agent and the remote Admin MCP share. No admin page reads
 * it. Reads only. The queue stays `GET /admin/withdraw-all`.
 *
 * - `viewer` and up with no permission, so a custom role is refused.
 *   Admin MCP readable. The agent budget (22 calls a minute per admin's
 *   agents, across tabs) and then 60 a minute per client.
 * - Country admins and region leads read a request in their own markets.
 *   A missing market counts as Thailand. A request in any other market
 *   gets the same 404 as a missing id, so its existence is not revealed.
 *   An admin whose countries resolve to none is 403 before anything is read.
 * - No head-office fallback: without the country-scope or access-log
 *   service it refuses, so it can never read every country, or read
 *   unlogged.
 * - The answer is `adminV2WithdrawalDetail`: money cut to 2 decimals,
 *   Bangkok days, and no account number, name, phone, email, national id,
 *   address, slip or token.
 * - One access-log entry (`withdraw.detail_viewed`, the market the request
 *   was held to, the member id as the only subject, `via: webmcp` for the
 *   in-page agent) before the detail is sent. The entry does not carry the
 *   detail. If it cannot be written, the read fails.
 */
@ApiTags('Withdrawals')
@Controller('admin/withdrawals')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class WithdrawalDetailController {
  constructor(
    private readonly withdrawalDetail: WithdrawalDetailService,
    @Optional() private readonly adminScope?: AdminScopeService,
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  @UseGuards(WebMcpBudgetGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Roles('viewer')
  @AdminMcpRead()
  @Get(':id')
  async getOne(
    @Param('id') id: string,
    @Req() req?: Request,
  ): Promise<AdminV2WithdrawalDetail> {
    requireAdminActor(req);
    if (!this.adminScope || !this.adminActivity) {
      throw new ForbiddenException(
        'The withdrawal detail is unavailable right now.',
      );
    }
    const access = await this.adminScope.resolveFromRequest(req ?? {});
    const detail = await this.withdrawalDetail.getOne(id, access);
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION,
      entity_type: 'withdraw',
      entity_id: detail.id,
      summary: 'Viewed a withdrawal',
      market: detail.market ?? 'TH',
      result: [{ user_id: detail.user_id }],
      subjectField: 'user_id',
    });
    return detail;
  }
}
