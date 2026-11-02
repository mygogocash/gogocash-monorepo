import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Optional,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { optionalAdminActor } from '../activity/admin-activity.actor';
import { DiscoverService } from './discover.service';
import {
  DiscoverAddItemDto,
  DiscoverReorderDto,
  DiscoverUpdateItemDto,
} from './discover.dto';

@ApiTags('Discover')
@Controller('admin/discover')
@UseGuards(AuthAdminGuard, RolesGuard)
// Fail-closed default: a route added later without its own @Roles needs
// support. Only the read below overrides it (viewer + brands:view); every
// write also keeps support + brands:manage per route (#5133 L2).
@Roles('support')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class DiscoverController {
  constructor(
    private readonly discoverService: DiscoverService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Get('sections')
  @Roles('viewer')
  @RequirePermission('brands:view')
  getSections() {
    return this.discoverService.getSections();
  }

  @Put('sections/:type/reorder')
  @Roles('support')
  @RequirePermission('brands:manage')
  async reorderItems(
    @Param('type') type: string,
    @Body() body: DiscoverReorderDto,
    @Req() req?: Request,
  ) {
    return this.discoverService.reorderItems(
      type,
      body.order,
      await this.resolveAccess(req),
      optionalAdminActor(req ?? {}),
    );
  }

  @Post('sections/:type/items')
  @Roles('support')
  @RequirePermission('brands:manage')
  async addItem(
    @Param('type') type: string,
    @Body() body: DiscoverAddItemDto,
    @Req() req?: Request,
  ) {
    return this.discoverService.addItem(
      type,
      body,
      await this.resolveAccess(req),
      optionalAdminActor(req ?? {}),
    );
  }

  @Put('sections/:type/items/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  async updateItem(
    @Param('type') type: string,
    @Param('id') id: string,
    @Body() body: DiscoverUpdateItemDto,
    @Req() req?: Request,
  ) {
    return this.discoverService.updateItem(
      type,
      id,
      body,
      await this.resolveAccess(req),
      optionalAdminActor(req ?? {}),
    );
  }

  @Delete('sections/:type/items/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  async deleteItem(
    @Param('type') type: string,
    @Param('id') id: string,
    @Req() req?: Request,
  ) {
    return this.discoverService.deleteItem(
      type,
      id,
      await this.resolveAccess(req),
      optionalAdminActor(req ?? {}),
    );
  }
}
