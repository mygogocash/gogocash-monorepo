import {
  Controller,
  Get,
  Optional,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AdminMcpRead } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminActivityService } from './admin-activity.service';
import { ListAdminActivityQueryDto } from './dto/list-admin-activity-query.dto';

@ApiTags('Admin Activity')
@Controller('admin/activity')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminActivityController {
  constructor(
    private readonly activityService: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  @Get()
  @Roles('viewer')
  @AdminMcpRead()
  async list(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    query: ListAdminActivityQueryDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.activityService.list(query, access);
  }
}
