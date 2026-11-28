import { Injectable, Logger, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  SupportMessage,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportChannel,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  SUPPORT_MESSAGE_INDEXES,
  SUPPORT_THREAD_INDEXES,
  SupportIndexBootstrap,
} from './support-inbox-indexes';
import {
  SupportInboxStorePort,
  type SupportChatLink,
  type SupportInboundMessage,
  type SupportInboundStored,
  type SupportInboxExportChat,
  type SupportInboxExportMessage,
  type SupportInboxStoredChat,
} from './support-inbox-store.port';

/**
 * `SupportInboxStorePort` on MongoDB (#6468 Part 9b). Each method sends the
 * calls `SupportInboxService` sent before the move, in the same order, with
 * the same filters, updates, options and reads (hydrated or lean), and
 * awaits them without `.exec()`. Ids cross the port as hex; the driver still
 * sees an ObjectId. A duplicate key on an insert is a named result. Any
 * other store failure is left to throw.
 */

type QueryFilter = Record<string, unknown>;

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

/**
 * Every support chat that belongs to one member (PDPA export and erasure):
 * chats linked to the account, plus their in-app chat by its key, which is
 * the user id itself (T5).
 */
function memberThreadFilter(userId: Types.ObjectId): QueryFilter {
  return {
    $or: [
      { gogocash_user_id: userId },
      { channel: 'in_app', channel_user_id: userId.toHexString() },
    ],
  };
}

/** The link as the chat stores it; an empty value is no link. */
function storedLink(value: unknown): SupportChatLink | null {
  if (!value) return null;
  const id = value as { _bsontype?: unknown; toHexString?: () => string };
  if (id._bsontype === 'ObjectId' && typeof id.toHexString === 'function') {
    return { id: id.toHexString() };
  }
  return { text: String(value) };
}

/** The chat as the stored document reads it (defaults filled in, casts). */
function storedChat(thread: SupportThreadDocument): SupportInboxStoredChat {
  const csat = thread.csat;
  const block = thread.support_block;
  return {
    _id: String(thread._id),
    channel: thread.channel,
    channel_user_id: thread.channel_user_id,
    link: storedLink(thread.gogocash_user_id),
    linked_how: thread.linked_how,
    status: thread.status,
    last_inbound_at: thread.last_inbound_at,
    messaging_window_ends_at: thread.messaging_window_ends_at,
    last_message_at: thread.last_message_at,
    member_last_read_at: thread.member_last_read_at,
    staff_last_read_at: thread.staff_last_read_at,
    closed_at: thread.closed_at,
    resolved_via: thread.resolved_via,
    csat: csat ? { score: csat.score, reason: csat.reason, at: csat.at } : null,
    support_blocked_until: thread.support_blocked_until,
    support_block: block
      ? {
          reason: block.reason,
          at: block.at,
          by_admin_id: block.by_admin_id,
          by_label: block.by_label,
        }
      : null,
    staff_marked_unread: thread.staff_marked_unread,
    staff_following: thread.staff_following,
    staff_alerts_muted: thread.staff_alerts_muted,
  };
}

type StoredExportChat = {
  _id: unknown;
  channel?: SupportChannel;
  status?: string;
  createdAt?: Date;
  last_inbound_at?: Date;
  last_message_at?: Date | null;
  closed_at?: Date | null;
  resolved_via?: string | null;
  csat?: { score?: string; reason?: string | null; at?: Date } | null;
  support_blocked_until?: Date | null;
  support_block?: { reason?: string; at?: Date } | null;
};

type StoredExportMessage = {
  channel?: string;
  direction?: string;
  kind?: string | null;
  body?: string;
  topic?: string | null;
  context?: { type?: string } | null;
  outcome?: string | null;
  attachment_ids?: unknown[] | null;
  delivery_state?: string | null;
  createdAt?: Date;
};

function exportChat(row: StoredExportChat): SupportInboxExportChat {
  return {
    channel: row.channel,
    status: row.status,
    createdAt: row.createdAt,
    last_inbound_at: row.last_inbound_at,
    last_message_at: row.last_message_at,
    closed_at: row.closed_at,
    resolved_via: row.resolved_via,
    csat: row.csat
      ? { score: row.csat.score, reason: row.csat.reason, at: row.csat.at }
      : row.csat,
    support_blocked_until: row.support_blocked_until,
    support_block: row.support_block
      ? { reason: row.support_block.reason, at: row.support_block.at }
      : row.support_block,
  };
}

function exportMessage(row: StoredExportMessage): SupportInboxExportMessage {
  return {
    channel: row.channel,
    direction: row.direction,
    kind: row.kind,
    body: row.body,
    topic: row.topic,
    context_type: row.context?.type ?? null,
    outcome: row.outcome,
    attachment_count: row.attachment_ids?.length,
    delivery_state: row.delivery_state,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class MongoSupportInboxStoreAdapter extends SupportInboxStorePort {
  // The context string stays `SupportInboxService` so a failed index build
  // is logged where it was logged before this move. The service class is not
  // imported here.
  private readonly logger = new Logger('SupportInboxService');

  // G1: built lazily before the first support write, once per process. The
  // closure reads the models at call time, after construction.
  private readonly indexBootstrap = new SupportIndexBootstrap(
    () => [
      {
        name: 'support_threads',
        collection: this.threads?.collection,
        specs: SUPPORT_THREAD_INDEXES,
      },
      {
        name: 'support_messages',
        collection: this.messages?.collection,
        specs: SUPPORT_MESSAGE_INDEXES,
      },
    ],
    this.logger,
  );

  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
  ) {
    super();
  }

  ensureIndexes(): Promise<void> {
    return this.indexBootstrap.ensure();
  }

  assertStorageReady(): Promise<void> {
    return this.indexBootstrap.assertReady();
  }

  async findChat(chatId: string): Promise<SupportInboxStoredChat | null> {
    const thread = await this.threads.findById(chatId);
    return thread ? storedChat(thread) : null;
  }

  async findChatByKey(
    channel: SupportChannel,
    channelUserId: string,
  ): Promise<{ id: string; channel: SupportChannel } | null> {
    const thread = await this.threads.findOne({
      channel,
      channel_user_id: channelUserId,
    });
    return thread ? { id: String(thread._id), channel: thread.channel } : null;
  }

  async gatherMemberChats(memberId: string): Promise<{
    chats: SupportInboxExportChat[];
    messages: SupportInboxExportMessage[];
  }> {
    const oid = new Types.ObjectId(memberId);
    const threads = (await this.threads
      .find(memberThreadFilter(oid))
      .lean()) as StoredExportChat[];
    const ids = threads.map((row) => row._id);
    const messages = ids.length
      ? ((await this.messages
          .find({ thread_id: { $in: ids } } as QueryFilter)
          .sort({ createdAt: 1, _id: 1 })
          .lean()) as StoredExportMessage[])
      : [];
    return {
      chats: threads.map(exportChat),
      messages: messages.map(exportMessage),
    };
  }

  async eraseMemberChats(
    memberId: string,
  ): Promise<{ chatsDeleted: number; messagesDeleted: number }> {
    const oid = new Types.ObjectId(memberId);
    const threads = await this.threads
      .find(memberThreadFilter(oid))
      .select({ _id: 1 })
      .lean();
    const ids = threads.map((row) => row._id);
    let chatsDeleted = 0;
    let messagesDeleted = 0;
    if (ids.length > 0) {
      const messages = await this.messages.deleteMany({
        thread_id: { $in: ids },
      } as QueryFilter);
      const removed = await this.threads.deleteMany({ _id: { $in: ids } });
      chatsDeleted = removed.deletedCount ?? 0;
      messagesDeleted = messages.deletedCount ?? 0;
      // A write that read a chat before the chat delete (LINE / Messenger
      // inbound, an ack, a staff reply) can insert after the message delete.
      // Rows that now point at a deleted chat go too; a chat an inbound write
      // made again (unlinked, same id) keeps its message for staff.
      const back = await this.threads
        .find({ _id: { $in: ids } })
        .select({ _id: 1 })
        .lean();
      const recreated = new Set(back.map((row) => String(row._id)));
      const gone = ids.filter((id) => !recreated.has(String(id)));
      if (gone.length > 0) {
        const late = await this.messages.deleteMany({
          thread_id: { $in: gone },
        } as QueryFilter);
        messagesDeleted += late.deletedCount ?? 0;
      }
    }
    // After the chats, so a member send that landed in between is caught.
    // Anchored prefix on the unique (channel, provider_message_id) index; the
    // id is hex only, so nothing in it is a regex character.
    const own = await this.messages.deleteMany({
      channel: 'in_app',
      provider_message_id: { $regex: `^in_app:${oid.toHexString()}:` },
    });
    messagesDeleted += own.deletedCount ?? 0;
    return { chatsDeleted, messagesDeleted };
  }

  async storeInbound(
    input: SupportInboundMessage,
  ): Promise<SupportInboundStored | null> {
    const existing = await this.messages.findOne({
      channel: input.channel,
      provider_message_id: input.providerMessageId,
    });
    if (existing) return null;

    const threadKey = {
      channel: input.channel,
      channel_user_id: input.channelUserId,
    };
    // Find-or-create. Status and timestamps move AFTER the message insert
    // wins, so a redelivered duplicate that slips past the check above can no
    // longer re-open a chat staff already answered (T9). Only `retain_until`
    // moves here, before the insert (S14).
    const created = await this.threads.findOneAndUpdate(
      threadKey,
      {
        $setOnInsert: {
          ...threadKey,
          gogocash_user_id: null,
          linked_how: null,
          status: 'open',
          last_inbound_at: input.inboundAt,
          messaging_window_ends_at: input.messagingWindowEndsAt,
          last_message_at: input.inboundAt,
        },
        $max: { retain_until: input.retainUntil },
      },
      { upsert: true, returnDocument: 'after' },
    );
    let inserted: { _id: Types.ObjectId };
    try {
      inserted = await this.messages.create({
        thread_id: created._id,
        channel: input.channel,
        provider_message_id: input.providerMessageId,
        direction: 'inbound',
        body: input.body,
        sent_by_admin_id: null,
        kind: 'text',
      });
    } catch (error) {
      if (isDuplicateKey(error)) return null;
      throw error;
    }
    // An upsert: if the chat was deleted under the insert (account erasure
    // of a linked member), it comes back unlinked under the same id, so the
    // provider's message still reaches staff and never points at nothing.
    const thread = await this.threads.findOneAndUpdate(
      threadKey,
      {
        $set: {
          last_inbound_at: input.inboundAt,
          messaging_window_ends_at: input.messagingWindowEndsAt,
          status: 'open',
        },
        $max: {
          last_message_at: input.inboundAt,
          retain_until: input.retainUntil,
        },
        $setOnInsert: {
          _id: created._id,
          gogocash_user_id: null,
          linked_how: null,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (String(thread._id) !== String(created._id)) {
      // Another write made the chat again under a new id first.
      await this.messages.updateOne(
        { _id: inserted._id },
        { $set: { thread_id: thread._id } },
      );
    }
    return {
      chat: {
        channel: thread.channel,
        channelUserId: thread.channel_user_id,
        linked: Boolean(thread.gogocash_user_id),
      },
      // The chat as this call read it, so `save()` validates the stored chat
      // and refuses one that is gone, as it did in the service.
      linkByLineId: async (memberId: string) => {
        thread.gogocash_user_id = new Types.ObjectId(memberId);
        thread.linked_how = 'id_line';
        await thread.save();
      },
    };
  }

  async insertEcho(echo: {
    chatId: string;
    channel: SupportChannel;
    providerMessageId: string;
    body: string;
  }): Promise<'inserted' | 'duplicate'> {
    try {
      await this.messages.create({
        thread_id: new Types.ObjectId(echo.chatId),
        channel: echo.channel,
        provider_message_id: echo.providerMessageId,
        direction: 'outbound',
        body: echo.body,
        sent_by_admin_id: null,
        kind: 'text',
      });
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
    return 'inserted';
  }

  async noteEchoOnChat(echo: {
    chatId: string;
    at: Date;
    retainUntil: Date;
  }): Promise<void> {
    await this.threads.updateOne(
      { _id: new Types.ObjectId(echo.chatId) },
      {
        $max: {
          last_message_at: echo.at,
          retain_until: echo.retainUntil,
        },
      },
    );
  }
}

/** The store port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_INBOX_STORE_PORT_PROVIDER: Provider = {
  provide: SupportInboxStorePort,
  useClass: MongoSupportInboxStoreAdapter,
};
