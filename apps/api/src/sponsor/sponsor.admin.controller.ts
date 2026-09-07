import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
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
import { roleHasAccess } from 'src/admin/user-admin/schemas/user-admin.schema';

import { SponsorMissionLiveDto } from './dto/sponsor-mission-live.dto';
import {
  SponsorService,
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
 * Do **not** scaffold POST /v1/partner/events here.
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
  constructor(private readonly sponsors: SponsorService) {}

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
  createAccount(@Body() body: CreateSponsorAccountInput) {
    return this.sponsors.createAccount(body);
  }

  @Patch('accounts/:id')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Update a sponsor account (incl. status).' })
  updateAccount(
    @Param('id') id: string,
    @Body() body: UpdateSponsorAccountInput,
  ) {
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
  createCampaign(@Body() body: CreateSponsorCampaignInput) {
    return this.sponsors.createCampaign(body);
  }

  @Post('campaigns/:id/approve')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary:
      'Approve campaign draft → pending_payment (margin worksheet required).',
  })
  approveCampaign(@Param('id') id: string) {
    return this.sponsors.approveCampaign(id);
  }

  @Post('campaigns/:id/mark-slot-paid')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Mark slot paid (PromptPay ref optional).' })
  markSlotPaid(
    @Param('id') id: string,
    @Body() body?: { promptpay_ref?: string },
  ) {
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
  createMission(@Body() body: CreateSponsoredMissionInput) {
    return this.sponsors.createMission(body);
  }

  @Post('missions/:id/approve')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({ summary: 'Mission draft → approved.' })
  approveMission(@Param('id') id: string) {
    return this.sponsors.transitionMission(id, 'approved');
  }

  @Post('missions/:id/live')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary:
      'Mission → live. Unpaid slot blocked unless exception (superadmin).',
  })
  goLive(
    @Param('id') id: string,
    @Body() body: SponsorMissionLiveDto,
    @Req() req: Request,
  ) {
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
  pauseMission(@Param('id') id: string) {
    return this.sponsors.transitionMission(id, 'paused');
  }

  @Post('links')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  createLink(@Body() body: CreateSponsorLinkInput) {
    return this.sponsors.createLink(body);
  }

  @Post('links/:id/revoke')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  revokeLink(@Param('id') id: string) {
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
  createInvoice(@Body() body: CreateSlotInvoiceInput) {
    return this.sponsors.createSlotInvoice(body);
  }

  @Post('invoices/:id/mark-paid')
  @Roles('approver')
  @RequirePermission('sponsor:manage')
  @ApiOperation({
    summary: 'Mark slot invoice paid. CPA → 409 CPA_INVOICE_LOCKED_UNTIL_2466.',
  })
  markInvoicePaid(@Param('id') id: string) {
    return this.sponsors.markInvoicePaid(id);
  }
}
