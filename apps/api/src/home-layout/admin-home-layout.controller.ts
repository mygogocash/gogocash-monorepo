import {
  Body,
  Controller,
  Get,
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
import { ReplaceHomeLayoutDto } from './dto/replace-home-layout.dto';
import { HomeLayoutService } from './home-layout.service';

@ApiTags('Admin Home Layout')
@Controller('admin/home-layout')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminHomeLayoutController {
  constructor(private readonly homeLayoutService: HomeLayoutService) {}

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
   */
  @Put()
  @Roles('superadmin')
  replace(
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
    return this.homeLayoutService.replace(dto, requireAdminActor(req));
  }
}
