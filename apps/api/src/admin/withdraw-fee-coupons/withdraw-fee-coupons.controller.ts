import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS, assertCanMutateGlobal } from '../scope/admin-geo-scope';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons.service';
import {
  CreateWithdrawFeeCouponDto,
  UpdateWithdrawFeeCouponDto,
} from './dto/withdraw-fee-coupon.dto';
import { requireAdminActor } from '../activity/admin-activity.actor';

@ApiTags('Withdraw Fee Coupons')
@Controller('admin/withdraw-fee-coupons')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class WithdrawFeeCouponsController {
  constructor(
    private readonly service: WithdrawFeeCouponsService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private async requireGlobalWrite(req?: Request): Promise<void> {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    assertCanMutateGlobal(access);
  }

  @Roles('viewer')
  @Get()
  list(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    // `daily_checkin` opts in to system-issued coupons; validated in the
    // service, which hides them by default.
    @Query('source') source?: string,
  ) {
    return this.service.list({
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search,
      source,
    });
  }

  @Post()
  @Roles('support')
  @RequirePermission('coupon:manage')
  async create(@Body() dto: CreateWithdrawFeeCouponDto, @Req() req: Request) {
    await this.requireGlobalWrite(req);
    return this.service.create(dto, requireAdminActor(req));
  }

  @Patch(':id')
  @Roles('support')
  @RequirePermission('coupon:manage')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateWithdrawFeeCouponDto,
    @Req() req: Request,
  ) {
    await this.requireGlobalWrite(req);
    return this.service.update(id, dto, requireAdminActor(req));
  }
}
