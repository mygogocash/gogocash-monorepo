import type {
  AdminV2InboxNote,
  AdminV2InboxNotesResponse,
  AdminV2InboxOkResponse,
  AdminV2InboxSavedRepliesResponse,
  AdminV2InboxSavedReply,
} from '@gogocash/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RequirePermission } from '../admin/permissions.decorator';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { requireGlobalSettingWrite } from '../admin/scope/global-setting-write';

import {
  AddSupportMemberNoteDto,
  SupportSavedReplyDto,
} from './dto/support-inbox-notes.dto';
import { SupportInboxNotesService } from './support-inbox-notes.service';

const writePipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

/**
 * #4273 slice 2 (BE-08, page 12): notes for admins about a member and the
 * team's saved replies, under the Customer inbox path.
 *
 * SupportInboxModule registers this controller before
 * `AdminSupportInboxController`, so the static `members` and `saved-replies`
 * segments are matched before that controller's `:threadId`.
 *
 * The inbox's rules: reads `viewer` + `inbox:view`, writes `support` +
 * `inbox:manage`. The notes routes run inside the admin's markets (a member
 * outside them answers 404 "User not found."); every notes read writes one
 * access-log row naming the member; every write records one Platform
 * activity event with ids and lengths only, never a note's or a reply's
 * words. Saved replies hold no member data, so their list writes no
 * access-log row.
 *
 * Founder decision 3B (6 Nov 2026): saved replies are shared by every
 * country, so only head office adds, changes and deletes them; a country
 * admin or a region lead gets the global settings' 403
 * `GLOBAL_SETTING_COUNTRY_SCOPED` (#5321, #5326) and can still read and use
 * them.
 */
@ApiTags('Admin Customer Inbox')
@Controller('admin/customer-inbox')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminSupportInboxNotesController {
  constructor(
    private readonly notes: SupportInboxNotesService,
    private readonly activity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  /**
   * Personal data: every read is logged (no coalescing window: the page
   * reads notes when a chat opens, it does not poll them). The row names
   * the member, the note count, never the words.
   */
  @Get('members/:userId/notes')
  @Roles('viewer')
  @RequirePermission('inbox:view')
  async listNotes(
    @Param('userId') userId: string,
    @Req() req: Request,
  ): Promise<AdminV2InboxNotesResponse> {
    const actor = requireAdminActor(req);
    const result = await this.notes.listMemberNotes(
      userId,
      await this.access(req),
    );
    const member = userId.toLowerCase();
    // The account asked for, and every account whose notes were shown (a
    // closed account's notes follow its kept account, founder decision 4A).
    const subjects = [
      ...new Set([member, ...result.items.map((note) => note.userId)]),
    ];
    await this.activity.appendRead({
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'support_inbox.member_notes_viewed',
      entity_type: 'user',
      entity_id: member,
      summary: "Viewed a member's notes for admins in the customer inbox",
      metadata: { result_count: result.items.length, subject_ids: subjects },
    });
    return result;
  }

  @Post('members/:userId/notes')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async addNote(
    @Param('userId') userId: string,
    @Body(writePipe) body: AddSupportMemberNoteDto,
    @Req() req: Request,
  ): Promise<AdminV2InboxNote> {
    const actor = requireAdminActor(req);
    const note = await this.notes.addMemberNote(
      userId,
      body.text,
      { id: actor.id, label: actor.label },
      await this.access(req),
    );
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'support_inbox.member_note_added',
      entity_type: 'support_member_note',
      entity_id: note.id,
      summary: 'Added a note for admins about a member',
      metadata: { note_length: note.text.length, subject_ids: [note.userId] },
    });
    return note;
  }

  /** Any `inbox:manage` holder may delete a note, not only its author. */
  @Delete('members/:userId/notes/:noteId')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async deleteNote(
    @Param('userId') userId: string,
    @Param('noteId') noteId: string,
    @Req() req: Request,
  ): Promise<AdminV2InboxOkResponse> {
    const actor = requireAdminActor(req);
    await this.notes.deleteMemberNote(userId, noteId, await this.access(req));
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'support_inbox.member_note_deleted',
      entity_type: 'support_member_note',
      entity_id: noteId.toLowerCase(),
      summary: 'Deleted a note for admins about a member',
      metadata: { subject_ids: [userId.toLowerCase()] },
    });
    return { ok: true };
  }

  @Get('saved-replies')
  @Roles('viewer')
  @RequirePermission('inbox:view')
  async listSavedReplies(
    @Req() req: Request,
  ): Promise<AdminV2InboxSavedRepliesResponse> {
    requireAdminActor(req);
    return this.notes.listSavedReplies();
  }

  @Post('saved-replies')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async addSavedReply(
    @Body(writePipe) body: SupportSavedReplyDto,
    @Req() req: Request,
  ): Promise<AdminV2InboxSavedReply> {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    const reply = await this.notes.addSavedReply(
      { title: body.title, body: body.body },
      { id: actor.id, label: actor.label },
    );
    await this.recordSavedReply(actor, reply.id, {
      action: 'support_inbox.saved_reply_added',
      summary: 'Added a customer inbox saved reply',
      metadata: {
        title_length: body.title.length,
        body_length: body.body.length,
      },
    });
    return reply;
  }

  @Put('saved-replies/:id')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async updateSavedReply(
    @Param('id') id: string,
    @Body(writePipe) body: SupportSavedReplyDto,
    @Req() req: Request,
  ): Promise<AdminV2InboxSavedReply> {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    const reply = await this.notes.updateSavedReply(
      id,
      { title: body.title, body: body.body },
      { id: actor.id, label: actor.label },
    );
    await this.recordSavedReply(actor, reply.id, {
      action: 'support_inbox.saved_reply_updated',
      summary: 'Changed a customer inbox saved reply',
      metadata: {
        title_length: body.title.length,
        body_length: body.body.length,
      },
    });
    return reply;
  }

  @Delete('saved-replies/:id')
  @Roles('support')
  @RequirePermission('inbox:manage')
  async deleteSavedReply(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<AdminV2InboxOkResponse> {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    await this.notes.deleteSavedReply(id);
    await this.recordSavedReply(actor, id.toLowerCase(), {
      action: 'support_inbox.saved_reply_deleted',
      summary: 'Deleted a customer inbox saved reply',
      metadata: {},
    });
    return { ok: true };
  }

  private access(req: Request): Promise<AdminGeoAccess> {
    return this.adminScope.resolveFromRequest(req);
  }

  /** One Platform activity event for a saved-reply write: lengths only. */
  private async recordSavedReply(
    actor: { id: string; label: string },
    replyId: string,
    event: {
      action: string;
      summary: string;
      metadata: Record<string, number>;
    },
  ): Promise<void> {
    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: event.action,
      entity_type: 'support_saved_reply',
      entity_id: replyId,
      summary: event.summary,
      metadata: event.metadata,
    });
  }
}
