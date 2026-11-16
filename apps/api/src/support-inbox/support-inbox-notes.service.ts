import {
  ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_MAX,
  ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
  type AdminV2InboxNote,
  type AdminV2InboxNotesResponse,
  type AdminV2InboxSavedRepliesResponse,
  type AdminV2InboxSavedReply,
  type AdminV2InboxSavedReplyRequest,
} from '@gogocash/contracts';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  marketScopeFilter,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import {
  closedAccountsOf,
  MERGED_LIST_PROJECTION,
  MergedAccountUnresolvedError,
  rawMergeLinkLoader,
  resolveMergedUserId,
  storedObjectId,
  type MergedListRow,
} from '../user/merged-account';
import { User } from '../user/schemas/user.schema';

import {
  SupportInboxNotesPort,
  type StoredMemberNote,
  type StoredSavedReply,
} from './support-inbox-notes.port';

/** The admin who writes, as Platform activity names admins. */
export type SupportInboxNoteActor = { id: string; label: string };

/** Ids are 24 hex characters, checked here rather than left to the bson version. */
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function memberNotFound(): NotFoundException {
  return new NotFoundException(ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE);
}

function noteNotFound(): NotFoundException {
  return new NotFoundException(ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE);
}

function savedReplyNotFound(): NotFoundException {
  return new NotFoundException(ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE);
}

function savedRepliesFull(): ConflictException {
  return new ConflictException(ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE);
}

function objectIdOf(value: unknown): Types.ObjectId | null {
  return typeof value === 'string' && OBJECT_ID_HEX.test(value)
    ? new Types.ObjectId(value)
    : null;
}

/** Every row has its times (`timestamps`); a row without one fails loudly. */
function isoOf(value: Date | undefined): string {
  return new Date(value as Date).toISOString();
}

/**
 * #4273 slice 2 (BE-08, page 12): notes for admins about a member, seen in
 * all their chats, and the team's saved replies.
 *
 * Notes are personal data. Every notes route checks the member against the
 * admin's markets in the users query itself (S14): a member outside them
 * answers exactly like an unknown one, 404 "User not found.", before any note
 * is read, written or deleted. Any `inbox:manage` holder may delete a note,
 * not only its author (the contract's default). The words are never logged;
 * the controller records ids and lengths only. Founder decisions of 6 Nov
 * 2026: notes are kept while the account exists and deleted with the member
 * (2A), they are left out of the member's self-serve export and given on
 * request through the rights process (1A), and a closed (merged) account
 * follows the kept account (4A).
 *
 * Saved replies are staff words shared by the whole team, with no market and
 * no member data. There are at most `ADMIN_V2_INBOX_SAVED_REPLIES_MAX`. Every
 * admin with `inbox:view` reads them; head office alone changes them (3B,
 * checked by the controller).
 */
@Injectable()
export class SupportInboxNotesService {
  private readonly logger = new Logger(SupportInboxNotesService.name);

  constructor(
    private readonly notesPort: SupportInboxNotesPort,
    // Member reads stay on the model. #6399 owns moving `User`.
    @InjectModel(User.name)
    private readonly users: Model<User>,
  ) {}

  /** `GET members/:userId/notes`: newest first. */
  async listMemberNotes(
    userId: string,
    access: AdminGeoAccess,
  ): Promise<AdminV2InboxNotesResponse> {
    const member = await this.requireMemberInScope(userId, access);
    const rows = await this.notesPort.listMemberNotes(hexIds(member.accounts));
    return { items: rows.map((row) => this.serializeNote(row)) };
  }

  /** `POST members/:userId/notes`: `text` arrives trimmed and in bounds. */
  async addMemberNote(
    userId: string,
    text: string,
    actor: SupportInboxNoteActor,
    access: AdminGeoAccess,
  ): Promise<AdminV2InboxNote> {
    const member = await this.requireMemberInScope(userId, access);
    const row = await this.notesPort.addMemberNote({
      userId: member.kept.toHexString(),
      text,
      authorId: actor.id,
      authorLabel: actor.label,
    });
    return this.serializeNote(row);
  }

  /**
   * `DELETE members/:userId/notes/:noteId`. The member is checked first, so
   * an admin outside the member's markets learns nothing about a note id.
   */
  async deleteMemberNote(
    userId: string,
    noteId: string,
    access: AdminGeoAccess,
  ): Promise<void> {
    const member = await this.requireMemberInScope(userId, access);
    const noteKey = objectIdOf(noteId);
    if (!noteKey) throw noteNotFound();
    const removed = await this.notesPort.deleteMemberNote(
      noteKey.toHexString(),
      hexIds(member.accounts),
    );
    if (removed === 0) throw noteNotFound();
  }

  /** `GET saved-replies`, by title. */
  async listSavedReplies(): Promise<AdminV2InboxSavedRepliesResponse> {
    const rows = await this.notesPort.listSavedReplies();
    return {
      items: rows
        .map((row) => this.serializeSavedReply(row))
        .sort(
          (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
        ),
    };
  }

  /**
   * `POST saved-replies`. The 101st answers 409. Two adds at 99 can both
   * pass the first count; the one that finds more than the cap after its own
   * insert takes its row back out and answers 409 too, so the cap holds
   * (both may back out at once; the admin then adds again). If taking it
   * back out fails, the row is stored, so the add is answered as made and
   * the controller records it (review round 1, L4): never a 409 that leaves
   * an unrecorded reply behind.
   */
  async addSavedReply(
    input: AdminV2InboxSavedReplyRequest,
    actor: SupportInboxNoteActor,
  ): Promise<AdminV2InboxSavedReply> {
    if (
      (await this.notesPort.countSavedReplies()) >=
      ADMIN_V2_INBOX_SAVED_REPLIES_MAX
    ) {
      throw savedRepliesFull();
    }
    const row = await this.notesPort.addSavedReply({
      title: input.title,
      body: input.body,
      updatedByAdminId: actor.id,
      updatedByLabel: actor.label,
    });
    if (
      (await this.notesPort.countSavedReplies()) >
      ADMIN_V2_INBOX_SAVED_REPLIES_MAX
    ) {
      try {
        await this.notesPort.deleteSavedReply(row._id);
      } catch {
        this.logger.error('support.saved_reply_cap_backout_failed');
        return this.serializeSavedReply(row);
      }
      throw savedRepliesFull();
    }
    return this.serializeSavedReply(row);
  }

  /** `PUT saved-replies/:id`: replaces the title and the words. */
  async updateSavedReply(
    replyId: string,
    input: AdminV2InboxSavedReplyRequest,
    actor: SupportInboxNoteActor,
  ): Promise<AdminV2InboxSavedReply> {
    const replyKey = objectIdOf(replyId);
    if (!replyKey) throw savedReplyNotFound();
    const row = await this.notesPort.updateSavedReply(replyKey.toHexString(), {
      title: input.title,
      body: input.body,
      updatedByAdminId: actor.id,
      updatedByLabel: actor.label,
    });
    if (!row) throw savedReplyNotFound();
    return this.serializeSavedReply(row);
  }

  /** `DELETE saved-replies/:id`. */
  async deleteSavedReply(replyId: string): Promise<void> {
    const replyKey = objectIdOf(replyId);
    if (!replyKey) throw savedReplyNotFound();
    const removed = await this.notesPort.deleteSavedReply(
      replyKey.toHexString(),
    );
    if (removed === 0) throw savedReplyNotFound();
  }

  /**
   * PDPA erasure, through `SupportInboxService.deleteForUser`: every note
   * about the member. Throws on failure, so the purge retries the member.
   */
  async deleteForUser(userId: Types.ObjectId): Promise<number> {
    return this.notesPort.deleteNotesForUser(userId.toHexString());
  }

  /**
   * The member, if the admin's markets cover them (`marketScopeFilter`, as
   * `requireThreadInScope` reads members): head office reads every member;
   * a member with no market counts as the home market's; an empty country
   * assignment covers nobody.
   *
   * An erased member is nobody (review round 1, M1): the nightly purge
   * deletes the notes, then anonymizes the account and keeps its row and
   * market, and never comes back to it, so a note written after that would
   * never be erased. `anonymized_at: null` also matches a row without it.
   *
   * A closed (merged) account follows the kept account (founder decision 4A,
   * 6 Nov 2026), as sign-ins and orders do since #4336: the merge pointer is
   * followed first, through the raw loader, and the KEPT account is the one
   * checked against the markets and erasure. A note is written to the kept
   * account; reads and deletes reach the kept account's notes and those of
   * its live closed accounts (`closedAccountsOf`), which keep the notes
   * written before the merge. A pointer that cannot be followed is refused,
   * never read as "not merged".
   */
  private async requireMemberInScope(
    userId: string,
    access: AdminGeoAccess,
  ): Promise<{ kept: Types.ObjectId; accounts: Types.ObjectId[] }> {
    requireAdminGeoAccess(access);
    const asked = objectIdOf(userId);
    if (!asked) throw memberNotFound();
    let kept: Types.ObjectId;
    try {
      kept = await resolveMergedUserId(asked, rawMergeLinkLoader(this.users));
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      this.logger.warn(
        `support.member_notes_merge_unresolved reason=${error.reason}`,
      );
      throw memberNotFound();
    }
    const member = (await this.users
      .findOne({
        _id: kept,
        anonymized_at: null,
        ...(marketScopeFilter(access.countrySet) ?? {}),
      })
      .select({ _id: 1, merged_account_ids: 1 })
      .lean()) as { _id: unknown; merged_account_ids?: unknown } | null;
    if (!member) throw memberNotFound();
    const closed = await closedAccountsOf(
      { _id: kept, merged_account_ids: member.merged_account_ids },
      // By `_id` only, at most MERGE_CHAIN_MAX_HOPS levels (#4336 MR2-1).
      async (ids) =>
        (await this.users.find({ _id: { $in: ids } }, MERGED_LIST_PROJECTION, {
          lean: true,
        })) as unknown as MergedListRow[],
    );
    const accounts = [kept];
    for (const row of closed) {
      const id = storedObjectId(row._id);
      if (id) accounts.push(id);
    }
    return { kept, accounts };
  }

  private serializeNote(row: StoredMemberNote): AdminV2InboxNote {
    return {
      id: row._id,
      userId: row.user_id,
      text: row.text,
      createdAt: isoOf(row.createdAt),
      authorId: row.author_id,
      authorLabel: row.author_label,
    };
  }

  private serializeSavedReply(row: StoredSavedReply): AdminV2InboxSavedReply {
    return {
      id: row._id,
      title: row.title,
      body: row.body,
      updatedAt: isoOf(row.updatedAt),
      updatedByLabel: row.updated_by_label,
    };
  }
}

function hexIds(ids: readonly Types.ObjectId[]): string[] {
  return ids.map((id) => id.toHexString());
}
