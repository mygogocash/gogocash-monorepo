import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';

import {
  AttributionEvent,
  AttributionEventSchema,
} from './schemas/attribution-event.schema';
import {
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';
import { MongoSponsorAttributionAdapter } from './sponsor-attribution.mongo.adapter';
import { SponsorAttributionPort } from './sponsor-attribution.port';
import { PostgresSponsorAttributionAdapter } from './sponsor-attribution.postgres.adapter';
import { SponsorAttributionService } from './sponsor-attribution.service';

/**
 * Leaf module for confirmed-CPA observation (#2464).
 *
 * Kept separate from SponsorModule so InvolveModule can import the observer
 * without pulling AffiliateModule (and closing Involve → Sponsor → Affiliate →
 * Optimise → Involve into a TDZ cycle at module evaluation time).
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: AttributionEvent.name, schema: AttributionEventSchema },
      { name: SponsorCampaign.name, schema: SponsorCampaignSchema },
    ]),
  ],
  providers: [
    ...createStorePortProvider(
      SponsorAttributionPort,
      MongoSponsorAttributionAdapter,
      (pool) => new PostgresSponsorAttributionAdapter(pool),
    ),
    SponsorAttributionService,
  ],
  exports: [SponsorAttributionService],
})
export class SponsorAttributionModule {}
