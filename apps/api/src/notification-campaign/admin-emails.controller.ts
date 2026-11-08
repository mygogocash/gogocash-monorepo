import type {
  AdminEmailCatalogResponse,
  AdminEmailMemberListResponse,
  AdminOpsRoutingResponse,
  AdminV2EmailPreview,
} from '@gogocash/contracts';
import {
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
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

import { AdminEmailPreviewService } from './admin-email-preview.service';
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
    private readonly previews: AdminEmailPreviewService,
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

  // #5723 (email slice 2.2): who may read the catalog may preview a message.
  // It renders fixed sample values, never a member, so it has no market scope
  // and writes no access-log row. Rendering costs CPU, so each admin gets 30
  // a minute (the route's bucket covers every key), and one address 120.
  @Get('templates/:key/preview')
  @Roles('viewer')
  @RequirePermission('notification:view')
  @UseGuards(RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    authenticatedPrincipal: { maxPerClient: 120 },
  })
  @ApiOperation({
    summary:
      'One catalog message rendered exactly as a send renders it, from fixed sample values (never member data): the HTML email or its plain-text part, in English, Thai or Vietnamese. Unknown key 404 EMAIL_TEMPLATE_NOT_FOUND; a language or format outside the lists 400 EMAIL_PREVIEW_LOCALE_INVALID or EMAIL_PREVIEW_FORMAT_INVALID.',
  })
  @ApiParam({ name: 'key', description: 'A catalog message key.' })
  @ApiQuery({ name: 'locale', required: false, enum: ['en', 'th', 'vi'] })
  @ApiQuery({ name: 'format', required: false, enum: ['html', 'text'] })
  preview(
    @Param('key') key: string,
    @Query('locale') locale?: string,
    @Query('format') format?: string,
  ): Promise<AdminV2EmailPreview> {
    return this.previews.preview(key, locale, format);
  }
}
