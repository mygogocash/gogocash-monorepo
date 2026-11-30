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
import {
  SupportInboxSendPort,
  type SupportClaimRow,
  type SupportPendingClaim,
  type SupportReplyNote,
} from './support-inbox-send.port';

/**
 * `SupportInboxSendPort` on MongoDB (#6468 Part 9a). Each method sends the
 * call `SupportInboxService` sent before the move, and awaits it without
 * `.exec()`. Ids cross the port as hex; the driver still sees an ObjectId.
 * A duplicate key on the claim insert is the named `duplicate` result. Any
 * other store failure is left to throw.
 */

type QueryFilter = Record<string, unknown>;

type ClaimDocument = {
  _id: unknown;
  thread_id: unknown;
  provider_message_id: string;
  provider_retry_key?: string | null;
  direction: string;
  body: string;
  delivery_state?: string | null;
  delivery_kind?: string | null;
};

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

function claimRow(row: ClaimDocument): SupportClaimRow {
  return {
    id: String(row._id),
    threadId: String(row.thread_id),
    providerMessageId: row.provider_message_id,
    providerRetryKey: row.provider_retry_key ?? null,
    direction: row.direction,
    body: row.body,
    deliveryState: (row.delivery_state ??
      null) as SupportClaimRow['deliveryState'],
    deliveryKind: row.delivery_kind ?? null,
  };
}

@Injectable()
export class MongoSupportInboxSendAdapter extends SupportInboxSendPort {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
  ) {
    super();
  }

  async findClaim(
    channel: string,
    providerMessageId: string,
  ): Promise<SupportClaimRow | null> {
    const row = await this.messages.findOne({
      channel,
      provider_message_id: providerMessageId,
    } as QueryFilter);
    return row ? claimRow(row) : null;
  }

  async holdThread(threadId: string, retainUntil: Date): Promise<boolean> {
    const held = await this.threads.updateOne(
      { _id: new Types.ObjectId(threadId) },
      { $max: { retain_until: retainUntil } },
    );
    return held.matchedCount > 0;
  }

  async insertPendingClaim(
    claim: SupportPendingClaim,
  ): Promise<
    { outcome: 'inserted'; row: SupportClaimRow } | { outcome: 'duplicate' }
  > {
    try {
      const row = await this.messages.create({
        thread_id: new Types.ObjectId(claim.threadId),
        channel: claim.channel,
        provider_message_id: claim.providerMessageId,
        direction: 'outbound',
        body: claim.body,
        sent_by_admin_id: claim.actorId,
        kind: 'text',
        delivery_kind: claim.deliveryKind,
        delivery_state: 'pending',
        provider_retry_key: claim.retryKey,
      } as SupportMessage);
      return { outcome: 'inserted', row: claimRow(row) };
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      return { outcome: 'duplicate' };
    }
  }

  async reclaimFailedClaim(input: {
    messageId: string;
    actorId: string;
    retryKey: string | null;
  }): Promise<SupportClaimRow | null> {
    const reclaimed = await this.messages.findOneAndUpdate(
      {
        _id: new Types.ObjectId(input.messageId),
        delivery_state: 'failed',
      },
      {
        $set: {
          delivery_state: 'pending',
          sent_by_admin_id: input.actorId,
          ...(input.retryKey ? { provider_retry_key: input.retryKey } : {}),
        },
      },
      { returnDocument: 'after' },
    );
    return reclaimed ? claimRow(reclaimed) : null;
  }

  async markClaimState(input: {
    messageId: string;
    state: 'sent' | 'failed';
    visibleAt: Date | null;
  }): Promise<void> {
    await this.messages.updateOne(
      { _id: new Types.ObjectId(input.messageId) },
      {
        $set: {
          delivery_state: input.state,
          ...(input.visibleAt ? { createdAt: input.visibleAt } : {}),
        },
      },
      input.visibleAt ? { overwriteImmutable: true } : undefined,
    );
  }

  async noteReplyOnThread(note: SupportReplyNote): Promise<void> {
    const id = new Types.ObjectId(note.threadId);
    await this.threads.updateOne(
      { _id: id },
      {
        $max: {
          last_message_at: note.now,
          retain_until: note.retainUntil,
        },
      },
    );
    await this.threads.updateOne(
      {
        _id: id,
        status: note.status,
        last_inbound_at: note.lastInboundAt,
      } as QueryFilter,
      { $set: { status: 'waiting_customer' } },
    );
  }
}

/** The send port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_INBOX_SEND_PORT_PROVIDER: Provider = {
  provide: SupportInboxSendPort,
  useClass: MongoSupportInboxSendAdapter,
};
