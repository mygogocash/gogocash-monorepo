import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { BrandMatchService } from './brand-match.service';
import { BrandMatchDto } from './dto/brand-match.dto';

/**
 * #5486 slice B: Create brand's brand match per country (board 4B) and the
 * Create new duplicate check (boards 4E, 4F), for a campaign Find returned.
 * Read only: no write and no activity entry, as Find.
 *
 * Find's bar (`support` + brands:manage). The scope service is required,
 * not optional: without it the module fails to start rather than answering
 * every admin as head office.
 */
@ApiTags('Admin Brand Match')
@Controller('admin/brand-match')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class BrandMatchController {
  constructor(
    private readonly brandMatch: BrandMatchService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Roles('support')
  @RequirePermission('brands:manage')
  @Post()
  async match(@Body() dto: BrandMatchDto, @Req() req: Request) {
    const access = await this.adminScope.resolveFromRequest(req);
    return this.brandMatch.match(dto, access);
  }
}
