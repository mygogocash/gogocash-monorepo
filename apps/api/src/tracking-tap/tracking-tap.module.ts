import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  TrackingTapDropCount,
  TrackingTapDropCountSchema,
} from './schemas/tracking-tap-drop-count.schema';
import { TrackingTap, TrackingTapSchema } from './schemas/tracking-tap.schema';
import { TrackingTapService } from './tracking-tap.service';

/**
 * #2873 — the tracking-tap record. A leaf module (Mongoose only) so every
 * tap path can import it without joining the Sponsor/Affiliate/Involve cycle.
 *
 * Importers: InvolveModule, AffiliateModule, GototrackModule, SponsorModule,
 * OpsAlertModule (#3109 drop counts on the daily email).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TrackingTap.name, schema: TrackingTapSchema },
      { name: TrackingTapDropCount.name, schema: TrackingTapDropCountSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  providers: [TrackingTapService],
  exports: [TrackingTapService],
})
export class TrackingTapModule {}
