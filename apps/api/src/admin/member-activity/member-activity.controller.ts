import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ADMIN_V2_MEMBER_MESSAGES_READ_ACTION,
  ADMIN_V2_SIGN_INS_READ_ACTION,
} from '@gogocash/contracts';

import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MemberActivityQueryDto } from './dto/member-activity-query.dto';
import { MemberBillingQueryDto } from './dto/member-billing-query.dto';
import { MemberMessagesQueryDto } from './dto/member-messages-query.dto';
import { MemberSignInsQueryDto } from './dto/member-sign-ins-query.dto';
import { MemberActivityService } from './member-activity.service';

/**
 * #3477 — one member's activity timeline for the admin member page: money in
 * and out, rewards, points and invited friends, newest first. Read-only.
 * #4069: the same member's GoGoPass billing history and trial use.
 * #3478: the same member's sign-ins and registrations.
 * #5723 slice 2.4: the same member's messages (Super Admin only).
 *
 * Country scope comes from the admin's own assignment, and the scope service
 * is required so a wiring mistake fails closed. Every read is written to the
 * admin access log for this member; if that write fails, the read fails.
 */
@ApiTags('Admin Member Activity')
@Controller('admin/members')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MemberActivityController {
  constructor(
    private readonly memberActivity: MemberActivityService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get(':userId/activity')
  @Roles('viewer')
  async list(
    @Param('userId') userId: string,
    @Query() query: MemberActivityQueryDto,
    @Req() req: Request,
  ) {
    const access = await this.adminScope.resolveFromRequest(req);
    const result = await this.memberActivity.list(userId, query, access);
    await recordAdminRead(this.adminActivity, req, {
      action: 'member.activity_viewed',
      entity_type: 'user',
      entity_id: userId,
      summary: 'Viewed member activity timeline',
      search: query.search,
      result: { data: [], pagination: result.meta },
    });
    return result;
  }

  /**
   * #4069: the member's GoGoPass billing history, newest first, and their
   * trial use, from the billing ledger. The same member lookup, country
   * scope and access log as the timeline. Not readable through the admin MCP.
   */
  @Get(':userId/billing')
  @Roles('viewer')
  async billing(
    @Param('userId') userId: string,
    @Query() query: MemberBillingQueryDto,
    @Req() req: Request,
  ) {
    const access = await this.adminScope.resolveFromRequest(req);
    const result = await this.memberActivity.billing(userId, query, access);
    await recordAdminRead(this.adminActivity, req, {
      action: 'member.billing_viewed',
      entity_type: 'user',
      entity_id: userId,
      summary: 'Viewed member GoGoPass billing history',
      result: { data: [], pagination: result.meta },
    });
    return result;
  }

  /**
   * #3478: the member's sign-ins and registrations, newest first, while
   * MEMBER_SIGN_IN_LOG_ENABLED records them (90 days). The same member
   * lookup, country scope and access log as the timeline. The log entry
   * holds the page numbers, never the IP searched. Not readable through the
   * admin MCP.
   */
  @Get(':userId/sign-ins')
  @Roles('viewer')
  async signIns(
    @Param('userId') userId: string,
    @Query() query: MemberSignInsQueryDto,
    @Req() req: Request,
  ) {
    const access = await this.adminScope.resolveFromRequest(req);
    const result = await this.memberActivity.signIns(userId, query, access);
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_SIGN_INS_READ_ACTION,
      entity_type: 'user',
      entity_id: userId,
      summary: 'Viewed member sign-ins',
      result: { data: [], pagination: result.meta },
    });
    return result;
  }

  /**
   * #5723 slice 2.4: the member's messages, newest first: each catalog event
   * on email, push, LINE and the in-app Activity row, with our send status,
   * the email provider's report and the start of its message id, from the
   * member delivery ledger. Super Admin only, as the member emails on
   * Campaigns (#4232 decision 2): no custom role is admitted. The same member
   * lookup, country scope and access log as the timeline; the log entry holds
   * the page numbers. Not readable through the admin MCP.
   */
  @Get(':userId/messages')
  @Roles('superadmin')
  async messages(
    @Param('userId') userId: string,
    @Query() query: MemberMessagesQueryDto,
    @Req() req: Request,
  ) {
    const access = await this.adminScope.resolveFromRequest(req);
    const result = await this.memberActivity.messages(userId, query, access);
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_MEMBER_MESSAGES_READ_ACTION,
      entity_type: 'user',
      entity_id: userId,
      summary: 'Viewed member messages',
      result: { data: [], pagination: result.meta },
    });
    return result;
  }
}
