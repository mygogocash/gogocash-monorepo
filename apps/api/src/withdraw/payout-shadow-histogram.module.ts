import { Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { DataAccessModule } from 'src/data-access/data-access.module';

import { MongoPayoutShadowHistogramStore } from './mongo-payout-shadow-histogram.store';
import { PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER } from './payout-shadow-histogram.mongo.adapter';
import { setPayoutShadowHistogramStore } from './payout-shadow-histogram.store';

/**
 * Installs the histogram so shadow rejects survive Railway log
 * retention. Tests leave NODE_ENV=test so unit specs stay isolated.
 */
@Module({
  imports: [DataAccessModule],
  providers: [
    PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
    MongoPayoutShadowHistogramStore,
  ],
  exports: [MongoPayoutShadowHistogramStore],
})
export class PayoutShadowHistogramModule
  implements OnModuleInit, OnModuleDestroy
{
  constructor(private readonly store: MongoPayoutShadowHistogramStore) {}

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.store.ensureIndexes();
    setPayoutShadowHistogramStore(this.store);
  }

  onModuleDestroy(): void {
    setPayoutShadowHistogramStore(undefined);
  }
}
