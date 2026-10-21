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
 * Counts and shop names only, never an order number, a member id or contact
 * data.
 *
 * `viewer` like the held-conversions list (#2889), and HQ-only like it. An
 * untagged order has no member, so it has no market (`conversions.market` is
 * copied from the member at ingest) and cannot be scoped to a country. A
 * country- or region-scoped admin is refused before anything is read rather
 * than shown counts from every market.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/untagged-orders')
@UseGuards(AuthAdminGuard, RolesGuard)
export class UntaggedOrdersAdminController {
  constructor(
    private readonly untagged: UntaggedOrdersWeeklyService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Roles('viewer')
  @Get('weekly')
  async weekly(@Req() request: Request) {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(UNTAGGED_ORDERS_HQ_ONLY);
    }
    return this.untagged.weeklyReport();
  }
}
