import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { TrackingTap, TrackingTapSchema } from './schemas/tracking-tap.schema';
import { MongoTrackingTapDropCountAdapter } from './tracking-tap-drop-count.mongo.adapter';
import { TrackingTapDropCountPort } from './tracking-tap-drop-count.port';
import { PostgresTrackingTapDropCountAdapter } from './tracking-tap-drop-count.postgres.adapter';
import { TrackingTapMemberDataService } from './tracking-tap-member-data.service';
import { MongoTrackingTapAdapter } from './tracking-tap.mongo.adapter';
import { TrackingTapPort } from './tracking-tap.port';
import { PostgresTrackingTapAdapter } from './tracking-tap.postgres.adapter';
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
    DataAccessModule,
    MongooseModule.forFeature([
      { name: TrackingTap.name, schema: TrackingTapSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  providers: [
    ...createStorePortProvider(
      TrackingTapPort,
      MongoTrackingTapAdapter,
      (pool) => new PostgresTrackingTapAdapter(pool),
    ),
    ...createStorePortProvider(
      TrackingTapDropCountPort,
      MongoTrackingTapDropCountAdapter,
      (pool) => new PostgresTrackingTapDropCountAdapter(pool),
    ),
    TrackingTapService,
    TrackingTapMemberDataService,
  ],
  exports: [TrackingTapService, TrackingTapMemberDataService],
})
export class TrackingTapModule {}
