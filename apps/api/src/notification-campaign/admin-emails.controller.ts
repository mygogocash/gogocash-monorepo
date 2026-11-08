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

import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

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
    // Required, not @Optional: a missing scope must fail loudly, never fall
    // back to reading every market.
    private readonly adminScope: AdminScopeService,
  ) {}

  // #5041: pages through every deliverable member email, so GET /user's rate
  // limit applies on the handler, after the unchanged class guards.
  // #4232 (page 50, decision 2): member emails are Super Admin only. No
  // @RequirePermission: a custom role cannot reach a superadmin route anyway,
  // and D6 (#4380) keeps every permission a Super Admin route checks out of
  // the custom-role catalog, which lists notification:view.
  @Get('members')
  @Roles('superadmin')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiOperation({
    summary:
      'Paginated members who can receive email (verified + opted in). Super Admin only; access-logged.',
  })
  async members(
    @Query('market') market?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page?: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit?: number,
    @Req() req?: Request,
  ): Promise<AdminEmailMemberListResponse> {
    const access = await this.adminScope.resolveFromRequest(req ?? {});
    const result = await this.emails.listMembers(market, page, limit, access);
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
    summary:
      'Read-only catalog of every email the API sends: the member notification events (whether code sends each, with English, Thai and Vietnamese sample words), the system emails (codes, invites, the admin emails) and the count of ops alert emails.',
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
