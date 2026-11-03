import type {
  AdminV2CampaignSendBackResponse,
  NotificationCampaignAudiencePreview,
  NotificationCampaignListResponse,
  NotificationCampaignResponse,
} from '@gogocash/contracts';
import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import {
  requireAdminActor,
  type AdminActor,
} from 'src/admin/activity/admin-activity.actor';
import { recordAdminRead } from 'src/admin/activity/admin-activity-read';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { roleHasAccess } from 'src/admin/user-admin/schemas/user-admin.schema';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import {
  ApproveNotificationCampaignDto,
  PreviewNotificationCampaignAudienceDto,
  RetractNotificationCampaignDto,
  SaveNotificationCampaignDto,
  SendBackNotificationCampaignDto,
  SendNotificationCampaignDto,
} from './dto/notification-campaign.dto';
import { NotificationCampaignService } from './notification-campaign.service';

type AdminClaims = { role?: unknown; email?: unknown };

function adminClaims(req?: Request): AdminClaims {
  return ((req as { user?: AdminClaims } | undefined)?.user ??
    {}) as AdminClaims;
}

/**
 * Member emails are Super Admin only (#4232, page 50 decision 2). The role
 * is the one AuthAdminGuard verified; a missing, unknown or custom role is
 * never Super Admin (`roleHasAccess` fails closed).
 */
function canSeeMemberEmails(req?: Request): boolean {
  const { role } = adminClaims(req);
  return roleHasAccess(
    typeof role === 'string' ? role : undefined,
    'superadmin',
  );
}

/** Who a send-back names to the writer: the admin's email, else their name. */
function sendBackName(req: Request | undefined, actor: AdminActor): string {
  const { email } = adminClaims(req);
  return typeof email === 'string' && email.trim() ? email.trim() : actor.label;
}

/**
 * Admin surface for notification campaigns (push, email, and the in-app
 * "GoGoCash updates" feed).
 *
 * Per-item CRUD rather than the popup's replace-set, because a campaign has a
 * lifecycle the popup list does not: it is composed, then sent once, then
 * becomes the audit record of what members actually received. A replace-set PUT
 * would happily overwrite the history of a completed blast.
 *
 * SEND IS ITS OWN ENDPOINT, and that is the point. A save can never send, so
 * neither a mis-set field nor a replayed save request can notify anybody; the
 * only way a push leaves is a request whose sole purpose is sending, carrying
 * the recipient count the operator was shown.
 */
@ApiTags('Notification Campaigns (admin)')
@Controller('admin/notification-campaigns')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class NotificationCampaignAdminController {
  constructor(
    private readonly service: NotificationCampaignService,
    // Required, not @Optional: the reads below are viewer-rank and the preview
    // lists member emails, so a missing scope must fail loudly, never fall
    // back to reading every market.
    private readonly adminScope: AdminScopeService,
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  private resolveAccess(req?: Request): Promise<AdminGeoAccess> {
    return this.adminScope.resolveFromRequest(req ?? {});
  }

  /**
   * True when the Platform activity entry for this exact change is missing:
   * the newest `action` entry on the campaign is not this admin's with this
   * `metadata[key]`. The service answers a repeat as a no-op, but when the
   * first attempt committed the campaign change and then failed to write its
   * entry (a 500), the retry still owes that one entry (#4232, review round
   * 1, L3). Newest first is enough: a later change by anyone would have
   * replaced the stored change, and the service would not answer a no-op.
   *
   * An entry written before entries recorded `key` (an approval from before
   * this release) counts as this change's entry when it was written at or
   * after the change; an older one records an earlier change.
   */
  private async activityMissing(input: {
    campaignId: string;
    action: string;
    actorId: string;
    key: 'sent_back_at' | 'approved_at';
    at: string | null | undefined;
  }): Promise<boolean> {
    if (!this.adminActivity) return false;
    const { rows } = await this.adminActivity.listEntityHistory({
      entity_type: 'notification_campaign',
      entity_id: input.campaignId,
      actions: [input.action],
      limit: 1,
    });
    const newest = rows[0];
    if (!newest || newest.actor_id !== input.actorId) return true;
    const metadata = (newest.metadata ?? {}) as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(metadata, input.key)) {
      return (input.at ?? null) !== (metadata[input.key] ?? null);
    }
    const writtenAt = newest.occurred_at
      ? new Date(newest.occurred_at).getTime()
      : Number.NaN;
    const changedAt = input.at ? Date.parse(input.at) : Number.NaN;
    return !(writtenAt >= changedAt);
  }

  @Get()
  @Roles('viewer')
  @RequirePermission('notification:view')
  @ApiOperation({ summary: 'Campaigns in the scoped market, newest first.' })
  async list(
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignListResponse> {
    const access = await this.resolveAccess(req);
    return this.service.list(market, access);
  }

  @Get(':id')
  @Roles('viewer')
  @RequirePermission('notification:view')
  @ApiOperation({ summary: 'One campaign.' })
  async get(
    @Param('id') id: string,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignResponse> {
    const access = await this.resolveAccess(req);
    return { campaign: await this.service.get(id, market, access) };
  }

  /**
   * Dry run.
   *
   * A POST despite only counting: the audience is a structured body, not a
   * query string, and it must be the exact same shape the save and send
   * endpoints take so the number cannot come from a different filter than the
   * one the fan-out walks.
   */
  @Post('preview')
  @Roles('viewer')
  @RequirePermission('notification:view')
  // #5041: with list_emails this pages through every deliverable member
  // email, 50 a call. The admin asks once per "Check recipient count" click
  // (NotificationCampaignComposer onPreview), so 10 a minute per client never
  // slows staff and holds a cursor walk to 500 emails a minute. The class
  // guards are unchanged; the email read is still logged below.
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiOperation({
    summary:
      'Resolve an audience to a recipient count without saving anything.',
  })
  @ApiBody({ type: PreviewNotificationCampaignAudienceDto })
  async preview(
    @Body() dto: PreviewNotificationCampaignAudienceDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignAudiencePreview> {
    // #4232: only a Super Admin gets the email page. Every other role keeps
    // the counts the composer needs before a send; for them no email is read
    // and no access-log row is written.
    const listEmails = dto.list_emails === true && canSeeMemberEmails(req);
    // Resolved before the service reads anything: the market is checked
    // against the admin's markets (403 outside them) ahead of any member query.
    const access = await this.resolveAccess(req);
    const preview = await this.service.previewAudience(
      dto.audience,
      market,
      {
        listEmails,
        emailsCursor: listEmails ? dto.emails_cursor : undefined,
        ...(dto.category ? { category: dto.category } : {}),
      },
      access,
    );
    if (listEmails && this.adminActivity) {
      await recordAdminRead(this.adminActivity, req, {
        action: 'notification.email_list_viewed',
        entity_type: 'user',
        summary: 'Viewed campaign preview emails',
        result: (preview.emails ?? []).map((row) => ({ _id: row.id })),
        market,
      });
    }
    return preview;
  }

  @Post()
  @Roles('support')
  @RequirePermission('notification:manage')
  @ApiOperation({ summary: 'Create a campaign as a draft or scheduled.' })
  @ApiBody({ type: SaveNotificationCampaignDto })
  async create(
    @Body() dto: SaveNotificationCampaignDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignResponse> {
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    return {
      campaign: await this.service.create(dto, access, market, actor.id),
    };
  }

  @Put(':id')
  @Roles('support')
  @RequirePermission('notification:manage')
  @ApiOperation({
    summary:
      'Edit a draft or scheduled campaign. Sending and sent campaigns are immutable.',
  })
  @ApiBody({ type: SaveNotificationCampaignDto })
  async update(
    @Param('id') id: string,
    @Body() dto: SaveNotificationCampaignDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignResponse> {
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    return {
      campaign: await this.service.update(id, dto, access, market, actor.id),
    };
  }

  /**
   * Start the send.
   *
   * Returns as soon as the first batch is queued: the fan-out belongs to the
   * outbox consumer, so no HTTP timeout or client retry can be the thing that
   * decides how many members were notified. A second click loses the atomic
   * status transition and gets a 409 rather than a second fan-out.
   */
  @Post(':id/send')
  @Roles('support')
  @RequirePermission('notification:manage')
  @ApiOperation({
    summary:
      'Send a campaign. Requires the confirmed recipient count and refuses if the audience changed.',
  })
  @ApiBody({ type: SendNotificationCampaignDto })
  async send(
    @Param('id') id: string,
    @Body() dto: SendNotificationCampaignDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignResponse> {
    // `sent_by` comes from the claims AuthAdminGuard verified. The old
    // `req.admin?.id` was never populated, so every send stored no sender.
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    return {
      campaign: await this.service.send(id, dto, access, market, actor.id),
    };
  }

  /**
   * Second-admin approval of the campaign's current copy. Needed before any
   * campaign can send (D5, #4232). The author and the last editor get 403;
   * any edit clears the approval. With `expected_updated_at`, a campaign
   * changed since the approver loaded it gets 409 `CAMPAIGN_CHANGED` instead
   * of an approval.
   */
  @Post(':id/approve')
  @Roles('approver')
  @RequirePermission('notification:approve')
  @ApiOperation({
    summary:
      'Approve a campaign written by another admin. Every campaign needs one before it sends.',
  })
  @ApiBody({ type: ApproveNotificationCampaignDto, required: false })
  async approve(
    @Param('id') id: string,
    @Body() dto: ApproveNotificationCampaignDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignResponse> {
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    const result = await this.service.approve(
      id,
      actor.id,
      access,
      market,
      dto.expected_updated_at,
    );
    const approvedAt = result.campaign.approved_at ?? null;
    if (
      result.changed ||
      (await this.activityMissing({
        campaignId: result.campaign.id,
        action: 'notification_campaign.approved',
        actorId: actor.id,
        key: 'approved_at',
        at: approvedAt,
      }))
    ) {
      await this.adminActivity?.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'notification_campaign.approved',
        entity_type: 'notification_campaign',
        entity_id: result.campaign.id,
        summary: 'Approved a notification campaign for sending',
        metadata: { market: market ?? null, approved_at: approvedAt },
      });
    }
    return { campaign: result.campaign };
  }

  /**
   * Send a waiting campaign back to its writer with a note (#4232 BE-18, D5).
   * Same access as approve, the writer and last editor included (403). The
   * campaign returns to draft with the note, who and when; any approval
   * clears. One Platform activity entry, with the note's length, never its
   * text; a repeat by the same admin writes none, unless the first attempt
   * lost its entry.
   */
  @Post(':id/send-back')
  @Roles('approver')
  @RequirePermission('notification:approve')
  @ApiOperation({
    summary:
      'Send a waiting campaign back to its writer with a note. Same access as approve.',
  })
  @ApiBody({ type: SendBackNotificationCampaignDto })
  async sendBack(
    @Param('id') id: string,
    @Body() dto: SendBackNotificationCampaignDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<AdminV2CampaignSendBackResponse> {
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    const result = await this.service.sendBack(
      id,
      dto.note,
      { id: actor.id, by: sendBackName(req, actor) },
      access,
      market,
      dto.expected_updated_at,
    );
    const sentBackAt = result.campaign.send_back?.at ?? null;
    if (
      result.changed ||
      (await this.activityMissing({
        campaignId: result.campaign.id,
        action: 'notification_campaign.sent_back',
        actorId: actor.id,
        key: 'sent_back_at',
        at: sentBackAt,
      }))
    ) {
      await this.adminActivity?.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'notification_campaign.sent_back',
        entity_type: 'notification_campaign',
        entity_id: result.campaign.id,
        summary: 'Sent a notification campaign back to its writer',
        metadata: {
          market: market ?? null,
          note_length: [...String(dto.note ?? '').trim()].length,
          // Ties the entry to this send back, so a retry can tell whether
          // the first attempt wrote it.
          sent_back_at: sentBackAt,
        },
      });
    }
    return result;
  }

  /**
   * Take a sent in-app update down from every member's feed at once. The
   * audit row records the reason's length, never its text.
   */
  @Post(':id/retract')
  @Roles('support')
  @RequirePermission('notification:manage')
  @ApiOperation({
    summary: 'Retract a sent update; it disappears from member feeds at once.',
  })
  @ApiBody({ type: RetractNotificationCampaignDto })
  async retract(
    @Param('id') id: string,
    @Body() dto: RetractNotificationCampaignDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignResponse> {
    const actor = requireAdminActor(req);
    const access = await this.resolveAccess(req);
    const result = await this.service.retract(
      id,
      dto.reason,
      actor.id,
      access,
      market,
    );
    if (result.changed) {
      await this.adminActivity?.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'notification_campaign.retracted',
        entity_type: 'notification_campaign',
        entity_id: result.campaign.id,
        summary: 'Retracted a sent notification campaign',
        metadata: {
          market: market ?? null,
          reason_length: String(dto.reason ?? '').trim().length,
        },
      });
    }
    return { campaign: result.campaign };
  }

  /** Stop a campaign, including one mid-fan-out. */
  @Post(':id/cancel')
  @Roles('support')
  @RequirePermission('notification:manage')
  @ApiOperation({
    summary:
      'Cancel a campaign; an in-progress fan-out stops within the next chunk.',
  })
  async cancel(
    @Param('id') id: string,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<NotificationCampaignResponse> {
    const access = await this.resolveAccess(req);
    return {
      campaign: await this.service.cancel(id, access, market),
    };
  }
}
