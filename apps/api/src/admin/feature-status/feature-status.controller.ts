import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { FeatureStatusService } from './feature-status.service';

@ApiTags('Admin Feature Status')
@Controller('admin/feature-status')
// Booleans and fixed copy only, never a variable's value, so every admin role
// may read it.
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('viewer')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class FeatureStatusController {
  constructor(private readonly featureStatus: FeatureStatusService) {}

  @Get()
  list() {
    return this.featureStatus.list();
  }
}
