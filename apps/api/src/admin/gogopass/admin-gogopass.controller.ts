import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION,
  ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION,
  type AdminV2GoGoPassMemberResponse,
  type AdminV2GoGoPassMembersResponse,
  type AdminV2GoGoPassSummaryResponse,
} from '@gogocash/contracts';

import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminGoGoPassService } from './admin-gogopass.service';
import { AdminGoGoPassMembersQueryDto } from './dto/admin-gogopass-members-query.dto';

/**
 * #4209 (BE-10): the GoGoPass admin reads for page 28 (#4214), typed in
 * `packages/contracts/src/admin-v2-members-quest.ts`. Read only.
 *
 * `viewer`, like the member billing read (`GET /admin/members/:userId/
 * billing`). Country scope comes from the admin's own assignment, and the
 * scope service is required so a wiring mistake fails closed. The list and
 * the one-member read show a username, so each writes one personal-data read
 * row (page numbers, result count, the kind and length of the search, the
 * member ids; never the search text); if that write fails, the read fails.
 * The summary is counts only and is not logged. None of the three is
 * readable through the admin MCP, and none is rate limited: no row carries an
 * email or a phone number.
 */
@ApiTags('Admin GoGoPass')
@Controller('admin/gogopass')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminGoGoPassController {
  constructor(
    private readonly gogopass: AdminGoGoPassService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  /** The three frames (pilot members, waivers used, extra points) and the fixed benefits. */
  @Get()
  @Roles('viewer')
  async summary(@Req() req: Request): Promise<AdminV2GoGoPassSummaryResponse> {
    const access = await this.adminScope.resolveFromRequest(req);
    return this.gogopass.summary(access);
  }

  /** The members table: search, status, pager. */
  @Get('members')
  @Roles('viewer')
  async members(
    @Query() query: AdminGoGoPassMembersQueryDto,
    @Req() req: Request,
  ): Promise<AdminV2GoGoPassMembersResponse> {
    const access = await this.adminScope.resolveFromRequest(req);
    const result = await this.gogopass.members(query, access);
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION,
      entity_type: 'user',
      summary: 'Viewed GoGoPass members',
      search: query.q,
      // buildReadMetadata reads `pagination` and `_id`.
      result: {
        data: result.data.map((row) => ({ _id: row.userId })),
        pagination: result.meta,
      },
    });
    return result;
  }

  /** One member's GoGoPass side panel. */
  @Get('members/:userId')
  @Roles('viewer')
  async member(
    @Param('userId') userId: string,
    @Req() req: Request,
  ): Promise<AdminV2GoGoPassMemberResponse> {
    const access = await this.adminScope.resolveFromRequest(req);
    const result = await this.gogopass.member(userId, access);
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION,
      entity_type: 'user',
      entity_id: result.userId,
      summary: "Viewed a member's GoGoPass",
      result: { data: [{ _id: result.userId }] },
    });
    return result;
  }
}
