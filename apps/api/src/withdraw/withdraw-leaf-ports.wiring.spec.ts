import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { MongoPayoutShadowHistogramStore } from './mongo-payout-shadow-histogram.store';
import {
  MongoPayoutShadowHistogramAdapter,
  PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
} from './payout-shadow-histogram.mongo.adapter';
import { PayoutShadowHistogramModule } from './payout-shadow-histogram.module';
import { PayoutShadowHistogramStorePort } from './payout-shadow-histogram.port';
import { FeeRate } from './schemas/feeRate.schema';
import { StablecoinWithdrawFeeSeed } from './stablecoin-withdraw-fee.seed';
import {
  MongoStablecoinWithdrawFeeSeedAdapter,
  STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
} from './stablecoin-withdraw-fee-seed.mongo.adapter';
import { StablecoinWithdrawFeeSeedPort } from './stablecoin-withdraw-fee-seed.port';
import { fakePayoutShadowHistogramStore } from './testing/fake-payout-shadow-histogram-store';
import { WithdrawModule } from './withdraw.module';

/**
 * #6405 Part 8: the modules provide each Mongo adapter under its port, and
 * the two callers take the port, not the model or the connection.
 */
describe('withdraw leaf ports wiring (#6405 Part 8)', () => {
  it('PayoutShadowHistogramModule provides the Mongo adapter under PayoutShadowHistogramStorePort', () => {
    expect(PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER).toEqual({
      provide: PayoutShadowHistogramStorePort,
      useClass: MongoPayoutShadowHistogramAdapter,
    });
    const providers =
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        PayoutShadowHistogramModule,
      ) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
        MongoPayoutShadowHistogramStore,
      ]),
    );
  });

  it('MongoPayoutShadowHistogramStore takes the port only', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', MongoPayoutShadowHistogramStore),
    ).toEqual([PayoutShadowHistogramStorePort]);
  });

  it('a Nest-built histogram store counts through the adapter on the connection', async () => {
    const fake = fakePayoutShadowHistogramStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
        MongoPayoutShadowHistogramStore,
        { provide: getConnectionToken(), useValue: fake.connection },
      ],
    }).compile();
    expect(moduleRef.get(PayoutShadowHistogramStorePort)).toBeInstanceOf(
      MongoPayoutShadowHistogramAdapter,
    );
    const store = moduleRef.get(MongoPayoutShadowHistogramStore);
    await store.ensureIndexes();
    await store.record(
      { dto: 'CreateWithdrawDto', field: 'bank_name', reason: 'too_long' },
      new Date('2026-08-25T12:00:00.000Z'),
    );
    expect(fake.stored()).toEqual([
      {
        _id: '2026-08-25::CreateWithdrawDto::bank_name::too_long',
        count: 1,
        day: '2026-08-25',
        dto: 'CreateWithdrawDto',
        field: 'bank_name',
        reason: 'too_long',
        updatedAt: new Date('2026-08-25T12:00:00.000Z'),
        expiresAt: new Date('2026-11-23T12:00:00.000Z'),
      },
    ]);
    expect(fake.indexes()).toHaveLength(2);
  });

  it('WithdrawModule provides the seed and its Mongo adapter under StablecoinWithdrawFeeSeedPort', () => {
    expect(STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER).toEqual({
      provide: StablecoinWithdrawFeeSeedPort,
      useClass: MongoStablecoinWithdrawFeeSeedAdapter,
    });
    const providers =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, WithdrawModule) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        StablecoinWithdrawFeeSeed,
        STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
      ]),
    );
  });

  it('StablecoinWithdrawFeeSeed takes the port only, and the adapter the FeeRate model', async () => {
    expect(
      Reflect.getMetadata('design:paramtypes', StablecoinWithdrawFeeSeed),
    ).toEqual([StablecoinWithdrawFeeSeedPort]);
    const feeRateModel = { findOne: jest.fn(), updateOne: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        StablecoinWithdrawFeeSeed,
        STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
        { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
      ],
    }).compile();
    const adapter = moduleRef.get(StablecoinWithdrawFeeSeedPort);
    expect(adapter).toBeInstanceOf(MongoStablecoinWithdrawFeeSeedAdapter);
    expect((adapter as unknown as { feeRateModel: unknown }).feeRateModel).toBe(
      feeRateModel,
    );
  });
});
