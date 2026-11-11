import {
  Body,
  Controller,
  Get,
  Optional,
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
import { requireAdminAccess } from '../scope/require-admin-access';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  ApplyAttributionRepairDto,
  PreviewAttributionRepairDto,
  UndoAttributionRepairDto,
} from './dto/referral-attribution-repair.dto';
import { ReferralAttributionRepairService } from './referral-attribution-repair.service';

/**
 * Repairing a friend's recorded inviter (#2608).
 *
 * Reads (history, preview) are `viewer`, the same bar as the receipt that
 * already shows who invited whom and what was paid. The two writes are
 * `superadmin` (founder decision D17): a repair moves money, so the narrowest
 * role applies it, and an undo moves the same money back. Only the built-in
 * Super Admin passes; no permission opens either write to a lower or custom
 * role. The operator always comes from the session, never the body: this is
 * the audit trail.
 */
@ApiTags('Admin Referrals')
@Controller('admin')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class ReferralAttributionRepairController {
  constructor(
    private readonly repairs: ReferralAttributionRepairService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  // #5862 R-L7: no scope service is a 403, never head office.
  private resolveAccess(req?: Request) {
    return requireAdminAccess(this.adminScope, req ?? {});
  }

  @Roles('viewer')
  @Get('referrals/:friendId/attribution-repairs')
  async history(@Param('friendId') friendId: string, @Req() req?: Request) {
    return this.repairs.history(friendId, await this.resolveAccess(req));
  }

  /* A POST because it carries a body, but it writes nothing. */
  @Roles('viewer')
  @Post('referrals/:friendId/attribution-repairs/preview')
  async preview(
    @Param('friendId') friendId: string,
    @Body() body: PreviewAttributionRepairDto,
    @Req() req?: Request,
  ) {
    return this.repairs.preview(
      friendId,
      body?.inviter ?? '',
      await this.resolveAccess(req),
    );
  }

  @Roles('superadmin')
  @Post('referrals/:friendId/attribution-repairs')
  async apply(
    @Param('friendId') friendId: string,
    @Body() body: ApplyAttributionRepairDto,
    @Req() req?: Request,
  ) {
    const actor = requireAdminActor(req ?? {});
    return this.repairs.apply(
      friendId,
      { inviter: body?.inviter ?? '', reason: body?.reason ?? '' },
      actor,
      await this.resolveAccess(req),
    );
  }

  @Roles('superadmin')
  @Post('referral-attribution-repairs/:repairId/undo')
  async undo(
    @Param('repairId') repairId: string,
    @Body() body: UndoAttributionRepairDto,
    @Req() req?: Request,
  ) {
    const actor = requireAdminActor(req ?? {});
    return this.repairs.undo(
      repairId,
      { reason: body?.reason ?? '' },
      actor,
      await this.resolveAccess(req),
    );
  }
}
