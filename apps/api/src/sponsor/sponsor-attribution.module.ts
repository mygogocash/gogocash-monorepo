import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  AttributionEvent,
  AttributionEventSchema,
} from './schemas/attribution-event.schema';
import {
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';
import { SponsorAttributionService } from './sponsor-attribution.service';
import { SPONSOR_ATTRIBUTION_PORT_PROVIDER } from './sponsor-attribution.mongo.adapter';

/**
 * Leaf module for confirmed-CPA observation (#2464).
 *
 * Kept separate from SponsorModule so InvolveModule can import the observer
 * without pulling AffiliateModule (and closing Involve → Sponsor → Affiliate →
 * Optimise → Involve into a TDZ cycle at module evaluation time).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AttributionEvent.name, schema: AttributionEventSchema },
      { name: SponsorCampaign.name, schema: SponsorCampaignSchema },
    ]),
  ],
  providers: [SPONSOR_ATTRIBUTION_PORT_PROVIDER, SponsorAttributionService],
  exports: [SponsorAttributionService],
})
export class SponsorAttributionModule {}
