import {
  Controller,
  Get,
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
import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  AdminNativeWriteCapability,
} from '../admin-native-write-capability';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { WalletsService } from './wallets.service';
import {
  WalletQueryDto,
  WalletAdjustDto,
  ResolveCashbackRequestDto,
} from './dto/wallet.dto';
import { requireAdminActor } from '../activity/admin-activity.actor';

@ApiTags('Admin Wallets')
@Controller('admin/wallets')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class WalletsController {
  constructor(private readonly walletsService: WalletsService) {}

  @Roles('viewer')
  @Get()
  findAll(@Query() query: WalletQueryDto) {
    return this.walletsService.findAll(query);
  }

  @Roles('viewer')
  @Get(':userId')
  findOne(@Param('userId') userId: string) {
    return this.walletsService.findOne(userId);
  }

  @Roles('viewer')
  @Get(':userId/adjustments')
  getAdjustments(@Param('userId') userId: string) {
    return this.walletsService.getAdjustments(userId);
  }

  @Roles('approver')
  @Put(':userId/freeze')
  freeze(@Param('userId') userId: string, @Req() req: Request) {
    return this.walletsService.freeze(userId, requireAdminActor(req));
  }

  @Roles('approver')
  @Put(':userId/unfreeze')
  unfreeze(@Param('userId') userId: string, @Req() req: Request) {
    return this.walletsService.unfreeze(userId, requireAdminActor(req));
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
   * The native capability declaration marks this as a candidate for the
   * admin-native screen. It opens nothing on its own: with no committed
   * approval, a native session is still refused with
   * ADMIN_NATIVE_WRITE_NOT_APPROVED.
   */
  @Roles('superadmin')
  @AdminNativeWriteCapability(ADMIN_NATIVE_WRITE_CAPABILITIES.CASHBACK_RESOLVE)
  @Post('cashback-request/:conversionId')
  resolveCashbackRequest(
    @Param('conversionId') conversionId: string,
    @Body() dto: ResolveCashbackRequestDto,
    @Req() req: Request,
  ) {
    return this.walletsService.resolveCashbackRequest(
      conversionId,
      dto,
      requireAdminActor(req),
    );
  }

  // Direct balance credit/debit — highest-trust money action.
  @Roles('superadmin')
  @Post(':userId/adjust')
  adjust(
    @Param('userId') userId: string,
    @Body() dto: WalletAdjustDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    return this.walletsService.adjust(
      userId,
      dto,
      requireAdminActor(req),
      idempotencyKey,
    );
  }
}
