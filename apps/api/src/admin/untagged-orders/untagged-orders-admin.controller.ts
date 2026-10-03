import {
  Controller,
  ForbiddenException,
  Get,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { UntaggedOrdersWeeklyService } from 'src/ops-alert/untagged-orders-weekly.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { isHqCountrySet } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';

export const UNTAGGED_ORDERS_HQ_ONLY =
  'Untagged orders are visible to head-office admins only.';

/**
 * #3130 slice C — Conversion management → Untagged orders.
 *
 * Read-only: orders with no member tag, counted per shop per Bangkok ISO week.
 * Counts and shop names only, never an order number or a member id.
 *
 * `viewer` like the held-conversions list (#2889), and HQ-only like it: the
 * counts span every market, and a country-scoped admin is refused before
 * anything is read rather than shown a partial total.
 */
@ApiTags('admin')
@Controller('admin/untagged-orders')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('viewer')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class UntaggedOrdersAdminController {
  constructor(
    private readonly untagged: UntaggedOrdersWeeklyService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('weekly')
  async weekly(@Req() request: Request) {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(UNTAGGED_ORDERS_HQ_ONLY);
    }
    return this.untagged.weeklyReport();
  }
}
