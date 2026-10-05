import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

import type {
  PayoutIdentifierField,
  PayoutIdentifierReason,
} from '@gogocash/contracts';

import {
  PAYOUT_SHADOW_DAY_FIELD_REASON_INDEX,
  PAYOUT_SHADOW_TTL_INDEX,
} from './payout-shadow-histogram.indexes';
import {
  isPersistableShadowHit,
  PAYOUT_SHADOW_COLLECTION,
  PAYOUT_SHADOW_TTL_MS,
  PayoutShadowHistogramStore,
  PayoutShadowRejectionHit,
  shadowRejectionKey,
  utcDay,
} from './payout-shadow-histogram.store';

type ShadowDoc = {
  _id: string;
  day: string;
  dto: string;
  field: PayoutIdentifierField;
  reason: PayoutIdentifierReason;
  count: number;
  updatedAt: Date;
  expiresAt: Date;
};

@Injectable()
export class MongoPayoutShadowHistogramStore implements PayoutShadowHistogramStore {
  private readonly logger = new Logger(MongoPayoutShadowHistogramStore.name);

  constructor(@InjectConnection() private readonly connection: Connection) {}

  async record(
    hit: PayoutShadowRejectionHit,
    at: Date = new Date(),
  ): Promise<void> {
    if (!isPersistableShadowHit(hit)) return;
    const day = utcDay(at);
    const _id = shadowRejectionKey(day, hit);
    await this.col().updateOne(
      { _id },
      {
        $inc: { count: 1 },
        $set: {
          updatedAt: at,
          expiresAt: new Date(at.getTime() + PAYOUT_SHADOW_TTL_MS),
        },
        $setOnInsert: {
          day,
          dto: hit.dto,
          field: hit.field,
          reason: hit.reason,
        },
      },
      { maxTimeMS: 2_000, upsert: true },
    );
  }

  async ensureIndexes(): Promise<void> {
    try {
      // `.collection(<const>)` rather than col(), so the index diff (#3044)
      // resolves these calls statically. It is the same collection.
      const collection = this.connection.collection(PAYOUT_SHADOW_COLLECTION);
      await collection.createIndex(
        { ...PAYOUT_SHADOW_TTL_INDEX.key },
        { expireAfterSeconds: PAYOUT_SHADOW_TTL_INDEX.expireAfterSeconds },
      );
      await collection.createIndex({
        ...PAYOUT_SHADOW_DAY_FIELD_REASON_INDEX.key,
      });
    } catch (error) {
      this.logger.warn(
        `payout-shadow TTL index skipped: ${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }

  private col() {
    return this.connection.collection<ShadowDoc>(PAYOUT_SHADOW_COLLECTION);
  }
}
