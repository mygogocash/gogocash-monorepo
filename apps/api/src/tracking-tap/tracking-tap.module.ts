import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { TrackingTap, TrackingTapSchema } from './schemas/tracking-tap.schema';
import { TRACKING_TAP_DROP_COUNT_PORT_PROVIDER } from './tracking-tap-drop-count.mongo.adapter';
import { TrackingTapMemberDataService } from './tracking-tap-member-data.service';
import { TRACKING_TAP_PORT_PROVIDER } from './tracking-tap.mongo.adapter';
import { TrackingTapService } from './tracking-tap.service';

/**
 * #2873 — the tracking-tap record. A leaf module (Mongoose only) so every
 * tap path can import it without joining the Sponsor/Affiliate/Involve cycle.
 *
 * Importers: InvolveModule, AffiliateModule, GototrackModule, SponsorModule
 * (the recorder), and UserModule and PdpaModule (the member's rows for PDPA
 * erasure and export, through TrackingTapMemberDataService).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TrackingTap.name, schema: TrackingTapSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  providers: [
    TRACKING_TAP_PORT_PROVIDER,
    TRACKING_TAP_DROP_COUNT_PORT_PROVIDER,
    TrackingTapService,
    TrackingTapMemberDataService,
  ],
  exports: [TrackingTapService, TrackingTapMemberDataService],
})
export class TrackingTapModule {}
