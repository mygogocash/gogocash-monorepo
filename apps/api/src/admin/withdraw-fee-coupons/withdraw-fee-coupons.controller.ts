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
  ) {
    return this.service.list({
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      search,
    });
  }

  /*
   * #4361 (BE-02, page 49): the frames above this list for its own search
   * (page, limit and any other key ignored, as on the list): coupons Live
   * and Ended by the status word each row shows, the uses this Bangkok
   * month and the THB fee they waived, and per coupon its uses this month
   * and the THB fee it has waived. The list's guards exactly: `viewer`, no
   * permission, no MCP read, no rate limit. Coupons are global, like the
   * list, so no country scope is read; and like the list, no read row.
   */
  @Roles('viewer')
  @Get('summary')
  summary(@Query('search') search?: string) {
    return this.service.summary(search);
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
