import {
  Body,
  Controller,
  ForbiddenException,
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
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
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

  /*
   * #4361: the scope of every fee coupon route. A session with no admin
   * identity is refused first. Without the scope service, or when the scope
   * cannot be read, the call fails: nothing is read or written as head
   * office. The service refuses by this scope before any read: the list and
   * its frames are Thailand only, and create, edit and switch off are for
   * head office and a region that includes TH, never a country team.
   */
  private async requireFeeCouponAccess(req?: Request): Promise<AdminGeoAccess> {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The withdraw fee coupons are unavailable right now.',
      );
    }
    return this.adminScope.resolveFromRequest(req);
  }

  @Roles('viewer')
  @Get()
  async list(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Req() req?: Request,
  ) {
    const access = await this.requireFeeCouponAccess(req);
    return this.service.list(
      {
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined,
        search,
      },
      access,
    );
  }

  /*
   * #4361 (BE-02, page 49): the frames above this list for its own search
   * (page, limit and any other key ignored, as on the list): coupons Live
   * and Ended by the status word each row shows, the uses this Bangkok
   * month and the THB fee they waived, and per coupon its uses this month
   * and the THB fee it has waived. The list's guards exactly: `viewer`, no
   * permission, no MCP read, no rate limit. Thailand only and refused like
   * the list; and like the list, no read row.
   */
  @Roles('viewer')
  @Get('summary')
  async summary(@Query('search') search?: string, @Req() req?: Request) {
    const access = await this.requireFeeCouponAccess(req);
    return this.service.summary(search, new Date(), access);
  }

  @Post()
  @Roles('support')
  @RequirePermission('coupon:manage')
  async create(@Body() dto: CreateWithdrawFeeCouponDto, @Req() req: Request) {
    const access = await this.requireFeeCouponAccess(req);
    return this.service.create(dto, requireAdminActor(req), access);
  }

  @Patch(':id')
  @Roles('support')
  @RequirePermission('coupon:manage')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateWithdrawFeeCouponDto,
    @Req() req: Request,
  ) {
    const access = await this.requireFeeCouponAccess(req);
    return this.service.update(id, dto, requireAdminActor(req), access);
  }
}
