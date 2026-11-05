import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { BrandJoinDto } from './brand-join.dto';
import { BrandJoinService } from './brand-join.service';

/**
 * #5486 slice C: Create brand's one join with Undo (boards 4C, 4F).
 *
 * Superadmin only, with no catalog permission, like brand grouping and
 * Attach: a join moves a partner link into a brand. The scope service is
 * required, not optional: without it the module fails to start rather than
 * answering every admin as head office. Both routes answer 200, a replay
 * included.
 */
@ApiTags('Admin Brand Join')
@Controller('admin/brand-join')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class BrandJoinController {
  constructor(
    private readonly joins: BrandJoinService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Roles('superadmin')
  @Post()
  @HttpCode(HttpStatus.OK)
  async join(@Body() dto: BrandJoinDto, @Req() req: Request) {
    const actor = requireAdminActor(req);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.joins.join(dto, access, actor);
  }

  @Roles('superadmin')
  @Post(':id/undo')
  @HttpCode(HttpStatus.OK)
  async undo(@Param('id') id: string, @Req() req: Request) {
    const actor = requireAdminActor(req);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.joins.undo(id, access, actor);
  }
}
