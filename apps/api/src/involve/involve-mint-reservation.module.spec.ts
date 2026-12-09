import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { InvolveMintReservationPort } from './involve-mint-reservation.port';
import { PostgresInvolveMintReservationAdapter } from './involve-mint-reservation.postgres.adapter';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { Deeplink } from './schemas/deeplink.schema';

/**
 * #6465 Part 7b: InvolveModule provides the mint reservation port on
 * MongoDB. Nothing injects it until Part 8 moves InvolveService onto it, and
 * CI boots no Nest app against a database, so the wiring is pinned here.
 */
describe('InvolveMintReservationPort wiring (#6465 Part 7b)', () => {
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

  const portProvider = () =>
    metadata(MODULE_METADATA.PROVIDERS).find(
      (provider) =>
        typeof provider === 'object' &&
        provider !== null &&
        (provider as { provide?: unknown }).provide ===
          InvolveMintReservationPort,
    ) as never;

  it('registers DataAccessModule, MongoInvolveMintReservationAdapter, and the store-switched port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      MongoInvolveMintReservationAdapter,
    );
    expect(portProvider()).toEqual(
      expect.objectContaining({
        provide: InvolveMintReservationPort,
        useFactory: expect.any(Function),
      }),
    );
  });

  // #6465 Part 8 (binding review N2): the service takes the port as a
  // required argument, so a later edit cannot make it optional and let the
  // service boot without one. Index 7 follows the catalogue port (6); it was
  // 14 until #6465 Part 11 took the seven model arguments out.
  it('is a required argument of InvolveService, at index 7', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      InvolveService,
    ) as unknown[];

    expect(paramtypes[7]).toBe(InvolveMintReservationPort);
    expect(
      paramtypes.filter((type) => type === InvolveMintReservationPort),
    ).toHaveLength(1);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, InvolveService) ??
        []) as number[],
    ).not.toContain(7);
  });

  it('registers the Deeplink model the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

    expect(tokens).toContain(getModelToken(Deeplink.name));
  });

  it('resolves the port to the Mongo adapter when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    const id = 'f'.repeat(64);
    const reservations = { findOne: jest.fn().mockResolvedValue(null) };
    const deeplinks = { db: { collection: jest.fn(() => reservations) } };
    const moduleRef = await Test.createTestingModule({
      providers: [
        MongoInvolveMintReservationAdapter,
        portProvider(),
        { provide: getModelToken(Deeplink.name), useValue: deeplinks },
      ],
    }).compile();

    const port = moduleRef.get(InvolveMintReservationPort);

    expect(port).toBeInstanceOf(MongoInvolveMintReservationAdapter);
    await expect(port.findById(id)).resolves.toBeNull();
    expect(deeplinks.db.collection).toHaveBeenCalledWith(
      'affiliate_mint_reservations',
    );
    expect(reservations.findOne).toHaveBeenCalledWith({ _id: id });
  });

  it('resolves to PostgresInvolveMintReservationAdapter when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
    const fakePool = { query: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        MongoInvolveMintReservationAdapter,
        portProvider(),
        { provide: POSTGRES_POOL, useValue: fakePool },
        { provide: getModelToken(Deeplink.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(InvolveMintReservationPort)).toBeInstanceOf(
      PostgresInvolveMintReservationAdapter,
    );
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is null', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
    await expect(
      Test.createTestingModule({
        providers: [
          MongoInvolveMintReservationAdapter,
          portProvider(),
          { provide: POSTGRES_POOL, useValue: null },
          { provide: getModelToken(Deeplink.name), useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
