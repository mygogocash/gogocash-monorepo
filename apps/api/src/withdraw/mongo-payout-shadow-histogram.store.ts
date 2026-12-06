import { Injectable, Logger } from '@nestjs/common';

import { PayoutShadowHistogramStorePort } from './payout-shadow-histogram.port';
import {
  isPersistableShadowHit,
  PAYOUT_SHADOW_TTL_MS,
  PayoutShadowHistogramStore,
  PayoutShadowRejectionHit,
  shadowRejectionKey,
  utcDay,
} from './payout-shadow-histogram.store';

@Injectable()
export class MongoPayoutShadowHistogramStore implements PayoutShadowHistogramStore {
  private readonly logger = new Logger(MongoPayoutShadowHistogramStore.name);

  constructor(private readonly port: PayoutShadowHistogramStorePort) {}

  async record(
    hit: PayoutShadowRejectionHit,
    at: Date = new Date(),
  ): Promise<void> {
    if (!isPersistableShadowHit(hit)) return;
    const day = utcDay(at);
    const _id = shadowRejectionKey(day, hit);
    await this.port.countRejection(
      { _id, day, dto: hit.dto, field: hit.field, reason: hit.reason },
      at,
      new Date(at.getTime() + PAYOUT_SHADOW_TTL_MS),
    );
  }

  async ensureIndexes(): Promise<void> {
    try {
      await this.port.ensureIndexes();
    } catch (error) {
      this.logger.warn(
        `payout-shadow TTL index skipped: ${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }
}
