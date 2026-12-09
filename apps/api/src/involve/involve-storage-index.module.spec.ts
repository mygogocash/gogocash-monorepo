import 'reflect-metadata';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { Category } from 'src/offer/schemas/category.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { User } from 'src/user/schemas/user.schema';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from '../offer/schemas/offer.schema';

import { INVOLVE_CLICK_WRITE_PORT_PROVIDER } from './involve-click-write.mongo.adapter';
import { INVOLVE_READ_PORT_PROVIDER } from './involve-read.mongo.adapter';
import {
  INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
  MongoInvolveStorageIndexAdapter,
} from './involve-storage-index.mongo.adapter';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';
import { InvolveStorageIndexPort } from './involve-storage-index.port';
import { PostgresInvolveStorageIndexAdapter } from './involve-storage-index.postgres.adapter';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { Deeplink } from './schemas/deeplink.schema';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { INVOLVE_MINT_RESERVATION_PORT_PROVIDER } from './involve-mint-reservation.mongo.adapter';
import { INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER } from './involve-catalogue-sync.mongo.adapter';
import { INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER } from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';

/**
 * #6465 Part 3: InvolveModule provides the storage-index port that
 * InvolveService injects, non-optionally. CI boots no Nest app against a
 * database, so the wiring is pinned here.
 */
describe('InvolveStorageIndexPort wiring (#6465 Part 3)', () => {
  const savedStore = process.env.DATA_STORE;
  const savedPgUrl = process.env.POSTGRES_URL;
  const savedProdEnabled = process.env.POSTGRES_PRODUCTION_ENABLED;

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
    if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedPgUrl;
    if (savedProdEnabled === undefined) {
      delete process.env.POSTGRES_PRODUCTION_ENABLED;
    } else {
      process.env.POSTGRES_PRODUCTION_ENABLED = savedProdEnabled;
    }
  });

  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  it('lists the storage-index port factory provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
    );
    expect(INVOLVE_STORAGE_INDEX_PORT_PROVIDER).toMatchObject({
      provide: InvolveStorageIndexPort,
    });
  });

  it('resolves PostgresInvolveStorageIndexAdapter without Mongo models when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_PRODUCTION_ENABLED = '1';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full&channel_binding=require';

    const moduleRef = await Test.createTestingModule({
      providers: [INVOLVE_STORAGE_INDEX_PORT_PROVIDER],
    }).compile();

    try {
      const adapter = moduleRef.get(InvolveStorageIndexPort);
      expect(adapter).toBeInstanceOf(PostgresInvolveStorageIndexAdapter);
      await expect(
        adapter.ensureMintReservationRetentionIndex(),
      ).resolves.toEqual({ failedLegacyDrops: 0 });
      await expect(adapter.ensureDestinationIdentityIndex()).resolves.toBe(
        'ready',
      );
      await expect(adapter.hasDestinationIdentityIndex()).resolves.toBe(true);
    } finally {
      await moduleRef.close();
    }
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
  });

  describe('InvolveService resolved with the real adapter over one stub per model', () => {
    const calls = () => {
      const events = { createIndex: jest.fn().mockResolvedValue('events') };
      const reservations = {
        createIndex: jest.fn().mockResolvedValue('reservations'),
        dropIndex: jest.fn().mockResolvedValue(undefined),
      };
      const offers = {
        collection: {
          createIndex: jest.fn().mockResolvedValue('offers'),
        },
      };
      const deeplinks = {
        aggregate: jest.fn().mockResolvedValue([]),
        collection: {
          createIndex: jest.fn().mockResolvedValue('deeplinks'),
          indexes: jest.fn().mockResolvedValue([]),
        },
        db: {
          collection: jest.fn((name: string) =>
            name === 'gogosense_activation_events' ? events : reservations,
          ),
        },
      };
      return { events, reservations, offers, deeplinks };
    };

    async function resolve(stubs: ReturnType<typeof calls>) {
      const moduleRef = await Test.createTestingModule({
        providers: [
          InvolveService,
          // #6398 Part 7a: InvolveService takes the catalogue port.
          AFFILIATE_CATALOGUE_PORT_PROVIDER,
          // #6465 Part 8: InvolveService takes the mint reservation port.
          INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
          INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
          // #6465 Part 11: and the tracking-hop writes.
          INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
          {
            provide: getModelToken(InvolveTrackingLivenessRun.name),
            useValue: {},
          },
          INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
          INVOLVE_READ_PORT_PROVIDER,
          INVOLVE_CLICK_WRITE_PORT_PROVIDER,
          USER_READ_PORT_PROVIDER,
          { provide: CACHE_MANAGER, useValue: {} },
          { provide: getModelToken(Offer.name), useValue: stubs.offers },
          { provide: getModelToken(Brand.name), useValue: {} },
          { provide: getModelToken(PartnerFeedBaseline.name), useValue: {} },
          { provide: getModelToken(Deeplink.name), useValue: stubs.deeplinks },
          // A distinct stub for every other model, so a token crossed with
          // one of the two above fails a test by name.
          { provide: getModelToken(User.name), useValue: { who: 'user' } },
          {
            provide: getModelToken(Category.name),
            useValue: { who: 'category' },
          },
          {
            provide: getModelToken(Conversion.name),
            useValue: { who: 'conversion' },
          },
          { provide: getModelToken(FeeRate.name), useValue: { who: 'rate' } },
          {
            provide: getModelToken(InvolveShop.name),
            useValue: { who: 'shop' },
          },
          { provide: CategoryIntegrityService, useValue: {} },
        ],
      }).compile();
      return moduleRef;
    }

    it('resolves the service and the port without a database', async () => {
      const moduleRef = await resolve(calls());
      try {
        expect(moduleRef.get(InvolveStorageIndexPort)).toBeInstanceOf(
          MongoInvolveStorageIndexAdapter,
        );
        expect(moduleRef.get(InvolveService)).toBeInstanceOf(InvolveService);
      } finally {
        await moduleRef.close();
      }
    });

    it('creates the manual provider identity index on the Offer model and on no other', async () => {
      const stubs = calls();
      const moduleRef = await resolve(stubs);
      try {
        await moduleRef.get(InvolveService).ensureManualProviderIdentityIndex();

        expect(stubs.offers.collection.createIndex).toHaveBeenCalledTimes(1);
        expect(stubs.deeplinks.collection.createIndex).not.toHaveBeenCalled();
        expect(stubs.deeplinks.aggregate).not.toHaveBeenCalled();
        expect(stubs.deeplinks.db.collection).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it('checks and creates the destination identity index on the Deeplink model and on no other', async () => {
      const stubs = calls();
      const moduleRef = await resolve(stubs);
      try {
        await moduleRef.get(InvolveService).ensureDestinationIdentityIndex();

        expect(stubs.deeplinks.aggregate).toHaveBeenCalledTimes(1);
        expect(stubs.deeplinks.collection.createIndex).toHaveBeenCalledTimes(1);
        expect(stubs.offers.collection.createIndex).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });

    it('reaches the activation-event and reservation collections by name through the Deeplink connection', async () => {
      const stubs = calls();
      const moduleRef = await resolve(stubs);
      try {
        const service = moduleRef.get(InvolveService);
        await service.ensureManualActivationRetentionIndex();
        await service.ensureMintReservationRetentionIndex();
        await service.ensureStuckReservationSweepIndex();

        expect(stubs.deeplinks.db.collection.mock.calls).toEqual([
          ['gogosense_activation_events'],
          ['affiliate_mint_reservations'],
          ['affiliate_mint_reservations'],
        ]);
        expect(stubs.events.createIndex).toHaveBeenCalledTimes(1);
        expect(stubs.reservations.createIndex).toHaveBeenCalledTimes(2);
        expect(stubs.offers.collection.createIndex).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    });
  });
});
