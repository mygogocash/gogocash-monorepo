import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AffiliateCatalogAdminService } from './affiliate-catalog-admin.service';

/**
 * #2257 — catalogue coverage and a founder-usable sync that runs on the API
 * process (publisher credentials live there). The monthly cron on the worker
 * is a separate owner and can miss those knobs.
 *
 * New partner rows stay pending_review + disabled. This route never approves.
 */
@ApiTags('admin')
@Controller('admin/affiliate')
export class AffiliateCatalogAdminController {
  constructor(private readonly catalogs: AffiliateCatalogAdminService) {}

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Get('catalog-coverage')
  coverage() {
    return this.catalogs.coverage();
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Post('sync-offers')
  syncNow() {
    return this.catalogs.syncNow();
  }
}
