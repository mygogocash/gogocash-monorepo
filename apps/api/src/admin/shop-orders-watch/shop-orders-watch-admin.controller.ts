import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { ShopOrdersWatchRunsService } from 'src/ops-alert/shop-orders-watch-runs.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { isHqCountrySet } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';

export const SHOP_ORDERS_WATCH_HQ_ONLY =
  'The shop orders watch is for head-office admins only.';

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * #3133 F2 — Conversion management → Shop orders watch.
 *
 * Read-only: the saved daily runs of the shop orders watch (status, counts and
 * the judged shops, with shop names and counts only). `viewer`, like untagged
 * orders (#3130), and HQ-only: the watch's programmes span every market, so a
 * country- or region-scoped admin is refused before anything is read.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/shop-orders-watch')
@UseGuards(AuthAdminGuard, RolesGuard)
export class ShopOrdersWatchAdminController {
  constructor(
    private readonly runs: ShopOrdersWatchRunsService,
    private readonly adminScope: AdminScopeService,
  ) {}

  /** `?day=yyyy-mm-dd` picks a day; without it, the newest run. */
  @Roles('viewer')
  @Get('runs')
  async list(@Req() request: Request, @Query('day') dayRaw?: string) {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(SHOP_ORDERS_WATCH_HQ_ONLY);
    }
    if (
      dayRaw !== undefined &&
      (typeof dayRaw !== 'string' || !DAY_PATTERN.test(dayRaw))
    ) {
      throw new BadRequestException({
        message: 'Choose a day as yyyy-mm-dd.',
      });
    }
    return this.runs.read(dayRaw);
  }
}
