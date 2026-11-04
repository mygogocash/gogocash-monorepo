import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminMoneyOperationsService } from './admin-money-operations.service';
import {
  ClaimAttachDto,
  ClaimAttachPreviewDto,
  HeldConversionDecisionDto,
  HeldConversionPreviewDto,
  HeldListQueryDto,
  InvolveRefreshApplyDto,
  InvolveRefreshPreviewDto,
  InvolveRereadIdsApplyDto,
  InvolveRereadIdsPreviewDto,
  MyCashbackAdjudicationDto,
  MyCashbackAdjudicationPreviewDto,
  PartnerRefreshApplyDto,
  PartnerRefreshPreviewDto,
  StrandedListQueryDto,
  UnclaimedListQueryDto,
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
 *   The list is `viewer`, like the conversion table it narrows.
 * - unclaimed orders (#3108 slice 3): the list is `viewer`, read only, one
 *   page, HQ-only in the service. Attach member is the claim-attach below.
 * - MyCashback ownership: `approver` + withdraw:approve, the tier of the
 *   existing admin MyCashback claim (it decides whose withdrawal a balance
 *   funds).
 * - claim-attach (#3103): `approver` + conversion:manage, like the held
 *   release. It gives a held untagged Involve order the member who filed the
 *   missing-order claim, so it changes who that order is credited to.
 * - Involve refresh apply: `superadmin`, with no permission that a custom
 *   role could use to get below it. It runs the bounded, forward-only re-read
 *   the nightly cron and GET /tasks/reconcile-conversions/:id use (#3098) for
 *   one month, so it can move a whole month of rows at once. Its preview is
 *   read-only and sits at `approver`.
 * - Involve re-read by ID (#5211): `approver` + conversion:manage, the tier of
 *   the single-ID re-read it replaces on page 22, for up to 20 IDs with a
 *   reason and a request id. Off while INVOLVE_RECONCILIATION_ENABLED=false.
 * All of them are HQ-only in the service.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/money-operations')
@UseGuards(AuthAdminGuard, RolesGuard)
export class AdminMoneyOperationsController {
  constructor(
    private readonly service: AdminMoneyOperationsService,
    private readonly adminScope: AdminScopeService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  /**
   * #5185: `include_review=true` adds each row's member, username (D3) and
   * click proof. Only page 17 asks; the classic panel and the dashboard read
   * the list without them.
   */
  @Roles('viewer')
  @Get('held-conversions')
  async listHeld(@Query() query: HeldListQueryDto, @Req() request: Request) {
    return this.service.listHeldConversions(
      await this.adminScope.resolveFromRequest(request),
      { includeReview: query.include_review === true },
    );
  }

  /** #4955 — SEC-9 hold rule metadata (auto_enabled always false for now). */
  @Roles('viewer')
  @Get('held-conversion-rules')
  async listHeldRules(@Req() request: Request) {
    return this.service.listHeldConversionRules(
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @Roles('viewer')
  @Get('unclaimed')
  async listUnclaimed(
    @Query() query: UnclaimedListQueryDto,
    @Req() request: Request,
  ) {
    return this.service.listUnclaimedConversions(
      query,
      await this.adminScope.resolveFromRequest(request),
    );
  }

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
      { includeReview: body.include_review === true },
    );
  }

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

  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('claim-attach/preview')
  async previewClaimAttach(
    @Body() body: ClaimAttachPreviewDto,
    @Req() request: Request,
  ) {
    return this.service.previewClaimAttach(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('claim-attach')
  async claimAttach(@Body() body: ClaimAttachDto, @Req() request: Request) {
    return this.service.claimAttach(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Get('mycashback/stranded')
  async listStranded(
    @Query() query: StrandedListQueryDto,
    @Req() request: Request,
  ) {
    const result = await this.service.listStrandedMyCashbackAccounts(
      await this.adminScope.resolveFromRequest(request),
      query.q,
    );
    // #4195 BE-29: a search looks an account up by its phone, email or ids,
    // so it is a personal-data read. The log keeps the match count, the kind
    // and length of the search and the matched account ids, never the search
    // text. If the log cannot be written, the search fails.
    if (result.q) {
      await recordAdminRead(this.adminActivity, request, {
        action: 'mycashback.stranded_searched',
        entity_type: 'usermycashback',
        summary: 'Searched stranded MyCashback accounts',
        search: query.q,
        result: {
          data: result.rows.map((row) => ({ _id: row.account_id })),
          pagination: { total: result.total },
        },
      });
    }
    return result;
  }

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

  /**
   * #5211: page 22's "Refresh these conversion IDs". Reads nothing from
   * Involve; it returns the preview the apply names.
   */
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('involve-reread-ids/preview')
  async previewInvolveRereadIds(
    @Body() body: InvolveRereadIdsPreviewDto,
    @Req() request: Request,
  ) {
    return this.service.previewInvolveRereadIds(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  /**
   * #5211: reads up to 20 Involve conversions again, with a reason and a
   * request id; a retry with the same id replays the first answer.
   */
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('involve-reread-ids/apply')
  async applyInvolveRereadIds(
    @Body() body: InvolveRereadIdsApplyDto,
    @Req() request: Request,
  ) {
    return this.service.applyInvolveRereadIds(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  /** #4955 — multi-partner refresh preview (read-only). */
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('partner-refresh/preview')
  async previewPartnerRefresh(
    @Body() body: PartnerRefreshPreviewDto,
    @Req() request: Request,
  ) {
    return this.service.previewPartnerRefresh(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }

  /**
   * #4955 — multi-partner refresh apply. Fail-closed behind
   * ADMIN_PARTNER_REFRESH_APPLY_ENABLED=1.
   */
  @Roles('superadmin')
  @Post('partner-refresh/apply')
  async applyPartnerRefresh(
    @Body() body: PartnerRefreshApplyDto,
    @Req() request: Request,
  ) {
    return this.service.applyPartnerRefresh(
      body,
      requireAdminActor(request),
      await this.adminScope.resolveFromRequest(request),
    );
  }
}
