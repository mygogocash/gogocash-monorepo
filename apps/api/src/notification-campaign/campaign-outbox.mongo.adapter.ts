import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  CampaignOutboxPort,
  type CampaignOutboxClaim,
  type CampaignOutboxRow,
  type CampaignOutboxWrite,
} from './campaign-outbox.port';
import {
  CampaignOutbox,
  type CampaignOutboxDocument,
} from './schemas/campaign-outbox.schema';

/**
 * `CampaignOutboxPort` on MongoDB, the `campaign_outbox` collection. The
 * claim, the writes after it and the retention delete are the ones
 * `CampaignOutboxConsumerService` sent itself before the move, argument for
 * argument. None is awaited through `.exec()`: a Mongoose query is awaited as
 * it was. The clock is never read here: every date comes in as an argument.
 */
@Injectable()
export class MongoCampaignOutboxAdapter extends CampaignOutboxPort {
  constructor(
    @InjectModel(CampaignOutbox.name)
    private readonly model: Model<CampaignOutboxDocument>,
  ) {
    super();
  }

  async claimNext(
    claim: CampaignOutboxClaim,
  ): Promise<CampaignOutboxRow | null> {
    const leased = await this.model.findOneAndUpdate(
      {
        $or: [
          { status: 'retryable', available_at: { $lte: claim.now } },
          // A row whose lease expired: the previous drain died mid-batch. Safe
          // to re-lease because the recipient claim is per (campaign, member)
          // and is never released, so the replay re-sends nothing.
          { status: 'leased', lease_expires_at: { $lte: claim.now } },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: claim.leaseToken,
          lease_expires_at: claim.leaseExpiresAt,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { available_at: 1 } },
    );
    if (!leased) return null;
    // The claim answers a hydrated document (the schema's casts and defaults
    // apply). Its plain form keeps empty objects, as the document did.
    return leased.toObject({ minimize: false }) as unknown as CampaignOutboxRow;
  }

  async complete(
    id: Types.ObjectId,
    leaseToken: string,
    done: { readonly at: Date; readonly dispatched: number },
  ): Promise<CampaignOutboxWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'completed',
          completed_at: done.at,
          dispatched: done.dispatched,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  async parkUntil(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<CampaignOutboxWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          available_at: availableAt,
        },
        $inc: { attempts: -1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  async settle(
    id: Types.ObjectId,
    leaseToken: string,
    status: 'completed' | 'quarantined',
    settle: { readonly at: Date; readonly errorClass?: string },
  ): Promise<CampaignOutboxWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status,
          completed_at: settle.at,
          ...(settle.errorClass ? { error_class: settle.errorClass } : {}),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  async pruneCompleted(cutoff: Date): Promise<number> {
    const result = await this.model.deleteMany({
      status: 'completed',
      completed_at: { $lte: cutoff },
    });
    return result?.deletedCount ?? 0;
  }
}

function applied(result: { matchedCount?: number }): CampaignOutboxWrite {
  return result?.matchedCount === 1 ? 'applied' : 'lost';
}

/** The campaign outbox port, on MongoDB, for a module's providers. */
export const CAMPAIGN_OUTBOX_PORT_PROVIDER: Provider = {
  provide: CampaignOutboxPort,
  useClass: MongoCampaignOutboxAdapter,
};
