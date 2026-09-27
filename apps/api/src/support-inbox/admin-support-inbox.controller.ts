import {
  Body,
  Controller,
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

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  AdminNativeWriteCapability,
} from '../admin/admin-native-write-capability';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RequirePermission } from '../admin/permissions.decorator';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';

import { GetSupportThreadQueryDto } from './dto/get-support-thread-query.dto';
import { LinkSupportThreadDto } from './dto/link-support-thread.dto';
import { ListSupportThreadsQueryDto } from './dto/list-support-threads-query.dto';
import { SendSupportReplyDto } from './dto/send-support-reply.dto';
import { SupportInboxService } from './support-inbox.service';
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
 * Customer Inbox (LINE OA, Messenger, and — from S10 — in-app chat).
 *
 * G4: every route carries a catalog permission (`inbox:view` for reads,
 * `inbox:manage` for writes) so a custom role can be granted inbox access.
 * Built-in ranks keep their `@Roles` floors. Native admin writes stay refused.
 * Writes are audited with ids and lengths only — never message text.
 */
@ApiTags('Admin Customer Inbox')
@Controller('admin/customer-inbox')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminSupportInboxController {
  constructor(
    private readonly inbox: SupportInboxService,
    private readonly activity: AdminActivityService,
  ) {}

  @Get()
  @Roles('viewer')
  @RequirePermission('inbox:view')
  list(@Query(queryPipe) query: ListSupportThreadsQueryDto) {
    if (query.paged === '1') {
      return this.inbox.listThreadsPaged({
        channel: query.channel,
        status: query.status,
        unanswered: query.unanswered === '1',
        cursor: query.cursor,
        limit: parseSupportPageLimit(query.limit),
      });
    }
    // Legacy array response, unchanged until the admin migrates to paged=1.
    const parsed = Number(query.limit);
    return this.inbox.listThreads(Number.isFinite(parsed) ? parsed : 50);
  }

  @Get(':threadId')
  @Roles('viewer')
  @RequirePermission('inbox:view')
  get(
    @Param('threadId') threadId: string,
    @Query(queryPipe) query: GetSupportThreadQueryDto,
  ) {
    if (query.paged === '1') {
      return this.inbox.getThreadPaged(threadId, {
        before: query.before,
        limit: parseSupportPageLimit(query.limit),
      });
    }
    return this.inbox.getThread(threadId);
  }

  @Post(':threadId/link')
  @Roles('support')
  @RequirePermission('inbox:manage')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.SUPPORT_INBOX_SEND,
  )
  async link(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: LinkSupportThreadDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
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
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.SUPPORT_INBOX_SEND,
  )
  async send(
    @Param('threadId') threadId: string,
    @Body(writePipe) body: SendSupportReplyDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    const result = await this.inbox.sendReply(threadId, body.body, actor, {
      clientRequestId: body.client_request_id,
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
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.SUPPORT_INBOX_SEND,
  )
  async close(@Param('threadId') threadId: string, @Req() req: Request) {
    const actor = requireAdminActor(req);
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
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.SUPPORT_INBOX_SEND,
  )
  async markRead(@Param('threadId') threadId: string): Promise<void> {
    await this.inbox.markThreadRead(threadId);
  }
}
