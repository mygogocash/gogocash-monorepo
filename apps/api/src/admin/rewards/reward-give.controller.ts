import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type {
  AdminV2RewardGiveResponse,
  AdminV2RewardKeyReleaseResponse,
} from '@gogocash/contracts';

import {
  assertExpectedAdminActor,
  requireAdminActor,
  requireMoneyApprovalActor,
} from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { MoneyApproval } from '../money-approval';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { RewardCancelDto } from './dto/reward-cancel.dto';
import { RewardGiveDto } from './dto/reward-give.dto';
import { RewardKeyReleaseDto } from './dto/reward-key-release.dto';
import { RewardKeyReleaseService } from './reward-key-release.service';
import { RewardListService } from './reward-list.service';
import type { RewardHistoryRow } from './rewards.service';
import { ScheduledRewardCancelService } from './scheduled-reward-cancel.service';

/**
 * #3504 S1 (BE-12): give a list of rewards in one confirmation,
 * `POST /admin/rewards/give` in packages/contracts/src/admin-v2-rewards.ts.
 * The single give's guard: Super Admin with `@MoneyApproval()` (so the
 * built-in Accountant too, and only the Accountant once
 * WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1), then the `X-Expected-Admin-Id` check
 * (409 before anything else is read), then in the service the switch, the
 * idempotency index, head office and the rows. The scope service is
 * required, so a wiring mistake fails closed. 200, not 201: rows can differ.
 * Not readable or writable through the admin MCP.
 */
@ApiTags('Admin Rewards')
@Controller('admin/rewards')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class RewardGiveController {
  constructor(
    private readonly rewardList: RewardListService,
    private readonly adminScope: AdminScopeService,
    private readonly rewardCancel: ScheduledRewardCancelService,
    private readonly rewardKeyRelease: RewardKeyReleaseService,
  ) {}

  @Roles('superadmin')
  @MoneyApproval()
  @Post('give')
  @HttpCode(200)
  @ApiBody({ type: RewardGiveDto })
  @ApiHeader({
    name: 'X-Expected-Admin-Id',
    required: true,
    description:
      'Admin identity bound to the reviewed list; must match the authenticated actor',
  })
  async give(
    @Req() req: Request,
    @Body() body: RewardGiveDto,
    @Headers('x-expected-admin-id') expectedAdminId?: string,
  ): Promise<AdminV2RewardGiveResponse> {
    // #5862 R-M1: the admin's email, so no row pays the admin's own member
    // account.
    const actor = requireMoneyApprovalActor(req);
    assertExpectedAdminActor(expectedAdminId, actor.id);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.rewardList.give(body?.rows, actor, access);
  }

  /**
   * #3504 S2b (BE-12): cancel a later payout before it pays,
   * `POST /admin/rewards/scheduled/:id/cancel` (`adminV2RewardCancelPath`).
   * The give's guard: Super Admin with `@MoneyApproval()`, then the
   * `X-Expected-Admin-Id` check (409 before anything else is read), then in
   * the service head office, the id, the reason and the payout's state. No
   * switch: a cancel only stops a payout. 200 with the payout's list row.
   */
  @Roles('superadmin')
  @MoneyApproval()
  @Post('scheduled/:id/cancel')
  @HttpCode(200)
  @ApiBody({ type: RewardCancelDto })
  @ApiHeader({
    name: 'X-Expected-Admin-Id',
    required: true,
    description:
      'Admin identity bound to the reviewed cancel; must match the authenticated actor',
  })
  async cancel(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: RewardCancelDto,
    @Headers('x-expected-admin-id') expectedAdminId?: string,
  ): Promise<RewardHistoryRow> {
    const actor = requireAdminActor(req);
    assertExpectedAdminActor(expectedAdminId, actor.id);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.rewardCancel.cancel(id, body?.reason, actor, access);
  }

  /**
   * #5484 (founder answer 4 Nov 2026, option B): release a reward key the
   * server refused and that never paid, so the browser holding it can drop
   * the reward. `POST /admin/rewards/key-release`
   * (`ADMIN_V2_REWARD_KEY_RELEASE_PATH`). The give's guard: Super Admin with
   * `@MoneyApproval()`, then the `X-Expected-Admin-Id` check (409 before
   * anything else is read), then in the service head office, the key, the
   * reason, the server's record of the refused send, "never the admin who
   * asked", and the proof with the void in one transaction. No switch: a
   * release writes no money. 200 with the voided key.
   */
  @Roles('superadmin')
  @MoneyApproval()
  @Post('key-release')
  @HttpCode(200)
  @ApiBody({ type: RewardKeyReleaseDto })
  @ApiHeader({
    name: 'X-Expected-Admin-Id',
    required: true,
    description:
      'Admin identity bound to the reviewed release; must match the authenticated actor',
  })
  async releaseKey(
    @Req() req: Request,
    @Body() body: RewardKeyReleaseDto,
    @Headers('x-expected-admin-id') expectedAdminId?: string,
  ): Promise<AdminV2RewardKeyReleaseResponse> {
    const actor = requireAdminActor(req);
    assertExpectedAdminActor(expectedAdminId, actor.id);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.rewardKeyRelease.release(
      body?.key,
      body?.reason,
      actor,
      access,
    );
  }
}
