import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  PartnerEventReceiptPort,
  type PartnerEventReceiptRow,
  type StoredPartnerEventReceipt,
} from './partner-event-receipt.port';
import {
  PartnerEventReceipt,
  type PartnerEventReceiptDocument,
} from './schemas/partner-event-receipt.schema';

/**
 * `PartnerEventReceiptPort` on MongoDB, the `partner_event_receipts`
 * collection. The queries are the ones the ingest and re-attribution services
 * ran themselves before the move.
 */
@Injectable()
export class MongoPartnerEventReceiptAdapter extends PartnerEventReceiptPort {
  constructor(
    @InjectModel(PartnerEventReceipt.name)
    private readonly receiptModel: Model<PartnerEventReceiptDocument>,
  ) {
    super();
  }

  async findByEvent(
    partnerKey: string,
    eventId: string,
  ): Promise<StoredPartnerEventReceipt | null> {
    return (await this.receiptModel
      .findOne({ partner_key: partnerKey, event_id: eventId })
      .lean()) as StoredPartnerEventReceipt | null;
  }

  async countAcceptedLiveSince(
    partnerKey: string,
    since: Date,
  ): Promise<number> {
    return this.receiptModel.countDocuments({
      partner_key: partnerKey,
      credential_env: 'live',
      outcome: 'accepted',
      createdAt: { $gte: since },
    });
  }

  async insert(row: PartnerEventReceiptRow): Promise<'inserted' | 'duplicate'> {
    try {
      await this.receiptModel.create(row);
      return 'inserted';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async findUnlinkedQuarantined(
    provider: string,
    externalUserId: string,
  ): Promise<StoredPartnerEventReceipt[]> {
    return (await this.receiptModel
      .find({
        identity_provider: provider,
        external_user_id: externalUserId,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      })
      .lean()) as StoredPartnerEventReceipt[];
  }

  async acceptUnlinked(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<boolean> {
    const updated = await this.receiptModel.findOneAndUpdate(
      {
        _id: receiptId,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      },
      {
        $set: {
          user_id: userId,
          outcome: 'accepted',
          quarantine_reason: null,
        },
      },
      { returnDocument: 'after' },
    );
    return updated != null;
  }

  async stampUnlinkedUser(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<void> {
    await this.receiptModel.updateOne(
      {
        _id: receiptId,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      },
      { $set: { user_id: userId } },
    );
  }
}

/** The receipts' port, on MongoDB, for a module's providers. */
export const PARTNER_EVENT_RECEIPT_PORT_PROVIDER: Provider = {
  provide: PartnerEventReceiptPort,
  useClass: MongoPartnerEventReceiptAdapter,
};
