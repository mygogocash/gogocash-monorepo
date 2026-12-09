import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  MongoPdpaGatherAdapter,
  PDPA_GATHER_PORT_PROVIDER,
} from './pdpa-gather.mongo.adapter';
import { PdpaGatherPort } from './pdpa-gather.port';
import { PostgresPdpaGatherAdapter } from './pdpa-gather.postgres.adapter';
import { PdpaModule } from './pdpa.module';

const MODEL_NAMES = [
  'User',
  'UserMyCashback',
  'WithdrawMethod',
  'Withdraw',
  'FavoriteOffer',
  'MissionOrder',
  'Point',
  'SocialReward',
  'Deeplink',
  'AffiliateMintReservation',
  'GototrackActivationEvent',
  'GototrackUserSettings',
  'TermsAcceptance',
  'TermsDecision',
  'Membership',
  'GoGoPassEnrollmentPermit',
  'SpendWallet',
  'SpendCategory',
  'SpendTx',
  'CommerceOrder',
] as const;

describe('PdpaGatherPort Nest wiring', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  it('PdpaModule imports DataAccessModule and exposes PDPA_GATHER_PORT_PROVIDER', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, PdpaModule) as
        unknown[] | undefined) ?? [];
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PdpaModule) as
        unknown[] | undefined) ?? [];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(PDPA_GATHER_PORT_PROVIDER);
  });

  it('resolves MongoPdpaGatherAdapter by default when models are provided', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    let moduleRef: TestingModule | undefined;
    try {
      moduleRef = await Test.createTestingModule({
        providers: [
          PDPA_GATHER_PORT_PROVIDER,
          ...MODEL_NAMES.map((name) => ({
            provide: getModelToken(name),
            useValue: {},
          })),
        ],
      }).compile();
      expect(moduleRef.get(PdpaGatherPort)).toBeInstanceOf(
        MongoPdpaGatherAdapter,
      );
    } finally {
      if (moduleRef) await moduleRef.close();
    }
  });

  it('fails closed when DATA_STORE is mongodb and required Mongoose models are missing', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    await expect(
      Test.createTestingModule({
        providers: [PDPA_GATHER_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(
      'MongoPdpaGatherAdapter requires Mongoose models when DATA_STORE is mongodb',
    );
  });

  it('resolves PostgresPdpaGatherAdapter when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const fakePool = { query: jest.fn(), end: jest.fn() } as unknown as Pool;
    let pgRef: TestingModule | undefined;

    try {
      pgRef = await Test.createTestingModule({
        providers: [
          PDPA_GATHER_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: fakePool },
        ],
      }).compile();
      expect(pgRef.get(PdpaGatherPort)).toBeInstanceOf(
        PostgresPdpaGatherAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            PDPA_GATHER_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (pgRef) await pgRef.close();
    }
  });
});
