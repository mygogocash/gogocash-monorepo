import {
  Controller,
  Get,
  Optional,
  Post,
  Put,
  Param,
  Query,
  Body,
  Headers,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { requireAdminAccess } from '../scope/require-admin-access';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { MoneyApproval, assertMoneyApprover } from '../money-approval';
import { WalletsService } from './wallets.service';
import {
  WalletQueryDto,
  WalletAdjustDto,
  WalletFreezeDto,
  WalletFreezeLogQueryDto,
  ResolveCashbackRequestDto,
} from './dto/wallet.dto';
import {
  requireAdminActor,
  requireMoneyApprovalActor,
} from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

@ApiTags('Admin Wallets')
@Controller('admin/wallets')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class WalletsController {
  constructor(
    private readonly walletsService: WalletsService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  // #5862 R-L7: no scope service is a 403, never head office.
  private resolveAccess(req?: Request) {
    return requireAdminAccess(this.adminScope, req ?? {});
  }

  /**
   * #4703: every member's email, up to 100 a page, to the viewer tier. GET
   * /user's rate limit, and each read writes one admin access-log entry (the
   * count, page and member ids; never the search). If that write fails, the
   * read fails.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get()
  async findAll(@Query() query: WalletQueryDto, @Req() req?: Request) {
    const result = await this.walletsService.findAll(
      query,
      await this.resolveAccess(req),
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'wallet.list_viewed',
      entity_type: 'wallet',
      summary: 'Viewed wallet list',
      search: query.search,
      result: { data: result.data, pagination: result.meta },
    });
    return result;
  }

  @Roles('viewer')
  @Get(':userId')
  async findOne(@Param('userId') userId: string, @Req() req?: Request) {
    return this.walletsService.findOne(userId, await this.resolveAccess(req));
  }

  @Roles('viewer')
  @Get(':userId/adjustments')
  async getAdjustments(@Param('userId') userId: string, @Req() req?: Request) {
    return this.walletsService.getAdjustments(
      userId,
      await this.resolveAccess(req),
    );
  }

  /** #3479: one member's freeze and unfreeze history, newest first. */
  @Roles('viewer')
  @Get(':userId/freeze-log')
  async getFreezeLog(
    @Param('userId') userId: string,
    @Query() query: WalletFreezeLogQueryDto,
    @Req() req?: Request,
  ) {
    return this.walletsService.getFreezeLog(
      userId,
      query ?? {},
      await this.resolveAccess(req),
    );
  }

  // #3479: a freeze or unfreeze needs a stated reason (5-500 characters).
  @Roles('approver')
  @Put(':userId/freeze')
  async freeze(
    @Param('userId') userId: string,
    @Body() dto: WalletFreezeDto,
    @Req() req: Request,
  ) {
    return this.walletsService.freeze(
      userId,
      dto,
      requireAdminActor(req),
      await this.resolveAccess(req),
    );
  }

  @Roles('approver')
  @Put(':userId/unfreeze')
  async unfreeze(
    @Param('userId') userId: string,
    @Body() dto: WalletFreezeDto,
    @Req() req: Request,
  ) {
    return this.walletsService.unfreeze(
      userId,
      dto,
      requireAdminActor(req),
      await this.resolveAccess(req),
    );
  }

  /**
   * Approve or reject one pending "Extra cashback" request.
   *
   * Declared BEFORE `:userId/adjust` so the literal first segment can never be
   * shadowed by the parameterised sibling as more two-segment POSTs are added.
   *
   * @Roles('superadmin') matches `:userId/adjust` rather than the 'approver'
   * tier used for status edits: approving transitions the row to `approved`,
   * and checkWithdraw reads approved conversions as balance, so this IS a
   * direct wallet credit. The screen that calls it already says a super-admin
   * must respond.
   *
   * Replaces a Next.js mock that reported success and wrote nothing.
   *
   * #3113: approving is a money grant, rejecting is not, so the handler makes
   * the Accountant-only call once the body is known.
   */
  @Roles('superadmin')
  @MoneyApproval('handler')
  @Post('cashback-request/:conversionId')
  async resolveCashbackRequest(
    @Param('conversionId') conversionId: string,
    @Body() dto: ResolveCashbackRequestDto,
    @Req() req: Request,
  ) {
    if (dto?.action === 'approve') assertMoneyApprover(req);
    return this.walletsService.resolveCashbackRequest(
      conversionId,
      dto,
      // #5862 R-M1: the admin's email, so an approve never credits the
      // admin's own member account.
      requireMoneyApprovalActor(req),
      await this.resolveAccess(req),
    );
  }

  // Direct balance credit/debit — highest-trust money action. Accountant-only
  // once WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1 (#3113).
  @Roles('superadmin')
  @MoneyApproval()
  @Post(':userId/adjust')
  async adjust(
    @Param('userId') userId: string,
    @Body() dto: WalletAdjustDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    return this.walletsService.adjust(
      userId,
      dto,
      // #5862 R-M1: the admin's email, so a credit never goes to the admin's
      // own member account.
      requireMoneyApprovalActor(req),
      idempotencyKey,
      await this.resolveAccess(req),
    );
  }
}
