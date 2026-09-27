import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RequirePermission } from '../admin/permissions.decorator';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import {
  CHANNEL_USAGE_DEFAULT_MONTHS,
  ChannelUsageService,
} from './channel-usage.service';
import type { ChannelUsageReport } from './channel-usage.types';
import { ChannelUsageQueryDto } from './dto/channel-usage-query.dto';

/**
 * Read-only cost card data. Aggregate counts only (no member ids, message
 * text or tokens), so it sits at the inbox read bar: any built-in `viewer`,
 * or a custom role holding `inbox:view`.
 */
@ApiTags('Admin Channel Usage')
@Controller('admin/channel-usage')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminChannelUsageController {
  constructor(private readonly usage: ChannelUsageService) {}

  @Get()
  @Roles('viewer')
  @RequirePermission('inbox:view')
  @ApiOperation({
    summary:
      'Monthly LINE / Messenger / in-app usage (Asia/Bangkok) with an estimated LINE cost.',
  })
  get(@Query() query: ChannelUsageQueryDto): Promise<ChannelUsageReport> {
    return this.usage.getUsage(query.months ?? CHANNEL_USAGE_DEFAULT_MONTHS);
  }
}
