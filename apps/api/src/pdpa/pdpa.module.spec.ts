import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { MongoPdpaConsentAdapter } from './pdpa-consent.mongo.adapter';
import { PdpaConsentPort } from './pdpa-consent.port';
import { PostgresPdpaConsentAdapter } from './pdpa-consent.postgres.adapter';
import { MongoPdpaExportAdapter } from './pdpa-export.mongo.adapter';
import { PdpaExportPort } from './pdpa-export.port';
import { PostgresPdpaExportAdapter } from './pdpa-export.postgres.adapter';
import {
  MongoPdpaGatherAdapter,
  PDPA_GATHER_PORT_PROVIDER,
} from './pdpa-gather.mongo.adapter';
import { PdpaGatherPort } from './pdpa-gather.port';
import { PdpaGatherService } from './pdpa-gather.service';
import { PdpaModule } from './pdpa.module';
import { DataExportClaim } from './schemas/data-export-claim.schema';
import { DataExportRequest } from './schemas/data-export-request.schema';
import { PdpaConsent } from './schemas/pdpa-consent.schema';

const MEMBER = '665f0c0ffee0000000006399';

function extractPortProviders(port: unknown, mongoClass: unknown): Provider[] {
  const providers =
    (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PdpaModule) as
      Provider[] | undefined) ?? [];
  return providers.filter(
    (provider) =>
      provider === mongoClass ||
      (typeof provider === 'object' &&
        provider !== null &&
        'provide' in provider &&
        provider.provide === port),
  );
}

/**
 * #6399 Part 3. Nest builds PdpaConsentService and PdpaExportService only
 * when the module provides their ports. Dropping a provider fails this test.
 */
describe('PdpaModule ports (#6399 Part 3)', () => {
  const prevStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('imports DataAccessModule', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, PdpaModule) as
        unknown[] | undefined) ?? [];
    expect(imports).toContain(DataAccessModule);
  });

  it('provides the consent port and the export port (Mongo default)', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...extractPortProviders(PdpaConsentPort, MongoPdpaConsentAdapter),
        ...extractPortProviders(PdpaExportPort, MongoPdpaExportAdapter),
        { provide: POSTGRES_POOL, useValue: null },
        { provide: getModelToken(PdpaConsent.name), useValue: {} },
        { provide: getModelToken(DataExportRequest.name), useValue: {} },
        { provide: getModelToken(DataExportClaim.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(PdpaConsentPort)).toBeInstanceOf(
        MongoPdpaConsentAdapter,
      );
      expect(moduleRef.get(PdpaExportPort)).toBeInstanceOf(
        MongoPdpaExportAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves PostgresPdpaConsentAdapter and PostgresPdpaExportAdapter when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...extractPortProviders(PdpaConsentPort, MongoPdpaConsentAdapter),
        ...extractPortProviders(PdpaExportPort, MongoPdpaExportAdapter),
        { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        { provide: getModelToken(PdpaConsent.name), useValue: {} },
        { provide: getModelToken(DataExportRequest.name), useValue: {} },
        { provide: getModelToken(DataExportClaim.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(PdpaConsentPort)).toBeInstanceOf(
        PostgresPdpaConsentAdapter,
      );
      expect(moduleRef.get(PdpaExportPort)).toBeInstanceOf(
        PostgresPdpaExportAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    await expect(
      Test.createTestingModule({
        providers: [
          ...extractPortProviders(PdpaConsentPort, MongoPdpaConsentAdapter),
          ...extractPortProviders(PdpaExportPort, MongoPdpaExportAdapter),
          { provide: POSTGRES_POOL, useValue: null },
          { provide: getModelToken(PdpaConsent.name), useValue: {} },
          { provide: getModelToken(DataExportRequest.name), useValue: {} },
          { provide: getModelToken(DataExportClaim.name), useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('provides the gather port (#6399 Part 4)', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PdpaModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(PDPA_GATHER_PORT_PROVIDER);
    expect(providers).toContain(PdpaGatherService);
  });
});

/**
 * #6399 Part 4. Nest builds the gather service on `MongoPdpaGatherAdapter`,
 * and each port method reads its own model: every model token gets a stub
 * that answers with its own name, so two crossed `@InjectModel` tokens, or a
 * `find` and a `findOne` swapped, fail by name.
 */
describe('PdpaGatherPort wiring (#6399 Part 4)', () => {
  const READS: ReadonlyArray<
    [string, (port: PdpaGatherPort) => Promise<unknown>, 'many' | 'one']
  > = [
    ['User', (p) => p.findMember(MEMBER), 'one'],
    ['UserMyCashback', (p) => p.listMyCashbacks([MEMBER]), 'many'],
    ['WithdrawMethod', (p) => p.listWithdrawMethods(MEMBER), 'many'],
    ['Withdraw', (p) => p.listWithdrawals(MEMBER), 'many'],
    ['FavoriteOffer', (p) => p.listFavoriteOffers(MEMBER), 'many'],
    ['MissionOrder', (p) => p.listMissingOrderClaims(MEMBER), 'many'],
    ['Point', (p) => p.listPoints(MEMBER), 'many'],
    ['SocialReward', (p) => p.listSocialRewards(MEMBER), 'many'],
    ['Deeplink', (p) => p.listDeeplinks(MEMBER), 'many'],
    [
      'AffiliateMintReservation',
      (p) => p.listAffiliateMintReservations(MEMBER),
      'many',
    ],
    [
      'GototrackActivationEvent',
      (p) => p.listManualOfferActivations(MEMBER),
      'many',
    ],
    ['GototrackUserSettings', (p) => p.findGototrackSettings(MEMBER), 'one'],
    ['TermsAcceptance', (p) => p.listTermsAcceptances(MEMBER), 'many'],
    ['TermsDecision', (p) => p.listTermsDecisions(MEMBER), 'many'],
    ['Membership', (p) => p.findGoGoPassMembership(MEMBER), 'one'],
    [
      'GoGoPassEnrollmentPermit',
      (p) => p.findGoGoPassEnrollmentPermit(MEMBER),
      'one',
    ],
    ['SpendWallet', (p) => p.listSpendWallets(MEMBER), 'many'],
    ['SpendCategory', (p) => p.listSpendCategories(MEMBER), 'many'],
    ['SpendTx', (p) => p.listSpendTransactions(MEMBER), 'many'],
    ['CommerceOrder', (p) => p.listCommerceOrders(MEMBER), 'many'],
  ];

  /** A model whose `find` answers a list and `findOne` a row, both naming it. */
  const stubModel = (name: string) => {
    const query = (value: unknown) => ({ lean: async () => value });
    return {
      find: () => query([{ model: name, read: 'find' }]),
      findOne: () => query({ model: name, read: 'findOne' }),
    };
  };

  let port: PdpaGatherPort;
  let service: PdpaGatherService;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PDPA_GATHER_PORT_PROVIDER,
        PdpaGatherService,
        ...READS.map(([name]) => ({
          provide: getModelToken(name),
          useValue: stubModel(name),
        })),
      ],
    }).compile();
    port = moduleRef.get(PdpaGatherPort);
    service = moduleRef.get(PdpaGatherService);
    close = () => moduleRef.close();
  });

  afterAll(async () => {
    await close();
  });

  it('builds the service on the MongoDB adapter', () => {
    expect(port).toBeInstanceOf(MongoPdpaGatherAdapter);
    expect(service).toBeInstanceOf(PdpaGatherService);
  });

  it.each(READS)('reads %s through its own model', async (name, read, how) => {
    const row = { model: name, read: how === 'one' ? 'findOne' : 'find' };
    expect(await read(port)).toEqual(how === 'one' ? row : [row]);
  });
});
