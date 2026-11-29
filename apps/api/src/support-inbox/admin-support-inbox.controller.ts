import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  classifyAdminSearch,
  recordAdminRead,
  subjectIdsFrom,
  type AdminReadAction,
} from '../admin/activity/admin-activity-read';
import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RequirePermission } from '../admin/permissions.decorator';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { RateLimit } from '../auth/rate-limit.decorator';
import { RateLimitGuard } from '../auth/rate-limit.guard';

import { GetSupportThreadQueryDto } from './dto/get-support-thread-query.dto';
import { LinkSupportThreadDto } from './dto/link-support-thread.dto';
import { ListSupportThreadsQueryDto } from './dto/list-support-threads-query.dto';
import { MuteSupportThreadDto } from './dto/mute-support-thread.dto';
import { SendSupportReplyDto } from './dto/send-support-reply.dto';
import {
  BlockSupportThreadDto,
  FollowSupportThreadDto,
  SupportThreadAlertsDto,
} from './dto/support-thread-flags.dto';
import {
  SupportInboxService,
  type SupportThreadFlagResult,
} from './support-inbox.service';
import { SupportReadAuditWindow } from './support-inbox-read-audit';
import { parseSupportPageLimit } from './support-paging';

const writePipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

const queryPipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

/**
 * #4273: the inbox list and its side-menu counts. 60 a minute per signed-in
 * admin, and 240 a minute from one address, so colleagues behind the admin
 * server do not share the smaller budget. Auth stays on the class, ahead of
 * this guard.
 */
const INBOX_LIST_RATE_LIMIT = {
  windowMs: 60_000,
  max: 60,
  authenticatedPrincipal: { maxPerClient: 240 },
} as const;

/**
 * Customer Inbox (LINE OA, Messenger, and — from S10 — in-app chat).
 *
 * G4: every route carries a catalog permission (`inbox:view` for reads,
 * `inbox:manage` for writes) so a custom role can be granted inbox access.
 * Built-in ranks keep their `@Roles` floors.
 * Writes are audited with ids and lengths only — never message text.
 *
 * S14 (T3): every route is limited to the admin's markets (a thread outside
 * them is a 404, and unlinked LINE/Messenger threads are HQ-only), and every
 * read that shows members is written to the admin access log with them as
 * `subject_ids` (coalesced while the inbox polls; see SupportReadAuditWindow).
 * The side-menu counts show no member: without a search they write no row,
 * and a searched count, an existence check, writes one row naming the
 * members whose chats it matched (#4273 slice 3).
 */
@ApiTags('Admin Customer Inbox')
@Controller('admin/customer-inbox')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminSupportInboxController {
  private readonly readAudit = new SupportReadAuditWindow();

  constructor(
    private readonly inbox: SupportInboxService,
    private readonly activity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get()
  @Roles('viewer')
  @RequirePermission('inbox:view')
  @UseGuards(RateLimitGuard)
  @RateLimit(INBOX_LIST_RATE_LIMIT)
  async list(
    @Query(queryPipe) query: ListSupportThreadsQueryDto,
    @Req() req: Request,
  ) {
    requireAdminActor(req);
    if (query.paged === '1') {
      const limit = parseSupportPageLimit(query.limit);
      const page = await this.inbox.listThreadsPaged(
        {
          channel: query.channel,
          status: query.status,
          unanswered: query.unanswered === '1',
          cursor: query.cursor,
          limit,
          search: query.search,
        },
        await this.access(req),
      );
      await this.auditRead(req, {
        action: 'support_inbox.thread_list_viewed',
        summary: 'Viewed the customer inbox thread list',
        threads: page.items,
        search: query.search,
      });
      return page;
    }
    // Legacy array response, unchanged until the admin migrates to paged=1.
    const parsed = Number(query.limit);
    const rows = await this.inbox.listThreads(
      Number.isFinite(parsed) ? parsed : 50,
      await this.access(req),
    );
    await this.auditRead(req, {
      action: 'support_inbox.thread_list_viewed',
      summary: 'Viewed the customer inbox thread list',
      threads: rows,
    });
    return rows;
  }

  /**
   * #4361 (BE-02, page 12): the side menu counts for the list's own filters
   * (paging ignored), with the list's tier, permission and market scope.
   * #4273: the list's search too, applied to every count.
   * Declared above `:threadId`, which would otherwise take `summary` as a
   * thread id. Counts without a search show no member and no message text,
   * so they write no read row. `in_app_enabled` is the process switch
   * only (literal SUPPORT_CHAT_ENABLED=1), also not a member read.
   *
   * #4273 slice 3 (#5295 review round 2, L2): a searched count is an
   * existence check (a count filtered by a User ID or a LINE ID confirms a
   * member's chat), so every searched view writes one access-log row before
   * the counts are answered, as the list's search does and as the MyCashback
   * users and credit score counts do (R103): the kind and length of the
   * search, the chats counted (All) and the members whose chats it matched
   * (at most the list's largest page), never its words. The counts are not
   * polled, so the row is not coalesced. If the row cannot be written, the
   * counts are not answered.
   */
  @Get('summary')
  @Roles('viewer')
  @RequirePermission('inbox:view')
  @UseGuards(RateLimitGuard)
  @RateLimit(INBOX_LIST_RATE_LIMIT)
  async summary(
    @Query(queryPipe) query: ListSupportThreadsQueryDto,
    @Req() req: Request,
  ) {
    requireAdminActor(req);
    const filters = {
      channel: query.channel,
      status: query.status,
      unanswered: query.unanswered === '1',
    };
    const access = await this.access(req);
    if (!query.search) return this.inbox.summarizeThreads(filters, access);
    const { response, matchedMemberIds } =
      await this.inbox.summarizeThreadSearch(
        { ...filters, search: query.search },
        access,
      );
    await recordAdminRead(this.activity, req, {
      action: 'support_inbox.summary_viewed',
      entity_type: 'support_thread',
      summary: 'Searched the customer inbox counts',
      search: query.search,
      result: {
        data: matchedMemberIds.map((user_id) => ({ user_id })),
        pagination: { total: response.summary.counts.all },
      },
      subjectField: 'user_id',
    });
    return response;
  }

  @Get(':threadId')
  @Roles('viewer')
  @RequirePermission('inbox:view')
  async get(
    @Param('threadId') threadId: string,
    @Query(queryPipe) query: GetSupportThreadQueryDto,
    @Req() req: Request,
  ) {
    requireAdminActor(req);
    const result =
      query.paged === '1'
        ? await this.inbox.getThreadPaged(
            threadId,
            {
              before: query.before,
              limit: parseSupportPageLimit(query.limit),
            },
            await this.access(req),
          )
        : await this.inbox.getThread(threadId, await this.access(req));
    await this.auditRead(req, {
      action: 'support_inbox.thread_viewed',
      summary: 'Viewed a customer inbox thread',
      threadId,
      threads: [result.thread],
    });
    return result;
  }

  @Post(':threadId/link')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async link(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: LinkSupportThreadDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.linkThread(threadId, body.userId);
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'support_inbox.thread_linked',
      entity_type: 'support_thread',
      entity_id: threadId,
      summary: 'Linked a customer inbox thread to a member account',
      metadata: { user_id: body.userId, subject_ids: [body.userId] },
    });
    return result;
  }

  @Post(':threadId/send')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async send(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: SendSupportReplyDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    const access = await this.access(req);
    await this.inbox.assertThreadInScope(threadId, access);
    const result = await this.inbox.sendReply(threadId, body.body, actor, {
      clientRequestId: body.client_request_id,
      access,
    });
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'support_inbox.reply_sent',
      entity_type: 'support_thread',
      entity_id: threadId,
      summary: 'Sent a customer inbox reply',
      metadata: {
        message_id: result.messageId,
        body_length: body.body.length,
        duplicate: result.duplicate,
        delivery_state: result.deliveryState,
        ...(result.deliveredVia ? { delivered_via: result.deliveredVia } : {}),
      },
    });
    return result;
  }

  /**
   * Close a thread (S10 API; the button ships in S11). Idempotent: closing a
   * closed thread changes nothing and writes no second audit row. In-app
   * threads get a "Conversation closed" system line; nothing is sent to LINE
   * or Messenger.
   */
  @Post(':threadId/close')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async close(@Param('threadId') threadId: string, @Req() req: Request) {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.closeThread(threadId, actor.id);
    if (!result.alreadyClosed) {
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'support_inbox.thread_closed',
        entity_type: 'support_thread',
        entity_id: threadId,
        summary: 'Closed a customer inbox thread',
        metadata: { resolved_via: 'staff' },
      });
    }
    return result;
  }

  /**
   * Staff have read the thread up to now (drives the member's "Seen" label,
   * D-20). Idempotent and monotonic; a state marker, not an audited write.
   */
  @Post(':threadId/read')
  @HttpCode(204)
  @Roles('support')
  @RequirePermission('inbox:manage')
  async markRead(
    @Param('threadId') threadId: string,
    @Req() req: Request,
  ): Promise<void> {
    requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    await this.inbox.markThreadRead(threadId);
  }

  /**
   * Staff mute (S14, T7): `{ until }` pauses the member's in-app sends (each
   * send gets 403 `SUPPORT_CHAT_PAUSED` with `until`), at most 30 days out;
   * `{ until: null }` lifts it. In-app threads only (409
   * `THREAD_MUTE_FORBIDDEN` otherwise). Audited with ids and the end time
   * only, and only when the mute actually changed.
   */
  @Post(':threadId/mute')
  @HttpCode(200)
  @Roles('support')
  @RequirePermission('inbox:manage')
  async mute(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: MuteSupportThreadDto,
    @Req() req: Request,
  ): Promise<{ ok: true; supportBlockedUntil: Date | null }> {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.muteThread(
      threadId,
      body.until === null ? null : new Date(body.until),
    );
    if (result.changed) {
      const until = result.supportBlockedUntil;
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: until
          ? 'support_inbox.thread_muted'
          : 'support_inbox.thread_unmuted',
        entity_type: 'support_thread',
        entity_id: threadId,
        summary: until
          ? "Paused a member's in-app support messages"
          : "Lifted a member's in-app support pause",
        metadata: {
          until: until ? until.toISOString() : null,
          subject_ids: result.gogocashUserId ? [result.gogocashUserId] : [],
        },
      });
    }
    return { ok: true, supportBlockedUntil: result.supportBlockedUntil };
  }

  /**
   * #4273 (v2 inbox) "Mark as unread", shared by the team until staff read
   * the chat again. Market-scoped like every write; one activity event when
   * it changed, ids only.
   */
  @Post(':threadId/unread')
  @HttpCode(200)
  @Roles('support')
  @RequirePermission('inbox:manage')
  async markUnread(
    @Param('threadId') threadId: string,
    @Req() req: Request,
  ): Promise<{ ok: true; unread: true }> {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.markThreadUnread(threadId);
    await this.recordFlag(actor, threadId, result, {
      action: 'support_inbox.thread_marked_unread',
      summary: 'Marked a customer inbox chat as unread',
    });
    return { ok: true, unread: true };
  }

  /** #4273 "Mark as following", shared by the team. */
  @Post(':threadId/following')
  @HttpCode(200)
  @Roles('support')
  @RequirePermission('inbox:manage')
  async setFollowing(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: FollowSupportThreadDto,
    @Req() req: Request,
  ): Promise<{ ok: true; following: boolean }> {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.setThreadFollowing(
      threadId,
      body.following,
    );
    await this.recordFlag(
      actor,
      threadId,
      result,
      body.following
        ? {
            action: 'support_inbox.thread_followed',
            summary: 'Followed a customer inbox chat',
          }
        : {
            action: 'support_inbox.thread_unfollowed',
            summary: 'Stopped following a customer inbox chat',
          },
    );
    return { ok: true, following: body.following };
  }

  /**
   * #4273 alerts off (`muted: true`) or back on: no new-message alert for the
   * team; the member can still write and the chat stays in Waiting.
   */
  @Post(':threadId/alerts')
  @HttpCode(200)
  @Roles('support')
  @RequirePermission('inbox:manage')
  async setAlerts(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: SupportThreadAlertsDto,
    @Req() req: Request,
  ): Promise<{ ok: true; alertsMuted: boolean }> {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.setThreadAlertsMuted(threadId, body.muted);
    await this.recordFlag(
      actor,
      threadId,
      result,
      body.muted
        ? {
            action: 'support_inbox.thread_alerts_muted',
            summary: "Turned off a customer inbox chat's alerts",
          }
        : {
            action: 'support_inbox.thread_alerts_unmuted',
            summary: "Turned on a customer inbox chat's alerts",
          },
    );
    return { ok: true, alertsMuted: body.muted };
  }

  /**
   * #4273 block with a reason: the member's new in-app messages are refused
   * (403 `SUPPORT_CHAT_PAUSED`) with no end date. In-app chats only (409
   * `THREAD_BLOCK_FORBIDDEN`). Replaces today's `mute` on the v2 page. The
   * activity event keeps the reason's length, never its words.
   */
  @Post(':threadId/block')
  @HttpCode(200)
  @Roles('support')
  @RequirePermission('inbox:manage')
  async block(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: BlockSupportThreadDto,
    @Req() req: Request,
  ): Promise<{
    ok: true;
    block: { reason: string; at: Date; byLabel: string };
  }> {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.blockThread(threadId, body.reason, {
      id: actor.id,
      label: actor.label,
    });
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'support_inbox.thread_blocked',
      entity_type: 'support_thread',
      entity_id: threadId,
      summary: "Blocked a member's in-app support messages",
      metadata: {
        reason_length: body.reason.length,
        subject_ids: result.gogocashUserId ? [result.gogocashUserId] : [],
      },
    });
    return { ok: true, block: result.block };
  }

  /** #4273 lift a block. In-app chats only, like the block. */
  @Delete(':threadId/block')
  @HttpCode(200)
  @Roles('support')
  @RequirePermission('inbox:manage')
  async unblock(
    @Param('threadId') threadId: string,
    @Req() req: Request,
  ): Promise<{ ok: true; block: null }> {
    const actor = requireAdminActor(req);
    await this.inbox.assertThreadInScope(threadId, await this.access(req));
    const result = await this.inbox.unblockThread(threadId);
    await this.recordFlag(actor, threadId, result, {
      action: 'support_inbox.thread_unblocked',
      summary: "Unblocked a member's in-app support messages",
    });
    return { ok: true, block: null };
  }

  private access(req: Request): Promise<AdminGeoAccess> {
    return this.adminScope.resolveFromRequest(req);
  }

  /**
   * #4273: one Platform activity event for a chat-state write that changed
   * something, with the chat id and its linked member only.
   */
  private async recordFlag(
    actor: { id: string; label: string },
    threadId: string,
    result: SupportThreadFlagResult,
    event: { action: string; summary: string },
  ): Promise<void> {
    if (!result.changed) return;
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: event.action,
      entity_type: 'support_thread',
      entity_id: threadId,
      summary: event.summary,
      metadata: {
        subject_ids: result.gogocashUserId ? [result.gogocashUserId] : [],
      },
    });
  }

  /**
   * Admin access log for an inbox read: the threads' linked members are the
   * `subject_ids`; message text never enters it. Skipped while the same admin
   * re-polls the same view inside the coalescing window.
   *
   * #4273: a list search is logged as its kind and length only
   * (`query_kind`, `query_len`), never its words, and that kind and length
   * join the coalescing key, so a targeted lookup is logged at once even
   * when browsing just logged the same members.
   *
   * #4273 call 5A: a chat that is not linked to a member has no subject, so
   * a search that finds one logs the chat's id (`thread_ids`), never the LINE
   * or Messenger id or the words searched for. The ids join the coalescing key.
   */
  private async auditRead(
    req: Request,
    input: {
      action: AdminReadAction;
      summary: string;
      threadId?: string;
      threads: ReadonlyArray<{ id?: string; gogocashUserId: string | null }>;
      search?: string;
    },
  ): Promise<void> {
    const actor = requireAdminActor(req);
    const members = input.threads.map((thread) => ({
      user_id: thread.gogocashUserId,
    }));
    const subjects = subjectIdsFrom(members, 'user_id');
    const query = classifyAdminSearch(input.search);
    const unlinkedThreadIds =
      query.query_kind === 'empty'
        ? undefined
        : input.threads.flatMap((thread) =>
            thread.gogocashUserId === null && thread.id ? [thread.id] : [],
          );
    const key = [
      actor.id,
      input.action,
      input.threadId ?? '',
      `${query.query_kind}:${query.query_len}`,
      [...subjects].sort().join(','),
      [...(unlinkedThreadIds ?? [])].sort().join(','),
    ].join('|');
    const now = Date.now();
    if (!this.readAudit.isDue(key, now)) return;
    await recordAdminRead(this.activity, req, {
      action: input.action,
      entity_type: 'support_thread',
      entity_id: input.threadId,
      summary: input.summary,
      search: input.search,
      result: members,
      subjectField: 'user_id',
      threadIds: unlinkedThreadIds,
    });
    this.readAudit.remember(key, now);
  }
}
