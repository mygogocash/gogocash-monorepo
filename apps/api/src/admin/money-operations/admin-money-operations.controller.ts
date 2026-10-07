import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminMoneyOperationsService } from './admin-money-operations.service';
import {
  HeldConversionDecisionDto,
  HeldConversionPreviewDto,
  InvolveRefreshApplyDto,
  InvolveRefreshPreviewDto,
  MyCashbackAdjudicationDto,
  MyCashbackAdjudicationPreviewDto,
} from './dto/money-operation.dto';

/**
 * Money and attribution decisions that used to need a developer script
 * (#2889): held conversions, contested MyCashback ownership, and the Involve
 * "Refresh from partner" pull. Every write is preview → confirm → apply; the
 * safety properties are documented on AdminMoneyOperationsService.
 *
 * Tiers:
 * - held conversions: `approver` + conversion:manage, the tier the existing
 *   per-row release already uses (moves an existing row between states).
 * - MyCashback ownership: `approver` + withdraw:approve, the tier of the
 *   existing admin MyCashback claim (it decides whose withdrawal a balance
 *   funds).
 * - Involve refresh apply: `superadmin`, the tier of the existing
 *   GET /tasks/reconcile-conversions/:id it wraps — it can move a whole month
 *   of rows at once. Its preview is read-only and sits at `approver`.
 * All of them are HQ-only in the service.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/money-operations')
export class AdminMoneyOperationsController {
  constructor(
    private readonly service: AdminMoneyOperationsService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @Get('held-conversions')
  async listHeld(@Req() request: Request) {
    return this.service.listHeldConversions(
      await this.adminScope.resolveFromRequest(request),
    );
  }

  /**
   * #3108 alias — Conversion management → Unclaimed / to check.
   * Same payload as `held-conversions` (list_kind: 'unclaimed').
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @Get('unclaimed-conversions')
  async listUnclaimed(@Req() request: Request) {
    return this.service.listHeldConversions(
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('held-conversions/preview')
  async previewHeld(
    @Body() body: HeldConversionPreviewDto,
    @Req() request: Request,
  ) {
    return this.service.previewHeldConversion(
      body.conversion_id,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('held-conversions/decide')
  async decideHeld(
    @Body() body: HeldConversionDecisionDto,
    @Req() request: Request,
  ) {
    return this.service.decideHeldConversion(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Get('mycashback/stranded')
  async listStranded(@Req() request: Request) {
    return this.service.listStrandedMyCashbackAccounts(
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Post('mycashback/preview')
  async previewMyCashback(
    @Body() body: MyCashbackAdjudicationPreviewDto,
    @Req() request: Request,
  ) {
    return this.service.previewMyCashbackAdjudication(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Post('mycashback/adjudicate')
  async adjudicateMyCashback(
    @Body() body: MyCashbackAdjudicationDto,
    @Req() request: Request,
  ) {
    return this.service.adjudicateMyCashback(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('involve-refresh/preview')
  async previewInvolveRefresh(
    @Body() body: InvolveRefreshPreviewDto,
    @Req() request: Request,
  ) {
    return this.service.previewInvolveRefresh(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @Post('involve-refresh/apply')
  async applyInvolveRefresh(
    @Body() body: InvolveRefreshApplyDto,
    @Req() request: Request,
  ) {
    return this.service.applyInvolveRefresh(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }
}
