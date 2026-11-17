import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  SupportMessage,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import { VISIBLE_TO_MEMBER, newerThanCursor } from './support-chat-filters';
import {
  SupportChatPort,
  type InsertMemberMessageResult,
  type NewMemberMessage,
  type SupportChatContextSnapshot,
  type SupportChatCursor,
  type SupportChatMessage,
  type SupportChatReadThread,
} from './support-chat.port';
import { olderThanCursor } from './support-paging';

/** A message row as the driver hands it back, lean or from `toObject()`. */
type MessageRow = {
  _id: Types.ObjectId;
  thread_id: Types.ObjectId;
  direction: string;
  body: string;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    ref_id: Types.ObjectId;
    snapshot?: SupportChatContextSnapshot | null;
  } | null;
  outcome?: string | null;
  createdAt?: Date;
};

/**
 * A message as the port promises it: only the fields the member routes read,
 * ids as hex, a field the row lacks left out and a stored null kept as null.
 * The staff fields, the provider id, the delivery fields, the attachments and
 * the update time never cross.
 */
function toMessage(row: MessageRow): SupportChatMessage {
  return {
    _id: String(row._id),
    thread_id: String(row.thread_id),
    direction: row.direction,
    body: row.body,
    ...(row.kind !== undefined ? { kind: row.kind } : {}),
    ...(row.system_code !== undefined ? { system_code: row.system_code } : {}),
    ...(row.system_vars !== undefined
      ? {
          system_vars: row.system_vars === null ? null : { ...row.system_vars },
        }
      : {}),
    ...(row.topic !== undefined ? { topic: row.topic } : {}),
    ...(row.context !== undefined
      ? {
          context:
            row.context === null
              ? null
              : {
                  type: row.context.type,
                  ref_id: String(row.context.ref_id),
                  ...(row.context.snapshot !== undefined
                    ? {
                        snapshot:
                          row.context.snapshot === null
                            ? null
                            : { ...row.context.snapshot },
                      }
                    : {}),
                },
        }
      : {}),
    ...(row.outcome !== undefined ? { outcome: row.outcome } : {}),
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
  };
}

/** The cursor the keyset helpers read: the id as the ObjectId the driver compares. */
const asCursor = (cursor: SupportChatCursor) => ({
  at: cursor.at,
  id: new Types.ObjectId(cursor.id),
});

/**
 * MongoDB's own refusal of a duplicate key: an error with code 11000. The
 * check is the one `SupportChatService` made before the move, no wider.
 */
function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * `SupportChatPort` on MongoDB, the `support_messages` and `support_threads`
 * collections (#6468 Part 4). Each method sends the command
 * `SupportChatService` sent before the move, call for call: the same filters
 * and key order, sort, limit, a lean read, and no `.exec()`. Ids cross the
 * port as hex; the driver still sees `ObjectId`s. A store failure is left to
 * throw. Nothing here logs.
 */
@Injectable()
export class MongoSupportChatAdapter extends SupportChatPort {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
  ) {
    super();
  }

  async listNewerMessages(query: {
    threadId: string;
    after: SupportChatCursor;
    limit: number;
  }): Promise<SupportChatMessage[]> {
    const rows = (await this.messages
      .find({
        thread_id: new Types.ObjectId(query.threadId),
        ...VISIBLE_TO_MEMBER,
        ...newerThanCursor(asCursor(query.after)),
      })
      .sort({ createdAt: 1, _id: 1 })
      .limit(query.limit)
      .lean()) as unknown as MessageRow[];
    return rows.map(toMessage);
  }

  async listOverlapMessages(query: {
    threadId: string;
    before: SupportChatCursor;
    notBefore: Date;
    limit: number;
  }): Promise<SupportChatMessage[]> {
    const rows = (await this.messages
      .find({
        thread_id: new Types.ObjectId(query.threadId),
        ...VISIBLE_TO_MEMBER,
        createdAt: { $gte: query.notBefore },
        ...olderThanCursor('createdAt', asCursor(query.before)),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(query.limit)
      .lean()) as unknown as MessageRow[];
    return rows.map(toMessage);
  }

  async listMessagePage(query: {
    threadId: string;
    before: SupportChatCursor | null;
    limit: number;
  }): Promise<SupportChatMessage[]> {
    const rows = (await this.messages
      .find({
        thread_id: new Types.ObjectId(query.threadId),
        ...VISIBLE_TO_MEMBER,
        ...(query.before
          ? olderThanCursor('createdAt', asCursor(query.before))
          : {}),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(query.limit)
      .lean()) as unknown as MessageRow[];
    return rows.map(toMessage);
  }

  async findMessageByProviderId(
    providerMessageId: string,
  ): Promise<SupportChatMessage | null> {
    const row = (await this.messages
      .findOne({ channel: 'in_app', provider_message_id: providerMessageId })
      .lean()) as unknown as MessageRow | null;
    return row ? toMessage(row) : null;
  }

  async insertMemberMessage(
    message: NewMemberMessage,
  ): Promise<InsertMemberMessageResult> {
    let created: unknown;
    try {
      created = await this.messages.create({
        thread_id: new Types.ObjectId(message.threadId),
        channel: 'in_app',
        provider_message_id: message.providerMessageId,
        direction: 'inbound',
        body: message.body,
        sent_by_admin_id: null,
        kind: message.kind,
        topic: message.topic,
        context: message.context
          ? {
              type: message.context.type,
              ref_id: new Types.ObjectId(message.context.refId),
              snapshot: message.context.snapshot,
            }
          : null,
        outcome: message.outcome,
      });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      // A concurrent request with the same key won the insert.
      const winner = (await this.messages
        .findOne({
          channel: 'in_app',
          provider_message_id: message.providerMessageId,
        })
        .lean()) as unknown as MessageRow | null;
      if (!winner) throw error;
      return { outcome: 'duplicate', winner: toMessage(winner) };
    }
    const document = created as { toObject?: () => unknown };
    const row = (
      typeof document.toObject === 'function' ? document.toObject() : created
    ) as MessageRow;
    return { outcome: 'inserted', message: toMessage(row) };
  }

  async deleteMessage(messageId: string): Promise<boolean> {
    const removed = await this.messages.deleteOne({
      _id: new Types.ObjectId(messageId),
    });
    return Boolean(removed.deletedCount);
  }

  async advanceReadPosition(
    thread: SupportChatReadThread,
    position: { at: Date; id: string | null },
  ): Promise<boolean> {
    const id = position.id === null ? null : new Types.ObjectId(position.id);
    const owner = {
      _id: new Types.ObjectId(thread.id),
      channel: 'in_app',
      channel_user_id: thread.memberId,
    };
    // Two compare-and-set steps, each only ever moving the position forward,
    // so concurrent marks settle on the furthest one: a later millisecond
    // first, then a later id within the same millisecond.
    const laterMillisecond: Record<string, unknown> = {
      ...owner,
      $or: [
        { member_last_read_at: null },
        { member_last_read_at: { $lt: position.at } },
      ],
    };
    const moved = await this.threads.updateOne(laterMillisecond, {
      $set: { member_last_read_at: position.at, member_last_read_id: id },
    });
    if (moved.matchedCount) return true;
    const laterIdSameMillisecond: Record<string, unknown> = {
      ...owner,
      member_last_read_at: position.at,
      // `$lt` never matches a null id: that already covers the whole
      // millisecond.
      member_last_read_id: id ? { $lt: id } : { $ne: null },
    };
    const sameMillisecond = await this.threads.updateOne(
      laterIdSameMillisecond,
      { $set: { member_last_read_id: id } },
    );
    return Boolean(sameMillisecond.matchedCount);
  }
}

/** The chat port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_CHAT_PORT_PROVIDER: Provider = {
  provide: SupportChatPort,
  useClass: MongoSupportChatAdapter,
};
