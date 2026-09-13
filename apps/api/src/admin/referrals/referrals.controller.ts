import {
  Controller,
  Get,
  Optional,
  Put,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';
import {
  ReferralPayoutQueryDto,
  ReferralQueryDto,
  UpdateReferralConfigDto,
} from './dto/referral.dto';

@ApiTags('Admin Referrals')
@Controller('admin')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class ReferralsController {
  constructor(
    private readonly referralsService: ReferralsService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @Get('referral/config')
  getConfig() {
    return this.referralsService.getConfig();
  }

  @Roles('superadmin')
  @Put('referral/config')
  updateConfig(@Body() dto: UpdateReferralConfigDto) {
    return this.referralsService.updateConfig(dto);
  }

  @Roles('viewer')
  @Get('referrals')
  async findAll(@Query() query: ReferralQueryDto, @Req() req?: Request) {
    return this.referralsService.findAll(query, await this.resolveAccess(req));
  }

  /*
   * The payout ledger: every referral bonus actually paid. Read-only, so
   * `viewer` — the same bar as the receipt it opens from, and the same money it
   * describes. Thailand-only, enforced in the service.
   */
  @Roles('viewer')
  @Get('referral-payouts')
  async listPayouts(
    @Query() query: ReferralPayoutQueryDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.listPayouts(
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * The Referrals tab on one member's own profile: who invited them, their own
   * invite code, and every friend they invited.
   *
   * Read-only, so `viewer` — the same bar as the list it mirrors. Declared
   * ahead of the `:id` routes below and with a literal second segment, so a
   * member id can never be read as the word "user".
   */
  @Roles('viewer')
  @Get('referrals/user/:userId')
  async getUserSummary(
    @Param('userId') userId: string,
    @Query() query: ReferralQueryDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.getUserSummary(
      userId,
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * The receipt behind one row: why this friend earned their inviter what the
   * table says. Read-only, so `viewer` — the same bar as the list it opens
   * from; an operator who can see the total can see the lines that made it.
   */
  @Roles('viewer')
  @Get('referrals/:friendId/receipt')
  async getReceipt(@Param('friendId') friendId: string, @Req() req?: Request) {
    return this.referralsService.getReceipt(
      friendId,
      await this.resolveAccess(req),
    );
  }

  @Roles('viewer')
  @Get('referrals/:userId/tree')
  async getTree(@Param('userId') userId: string, @Req() req?: Request) {
    return this.referralsService.getTree(userId, await this.resolveAccess(req));
  }

  // Approving a referral grants the referral payout (money decision).
  @Roles('approver')
  @Put('referrals/:id/approve')
  async approve(@Param('id') id: string, @Req() req: Request) {
    return this.referralsService.approve(
      id,
      requireAdminActor(req),
      await this.resolveAccess(req),
    );
  }

  @Roles('approver')
  @Put('referrals/:id/reject')
  async reject(@Param('id') id: string, @Req() req: Request) {
    return this.referralsService.reject(
      id,
      requireAdminActor(req),
      await this.resolveAccess(req),
    );
  }
}
