import {
  Body,
  Controller,
  Get,
  Patch,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  AdminNativeWriteCapability,
} from '../admin/admin-native-write-capability';
import { AdminMcpRead } from '../admin/admin-mcp-write';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { UpdateMarketAvailabilityDto } from './dto/update-market-availability.dto';
import { MarketAvailabilityService } from './market-availability.service';

/**
 * The admin surface for market launch state and per-market payout brakes.
 *
 * Admin-only, with no public counterpart: unlike the login matrix, no
 * unauthenticated client needs to read which markets are open, so there is no
 * reason to expose a second unguarded controller.
 */
@ApiTags('Admin Market Availability')
@Controller('admin/market-availability')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminMarketAvailabilityController {
  constructor(
    private readonly availabilityService: MarketAvailabilityService,
  ) {}

  /** Resolved state plus recorded rows. Reveals no secret, so read tier. */
  @Get()
  @Roles('viewer')
  @AdminMcpRead()
  read() {
    return this.availabilityService.getView();
  }

  /**
   * Change one market's state.
   *
   * `superadmin` because both flags are money-path controls: closing a market
   * stops accounts being placed in it, and pulling the brake stops every
   * withdrawal request that market can file. The service refuses to close the
   * home market with 409 regardless of role — that invariant is not a
   * permission, so no role can spend it.
   *
   * The capability declaration names this route as a candidate for the native
   * admin app and opens nothing on its own; the approvals artifact is empty, so
   * a native session is still refused.
   */
  @Patch()
  @Roles('superadmin')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.MARKET_AVAILABILITY_WRITE,
  )
  update(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: UpdateMarketAvailabilityDto,
    @Req() req: Request,
  ) {
    return this.availabilityService.applyPatch(dto, requireAdminActor(req));
  }
}
