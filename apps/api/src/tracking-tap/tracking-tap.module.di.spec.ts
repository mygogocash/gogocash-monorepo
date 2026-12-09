import { Injectable, Module } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';

import { TrackingTap } from './schemas/tracking-tap.schema';
import { MongoTrackingTapDropCountAdapter } from './tracking-tap-drop-count.mongo.adapter';
import { TrackingTapDropCountPort } from './tracking-tap-drop-count.port';
import { PostgresTrackingTapDropCountAdapter } from './tracking-tap-drop-count.postgres.adapter';
import { TrackingTapMemberDataService } from './tracking-tap-member-data.service';
import { MongoTrackingTapAdapter } from './tracking-tap.mongo.adapter';
import { TrackingTapPort } from './tracking-tap.port';
import { PostgresTrackingTapAdapter } from './tracking-tap.postgres.adapter';
import { TrackingTapModule } from './tracking-tap.module';
import { TrackingTapService } from './tracking-tap.service';

/** What UserModule, PdpaModule and the tap front doors do: import the module and inject its two exports. */
@Injectable()
class Consumer {
  constructor(
    readonly taps: TrackingTapService,
    readonly memberData: TrackingTapMemberDataService,
  ) {}
}

@Module({ imports: [TrackingTapModule], providers: [Consumer] })
class ConsumerModule {}

describe('TrackingTapModule DI compilation (#6398)', () => {
  it('resolves both ports to their MongoDB adapters, and both exports for an importing module, without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConsumerModule],
    })
      .overrideProvider(getModelToken(TrackingTap.name))
      .useValue({})
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .compile();
    try {
      const tapModule = moduleRef.select(TrackingTapModule);
      expect(tapModule.get(TrackingTapPort)).toBeInstanceOf(
        MongoTrackingTapAdapter,
      );
      expect(tapModule.get(TrackingTapDropCountPort)).toBeInstanceOf(
        MongoTrackingTapDropCountAdapter,
      );
      const consumer = moduleRef.get(Consumer);
      expect(consumer.taps).toBeInstanceOf(TrackingTapService);
      expect(consumer.memberData).toBeInstanceOf(TrackingTapMemberDataService);
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves TrackingTapPort to PostgresTrackingTapAdapter when DATA_STORE=postgres', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
    const moduleRef = await Test.createTestingModule({
      imports: [TrackingTapModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue({
        query: jest.fn(),
        connect: jest.fn(),
        end: jest.fn().mockResolvedValue(undefined),
      })
      .overrideProvider(getModelToken(TrackingTap.name))
      .useValue({})
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .compile();
    try {
      expect(moduleRef.get(TrackingTapPort)).toBeInstanceOf(
        PostgresTrackingTapAdapter,
      );
      expect(moduleRef.get(TrackingTapDropCountPort)).toBeInstanceOf(
        PostgresTrackingTapDropCountAdapter,
      );
    } finally {
      await moduleRef.close();
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });

  it('fails closed when DATA_STORE=postgres without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
    try {
      await expect(
        Test.createTestingModule({
          imports: [TrackingTapModule],
        })
          .overrideProvider(POSTGRES_POOL)
          .useValue(null)
          .overrideProvider(getModelToken(TrackingTap.name))
          .useValue({})
          .overrideProvider(getModelToken(Offer.name))
          .useValue({})
          .compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });
});
