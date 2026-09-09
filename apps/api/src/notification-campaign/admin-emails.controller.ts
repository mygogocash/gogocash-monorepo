import type {
  AdminEmailCatalogResponse,
  AdminEmailMemberListResponse,
  AdminOpsRoutingResponse,
} from '@gogocash/contracts';
import {
  Controller,
  DefaultValuePipe,
  Get,
  ParseIntPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import { recordAdminRead } from 'src/admin/activity/admin-activity-read';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';

import { AdminEmailsService } from './admin-emails.service';

@ApiTags('Admin emails')
@Controller('admin/emails')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminEmailsController {
  constructor(
    private readonly emails: AdminEmailsService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  @Get('members')
  @Roles('viewer')
  @RequirePermission('notification:view')
  @ApiOperation({
    summary:
      'Paginated members who can receive email (verified + opted in). Access-logged.',
  })
  async members(
    @Query('market') market?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page?: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit?: number,
    @Req() req?: Request,
  ): Promise<AdminEmailMemberListResponse> {
    const result = await this.emails.listMembers(market, page, limit);
    await recordAdminRead(this.adminActivity, req, {
      action: 'notification.email_list_viewed',
      entity_type: 'user',
      summary: 'Viewed deliverable member emails',
      result: result.members.map((member) => ({ _id: member.id })),
      market,
    });
    return result;
  }

  @Get('catalog')
  @Roles('viewer')
  @RequirePermission('notification:view')
  @ApiOperation({
    summary: 'Read-only catalog of member transactional email events.',
  })
  catalog(): AdminEmailCatalogResponse {
    return this.emails.catalog();
  }

  @Get('ops-routing')
  @Roles('viewer')
  @RequirePermission('notification:view')
  @ApiOperation({
    summary:
      'Read-only ops-alert routing. Shared mailbox address is never returned.',
  })
  opsRouting(): Promise<AdminOpsRoutingResponse> {
    return this.emails.opsRouting();
  }
}
