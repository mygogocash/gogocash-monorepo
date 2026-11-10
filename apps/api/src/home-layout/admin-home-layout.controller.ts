import {
  Body,
  Controller,
  Get,
  Optional,
  Put,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { requireAdminAccess } from '../admin/scope/require-admin-access';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { ReplaceHomeLayoutDto } from './dto/replace-home-layout.dto';
import { HomeLayoutService } from './home-layout.service';

@ApiTags('Admin Home Layout')
@Controller('admin/home-layout')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminHomeLayoutController {
  constructor(
    private readonly homeLayoutService: HomeLayoutService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /** Resolved layout plus provenance. Reveals no secret, so read tier. */
  @Get()
  @Roles('viewer')
  read(@Query('market') market?: string) {
    return this.homeLayoutService.getAdminLayout(market);
  }

  /**
   * Replace one market's closed home catalog. `superadmin` because this
   * decides which homepage modules a released binary draws, same blast
   * radius as the chrome overlay. The DTO refuses an unknown module id
   * with 400 regardless of role — the catalog is not a permission.
   *
   * #5650: rank is not scope. A Super Admin assigned to some countries
   * replaces only those; any other country is refused with 403
   * (`ADMIN_GEO_OUT_OF_SCOPE`) before anything is read, saved or logged. A
   * region lead replaces the region's countries; head office every country.
   * The admin identity is checked first (401). Without the scope service, or
   * when the scope cannot be read, the change is refused: nothing is read as
   * head office.
   */
  @Put()
  @Roles('superadmin')
  async replace(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: ReplaceHomeLayoutDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    const access = await requireAdminAccess(this.adminScope, req);
    return this.homeLayoutService.replace(dto, actor, access);
  }
}
