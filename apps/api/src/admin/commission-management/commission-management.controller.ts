import {
  Body,
  Controller,
  Get,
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
import { optionalAdminActor } from '../activity/admin-activity.actor';

@ApiTags('Commission Management')
@Controller('admin/commission-management')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('support')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class CommissionManagementController {
  /**
   * #5465: the scope service is required. Get best rate and Save link write
   * on one program and keep to the admin's own markets, so there is no head
   * office fallback: without the service nothing is read or written.
   */
  constructor(
    private readonly commissionManagementService: CommissionManagementService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('networks')
  getNetworks() {
    return this.commissionManagementService.getNetworks();
  }

  @Get('brands')
  async listBrands(
    @Query('networkId') networkId: string | undefined,
    @Req() req: Request,
  ) {
    return this.commissionManagementService.listBrands(
      networkId,
      await this.adminScope.resolveFromRequest(req),
    );
  }

  @Post('fetch-best')
  @Roles('approver')
  async fetchBest(@Body() body: FetchBestCommissionDto, @Req() req: Request) {
    return this.commissionManagementService.fetchBest(
      body,
      await this.adminScope.resolveFromRequest(req),
      // #4969: the Manual fee flag names the admin who fetched.
      optionalAdminActor(req),
    );
  }

  @Patch('deeplink')
  @Roles('approver')
  @RequirePermission('brands:manage')
  async updateDeeplink(
    @Body() body: UpdateCommissionDeeplinkDto,
    @Req() req: Request,
  ) {
    return this.commissionManagementService.updateDeeplink(
      body,
      await this.adminScope.resolveFromRequest(req),
    );
  }
}
