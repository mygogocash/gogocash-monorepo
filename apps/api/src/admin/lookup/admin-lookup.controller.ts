import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import type { AdminV2LookupResponse } from '@gogocash/contracts';

import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminLookupService } from './admin-lookup.service';
import { AdminLookupBodyDto } from './dto/admin-lookup-body.dto';

/**
 * The read permission of every screen a result opens: members (Members),
 * partner records (Conversions), payouts (Withdrawals) and claims (Missing
 * conversions, under Brands). Built-in ranks hold all four; a custom role
 * needs every one, as the universal search asks, so the palette never shows
 * a custom role a record it could not open on its own screen.
 */
const ADMIN_LOOKUP_PERMISSIONS = [
  'conversion:view',
  'users:view',
  'withdraw:view',
  'brands:view',
] as const;

function emptyLookup(): AdminV2LookupResponse {
  return {
    members: [],
    membersMore: false,
    records: [],
    recordsMore: false,
    orderNumbersUnavailable: false,
  };
}

/**
 * #5796 slice 2: the command palette's member and record lookup. Read-only.
 *
 * A POST, so a typed name, email or phone number travels in the body and
 * never sits in a request address (the request log keeps addresses, not
 * bodies). It answers 200, not 201: nothing is created.
 *
 * Country scope comes from the admin's own assignment; the scope service is
 * required, never optional, so a wiring mistake fails closed instead of
 * searching every market. Every lookup is written to the admin access log
 * with the kind and length of the search, the number of results and the
 * members shown (a record's member included), never the search; if that
 * write fails, the lookup fails. A lookup whose client hung up before the
 * answer is not logged and answers no one (#6128). Not readable through the
 * admin MCP.
 */
@ApiTags('Admin Lookup')
@Controller('admin/lookup')
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminLookupController {
  constructor(
    private readonly adminLookup: AdminLookupService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Post()
  @HttpCode(200)
  @Roles('viewer')
  @RequirePermission(...ADMIN_LOOKUP_PERMISSIONS)
  // The palette looks up as the admin types (from 3 characters, debounced),
  // so the budget is per signed-in admin, with a wider ceiling per client so
  // admins behind one office address do not share it (as the universal
  // search does).
  @RateLimit({
    windowMs: 60_000,
    max: 60,
    authenticatedPrincipal: { maxPerClient: 240 },
  })
  async lookup(
    @Body() body: AdminLookupBodyDto,
    @Req() req: Request,
  ): Promise<AdminV2LookupResponse> {
    const access = await this.adminScope.resolveFromRequest(req);
    const response = await this.adminLookup.lookup(body.q, access);
    // #6128: the palette aborts a lookup the admin typed past, so its answer
    // reaches no one and is not logged as a view of the members it found.
    // It answers no member either, so nothing can be shown without a row.
    // The row is still written before any answer that can be delivered.
    if (req.socket?.destroyed) return emptyLookup();
    await recordAdminRead(this.adminActivity, req, {
      action: 'admin_lookup.viewed',
      entity_type: 'admin_lookup',
      summary:
        'Looked up members and records by name, email, phone, order number or ID',
      search: body.q,
      // One row per result, so `result_count` counts them; a record with no
      // member names nobody.
      result: {
        data: [
          ...response.members.map((member) => ({ _id: member.userId })),
          ...response.records.map((record) => ({ _id: record.userId })),
        ],
      },
    });
    return response;
  }
}
