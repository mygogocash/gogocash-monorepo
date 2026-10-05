import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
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
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  isHqCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import {
  AddSolanaAllowlistEntryDto,
  RemoveSolanaAllowlistEntryDto,
} from './dto/solana-allowlist.dto';
import {
  SOLANA_ADMIN_RAIL_CONTEXT,
  type SolanaAdminRailContextReader,
} from './solana-admin-rail-context';
import {
  SolanaAllowlistService,
  type SolanaAllowlistEntryResponse,
} from './solana-allowlist.service';

/**
 * #3123 — the Solana rail's admin controller (contract v0 §7.3). Today it
 * holds the two allowlist routes; the row and rail actions (#2991) join it.
 *
 * Both allowlist routes are `superadmin` and nothing else. There is
 * deliberately NO `@RequirePermission` here, at either level: RolesGuard lets
 * a custom role through any route whose resolved permission list it holds, so
 * a class-level `withdraw:approve` would hand allowlist writes to every custom
 * role carrying that permission. The approver routes declare their own
 * `@Roles('approver')` and `@RequirePermission('withdraw:approve')` per
 * handler.
 *
 * Reachable while the rail is off or halted: the brakes do not stop allowlist
 * administration (§7.5), so operators seed the allowlist before enabling. No
 * `@AdminMcpWrite`: an admin MCP session is refused on both routes.
 * Allowlist changes are rail-level, so they also need HQ access.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@UseGuards(AuthAdminGuard, RolesGuard)
@Controller('withdraw/solana/admin')
export class SolanaAdminController {
  constructor(
    private readonly allowlist: SolanaAllowlistService,
    private readonly adminScope: AdminScopeService,
    @Inject(SOLANA_ADMIN_RAIL_CONTEXT)
    private readonly railContext: SolanaAdminRailContextReader,
  ) {}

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

  private async assertHqAccess(req: Request): Promise<void> {
    const access = await this.adminScope.resolveFromRequest(
      req as Parameters<AdminScopeService['resolveFromRequest']>[0],
    );
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
  }
}
