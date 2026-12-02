import {
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type {
  AdminV2SupportAiDraftResult,
  AdminV2SupportAiDraftView,
} from '@gogocash/contracts';
import type { Request } from 'express';

import { recordAdminRead } from 'src/admin/activity/admin-activity-read';
import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SupportInboxService } from 'src/support-inbox/support-inbox.service';

import { SupportAiDraftService } from './support-ai-draft.service';
import {
  adminDraftView,
  aiChannel,
  SUPPORT_AI_TRANSCRIPT_TURNS,
  transcriptForAi,
} from './support-ai-inbox';

/**
 * Each draft request can call the model: 10 a minute per admin, and 40 a
 * minute per address (an office shares one address).
 */
const AI_DRAFT_RATE_LIMIT = {
  windowMs: 60_000,
  max: 10,
  authenticatedPrincipal: { maxPerClient: 40 },
};

function draftsDisabled(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'SUPPORT_AI_DRAFTS_DISABLED',
    message:
      'AI drafts are switched off here. Nothing was drafted; write the reply yourself.',
  });
}

function noCustomerMessage(): ConflictException {
  return new ConflictException({
    code: 'SUPPORT_AI_NO_CUSTOMER_MESSAGE',
    message: 'This chat has no customer message to answer yet.',
  });
}

/**
 * Support AI stage 3: drafts inside the Customer Inbox. Staff ask for a
 * draft; nothing is ever sent to the customer from here. Off by default
 * (`SUPPORT_AI_DRAFTS_ENABLED`, see `SupportAiDraftService.ready`).
 *
 * Scope: a chat outside the admin's markets is 404, as on the inbox's own
 * routes. The read logs the chat's member; the request writes one activity
 * row with ids, the outcome and the cost, never the words. Not on the admin
 * MCP.
 */
@ApiTags('Admin Customer Inbox')
@Controller('admin/customer-inbox')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminSupportAiController {
  constructor(
    private readonly drafts: SupportAiDraftService,
    private readonly inbox: SupportInboxService,
    private readonly activity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get(':threadId/ai-draft')
  @Roles('viewer')
  @RequirePermission('inbox:view')
  async latest(
    @Param('threadId') threadId: string,
    @Req() req: Request,
  ): Promise<AdminV2SupportAiDraftView> {
    requireAdminActor(req);
    const access = await this.adminScope.resolveFromRequest(req);
    const thread = await this.inbox.threadIdentity(threadId, access);
    const stored = await this.drafts.latestDraft(thread.id);
    if (stored) {
      await recordAdminRead(this.activity, req, {
        action: 'support_inbox.ai_draft_viewed',
        entity_type: 'support_thread',
        entity_id: thread.id,
        summary: 'Viewed the AI draft on a customer inbox thread',
        result: [{ user_id: thread.gogocashUserId }],
        subjectField: 'user_id',
        threadIds: thread.gogocashUserId ? undefined : [thread.id],
      });
    }
    return {
      enabled: this.drafts.ready(),
      draft: stored ? adminDraftView(stored) : null,
    };
  }

  @Post(':threadId/ai-draft')
  @HttpCode(200)
  @Roles('support')
  @RequirePermission('inbox:manage')
  @UseGuards(RateLimitGuard)
  @RateLimit(AI_DRAFT_RATE_LIMIT)
  async request(
    @Param('threadId') threadId: string,
    @Req() req: Request,
  ): Promise<AdminV2SupportAiDraftResult> {
    const actor = requireAdminActor(req);
    const access = await this.adminScope.resolveFromRequest(req);
    // Scope first, so an out-of-market chat is 404 whatever the switch.
    const view = await this.inbox.getThreadPaged(
      threadId,
      { limit: SUPPORT_AI_TRANSCRIPT_TURNS * 2 },
      access,
    );
    if (!this.drafts.ready()) throw draftsDisabled();
    const asked = transcriptForAi(view.messages);
    if (!asked) throw noCustomerMessage();
    const memberId = view.thread.gogocashUserId;
    const { draft, stored } = await this.drafts.draftForMessage(
      { threadId: view.thread.id, messageId: asked.messageId, memberId },
      { channel: aiChannel(view.thread.channel), transcript: asked.transcript },
    );
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'support_inbox.ai_draft_requested',
      entity_type: 'support_thread',
      entity_id: view.thread.id,
      summary: 'Asked the AI for a draft reply',
      metadata: {
        message_id: asked.messageId,
        kind: draft.kind,
        handoff_reason: draft.handoff_reason,
        duplicate: stored === 'duplicate',
        cost_micros: stored === 'duplicate' ? 0 : draft.cost_micros,
        subject_ids: memberId ? [memberId] : [],
      },
    });
    return {
      enabled: true,
      draft: adminDraftView(draft),
      duplicate: stored === 'duplicate',
    };
  }
}
