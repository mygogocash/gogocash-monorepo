import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import {
  SolanaAdminReasonDto,
  SolanaAdminResumeDto,
  SolanaAdminRetryDto,
} from './dto/solana-admin-actions.dto';
import {
  AddSolanaAllowlistEntryDto,
  RemoveSolanaAllowlistEntryDto,
} from './dto/solana-allowlist.dto';
import { SolanaAdminActionsService } from './solana-admin-actions.service';
import {
  SOLANA_ADMIN_RAIL_CONTEXT,
  type SolanaAdminRailContextReader,
} from './solana-admin-rail-context';
import {
  SolanaAllowlistService,
  type SolanaAllowlistEntryResponse,
} from './solana-allowlist.service';
import type {
  SolanaAdminRailView,
  SolanaAdminRowView,
} from './solana-admin-views';

/**
 * The Solana rail's admin controller (contract v0 §7.3): the two allowlist
 * routes (#3123) and the row and rail actions (#2991).
 *
 * Both allowlist routes are `superadmin` and nothing else. There is
 * deliberately NO class-level `@RequirePermission`: RolesGuard lets a custom
 * role through any route whose resolved permission list it holds, so a
 * class-level `withdraw:approve` would hand allowlist writes to every custom
 * role carrying that permission. The row and rail actions declare their own
 * `@Roles('approver')` and `@RequirePermission('withdraw:approve')` per
 * handler. Row actions are scoped to the row owner's market by the service;
 * rail-level actions (`GET rail`, `rail/resume`) and allowlist changes need
 * HQ access, checked here before the service runs.
 *
 * Reachable while the rail is off or halted: the brakes do not stop
 * allowlist administration, reverify or resume (§7.5), so operators seed the
 * allowlist before enabling and can resume a halted rail. No
 * `@AdminMcpWrite` or `@AdminMcpRead`: an admin MCP session is refused on
 * every route here.
 *
 * Not built yet, deliberately: `POST withdrawals/:id/cancel` and the §9.5
 * release proof. Cancel is the one path that returns a reservation, so the
 * one that can pay a member twice; it ships in its own reviewed PR.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@UseGuards(AuthAdminGuard, RolesGuard)
@Controller('withdraw/solana/admin')
export class SolanaAdminController {
  constructor(
    private readonly allowlist: SolanaAllowlistService,
    private readonly actions: SolanaAdminActionsService,
    private readonly adminScope: AdminScopeService,
    @Inject(SOLANA_ADMIN_RAIL_CONTEXT)
    private readonly railContext: SolanaAdminRailContextReader,
  ) {}

  /** §7.3 `GET rail`: flags, chain observation, latch, config, heartbeats. */
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Get('rail')
  async getRail(@Req() req: Request): Promise<SolanaAdminRailView> {
    await this.assertHqAccess(req);
    return this.actions.rail();
  }

  /**
   * §7.3, §7.8: clears the halt latch by compare-and-set on the version the
   * operator read, audited in the same transaction. `200` with the rail body.
   */
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Post('rail/resume')
  @HttpCode(200)
  async resumeRail(
    @Body() body: SolanaAdminResumeDto,
    @Req() req: Request,
  ): Promise<SolanaAdminRailView> {
    const actor = requireAdminActor(req);
    await this.assertHqAccess(req);
    return this.actions.resume({
      acknowledgedVersion: body?.acknowledged_version,
      reason: body?.reason,
      actor,
    });
  }

  /** §7.3 admin row view, scoped to the row owner's market. */
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Get('withdrawals/:id')
  @ApiParam({ name: 'id', description: 'Withdrawal id, 24 lowercase hex.' })
  async getWithdrawal(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<SolanaAdminRowView> {
    const access = await this.resolveAccess(req);
    return this.actions.view({ id, countrySet: access.countrySet });
  }

  /**
   * §7.3 T13: the reconciler's read path once for this row; never sends.
   * `200` with the row view, also when nothing changed.
   */
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Post('withdrawals/:id/reverify')
  @HttpCode(200)
  @ApiParam({ name: 'id', description: 'Withdrawal id, 24 lowercase hex.' })
  async reverifyWithdrawal(
    @Param('id') id: string,
    @Body() body: SolanaAdminReasonDto,
    @Req() req: Request,
  ): Promise<SolanaAdminRowView> {
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    return this.actions.reverify({
      id,
      reason: body?.reason,
      actor,
      countrySet: access.countrySet,
    });
  }

  /** §7.3 T14: `needs_review` back to `reserved`, due now, five more attempts. */
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Post('withdrawals/:id/retry')
  @HttpCode(200)
  @ApiParam({ name: 'id', description: 'Withdrawal id, 24 lowercase hex.' })
  async retryWithdrawal(
    @Param('id') id: string,
    @Body() body: SolanaAdminRetryDto,
    @Req() req: Request,
  ): Promise<SolanaAdminRowView> {
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    return this.actions.retry({
      id,
      acknowledgedPayoutId: body?.acknowledged_payout_id,
      reason: body?.reason,
      actor,
      countrySet: access.countrySet,
    });
  }

  @Roles('superadmin')
  @Post('allowlist')
  @HttpCode(201)
  async addAllowlistEntry(
    @Body() body: AddSolanaAllowlistEntryDto,
    @Req() req: Request,
  ): Promise<SolanaAllowlistEntryResponse> {
    const actor = requireAdminActor(req);
    await this.assertHqAccess(req);
    const { cluster, railAddresses } = this.railContext();
    return this.allowlist.addEntry({
      cluster,
      railAddresses,
      userId: body?.user_id,
      wallet: body?.wallet,
      reason: body?.reason,
      actor,
    });
  }

  @Roles('superadmin')
  @Delete('allowlist/:user_id')
  @HttpCode(204)
  @ApiParam({ name: 'user_id', description: 'Member id, 24 lowercase hex.' })
  async removeAllowlistEntry(
    @Param('user_id') userId: string,
    @Body() body: RemoveSolanaAllowlistEntryDto,
    @Req() req: Request,
  ): Promise<void> {
    const actor = requireAdminActor(req);
    await this.assertHqAccess(req);
    await this.allowlist.removeEntry({
      cluster: this.railContext().cluster,
      userId,
      reason: body?.reason,
      actor,
    });
  }

  private resolveAccess(req: Request): Promise<AdminGeoAccess> {
    return this.adminScope.resolveFromRequest(
      req as Parameters<AdminScopeService['resolveFromRequest']>[0],
    );
  }

  private async assertHqAccess(req: Request): Promise<void> {
    const access = await this.resolveAccess(req);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
  }
}
