import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { FindCampaignDto } from './dto/find-campaign.dto';
import { FindCampaignService } from './find-campaign.service';

/**
 * #3890 — Find the partner campaign from a pasted tracking link (Create brand).
 * Reads synced Offer rows; Optimise cashback comes from one live
 * `findOfferByOfferId` call. Does not write and does not change sync.
 *
 * #5486: also says which program already holds the link, within the admin's
 * markets. The scope service is required, not optional: without it the
 * module fails to start rather than answering every admin as HQ.
 */
@ApiTags('Admin Find Campaign')
@Controller('admin/find-campaign')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class FindCampaignController {
  constructor(
    private readonly findCampaign: FindCampaignService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Roles('support')
  @RequirePermission('brands:manage')
  @Post()
  async find(@Body() dto: FindCampaignDto, @Req() req: Request) {
    const access = await this.adminScope.resolveFromRequest(req);
    return this.findCampaign.find(dto.partner, dto.link, access);
  }
}
