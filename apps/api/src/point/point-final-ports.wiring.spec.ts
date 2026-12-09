import type { FactoryProvider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  DAILY_POINTS_PORT_PROVIDER,
  MongoDailyPointsAdapter,
} from './daily-points.mongo.adapter';
import { DailyPointsPort } from './daily-points.port';
import { PostgresDailyPointsAdapter } from './daily-points.postgres.adapter';
import {
  MongoPointLedgerReadAdapter,
  POINT_LEDGER_READ_PORT_PROVIDER,
} from './point-ledger-read.mongo.adapter';
import { PointLedgerReadPort } from './point-ledger-read.port';
import { PointLedgerReadPostgresAdapter } from './point-ledger-read.postgres.adapter';
import { PointModule } from './point.module';
import {
  MongoPointStoreAdapter,
  POINT_STORE_PORT_PROVIDER,
} from './point-store.mongo.adapter';
import { PointStorePort } from './point-store.port';
import { PostgresPointStoreAdapter } from './point-store.postgres.adapter';
import {
  MongoQuestMediaCleanupAdapter,
  QUEST_MEDIA_CLEANUP_PORT_PROVIDER,
} from './quest-media-cleanup.mongo.adapter';
import { QuestMediaCleanupPort } from './quest-media-cleanup.port';
import { QuestMediaCleanupPostgresAdapter } from './quest-media-cleanup.postgres.adapter';
import {
  MongoQuestMediaQaAdapter,
  QUEST_MEDIA_QA_PORT_PROVIDER,
} from './quest-media-qa.mongo.adapter';
import { QuestMediaQaPort } from './quest-media-qa.port';
import { QuestMediaQaPostgresAdapter } from './quest-media-qa.postgres.adapter';
import {
  MongoQuestMediaWriteAdapter,
  QUEST_MEDIA_WRITE_PORT_PROVIDER,
} from './quest-media-write.mongo.adapter';
import { QuestMediaWritePort } from './quest-media-write.port';
import { QuestMediaWritePostgresAdapter } from './quest-media-write.postgres.adapter';
import { Point } from './schemas/point.schema';
import { Quest } from './schemas/quest.schema';
import { QuestMediaCleanup } from './schemas/quest-media-cleanup.schema';
import { QuestMediaWriteCommand } from './schemas/quest-media-write-command.schema';
import { ReferralPayout } from './schemas/referral-payout.schema';
import { SocialReward } from './schemas/social-reward.schema';

type PortSpec = {
  label: string;
  token: unknown;
  provider: FactoryProvider;
  mongoClass: new (...args: never[]) => unknown;
  pgClass: new (...args: never[]) => unknown;
  requiredModelTokens: string[];
  optionalModelTokens?: string[];
};

const PORTS: readonly PortSpec[] = [
  {
    label: 'DailyPointsPort',
    token: DailyPointsPort,
    provider: DAILY_POINTS_PORT_PROVIDER as FactoryProvider,
    mongoClass: MongoDailyPointsAdapter as never,
    pgClass: PostgresDailyPointsAdapter as never,
    requiredModelTokens: [
      getModelToken(Conversion.name),
      getModelToken(User.name),
      getModelToken(FeeRate.name),
      getModelToken(ReferralPayout.name),
    ],
    optionalModelTokens: [
      getModelToken(Offer.name),
      getModelToken(WalletAdjustment.name),
    ],
  },
  {
    label: 'PointLedgerReadPort',
    token: PointLedgerReadPort,
    provider: POINT_LEDGER_READ_PORT_PROVIDER as FactoryProvider,
    mongoClass: MongoPointLedgerReadAdapter as never,
    pgClass: PointLedgerReadPostgresAdapter as never,
    requiredModelTokens: [
      getModelToken(User.name),
      getModelToken(Point.name),
      getModelToken(Conversion.name),
      getModelToken(ReferralPayout.name),
      getModelToken(Quest.name),
    ],
  },
  {
    label: 'QuestMediaCleanupPort',
    token: QuestMediaCleanupPort,
    provider: QUEST_MEDIA_CLEANUP_PORT_PROVIDER as FactoryProvider,
    mongoClass: MongoQuestMediaCleanupAdapter as never,
    pgClass: QuestMediaCleanupPostgresAdapter as never,
    requiredModelTokens: [
      getModelToken(QuestMediaCleanup.name),
      getModelToken(QuestMediaWriteCommand.name),
      getModelToken(Quest.name),
    ],
  },
  {
    label: 'QuestMediaQaPort',
    token: QuestMediaQaPort,
    provider: QUEST_MEDIA_QA_PORT_PROVIDER as FactoryProvider,
    mongoClass: MongoQuestMediaQaAdapter as never,
    pgClass: QuestMediaQaPostgresAdapter as never,
    requiredModelTokens: [
      getModelToken(QuestMediaWriteCommand.name),
      getModelToken(Quest.name),
      getModelToken(QuestMediaCleanup.name),
    ],
  },
  {
    label: 'QuestMediaWritePort',
    token: QuestMediaWritePort,
    provider: QUEST_MEDIA_WRITE_PORT_PROVIDER as FactoryProvider,
    mongoClass: MongoQuestMediaWriteAdapter as never,
    pgClass: QuestMediaWritePostgresAdapter as never,
    requiredModelTokens: [
      getModelToken(QuestMediaWriteCommand.name),
      getModelToken(Quest.name),
    ],
  },
  {
    label: 'PointStorePort',
    token: PointStorePort,
    provider: POINT_STORE_PORT_PROVIDER as FactoryProvider,
    mongoClass: MongoPointStoreAdapter as never,
    pgClass: PostgresPointStoreAdapter as never,
    requiredModelTokens: [
      getModelToken(User.name),
      getModelToken(Point.name),
      getModelToken(Conversion.name),
      getModelToken(Offer.name),
      getModelToken(Quest.name),
      getModelToken(SocialReward.name),
      getModelToken(Deeplink.name),
      getModelToken(MembershipTier.name),
    ],
    optionalModelTokens: [getModelToken(Brand.name)],
  },
];

const stubPool = {
  query: jest.fn(),
  connect: jest.fn(),
} as unknown as Pool;

const stubModel = {} as Record<string, unknown>;

describe('PointModule final 5 PG port providers', () => {
  const savedStore = process.env.DATA_STORE;
  const savedUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
    if (savedUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedUrl;
  });

  it('registers all final PG FactoryProviders on PointModule alongside DataAccessModule', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    for (const spec of PORTS) {
      expect(providers).toContain(spec.provider);
      expect(spec.provider.provide).toBe(spec.token);
      expect(typeof spec.provider.useFactory).toBe('function');
      expect(spec.provider.inject).toEqual([
        { token: POSTGRES_POOL, optional: true },
        ...spec.requiredModelTokens.map((token) => ({ token, optional: true })),
        ...(spec.optionalModelTokens ?? []).map((token) => ({
          token,
          optional: true,
        })),
      ]);
    }
  });

  it.each(PORTS)(
    '$label resolves the Mongo adapter by default when DATA_STORE is unset',
    (spec) => {
      delete process.env.DATA_STORE;
      const instance = spec.provider.useFactory(
        undefined,
        ...spec.requiredModelTokens.map(() => stubModel),
        ...(spec.optionalModelTokens ?? []).map(() => undefined),
      );
      expect(instance).toBeInstanceOf(spec.mongoClass);
    },
  );

  it.each(PORTS)(
    '$label resolves the Postgres adapter when DATA_STORE=postgres with no Mongoose models',
    (spec) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
      const instance = spec.provider.useFactory(
        stubPool,
        ...spec.requiredModelTokens.map(() => undefined),
        ...(spec.optionalModelTokens ?? []).map(() => undefined),
      );
      expect(instance).toBeInstanceOf(spec.pgClass);
    },
  );

  it.each(PORTS)(
    '$label fails closed with POSTGRES_POOL_MISSING_MESSAGE when DATA_STORE=postgres and pool is null',
    (spec) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
      expect(() =>
        spec.provider.useFactory(
          null,
          ...spec.requiredModelTokens.map(() => undefined),
          ...(spec.optionalModelTokens ?? []).map(() => undefined),
        ),
      ).toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
