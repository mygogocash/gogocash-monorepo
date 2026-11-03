import {
  Body,
  Controller,
  Headers,
  HttpCode,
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
import type { AdminV2RewardGiveResponse } from '@gogocash/contracts';

import {
  assertExpectedAdminActor,
  requireAdminActor,
} from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { MoneyApproval } from '../money-approval';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { RewardGiveDto } from './dto/reward-give.dto';
import { RewardListService } from './reward-list.service';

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
    const actor = requireAdminActor(req);
    assertExpectedAdminActor(expectedAdminId, actor.id);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.rewardList.give(body?.rows, actor, access);
  }
}
