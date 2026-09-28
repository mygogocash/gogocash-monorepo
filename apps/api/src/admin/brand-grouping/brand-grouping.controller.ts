import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  ApplyBrandGroupingDto,
  ListBrandGroupingsQueryDto,
  PreviewBrandGroupingDto,
} from './brand-grouping.dto';
import { BrandGroupingService } from './brand-grouping.service';

/**
 * Group links into a brand, with a preview and an undo (#2875).
 *
 * Superadmin only, like the brand-page writes: grouping changes the name,
 * logo and cover customers see on every grouped link. No catalog permission
 * is accepted, so a custom role cannot get below that bar.
 */
@ApiTags('Admin Brand Grouping')
@Controller('admin/brand-grouping')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class BrandGroupingController {
  constructor(
    private readonly grouping: BrandGroupingService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('superadmin')
  @Get('/')
  async list(@Query() query: ListBrandGroupingsQueryDto, @Req() req?: Request) {
    return this.grouping.list(query, await this.resolveAccess(req));
  }

  /** What customers would see after grouping. Writes nothing. */
  @Roles('superadmin')
  @Post('preview')
  async preview(@Body() dto: PreviewBrandGroupingDto, @Req() req?: Request) {
    return this.grouping.preview(dto, await this.resolveAccess(req));
  }

  @Roles('superadmin')
  @Post('/')
  async apply(@Body() dto: ApplyBrandGroupingDto, @Req() req: Request) {
    const actor = requireAdminActor(req);
    return this.grouping.apply(dto, await this.resolveAccess(req), actor);
  }

  @Roles('superadmin')
  @Post(':id/undo')
  async undo(@Param('id') id: string, @Req() req: Request) {
    const actor = requireAdminActor(req);
    return this.grouping.undo(id, await this.resolveAccess(req), actor);
  }
}
