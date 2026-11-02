import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { FindCampaignDto } from './dto/find-campaign.dto';
import { FindCampaignService } from './find-campaign.service';

/**
 * #3890 — Find the partner campaign from a pasted tracking link (Create brand).
 * Reads synced Offer rows; Optimise cashback comes from one live
 * `findOfferByOfferId` call. Does not write and does not change sync.
 */
@ApiTags('Admin Find Campaign')
@Controller('admin/find-campaign')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class FindCampaignController {
  constructor(private readonly findCampaign: FindCampaignService) {}

  @Roles('support')
  @RequirePermission('brands:manage')
  @Post()
  find(@Body() dto: FindCampaignDto) {
    return this.findCampaign.find(dto.partner, dto.link);
  }
}
