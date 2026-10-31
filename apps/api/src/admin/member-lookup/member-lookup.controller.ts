import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import type { AdminV2MemberLookupResponse } from '@gogocash/contracts';

import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ACCOUNTANT_ROLE_ID } from '../money-approval';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { roleHasAccess } from '../user-admin/schemas/user-admin.schema';
import { MemberLookupQueryDto } from './dto/member-lookup-query.dto';
import { MemberLookupService } from './member-lookup.service';

/** RolesGuard's words, so a refused viewer reads the same as a refused custom role. */
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

/**
 * #4363 (BE-05): one member by an exact email, phone number or member ID, for
 * the v2 pages that act on a member (Give rewards, Give points, the Customer
 * inbox, Merge). Read-only.
 *
 * RolesGuard holds the route at `viewer` with no permission list, so a custom
 * role is refused there whatever it holds. The handler then admits support
 * and up, and the built-in Accountant (it gives rewards and points but ranks
 * as viewer), before any read. 30 lookups a minute per signed-in admin.
 *
 * Country scope comes from the admin's own assignment; the scope service is
 * required, so a wiring mistake fails closed. Every lookup is written to the
 * admin access log with the kind and length of the search, the match count
 * and the matched accounts, never the search; if that write fails, the
 * lookup fails. Not readable through the admin MCP.
 */
@ApiTags('Admin Member Lookup')
@Controller('admin/members')
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MemberLookupController {
  constructor(
    private readonly memberLookup: MemberLookupService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('lookup')
  @Roles('viewer')
  // Per signed-in admin, with a wider ceiling per client so admins behind one
  // office address do not share it (as the universal search does).
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    authenticatedPrincipal: { maxPerClient: 120 },
  })
  async lookup(
    @Query() query: MemberLookupQueryDto,
    @Req() req: Request,
  ): Promise<AdminV2MemberLookupResponse> {
    assertMayLookUpMembers(req);
    const access = await this.adminScope.resolveFromRequest(req);
    const { response, matchedIds } = await this.memberLookup.lookup(
      query.q,
      access,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'member.lookup_viewed',
      entity_type: 'user',
      entity_id: response.member?.userId,
      summary: 'Looked up a member by email, phone or member ID',
      search: query.q,
      result: { data: matchedIds.map((_id) => ({ _id })) },
    });
    return response;
  }
}

/** Support and up, or the built-in Accountant; anyone else gets RolesGuard's 403. */
function assertMayLookUpMembers(req: Request): void {
  const role = (req['user'] as { role?: string } | undefined)?.role;
  if (roleHasAccess(role, 'support') || role === ACCOUNTANT_ROLE_ID) return;
  throw new ForbiddenException(FORBIDDEN_MESSAGE);
}
