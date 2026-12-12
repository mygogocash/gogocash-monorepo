import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { type Provider } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { NotificationModule } from 'src/notification/notification.module';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { User } from 'src/user/schemas/user.schema';
import { Deeplink } from './schemas/deeplink.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { ProgrammeRulesModule } from 'src/programme-rules/programme-rules.module';
import { SponsorAttributionModule } from 'src/sponsor/sponsor-attribution.module';
import { UserDataModule } from 'src/user/user-data.module';
import { INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER } from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessPort } from './involve-tracking-liveness.port';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { RejectionReasonService } from './rejection-reason.service';
import { FlaggedProgrammeHoldService } from './flagged-programme-hold.service';
import { RejectionReasonNoteMap } from './schemas/rejection-reason-note-map.schema';
import { UnmappedRejectionNote } from './schemas/unmapped-rejection-note.schema';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Test } from '@nestjs/testing';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { UserReadPort } from 'src/user/user-read.port';
import { ConversionIngestPort } from './conversion-ingest.port';
import { ConversionIngestService } from './conversion-ingest.service';
import { MintLedgerRetentionCron } from './mint-ledger-retention.cron';
import { MintLedgerRetentionService } from './mint-ledger-retention.service';
import { MongoInvolveMintQuotaAdapter } from './involve-mint-quota.mongo.adapter';
import { InvolveMintQuotaPort } from './involve-mint-quota.port';
import { PostgresInvolveMintQuotaAdapter } from './involve-mint-quota.postgres.adapter';
import { MongoMintLedgerRetentionAdapter } from './mint-ledger-retention.mongo.adapter';
import { MintLedgerRetentionPort } from './mint-ledger-retention.port';
import { PostgresMintLedgerRetentionAdapter } from './mint-ledger-retention.postgres.adapter';
import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';
import { RejectionReasonPort } from './rejection-reason.port';
import { PostgresRejectionReasonAdapter } from './rejection-reason.postgres.adapter';

/**
 * Boot guard for the models `ConversionIngestService` injects NON-optionally.
 *
 * A missing `forFeature` entry does not fail a unit test — every spec in this
 * directory constructs the service by hand. It fails at Nest bootstrap with
 * UnknownDependenciesException, which in this repo means a Railway health
 * check that never goes green. `User` was added for the #1890 market stamp and
 * is the newest way to get that wrong.
 *
 * Metadata inspection rather than `Test.createTestingModule({ imports: [
 * InvolveModule] })` on purpose: compiling the real module drags in the quest
 * engine, notifications and a live Mongoose connection, which is a slow test
 * that fails for reasons unrelated to wiring.
 */
describe('InvolveModule wiring', () => {
  const registeredModelTokens = (): unknown[] =>
    (
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, InvolveModule) as
        unknown[] | undefined) ?? []
    )
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);

  it.each([
    ['Conversion', Conversion.name],
    ['Offer', Offer.name],
    ['Deeplink', Deeplink.name],
    // #1890 — the market stamp reads `users.market` at ingest. Required, not
    // @Optional(): an unwired optional model would make the stamp silently
    // stop, and the symptom is an empty `?market=VN` ledger that reads as "no
    // earnings yet".
    ['User', User.name],
    ['InvolveTrackingLivenessRun', InvolveTrackingLivenessRun.name],
  ])(
    'registers the %s model, which ConversionIngestService injects non-optionally',
    (_label, modelName) => {
      expect(registeredModelTokens()).toContain(getModelToken(modelName));
    },
  );

  const importedModules = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, InvolveModule) as
      unknown[] | undefined) ?? [];

  // These providers are injected @Optional() into ConversionIngestService, so a
  // dropped import fails SILENTLY at runtime — no boot error, the feature just
  // stops. This assertion is the loud failure the injection style gives up.
  it.each([
    // cashback.tracked postback email
    ['NotificationModule', NotificationModule],
    // The tracking-hop hidden-shop alert (`involve.service.ts`,
    // `involve-tracking-liveness.service.ts`). #1874's attributed-quarantine
    // alert used to depend on this too; it now lives in the daily on-hold
    // digest inside OpsAlertModule itself, but the import stays load-bearing
    // for the hop alert.
    ['OpsAlertModule', OpsAlertModule],
    // #2464 — confirmed-CPA observer. Leaf module only (not SponsorModule) so
    // Involve→Sponsor→Affiliate→Optimise cannot TDZ at module load.
    ['SponsorAttributionModule', SponsorAttributionModule],
  ])('imports %s for an @Optional() ingest dependency', (_label, module) => {
    expect(importedModules()).toContain(module);
  });

  // #6466 Part 8 — ConversionIngestService injects UserReadPort, not
  // optionally, for its member reads; UserDataModule provides it.
  it('imports UserDataModule for the UserReadPort the ingest injects', () => {
    expect(importedModules()).toContain(UserDataModule);
  });

  // #3112 S1 — injected @Optional() into InvolveService for hand-built specs.
  // Unregistered, the short-list guard fails closed and the catalogue sync
  // never hides a dropped programme, which nothing else would notice.
  it('registers the PartnerFeedBaseline model the short-list guard reads', () => {
    expect(registeredModelTokens()).toContain(
      getModelToken(PartnerFeedBaseline.name),
    );
  });

  // #3114: ConversionIngestService reads a member's compensation for an order
  // through WalletAdjustment, injected @Optional(). Unregistered, the hold never
  // happens and a compensated order is paid a second time.
  it('registers the WalletAdjustment model the compensation hold reads', () => {
    expect(registeredModelTokens()).toContain(
      getModelToken(WalletAdjustment.name),
    );
  });

  it('imports AdminActivityModule for tracking liveness mutation audit', () => {
    expect(importedModules()).toContain(AdminActivityModule);
  });

  // #3825 — the unhide go-live gate injects ProgrammeRulesService REQUIRED. A
  // missing import fails Nest bootstrap, so this only pins the wiring on purpose.
  it('imports ProgrammeRulesModule for the tracking liveness go-live gate', () => {
    expect(importedModules()).toContain(ProgrammeRulesModule);
  });

  it('imports DataAccessModule and registers InvolveMintQuotaService and its port so a dropped provider cannot silently skip #2258', () => {
    expect(importedModules()).toContain(DataAccessModule);
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(InvolveMintQuotaService);
    expect(providers).toContain(MongoInvolveMintQuotaAdapter);
    expect(
      providers.some(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          (p as { provide?: unknown }).provide === InvolveMintQuotaPort,
      ),
    ).toBe(true);
    expect(registeredModelTokens()).toContain(getModelToken(Deeplink.name));
  });

  // #3109 (D28): unregistered, nothing fails at boot; mint-ledger rows just
  // keep expiring 90 days after their last write, whatever their orders say.
  it('registers the mint-ledger retention service, its port and its daily run', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        MongoMintLedgerRetentionAdapter,
        MintLedgerRetentionService,
        MintLedgerRetentionCron,
      ]),
    );
    expect(
      providers.some(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          (p as { provide?: unknown }).provide === MintLedgerRetentionPort,
      ),
    ).toBe(true);
    expect(registeredModelTokens()).toEqual(
      expect.arrayContaining([
        getModelToken(Conversion.name),
        getModelToken(User.name),
        getModelToken(Offer.name),
      ]),
    );
  });

  // #3131 — ConversionIngestService injects RejectionReasonService
  // @Optional(), so a dropped provider would silently stop typing rejected
  // orders. The port adapter's two models must stay registered.
  it('registers RejectionReasonService, its port and the adapter models', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    const exported =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, InvolveModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(MongoRejectionReasonAdapter);
    expect(
      providers.some(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          (p as { provide?: unknown }).provide === RejectionReasonPort,
      ),
    ).toBe(true);
    expect(providers).toContain(RejectionReasonService);
    expect(exported).toContain(RejectionReasonService);
    expect(registeredModelTokens()).toEqual(
      expect.arrayContaining([
        getModelToken(UnmappedRejectionNote.name),
        getModelToken(RejectionReasonNoteMap.name),
      ]),
    );
  });

  // #3118 item 5: ConversionIngestService injects FlaggedProgrammeHoldService
  // @Optional(), so a dropped provider would stop holding new orders on a
  // programme marked "Partner allows cashback: No", with no boot error.
  it('registers InvolveTrackingLivenessPort so a dropped adapter cannot pass bootstrap', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER);
    expect(
      providers.some(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          (p as { provide?: unknown }).provide === InvolveTrackingLivenessPort,
      ),
    ).toBe(true);
  });

  // #6465 Part 11: InvolveService writes the catalogue sync's tracking hops
  // through the port, and injects no model: the cache is its one token.
  it('makes InvolveTrackingLivenessPort a required argument of InvolveService, at index 9, and injects no model into it', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      InvolveService,
    ) as unknown[];
    expect(paramtypes[9]).toBe(InvolveTrackingLivenessPort);
    expect(
      paramtypes.filter((type) => type === InvolveTrackingLivenessPort),
    ).toHaveLength(1);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, InvolveService) ??
        []) as number[],
    ).not.toContain(9);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, InvolveService) ??
        []) as Array<{ param: unknown }>
    ).map((entry) => entry.param);
    expect(declared).toStrictEqual([CACHE_MANAGER]);
  });

  it('registers FlaggedProgrammeHoldService, the read behind the flagged-programme hold', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(FlaggedProgrammeHoldService);
  });

  describe('DATA_STORE switch for InvolveMintQuotaPort and MintLedgerRetentionPort', () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;

    afterEach(() => {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    });

    const quotaProvider = () =>
      (
        (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
          unknown[] | undefined) ?? []
      ).find(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          (p as { provide?: unknown }).provide === InvolveMintQuotaPort,
      ) as never;

    const retentionProvider = () =>
      (
        (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
          unknown[] | undefined) ?? []
      ).find(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          (p as { provide?: unknown }).provide === MintLedgerRetentionPort,
      ) as never;

    const rejectionProvider = () =>
      (
        (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
          unknown[] | undefined) ?? []
      ).find(
        (p) =>
          typeof p === 'object' &&
          p !== null &&
          (p as { provide?: unknown }).provide === RejectionReasonPort,
      ) as never;

    it('resolves to Mongo adapters when DATA_STORE is unset', async () => {
      delete process.env.DATA_STORE;
      const moduleRef = await Test.createTestingModule({
        providers: [
          MongoInvolveMintQuotaAdapter,
          quotaProvider(),
          MongoMintLedgerRetentionAdapter,
          retentionProvider(),
          MongoRejectionReasonAdapter,
          rejectionProvider(),
          { provide: getModelToken(Deeplink.name), useValue: {} },
          { provide: getModelToken(Conversion.name), useValue: {} },
          { provide: getModelToken(User.name), useValue: {} },
          { provide: getModelToken(Offer.name), useValue: {} },
          {
            provide: getModelToken('AffiliateMintReservation'),
            useValue: {},
          },
          {
            provide: getModelToken(UnmappedRejectionNote.name),
            useValue: {},
          },
          {
            provide: getModelToken(RejectionReasonNoteMap.name),
            useValue: {},
          },
        ],
      }).compile();

      expect(moduleRef.get(InvolveMintQuotaPort)).toBeInstanceOf(
        MongoInvolveMintQuotaAdapter,
      );
      expect(moduleRef.get(MintLedgerRetentionPort)).toBeInstanceOf(
        MongoMintLedgerRetentionAdapter,
      );
      expect(moduleRef.get(RejectionReasonPort)).toBeInstanceOf(
        MongoRejectionReasonAdapter,
      );
    });

    it('resolves to Postgres adapters when DATA_STORE=postgres', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
      const fakePool = { query: jest.fn() };
      const moduleRef = await Test.createTestingModule({
        providers: [
          MongoInvolveMintQuotaAdapter,
          quotaProvider(),
          MongoMintLedgerRetentionAdapter,
          retentionProvider(),
          MongoRejectionReasonAdapter,
          rejectionProvider(),
          { provide: POSTGRES_POOL, useValue: fakePool },
          { provide: getModelToken(Deeplink.name), useValue: {} },
          { provide: getModelToken(Conversion.name), useValue: {} },
          { provide: getModelToken(User.name), useValue: {} },
          { provide: getModelToken(Offer.name), useValue: {} },
          {
            provide: getModelToken('AffiliateMintReservation'),
            useValue: {},
          },
          {
            provide: getModelToken(UnmappedRejectionNote.name),
            useValue: {},
          },
          {
            provide: getModelToken(RejectionReasonNoteMap.name),
            useValue: {},
          },
        ],
      }).compile();

      expect(moduleRef.get(InvolveMintQuotaPort)).toBeInstanceOf(
        PostgresInvolveMintQuotaAdapter,
      );
      expect(moduleRef.get(MintLedgerRetentionPort)).toBeInstanceOf(
        PostgresMintLedgerRetentionAdapter,
      );
      expect(moduleRef.get(RejectionReasonPort)).toBeInstanceOf(
        PostgresRejectionReasonAdapter,
      );
    });

    it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is null', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
      await expect(
        Test.createTestingModule({
          providers: [
            MongoInvolveMintQuotaAdapter,
            quotaProvider(),
            { provide: POSTGRES_POOL, useValue: null },
            { provide: getModelToken(Deeplink.name), useValue: {} },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);

      await expect(
        Test.createTestingModule({
          providers: [
            MongoMintLedgerRetentionAdapter,
            retentionProvider(),
            { provide: POSTGRES_POOL, useValue: null },
            { provide: getModelToken(Conversion.name), useValue: {} },
            { provide: getModelToken(User.name), useValue: {} },
            { provide: getModelToken(Offer.name), useValue: {} },
            {
              provide: getModelToken('AffiliateMintReservation'),
              useValue: {},
            },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);

      await expect(
        Test.createTestingModule({
          providers: [
            MongoRejectionReasonAdapter,
            rejectionProvider(),
            { provide: POSTGRES_POOL, useValue: null },
            {
              provide: getModelToken(UnmappedRejectionNote.name),
              useValue: {},
            },
            {
              provide: getModelToken(RejectionReasonNoteMap.name),
              useValue: {},
            },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });

    it('registers TRANSACTION_PORT_PROVIDER and injects TransactionPort into ConversionIngestService (#8973)', async () => {
      const providers =
        (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
          unknown[] | undefined) ?? [];
      expect(providers).toContain(TRANSACTION_PORT_PROVIDER);

      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
        end: jest.fn(),
      };

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          { provide: getConnectionToken(), useValue: {} },
          { provide: ConversionIngestPort, useValue: {} },
          { provide: UserReadPort, useValue: {} },
          TRANSACTION_PORT_PROVIDER,
          ConversionIngestService,
        ],
      }).compile();
      try {
        const ingest = pgRef.get(ConversionIngestService) as unknown as {
          tx?: unknown;
        };
        expect(ingest.tx).toBeInstanceOf(PostgresTransactionAdapter);
        expect(pgRef.get(TransactionPort)).toBeInstanceOf(
          PostgresTransactionAdapter,
        );
      } finally {
        await pgRef.close();
      }

      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: null },
          { provide: getConnectionToken(), useValue: {} },
          { provide: ConversionIngestPort, useValue: {} },
          { provide: UserReadPort, useValue: {} },
          TRANSACTION_PORT_PROVIDER,
          ConversionIngestService,
        ],
      }).compile();
      try {
        const ingest = mongoRef.get(ConversionIngestService) as unknown as {
          tx?: unknown;
        };
        expect(ingest.tx).toBeInstanceOf(MongoTransactionAdapter);
      } finally {
        await mongoRef.close();
      }
    });
  });
});

// #8973: #8491 moved the fenced cashback lock from the injected conversion
// model to an optional TransactionPort, but InvolveModule provided no port
// until #8977. Nest resolved the port to undefined and the API still booted.
// The last cashback lock of each write made under the write fence then
// returned without a lock and without a log line. The service now checks at
// boot, so the same mistake fails the deploy.
describe('ConversionIngestService refuses to boot without transaction support (#8973)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  const bootError =
    'ConversionIngestService cannot start without transaction support';

  // The service's other dependencies are stand-ins: only the transaction
  // wiring is under test.
  const standIns: Provider[] = [
    { provide: getConnectionToken(), useValue: {} },
    { provide: ConversionIngestPort, useValue: {} },
    { provide: UserReadPort, useValue: {} },
  ];

  const moduleTransactionPort = (): Provider => {
    const provider = (
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        Provider[] | undefined) ?? []
    ).find(
      (p) =>
        typeof p === 'object' &&
        p !== null &&
        (p as { provide?: unknown }).provide === TransactionPort,
    );
    if (!provider) throw new Error('InvolveModule provides no TransactionPort');
    return provider;
  };

  // Built by hand, as specs and scripts build it: a conversion model, no offer
  // model, the store, and no TransactionPort.
  const builtByHand = (conversionModel: unknown): Provider => ({
    provide: ConversionIngestService,
    useFactory: () =>
      new ConversionIngestService(
        conversionModel,
        undefined,
        {} as ConversionIngestPort,
      ),
  });

  it('the boot fails with a clear error when no TransactionPort is provided', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [...standIns, ConversionIngestService],
    }).compile();

    await expect(moduleRef.init()).rejects.toThrow(bootError);
  });

  it.each([
    ['MongoDB', undefined],
    ['PostgreSQL', 'postgres'],
  ])(
    'the boot passes with the TransactionPort provider of InvolveModule on %s',
    async (_label, store) => {
      if (store === undefined) {
        delete process.env.DATA_STORE;
      } else {
        process.env.DATA_STORE = store;
        process.env.POSTGRES_URL =
          'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
      }
      const moduleRef = await Test.createTestingModule({
        providers: [
          ...standIns,
          {
            provide: POSTGRES_POOL,
            useValue: { query: jest.fn(), connect: jest.fn(), end: jest.fn() },
          },
          moduleTransactionPort(),
          ConversionIngestService,
        ],
      }).compile();
      try {
        await expect(moduleRef.init()).resolves.toBe(moduleRef);
      } finally {
        await moduleRef.close();
      }
    },
  );

  // The fenced lock opens its own session on the conversion model's
  // connection when there is no port, so a model that can open one counts at
  // boot. Booting must not open a session.
  it('a service built by hand on a conversion model that opens sessions still boots without a TransactionPort', async () => {
    const startSession = jest.fn();
    const moduleRef = await Test.createTestingModule({
      providers: [builtByHand({ db: { startSession } })],
    }).compile();
    try {
      await expect(moduleRef.init()).resolves.toBe(moduleRef);
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await moduleRef.close();
    }
  });

  // The same test the fenced lock makes: a stand-in model with no connection,
  // or with one that cannot open a session, is no transaction support, and the
  // lock would skip on it.
  it.each([
    ['no connection', { findOne: jest.fn() }],
    ['a connection that cannot open a session', { db: {} }],
  ])(
    'a service built by hand on a model with %s refuses to boot',
    async (_label, conversionModel) => {
      const moduleRef = await Test.createTestingModule({
        providers: [builtByHand(conversionModel)],
      }).compile();

      await expect(moduleRef.init()).rejects.toThrow(bootError);
    },
  );
});
