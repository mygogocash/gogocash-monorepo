import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
  MongoInvolveCatalogueSyncAdapter,
} from './involve-catalogue-sync.mongo.adapter';
import { InvolveCatalogueSyncPort } from './involve-catalogue-sync.port';
import { PostgresInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.postgres.adapter';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';

/**
 * #6465 Part 9: InvolveModule provides the catalogue-sync port (MongoDB by default,
 * PostgreSQL when `DATA_STORE=postgres`). InvolveService injects it since Part 10,
 * and CI boots no Nest app against a database, so the wiring is pinned here.
 */
describe('InvolveCatalogueSyncPort wiring (#6465 Part 9)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('registers DataAccessModule and the store-switched port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
    );
    expect(INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER).toEqual(
      expect.objectContaining({
        provide: InvolveCatalogueSyncPort,
        useFactory: expect.any(Function),
      }),
    );
  });

  // #6465 Part 10: the service takes the port as a required argument, so a
  // later edit cannot make it optional and let the service boot without one.
  // Index 8 follows the mint reservation port (7); it was 15 until #6465
  // Part 11 took the seven model arguments out.
  it('is a required argument of InvolveService, at index 8', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      InvolveService,
    ) as unknown[];

    expect(paramtypes[8]).toBe(InvolveCatalogueSyncPort);
    expect(
      paramtypes.filter((type) => type === InvolveCatalogueSyncPort),
    ).toHaveLength(1);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, InvolveService) ??
        []) as number[],
    ).not.toContain(8);
  });

  it('registers the Offer and FeeRate models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(FeeRate.name));
  });

  it('resolves the port with distinct Offer and FeeRate models', async () => {
    const lean = jest.fn().mockResolvedValue(null);
    const offers = { findOne: jest.fn(() => ({ lean })) };
    const feeRates = {
      findOne: () => ({ lean: async () => ({ system: 12 }) }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: offers },
        { provide: getModelToken(FeeRate.name), useValue: feeRates },
      ],
    }).compile();

    const port = moduleRef.get(InvolveCatalogueSyncPort);

    expect(port).toBeInstanceOf(MongoInvolveCatalogueSyncAdapter);
    await expect(port.findImportedOffer(7)).resolves.toBeNull();
    expect(offers.findOne).toHaveBeenCalledWith(
      {
        source: { $in: ['involve', null] },
        $or: [{ offer_id: 7 }, { provider_offer_id: 7 }],
      },
      expect.any(Object),
    );

    const feeSwitch = process.env.PROGRAM_MANUAL_FEE_ENABLED;
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    try {
      await expect(port.manualFeePercent()).resolves.toBe(12);
    } finally {
      if (feeSwitch === undefined)
        delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      else process.env.PROGRAM_MANUAL_FEE_ENABLED = feeSwitch;
    }
  });

  it('resolves to PostgresInvolveCatalogueSyncAdapter when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(FeeRate.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(InvolveCatalogueSyncPort)).toBeInstanceOf(
      PostgresInvolveCatalogueSyncAdapter,
    );
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is null', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    await expect(
      Test.createTestingModule({
        providers: [
          INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
          { provide: getModelToken(Offer.name), useValue: {} },
          { provide: getModelToken(FeeRate.name), useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
