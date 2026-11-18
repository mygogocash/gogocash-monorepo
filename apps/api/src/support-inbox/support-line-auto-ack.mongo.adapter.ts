import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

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
  SupportLineAutoAckPort,
  type InsertLineAutoAckResult,
  type LineAckClaim,
  type LineAckRelease,
  type LineAckThread,
  type NewLineAutoAck,
} from './support-line-auto-ack.port';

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

/**
 * `SupportLineAutoAckPort` on MongoDB, the `support_threads` and
 * `support_messages` collections, and the `users` collection for the member's
 * language (#6468 Part 6). Each method sends the command
 * `SupportInboxService` sent before the move, call for call: the same filters
 * and key order, the same updates, a hydrated thread read and a lean member
 * read with its projection, and no `.exec()`. Ids cross the port as hex; the
 * driver still sees `ObjectId`s. A store failure is left to throw. Nothing
 * here logs.
 *
 * The user module owns `User`. The support inbox reads it here, in its own
 * adapter, and no named exception is needed (#6402, 18 Nov 2026).
 */
@Injectable()
export class MongoSupportLineAutoAckAdapter extends SupportLineAutoAckPort {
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

  async findLineThread(channelUserId: string): Promise<LineAckThread | null> {
    // A hydrated read, as the service made it: the schema's default turns a
    // field the stored row lacks into null, which is what the service saw.
    const thread = await this.threads.findOne({
      channel: 'line_oa',
      channel_user_id: channelUserId,
    });
    if (!thread) return null;
    return {
      _id: String(thread._id),
      // A hydrated document reads a value that is not a time (text that does
      // not cast) as undefined, and the service claimed against none then.
      last_auto_ack_at: thread.last_auto_ack_at ?? null,
      gogocash_user_id: thread.gogocash_user_id
        ? String(thread.gogocash_user_id)
        : null,
    };
  }

  async claimAckSlot(claim: LineAckClaim): Promise<boolean> {
    const claimed = await this.threads.updateOne(
      {
        _id: new Types.ObjectId(claim.threadId),
        last_auto_ack_at: claim.previous,
      },
      { $set: { last_auto_ack_at: claim.now } },
    );
    return Boolean(claimed.matchedCount);
  }

  async releaseAckSlot(release: LineAckRelease): Promise<void> {
    await this.threads.updateOne(
      {
        _id: new Types.ObjectId(release.threadId),
        last_auto_ack_at: release.claimedAt,
      },
      { $set: { last_auto_ack_at: release.previous } },
    );
  }

  async findMemberLocale(memberId: string): Promise<string | null> {
    const user = await this.users
      .findById(new Types.ObjectId(memberId))
      .select({ locale: 1 })
      .lean();
    const locale: unknown = user?.locale;
    return typeof locale === 'string' ? locale : null;
  }

  async insertAck(ack: NewLineAutoAck): Promise<InsertLineAutoAckResult> {
    try {
      await this.messages.create({
        thread_id: new Types.ObjectId(ack.threadId),
        channel: 'line_oa',
        provider_message_id: ack.providerMessageId,
        direction: 'outbound',
        body: ack.body,
        sent_by_admin_id: null,
        kind: 'auto_reply',
        system_code: 'ack',
        system_vars: { locale: ack.locale, hours: ack.hours },
        delivery_kind: 'line_reply',
        delivery_state: 'sent',
      });
    } catch (error) {
      // Already stored for this inbound message (a replayed ack).
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
    return 'inserted';
  }

  async extendThreadActivity(query: {
    threadId: string;
    at: Date;
    retainUntil: Date;
  }): Promise<boolean> {
    const result = await this.threads.updateOne(
      { _id: new Types.ObjectId(query.threadId) },
      { $max: { last_message_at: query.at, retain_until: query.retainUntil } },
    );
    return Boolean(result.matchedCount);
  }
}

/** The LINE auto-ack port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_LINE_AUTO_ACK_PORT_PROVIDER: Provider = {
  provide: SupportLineAutoAckPort,
  useClass: MongoSupportLineAutoAckAdapter,
};
