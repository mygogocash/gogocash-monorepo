import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  assertCanMutateThbList,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { requireAdminAccess } from 'src/admin/scope/require-admin-access';
import { roleHasAccess } from 'src/admin/user-admin/schemas/user-admin.schema';

import { SponsorMissionLiveDto } from './dto/sponsor-mission-live.dto';
import {
  SponsorService,
  type CreateCpaInvoiceInput,
  type CreateSlotInvoiceInput,
  type CreateSponsorAccountInput,
  type CreateSponsorCampaignInput,
  type CreateSponsorLinkInput,
  type CreateSponsoredMissionInput,
  type UpdateSponsorAccountInput,
} from './sponsor.service';

/**
 * Internal admin CRUD for Sponsor MVP-E (#2464).
 *
 * PRD `/internal/sponsor/*` maps to `/admin/sponsors/*` (repo has no
 * `/internal/` HTTP prefix). Auth patterns match partner.admin.controller:
 * AuthAdminGuard + RolesGuard; support+ reads; approver+ writes.
 *
 * Live unpaid exception: superadmin only + audit via SponsorService.
 * Partner events live on SponsorPartnerEventsController (`/v1/partner/events`).
 *
 * Importers: sponsor.module.ts controllers[]. Affected API: /admin/sponsors/*.
 * Data: Mongo sponsor_* collections via SponsorService (satang ints, YYYY-MM).
 * User instruction: "Implement … sponsor.admin.controller.ts … @Controller('admin/sponsors')".
 */
@ApiTags('Sponsors (admin)')
@Controller('admin/sponsors')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class SponsorAdminController {
  constructor(
    private readonly sponsors: SponsorService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private async assertSponsorWriteScope(req?: Request): Promise<void> {
    const access = await requireAdminAccess(this.adminScope, req);
    if (!access) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    assertCanMutateThbList(
      access,
      'Sponsor management is limited to Thailand.',
    );
  }

  @Get('accounts')
  @Roles('support')
  @ApiOperation({ summary: 'List sponsor accounts.' })
  listAccounts() {
    return this.sponsors.listAccounts();
  }

  @Post('accounts')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Create a sponsor account.' })
  async createAccount(
    @Body() body: CreateSponsorAccountInput,
    @Req() req?: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.createAccount(body);
  }

  @Patch('accounts/:id')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Update a sponsor account (incl. status).' })
  async updateAccount(
    @Param('id') id: string,
    @Body() body: UpdateSponsorAccountInput,
    @Req() req?: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.updateAccount(id, body);
  }

  @Get('campaigns')
  @Roles('support')
  listCampaigns() {
    return this.sponsors.listCampaigns();
  }

  @Post('campaigns')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  async createCampaign(
    @Body() body: CreateSponsorCampaignInput,
    @Req() req?: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.createCampaign(body);
  }

  @Post('campaigns/:id/approve')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary:
      'Approve campaign draft → pending_payment (margin worksheet required).',
  })
  async approveCampaign(@Param('id') id: string, @Req() req?: Request) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.approveCampaign(id);
  }

  @Post('campaigns/:id/mark-slot-paid')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Mark slot paid (PromptPay ref optional).' })
  async markSlotPaid(
    @Param('id') id: string,
    @Body() body?: { promptpay_ref?: string },
    @Req() req?: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.markSlotPaid(id, body);
  }

  @Get('missions')
  @Roles('support')
  listMissions() {
    return this.sponsors.listMissions();
  }

  @Post('missions')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  async createMission(
    @Body() body: CreateSponsoredMissionInput,
    @Req() req?: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.createMission(body);
  }

  @Post('missions/:id/approve')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Mission draft → approved.' })
  async approveMission(@Param('id') id: string, @Req() req?: Request) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.transitionMission(id, 'approved');
  }

  @Post('missions/:id/live')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary:
      'Mission → live. Unpaid slot blocked unless exception (superadmin).',
  })
  async goLive(
    @Param('id') id: string,
    @Body() body: SponsorMissionLiveDto,
    @Req() req: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    const exception = body?.exception === true;
    if (exception) {
      const actor = requireAdminActor(req);
      if (!roleHasAccess(actor.role, 'superadmin')) {
        throw new ForbiddenException(
          'Unpaid-slot live exception requires superadmin',
        );
      }
      return this.sponsors.transitionMission(id, 'live', {
        exception: true,
        actor,
      });
    }
    return this.sponsors.transitionMission(id, 'live');
  }

  @Post('missions/:id/pause')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  async pauseMission(@Param('id') id: string, @Req() req?: Request) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.transitionMission(id, 'paused');
  }

  @Post('links')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  async createLink(@Body() body: CreateSponsorLinkInput, @Req() req?: Request) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.createLink(body);
  }

  @Post('links/:id/revoke')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  async revokeLink(@Param('id') id: string, @Req() req?: Request) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.revokeLink(id);
  }

  @Get('events')
  @Roles('support')
  @ApiOperation({
    summary: 'List attribution events (user_id_internal / user_ref stripped).',
  })
  listEvents(@Query('limit') limit?: string) {
    const n = limit ? Number.parseInt(limit, 10) : 100;
    return this.sponsors.listEvents(Number.isFinite(n) ? n : 100);
  }

  @Get('invoices')
  @Roles('support')
  listInvoices() {
    return this.sponsors.listInvoices();
  }

  @Post('invoices')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Create a slot invoice draft.' })
  async createInvoice(
    @Body() body: CreateSlotInvoiceInput,
    @Req() req?: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.createSlotInvoice(body);
  }

  @Post('invoices/:id/mark-paid')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary:
      'Mark invoice paid. Slot any payable status; CPA only after issued (Wut sign-off).',
  })
  async markInvoicePaid(@Param('id') id: string, @Req() req?: Request) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.markInvoicePaid(id);
  }

  @Get('campaigns/:id/month-close.csv')
  @Roles('support')
  @ApiOperation({
    summary: 'Kong brand month-close CSV (aggregates only; PII fail-closed).',
  })
  async brandMonthCloseCsv(
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<void> {
    const csv = await this.sponsors.buildBrandMonthCloseCsv(id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sponsor-month-close-${id}.csv"`,
    );
    res.send(csv);
  }

  @Get('campaigns/:id/month-close-internal.csv')
  @Roles('support')
  @ApiOperation({ summary: 'Internal Kong→Wut month-close CSV (aggregates).' })
  async internalMonthCloseCsv(
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<void> {
    const csv = await this.sponsors.buildInternalMonthCloseCsv(id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sponsor-month-close-internal-${id}.csv"`,
    );
    res.send(csv);
  }

  @Post('invoices/cpa')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Create a CPA invoice draft (#2466).' })
  async createCpaInvoice(
    @Body() body: CreateCpaInvoiceInput,
    @Req() req?: Request,
  ) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.createCpaInvoice(body);
  }

  @Post('invoices/:id/submit-signoff')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary: 'Kong submits CPA draft → pending_signoff with month-close CSVs.',
  })
  async submitInvoiceForSignoff(@Param('id') id: string, @Req() req?: Request) {
    await this.assertSponsorWriteScope(req);
    return this.sponsors.submitInvoiceForSignoff(id);
  }

  @Post('invoices/:id/signoff')
  @Roles('superadmin')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary: 'Wut sign-off: pending_signoff → issued (superadmin).',
  })
  async signOffInvoice(@Param('id') id: string, @Req() req: Request) {
    await this.assertSponsorWriteScope(req);
    const actor = requireAdminActor(req);
    return this.sponsors.signOffInvoice(id, actor);
  }
}
