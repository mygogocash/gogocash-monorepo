import 'reflect-metadata';
import { Global, Module } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AnalyticsService } from '../analytics/analytics.service';
import { InvolveModule } from '../involve/involve.module';
import { InvolveService } from '../involve/involve.service';
import { Offer } from '../offer/schemas/offer.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { CommissionsXtraSyncService } from './commissions-xtra-sync.service';
import { ExploreService } from './explore.service';
import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';
import { InvolveXtraModule } from './involve-xtra.module';
import { InvolveXtraPort } from './involve-xtra.port';
import { InvolveCampaign } from './schemas/involve-campaign.schema';
import { InvolveShop } from './schemas/involve-shop.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

type StubModel = {
  modelName: string;
  countDocuments: jest.Mock;
  findOne: jest.Mock;
};

function fakeConnection() {
  const models: Record<string, StubModel> = {};
  return {
    models,
    model(name: string): StubModel {
      models[name] ??= {
        modelName: name,
        countDocuments: jest.fn(() => ({
          exec: async () => 0,
        })),
        findOne: jest.fn(() => ({
          select: () => ({
            lean: () => ({
              exec: async () => null,
            }),
          }),
        })),
      };
      return models[name];
    },
  };
}

/**
 * Compile the real `InvolveXtraModule` with distinct model stand-ins carrying
 * `modelName`, so dropping the port provider/export or swapping any injected
 * model token fails here directly.
 */
describe('InvolveXtraModule DI compilation (#6398 Part 8)', () => {
  it('resolves InvolveXtraPort, both services, and wires each model by name', async () => {
    const connection = fakeConnection();

    @Global()
    @Module({
      providers: [
        { provide: getConnectionToken(), useValue: connection },
        {
          provide: AnalyticsService,
          useValue: { capture: async () => undefined },
        },
      ],
      exports: [getConnectionToken(), AnalyticsService],
    })
    class GlobalBootStandIns {}

    @Module({
      providers: [{ provide: InvolveService, useValue: {} }],
      exports: [InvolveService],
    })
    class FakeInvolveModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        GlobalBootStandIns,
        AdminGuardAccountsModule,
        InvolveXtraModule,
      ],
    })
      .overrideModule(InvolveModule)
      .useModule(FakeInvolveModule)
      .compile();

    try {
      const port = moduleRef.get(InvolveXtraPort);
      expect(port).toBeInstanceOf(MongoInvolveXtraAdapter);
      expect(moduleRef.get(ExploreService)).toBeInstanceOf(ExploreService);
      expect(moduleRef.get(CommissionsXtraSyncService)).toBeInstanceOf(
        CommissionsXtraSyncService,
      );

      const adapter = port as unknown as {
        shopModel: StubModel;
        campaignModel: StubModel;
        offerModel: StubModel;
        feeRateModel?: StubModel;
      };
      expect(adapter.shopModel.modelName).toBe(InvolveShop.name);
      expect(adapter.campaignModel.modelName).toBe(InvolveCampaign.name);
      expect(adapter.offerModel.modelName).toBe(Offer.name);
      expect(adapter.feeRateModel?.modelName).toBe(FeeRate.name);

      await port.countShops({});
      expect(
        connection.models[InvolveShop.name].countDocuments,
      ).toHaveBeenCalledTimes(1);
      expect(
        connection.models[InvolveCampaign.name].countDocuments,
      ).not.toHaveBeenCalled();

      await port.countCampaigns({});
      expect(
        connection.models[InvolveCampaign.name].countDocuments,
      ).toHaveBeenCalledTimes(1);

      await port.resolveOfferObjectId({});
      expect(connection.models[Offer.name].findOne).toHaveBeenCalledTimes(1);
      expect(connection.models[FeeRate.name].findOne).not.toHaveBeenCalled();

      await port.readSystemFeePercent();
      expect(connection.models[FeeRate.name].findOne).toHaveBeenCalledTimes(1);
    } finally {
      await moduleRef.close();
    }
  });
});
