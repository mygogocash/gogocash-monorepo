import { Injectable, Logger, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ADMIN_V2_INBOX_SAVED_REPLIES_MAX } from '@gogocash/contracts';
import { Types, type Model } from 'mongoose';

import {
  SupportMemberNote,
  type SupportMemberNoteDocument,
} from './schemas/support-member-note.schema';
import {
  SupportSavedReply,
  type SupportSavedReplyDocument,
} from './schemas/support-saved-reply.schema';
import {
  SUPPORT_MEMBER_NOTE_INDEXES,
  SupportIndexBootstrap,
} from './support-inbox-indexes';
import {
  SupportInboxNotesPort,
  type NewMemberNote,
  type NewSavedReply,
  type StoredMemberNote,
  type StoredSavedReply,
} from './support-inbox-notes.port';

/** A member's notes answer at most this many, newest first. */
const SUPPORT_MEMBER_NOTES_LIST_MAX = 200;
/** Every read here fails instead of running unbounded. */
const SUPPORT_NOTES_READ_MAX_TIME_MS = 5_000;
/**
 * The saved-replies list reads up to twice the cap, so a reply kept after a
 * failed back-out still lists.
 */
const SUPPORT_SAVED_REPLIES_LIST_BOUND = 2 * ADMIN_V2_INBOX_SAVED_REPLIES_MAX;

/**
 * `SupportInboxNotesPort` on MongoDB, the `support_member_notes` and
 * `support_saved_replies` collections (#6468 Part 1). Each method sends the
 * query `SupportInboxNotesService` sent before the move, call for call, and
 * awaits it without `.exec()`. Ids cross the port as hex; the driver still
 * sees `ObjectId`. The notes index is built before a notes list or add, and
 * not before a delete. A store failure is left to throw.
 */
@Injectable()
export class MongoSupportInboxNotesAdapter extends SupportInboxNotesPort {
  // The context string stays `SupportInboxNotesService` so a failed index
  // build is logged where it was logged before this move. The service class
  // is not imported here.
  private readonly logger = new Logger('SupportInboxNotesService');
  private readonly indexBootstrap = new SupportIndexBootstrap(
    () => [
      {
        name: 'support_member_notes',
        collection: this.notes?.collection,
        specs: SUPPORT_MEMBER_NOTE_INDEXES,
      },
    ],
    this.logger,
  );

  constructor(
    @InjectModel(SupportMemberNote.name)
    private readonly notes: Model<SupportMemberNoteDocument>,
    @InjectModel(SupportSavedReply.name)
    private readonly savedReplies: Model<SupportSavedReplyDocument>,
  ) {
    super();
  }

  async listMemberNotes(
    accountIds: readonly string[],
  ): Promise<StoredMemberNote[]> {
    await this.indexBootstrap.ensure();
    const rows = await this.notes
      .find({
        user_id: { $in: accountIds.map((id) => new Types.ObjectId(id)) },
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(SUPPORT_MEMBER_NOTES_LIST_MAX)
      .maxTimeMS(SUPPORT_NOTES_READ_MAX_TIME_MS)
      .lean();
    return rows.map((row) => noteFrom(row));
  }

  async addMemberNote(note: NewMemberNote): Promise<StoredMemberNote> {
    await this.indexBootstrap.ensure();
    const row = await this.notes.create({
      user_id: new Types.ObjectId(note.userId),
      text: note.text,
      author_id: note.authorId,
      author_label: note.authorLabel,
    });
    return noteFrom(row);
  }

  async deleteMemberNote(
    noteId: string,
    accountIds: readonly string[],
  ): Promise<number> {
    const removed = await this.notes.deleteOne({
      _id: new Types.ObjectId(noteId),
      user_id: { $in: accountIds.map((id) => new Types.ObjectId(id)) },
    });
    return removed.deletedCount ?? 0;
  }

  async listSavedReplies(): Promise<StoredSavedReply[]> {
    const rows = await this.savedReplies
      .find({})
      .sort({ _id: 1 })
      .limit(SUPPORT_SAVED_REPLIES_LIST_BOUND)
      .maxTimeMS(SUPPORT_NOTES_READ_MAX_TIME_MS)
      .lean();
    return rows.map((row) => replyFrom(row));
  }

  async countSavedReplies(): Promise<number> {
    return await this.savedReplies
      .countDocuments({})
      .maxTimeMS(SUPPORT_NOTES_READ_MAX_TIME_MS);
  }

  async addSavedReply(reply: NewSavedReply): Promise<StoredSavedReply> {
    const row = await this.savedReplies.create({
      title: reply.title,
      body: reply.body,
      updated_by_admin_id: reply.updatedByAdminId,
      updated_by_label: reply.updatedByLabel,
    });
    return replyFrom(row);
  }

  async updateSavedReply(
    replyId: string,
    reply: NewSavedReply,
  ): Promise<StoredSavedReply | null> {
    const row = await this.savedReplies
      .findOneAndUpdate(
        { _id: new Types.ObjectId(replyId) },
        {
          $set: {
            title: reply.title,
            body: reply.body,
            updated_by_admin_id: reply.updatedByAdminId,
            updated_by_label: reply.updatedByLabel,
          },
        },
        { returnDocument: 'after' },
      )
      .lean();
    return row ? replyFrom(row) : null;
  }

  async deleteSavedReply(replyId: string): Promise<number> {
    const removed = await this.savedReplies.deleteOne({
      _id: new Types.ObjectId(replyId),
    });
    return removed.deletedCount ?? 0;
  }

  async deleteNotesForUser(userId: string): Promise<number> {
    const removed = await this.notes.deleteMany({
      user_id: new Types.ObjectId(userId),
    });
    return removed.deletedCount ?? 0;
  }
}

/** The notes port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_INBOX_NOTES_PORT_PROVIDER: Provider = {
  provide: SupportInboxNotesPort,
  useClass: MongoSupportInboxNotesAdapter,
};

function asPlain(row: unknown): Record<string, unknown> {
  if (
    row !== null &&
    typeof row === 'object' &&
    'toObject' in row &&
    typeof (row as { toObject?: unknown }).toObject === 'function'
  ) {
    return (row as { toObject: () => Record<string, unknown> }).toObject();
  }
  return row as Record<string, unknown>;
}

function hexOf(value: unknown): string {
  if (
    value !== null &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  return String(value);
}

function noteFrom(row: unknown): StoredMemberNote {
  const plain = asPlain(row);
  return {
    _id: hexOf(plain._id),
    user_id: hexOf(plain.user_id),
    text: plain.text as string,
    author_id: plain.author_id as string,
    author_label: plain.author_label as string,
    createdAt: plain.createdAt as Date,
  };
}

function replyFrom(row: unknown): StoredSavedReply {
  const plain = asPlain(row);
  return {
    _id: hexOf(plain._id),
    title: plain.title as string,
    body: plain.body as string,
    updated_by_label: plain.updated_by_label as string,
    updatedAt: plain.updatedAt as Date,
  };
}
