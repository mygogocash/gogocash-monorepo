import {
  Controller,
  Get,
  NotImplementedException,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  type AdminV2MemberMergePreviewResponse,
} from '@gogocash/contracts';

import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MemberMergePreviewQueryDto } from './dto/member-merge-preview-query.dto';
import { MemberMergePreviewService } from './member-merge-preview.service';
import { MemberMergeSwitchGuard } from './member-merge-switch';

/**
 * #4336 (BE-09) slice A: merge two member accounts, typed in
 * `packages/contracts/src/admin-v2-member-merge.ts`. Super Admin only on both
 * routes; every other role, the Accountant included, gets RolesGuard's 403,
 * which is the contract's `ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE`. Neither
 * route is readable or writable through the admin MCP.
 *
 * - `GET /admin/member-merges/preview`: the compare sheet. Country scoped
 *   from the admin's own assignment (the scope service is required, so a
 *   wiring mistake fails closed). It shows two members' email and phone, so
 *   each answer writes one `member.merge_preview_viewed` personal-data read
 *   (both member ids, never their data); if that write fails, the read
 *   fails. Not rate limited: it takes two exact member ids, not a search.
 * - `POST /admin/member-merges`: the write, a guarded stub until slice B. The
 *   switch guard answers 403 "Merging accounts is switched off." while
 *   MEMBER_MERGE_ENABLED is off, before any body check. With it on, 501
 *   `ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE`: nothing is read, moved or
 *   logged. It takes no body parameter and never reads `req.rawBody`. Mounted
 *   at exactly `ADMIN_V2_MEMBER_MERGE_PATH`, the path the #5129 6 MiB parser
 *   keys on (common/register-api-body-parsers.ts).
 */
@ApiTags('Admin Member Merge')
@Controller('admin/member-merges')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MemberMergeController {
  constructor(
    private readonly memberMergePreview: MemberMergePreviewService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('preview')
  @Roles('superadmin')
  async preview(
    @Query() query: MemberMergePreviewQueryDto,
    @Req() req: Request,
  ): Promise<AdminV2MemberMergePreviewResponse> {
    const access = await this.adminScope.resolveFromRequest(req);
    const response = await this.memberMergePreview.preview(
      query.userId,
      query.otherUserId,
      access,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
      entity_type: 'user',
      entity_id: response.member.userId,
      summary: 'Compared two members for an account merge',
      // buildReadMetadata reads `_id`: both members, never their data, and
      // (#5165 review L5) each account one of them was merged into, whose
      // name the sheet may show.
      result: {
        data: [
          response.member.userId,
          response.other.userId,
          ...[response.member, response.other]
            .map((account) => account.mergedInto?.userId ?? '')
            .filter((id) => id !== ''),
        ].map((_id) => ({ _id })),
      },
    });
    return response;
  }

  @Post()
  @Roles('superadmin')
  @UseGuards(MemberMergeSwitchGuard)
  merge(): never {
    // Slice A: the route, its role and its switch exist; the write does not.
    // 501, not 503: a 503 on this path means "busy, try again in a few
    // seconds" (the #5129 parse slots); this answer does not change on retry.
    throw new NotImplementedException(ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE);
  }
}
