import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AcceptPartnerListDto } from './partner-lists.dto';
import { PartnerListsService } from './partner-lists.service';

/**
 * #3112, "accept this list": the short-list guard's state per partner, and
 * the super admin action that accepts a refused short list as the new normal.
 *
 * - The read is `viewer`, so every admin sees why a sync hid nothing. It
 *   returns list sizes and dates only.
 * - Preview and accept are `superadmin` with no permission a custom role
 *   could use to get below it, like the brand-grouping and Involve refresh
 *   writes: accepting moves the bar for a whole partner, in every market. Both
 *   are HQ-only in the service. Preview writes nothing; accept writes the
 *   partner's baseline and its audit row together, and never hides or shows a
 *   programme itself (the next sync does, through the guarded path).
 */
@ApiTags('Admin Partner Lists')
@Controller('admin/partner-lists')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class PartnerListsController {
  constructor(
    private readonly partnerLists: PartnerListsService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Roles('viewer')
  @Get('/')
  status() {
    return this.partnerLists.status();
  }

  /** What accepting the latest refused list would change. Writes nothing. */
  @Roles('superadmin')
  @Post(':source/accept/preview')
  async preview(@Param('source') source: string, @Req() req: Request) {
    return this.partnerLists.preview(
      source,
      await this.adminScope.resolveFromRequest(req),
    );
  }

  @Roles('superadmin')
  @Post(':source/accept')
  async accept(
    @Param('source') source: string,
    @Body() body: AcceptPartnerListDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    return this.partnerLists.accept(
      source,
      body,
      await this.adminScope.resolveFromRequest(req),
      actor,
    );
  }
}
