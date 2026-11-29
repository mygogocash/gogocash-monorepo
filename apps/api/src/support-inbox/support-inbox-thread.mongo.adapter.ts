import type { SupportDeliveryState } from '@gogocash/contracts';
import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  marketScopeFilter,
  type AdminCountrySet,
} from '../admin/scope/admin-geo-scope';
import { User } from '../user/schemas/user.schema';

import {
  SupportMessage,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  SupportInboxThreadPort,
  type SupportInboxLineChat,
  type SupportInboxMemberThread,
  type SupportInboxTeamFlag,
  type SupportInboxThreadBlock,
  type SupportInboxThreadMessage,
} from './support-inbox-thread.port';
import { olderThanCursor } from './support-paging';

/** Legacy thread view: only delivered rows, exactly as before claim-first sends. */
const UNDELIVERED_STATES: SupportDeliveryState[] = ['pending', 'failed'];
const DELIVERED_ONLY = { delivery_state: { $nin: UNDELIVERED_STATES } };

/**
 * MongoDB's own refusal of a duplicate key: an error with code 11000. The
 * check is the one `SupportInboxService` made before the move, no wider.
 */
function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

/** A message row as a lean read hands it back. */
type StoredMessage = {
  _id: unknown;
  direction: string;
  body: string;
  createdAt?: Date;
  sent_by_admin_id?: string | null;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    ref_id: unknown;
    snapshot?: Record<string, unknown> | null;
  } | null;
  outcome?: string | null;
  attachment_ids?: string[] | null;
  sender_display_name?: string | null;
  delivery_kind?: string | null;
  delivery_state?: string | null;
};

/** The optional fields of a message, copied only when the row has them. */
const OPTIONAL_MESSAGE_FIELDS = [
  'createdAt',
  'sent_by_admin_id',
  'kind',
  'system_code',
  'system_vars',
  'topic',
  'outcome',
  'attachment_ids',
  'sender_display_name',
  'delivery_kind',
  'delivery_state',
] as const;

/**
 * A message as the port promises it: the fields the staff view reads, ids as
 * text, a field the row lacks left out and a stored null kept as null.
 */
function threadMessage(row: StoredMessage): SupportInboxThreadMessage {
  const message: Record<string, unknown> = {
    _id: String(row._id),
    direction: row.direction,
    body: row.body,
  };
  for (const field of OPTIONAL_MESSAGE_FIELDS) {
    if (row[field] !== undefined) message[field] = row[field];
  }
  if (row.context !== undefined) {
    message.context =
      row.context === null
        ? null
        : {
            type: row.context.type,
            ref_id: String(row.context.ref_id),
            ...(row.context.snapshot !== undefined
              ? { snapshot: row.context.snapshot }
              : {}),
          };
  }
  return message as SupportInboxThreadMessage;
}

/** A member's chat as its caller reads it, from a document or a row. */
function memberThread(thread: {
  _id: unknown;
  gogocash_user_id?: unknown;
}): SupportInboxMemberThread {
  return {
    _id: String(thread._id),
    gogocash_user_id: thread.gogocash_user_id
      ? String(thread.gogocash_user_id)
      : null,
  };
}

/**
 * `SupportInboxThreadPort` on MongoDB: the `support_threads` and
 * `support_messages` collections, and `users` for the market scope and a link
 * (#6468 Part 8). Each method sends the command `SupportInboxService` sent
 * before the move, call for call: the same filters and key order, the same
 * updates and options, the same sorts and limits, lean reads where it read
 * lean and hydrated ones where it did not, and no `.exec()`. Ids cross the
 * port as hex; the driver still sees `ObjectId`s, built here, because a chat's
 * member link and a message's chat are paths that never cast. A member read
 * takes the id as text, as the service handed Mongoose the stored link. A
 * store failure is left to throw. Nothing here logs.
 *
 * The user module owns `User`. The support inbox reads it here, in its own
 * adapter, and no named exception is needed (#6402, 18 Nov 2026).
 */
@Injectable()
export class MongoSupportInboxThreadAdapter extends SupportInboxThreadPort {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
  ) {
    super();
  }

  async listDeliveredMessages(
    threadId: string,
  ): Promise<SupportInboxThreadMessage[]> {
    const rows = await this.messages
      .find({ thread_id: new Types.ObjectId(threadId), ...DELIVERED_ONLY })
      .sort({ createdAt: 1 })
      .lean();
    return (rows as unknown as StoredMessage[]).map(threadMessage);
  }

  async listMessagePage(query: {
    threadId: string;
    before?: { at: Date; id: string };
    limit: number;
  }): Promise<SupportInboxThreadMessage[]> {
    const filter: Record<string, unknown> = {
      thread_id: new Types.ObjectId(query.threadId),
    };
    if (query.before) {
      Object.assign(
        filter,
        olderThanCursor('createdAt', {
          at: query.before.at,
          id: new Types.ObjectId(query.before.id),
        }),
      );
    }
    const rows = await this.messages
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(query.limit)
      .lean();
    return (rows as unknown as StoredMessage[]).map(threadMessage);
  }

  async isMemberInMarkets(query: {
    memberId: string;
    countrySet: AdminCountrySet;
  }): Promise<boolean> {
    const member = await this.users
      .findOne({ _id: query.memberId, ...marketScopeFilter(query.countrySet) })
      .select({ _id: 1 })
      .lean();
    return Boolean(member);
  }

  async findMemberId(memberId: string): Promise<string | null> {
    const user = await this.users.findById(memberId).select({ _id: 1 }).lean();
    return user ? String(user._id) : null;
  }

  async linkMember(query: {
    threadId: string;
    memberId: string;
  }): Promise<boolean> {
    const result = await this.threads.updateOne(
      {
        _id: new Types.ObjectId(query.threadId),
        channel: { $ne: 'in_app' },
        gogocash_user_id: null,
      },
      {
        $set: {
          gogocash_user_id: new Types.ObjectId(query.memberId),
          linked_how: 'admin',
        },
      },
    );
    return Boolean(result.matchedCount);
  }

  async openMemberThread(query: {
    memberId: string;
    now: Date;
    retainUntil: Date;
  }): Promise<SupportInboxMemberThread | null | 'duplicate'> {
    const key = { channel: 'in_app' as const, channel_user_id: query.memberId };
    let thread: SupportThreadDocument | null;
    try {
      thread = await this.threads.findOneAndUpdate(
        key,
        {
          $setOnInsert: {
            ...key,
            gogocash_user_id: new Types.ObjectId(query.memberId),
            linked_how: 'app_session',
            status: 'self_serve',
            last_inbound_at: query.now,
            messaging_window_ends_at: null,
            last_message_at: query.now,
          },
          $max: { retain_until: query.retainUntil },
        },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (error) {
      // Lost a concurrent first-message race: the winner's chat exists.
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
    return thread ? memberThread(thread) : null;
  }

  async findMemberThread(
    memberId: string,
  ): Promise<SupportInboxMemberThread | null> {
    const thread = await this.threads.findOne({
      channel: 'in_app' as const,
      channel_user_id: memberId,
    });
    return thread ? memberThread(thread) : null;
  }

  async findNewestLineChat(
    memberId: string,
  ): Promise<SupportInboxLineChat | null> {
    const [row] = await this.threads
      .find({
        channel: 'line_oa' as const,
        gogocash_user_id: new Types.ObjectId(memberId),
      })
      .sort({ last_inbound_at: -1, _id: -1 })
      .limit(1)
      .lean();
    return row
      ? { _id: String(row._id), channel_user_id: row.channel_user_id }
      : null;
  }

  async closeThread(query: {
    threadId: string;
    actorId: string;
    now: Date;
    retainUntil: Date;
    stampLastMessage: boolean;
  }): Promise<boolean> {
    const updated = await this.threads.findOneAndUpdate(
      { _id: new Types.ObjectId(query.threadId), status: { $ne: 'closed' } },
      {
        $set: {
          status: 'closed',
          closed_at: query.now,
          closed_by_admin_id: query.actorId,
          resolved_via: 'staff',
        },
        $max: {
          retain_until: query.retainUntil,
          ...(query.stampLastMessage ? { last_message_at: query.now } : {}),
        },
      },
      { returnDocument: 'after' },
    );
    return Boolean(updated);
  }

  async insertClosedLine(line: {
    threadId: string;
    providerMessageId: string;
    body: string;
    systemCode: string;
    systemVars: Record<string, string | number | boolean>;
  }): Promise<'inserted' | 'duplicate'> {
    try {
      await this.messages.create({
        thread_id: new Types.ObjectId(line.threadId),
        channel: 'in_app',
        provider_message_id: line.providerMessageId,
        direction: 'outbound',
        body: line.body,
        // Not a staff reply: it must not count as one or end a wait.
        sent_by_admin_id: null,
        kind: 'system',
        system_code: line.systemCode,
        system_vars: line.systemVars,
        delivery_kind: 'in_app',
      });
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
    return 'inserted';
  }

  async markStaffRead(query: { threadId: string; at: Date }): Promise<void> {
    await this.threads.updateOne(
      { _id: new Types.ObjectId(query.threadId) },
      {
        $max: { staff_last_read_at: query.at },
        // #4273: opening the chat clears "Mark as unread".
        $set: { staff_marked_unread: false },
      },
    );
  }

  async setBlock(query: {
    threadId: string;
    block: SupportInboxThreadBlock;
  }): Promise<boolean> {
    const result = await this.threads.updateOne(
      { _id: new Types.ObjectId(query.threadId), channel: 'in_app' },
      {
        $set: {
          support_block: {
            reason: query.block.reason,
            at: query.block.at,
            by_admin_id: query.block.byAdminId,
            by_label: query.block.byLabel,
          },
        },
      },
    );
    return Boolean(result.matchedCount);
  }

  async clearBlock(threadId: string): Promise<boolean> {
    const result = await this.threads.updateOne(
      { _id: new Types.ObjectId(threadId), support_block: { $ne: null } },
      { $set: { support_block: null } },
    );
    return Boolean(result.matchedCount);
  }

  async setTeamFlag(query: {
    threadId: string;
    flag: SupportInboxTeamFlag;
    value: boolean;
  }): Promise<boolean> {
    const result = await this.threads.updateOne(
      {
        _id: new Types.ObjectId(query.threadId),
        [query.flag]: query.value ? { $ne: true } : true,
      },
      { $set: { [query.flag]: query.value } },
    );
    return Boolean(result.matchedCount);
  }

  async threadExists(threadId: string): Promise<boolean> {
    const still = await this.threads.countDocuments(
      { _id: new Types.ObjectId(threadId) },
      { limit: 1 },
    );
    return Boolean(still);
  }

  async setMuteUntil(query: {
    threadId: string;
    until: Date | null;
  }): Promise<void> {
    await this.threads.updateOne(
      { _id: new Types.ObjectId(query.threadId) },
      { $set: { support_blocked_until: query.until } },
    );
  }
}

/** The thread port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_INBOX_THREAD_PORT_PROVIDER: Provider = {
  provide: SupportInboxThreadPort,
  useClass: MongoSupportInboxThreadAdapter,
};
