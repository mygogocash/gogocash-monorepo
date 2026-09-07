import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { InvolveMintQuotaService } from 'src/involve/involve-mint-quota.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';

/**
 * #2258 — rolling Involve mint quota must be visible before rationing fires.
 * Read-only. No member ids.
 */
@ApiTags('admin')
@Controller('admin/affiliate/involve-quota')
export class InvolveQuotaAdminController {
  constructor(private readonly quota: InvolveMintQuotaService) {}

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Get()
  read() {
    return this.quota.snapshot();
  }
}
