import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { AdminV2CountriesWithRegionsResponse } from '@gogocash/contracts';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { CountriesService } from './countries.service';

/**
 * #4365 (BE-26): `GET /admin/countries-with-regions`, the Create brand and
 * brand country picker. `viewer`, like `GET /admin/countries`; country names
 * and region labels only, no personal data. Its own controller so the path
 * is not under `admin/countries`.
 */
@ApiTags('Admin Countries')
@Controller('admin/countries-with-regions')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminCountriesWithRegionsController {
  constructor(
    private readonly countriesService: CountriesService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get()
  @Roles('viewer')
  async list(): Promise<AdminV2CountriesWithRegionsResponse> {
    const regions = await this.adminScope.listRegions();
    return this.countriesService.listWithRegions(regions);
  }
}
