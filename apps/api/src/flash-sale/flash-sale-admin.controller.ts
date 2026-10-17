import {
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type {
  FlashSaleAdminCampaign,
  FlashSaleAdminListResponse,
} from '@gogocash/contracts';

import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import { FlashSaleAdminService } from './flash-sale-admin.service';
import {
  FlashSaleCampaignDto,
  ListFlashSalesQueryDto,
} from './dto/flash-sale-campaign.dto';

/**
 * Admin surface for Flash Sale campaigns (Banner › Flash Sale). Same RBAC as
 * the other banner surfaces: any admin can read with `banner:view`; writes
 * need support-or-higher or a custom role with `banner:manage`. Every write
 * records an admin activity row in the same transaction.
 */
@ApiTags('Flash Sale (admin)')
@Controller('admin/flash-sales')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class FlashSaleAdminController {
  constructor(
    private readonly service: FlashSaleAdminService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req: Request): Promise<AdminGeoAccess> {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req)
      : Promise.resolve(HQ_ACCESS);
  }

  @Get()
  @Roles('viewer')
  @RequirePermission('banner:view')
  @ApiOperation({
    summary:
      'Campaigns in your markets, newest window first (at most 200), including disabled and ended ones.',
  })
  async list(
    @Query() query: ListFlashSalesQueryDto,
    @Req() req: Request,
  ): Promise<FlashSaleAdminListResponse> {
    return this.service.list(query.market, await this.resolveAccess(req));
  }

  @Post()
  @Roles('support')
  @RequirePermission('banner:manage')
  @ApiBody({ type: FlashSaleCampaignDto })
  @ApiOperation({
    summary:
      'Create a campaign: 1-48 h window with explicit offsets, 1-12 unique brand-linked picks, no overlap with another enabled campaign in the market.',
  })
  async create(
    @Body() dto: FlashSaleCampaignDto,
    @Req() req: Request,
  ): Promise<FlashSaleAdminCampaign> {
    const actor = requireAdminActor(req);
    return this.service.create(dto, actor, await this.resolveAccess(req));
  }

  @Put(':id')
  @Roles('support')
  @RequirePermission('banner:manage')
  @ApiBody({ type: FlashSaleCampaignDto })
  @ApiOperation({ summary: 'Replace a campaign (same rules as create).' })
  async update(
    @Param('id') id: string,
    @Body() dto: FlashSaleCampaignDto,
    @Req() req: Request,
  ): Promise<FlashSaleAdminCampaign> {
    const actor = requireAdminActor(req);
    return this.service.update(id, dto, actor, await this.resolveAccess(req));
  }

  @Delete(':id')
  @Roles('support')
  @RequirePermission('banner:manage')
  @ApiOperation({
    summary: 'Delete a campaign. The audit row keeps a snapshot.',
  })
  async remove(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<{ id: string; deleted: true }> {
    const actor = requireAdminActor(req);
    return this.service.remove(id, actor, await this.resolveAccess(req));
  }
}
