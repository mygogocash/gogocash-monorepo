import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CouponInsightsService } from './coupon-insights.service';
import type { Request } from 'express';
import {
  CouponInsightsQueryDto,
  RecordCouponEngagementDto,
  RecordCouponRedemptionDto,
} from './dto/coupon-activity.dto';

@ApiTags('Coupon insights')
@Controller('offer/coupons')
export class CouponInsightsController {
  constructor(
    private readonly couponInsights: CouponInsightsService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Post(':couponId/events')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 120 })
  @ApiOperation({
    summary:
      'Record one idempotent public coupon view or successful code copy.',
  })
  recordEngagement(
    @Param('couponId') couponId: string,
    @Body() dto: RecordCouponEngagementDto,
  ) {
    return this.couponInsights.recordEngagement(couponId, dto);
  }

  @Post(':couponId/redemptions')
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('support')
  @RequirePermission('coupon:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Record one trusted, idempotent confirmed redemption from a merchant or operations integration.',
  })
  async recordRedemption(
    @Param('couponId') couponId: string,
    @Body() dto: RecordCouponRedemptionDto,
    @Req() request: Request,
  ) {
    const admin = request['user'] as
      { email?: unknown; sub?: unknown } | undefined;
    const adminId = String(admin?.sub ?? '').trim();
    if (!adminId) {
      throw new UnauthorizedException(
        'Your admin session is missing an operator identity. Please sign in again.',
      );
    }
    return this.couponInsights.recordRedemption(
      couponId,
      dto,
      {
        adminEmail: typeof admin?.email === 'string' ? admin.email : undefined,
        adminId,
      },
      await this.resolveAccess(request),
    );
  }

  @Get(':couponId/insights')
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Load real per-coupon engagement and confirmed redemption metrics.',
  })
  async getInsights(
    @Param('couponId') couponId: string,
    @Query() query: CouponInsightsQueryDto,
    @Req() request?: Request,
  ) {
    return this.couponInsights.getInsights(
      couponId,
      query,
      await this.resolveAccess(request),
    );
  }
}
