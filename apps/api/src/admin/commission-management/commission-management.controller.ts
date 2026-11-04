import {
  Body,
  Controller,
  Get,
  Optional,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { CommissionManagementService } from './commission-management.service';
import { FetchBestCommissionDto } from './dto/fetch-best.dto';
import { UpdateCommissionDeeplinkDto } from './dto/update-deeplink.dto';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { optionalAdminActor } from '../activity/admin-activity.actor';

@ApiTags('Commission Management')
@Controller('admin/commission-management')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('support')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class CommissionManagementController {
  constructor(
    private readonly commissionManagementService: CommissionManagementService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Get('networks')
  getNetworks() {
    return this.commissionManagementService.getNetworks();
  }

  @Get('brands')
  async listBrands(
    @Query('networkId') networkId?: string,
    @Req() req?: Request,
  ) {
    return this.commissionManagementService.listBrands(
      networkId,
      await this.resolveAccess(req),
    );
  }

  @Post('fetch-best')
  @Roles('approver')
  fetchBest(@Body() body: FetchBestCommissionDto, @Req() req?: Request) {
    // #4969: the Manual fee flag names the admin who fetched.
    return this.commissionManagementService.fetchBest(
      body,
      optionalAdminActor(req),
    );
  }

  @Patch('deeplink')
  @Roles('approver')
  @RequirePermission('brands:manage')
  updateDeeplink(@Body() body: UpdateCommissionDeeplinkDto) {
    return this.commissionManagementService.updateDeeplink(body);
  }
}
