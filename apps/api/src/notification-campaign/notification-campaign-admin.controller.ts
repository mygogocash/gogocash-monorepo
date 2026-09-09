import type {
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

import { recordAdminRead } from 'src/admin/activity/admin-activity-read';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import {
  PreviewNotificationCampaignAudienceDto,
  SaveNotificationCampaignDto,
  SendNotificationCampaignDto,
} from './dto/notification-campaign.dto';
import { NotificationCampaignService } from './notification-campaign.service';

/**
 * Admin surface for push notification campaigns.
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
    @Optional() private readonly adminScope?: AdminScopeService,
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(undefined);
  }

  @Get()
  @Roles('viewer')
  @RequirePermission('notification:view')
  @ApiOperation({ summary: 'Campaigns in the scoped market, newest first.' })
  list(
    @Query('market') market?: string,
  ): Promise<NotificationCampaignListResponse> {
    return this.service.list(market);
  }

  @Get(':id')
  @Roles('viewer')
  @RequirePermission('notification:view')
  @ApiOperation({ summary: 'One campaign.' })
  async get(
    @Param('id') id: string,
    @Query('market') market?: string,
  ): Promise<NotificationCampaignResponse> {
    return { campaign: await this.service.get(id, market) };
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
    const listEmails = dto.list_emails === true;
    const preview = await this.service.previewAudience(dto.audience, market, {
      listEmails,
      emailsCursor: dto.emails_cursor,
    });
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
    const access = await this.resolveAccess(req);
    return {
      campaign: await this.service.create(dto, access ?? undefined, market),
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
    const access = await this.resolveAccess(req);
    return {
      campaign: await this.service.update(id, dto, access ?? undefined, market),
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
    const access = await this.resolveAccess(req);
    const adminId = (req as { admin?: { id?: string } } | undefined)?.admin?.id;
    return {
      campaign: await this.service.send(
        id,
        dto,
        access ?? undefined,
        market,
        adminId,
      ),
    };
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
      campaign: await this.service.cancel(id, access ?? undefined, market),
    };
  }
}
