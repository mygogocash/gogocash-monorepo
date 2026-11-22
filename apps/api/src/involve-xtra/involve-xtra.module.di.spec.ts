import { Module } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { AnalyticsService } from '../analytics/analytics.service';
import { InvolveService } from '../involve/involve.service';
import { CommissionsXtraSyncService } from './commissions-xtra-sync.service';
import { ExploreService } from './explore.service';
import {
  INVOLVE_XTRA_PORT_PROVIDER,
  MongoInvolveXtraAdapter,
} from './involve-xtra.mongo.adapter';
import { InvolveXtraPort } from './involve-xtra.port';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from './schemas/involve-campaign.schema';
import { InvolveShop, InvolveShopSchema } from './schemas/involve-shop.schema';
import { MongooseModule } from '@nestjs/mongoose';

/**
 * Compile the port and both services without the admin/sync HTTP graph so the
 * test never needs DatabaseConnection or AuthAdminGuard.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  providers: [
    INVOLVE_XTRA_PORT_PROVIDER,
    ExploreService,
    CommissionsXtraSyncService,
    { provide: InvolveService, useValue: {} },
    { provide: AnalyticsService, useValue: { capture: async () => undefined } },
  ],
  exports: [InvolveXtraPort, ExploreService, CommissionsXtraSyncService],
})
class InvolveXtraCoreModule {}

describe('InvolveXtraModule DI compilation (#6398 Part 8)', () => {
  it('resolves InvolveXtraPort and both services without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [InvolveXtraCoreModule],
    })
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .overrideProvider(getModelToken(FeeRate.name))
      .useValue({})
      .compile();
    try {
      expect(moduleRef.get(InvolveXtraPort)).toBeInstanceOf(
        MongoInvolveXtraAdapter,
      );
      expect(moduleRef.get(ExploreService)).toBeInstanceOf(ExploreService);
      expect(moduleRef.get(CommissionsXtraSyncService)).toBeInstanceOf(
        CommissionsXtraSyncService,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
