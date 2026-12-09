import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  IMPACT_PORT_PROVIDER,
  MongoImpactAdapter,
} from 'src/impact/impact.mongo.adapter';
import { ImpactModule } from 'src/impact/impact.module';
import { ImpactPort } from 'src/impact/impact.port';
import { PostgresImpactAdapter } from 'src/impact/impact.postgres.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TelegramBotModule } from 'src/telegram-bot/telegram-bot.module';
import {
  MongoTelegramMemberAdapter,
  TELEGRAM_MEMBER_PORT_PROVIDER,
} from 'src/telegram-bot/telegram-member.mongo.adapter';
import { TelegramMemberPort } from 'src/telegram-bot/telegram-member.port';
import { PostgresTelegramMemberAdapter } from 'src/telegram-bot/telegram-member.postgres.adapter';
import { User } from 'src/user/schemas/user.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { AdminModule } from './admin.module';
import {
  CLOSED_BETA_INVITE_PORT_PROVIDER,
  MongoClosedBetaInviteAdapter,
} from './closed-beta-invite.mongo.adapter';
import { ClosedBetaInvitePort } from './closed-beta-invite.port';
import { PostgresClosedBetaInviteAdapter } from './closed-beta-invite.postgres.adapter';

describe('Wave 3 misc remaining ports DATA_STORE=postgres wiring', () => {
  const prevStore = process.env.DATA_STORE;
  const prevUrl = process.env.POSTGRES_URL;
  const fakePool = { query: jest.fn() } as unknown as Pool;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevUrl;
  });

  const importsOf = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as
      unknown[] | undefined) ?? [];

  it('imports DataAccessModule in ImpactModule, TelegramBotModule, and AdminModule', () => {
    expect(importsOf(ImpactModule)).toContain(DataAccessModule);
    expect(importsOf(TelegramBotModule)).toContain(DataAccessModule);
    expect(importsOf(AdminModule)).toContain(DataAccessModule);
  });

  it('resolves ImpactPort to Mongo default, Postgres on DATA_STORE=postgres, and fails closed without POSTGRES_POOL', async () => {
    delete process.env.DATA_STORE;
    const mongoRef = await Test.createTestingModule({
      providers: [
        IMPACT_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(Deeplink.name), useValue: {} },
        { provide: getModelToken(FeeRate.name), useValue: {} },
      ],
    }).compile();
    expect(mongoRef.get(ImpactPort)).toBeInstanceOf(MongoImpactAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://test:test@127.0.0.1:5432/gogocash?sslmode=verify-full';
    const pgRef = await Test.createTestingModule({
      providers: [
        IMPACT_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();
    expect(pgRef.get(ImpactPort)).toBeInstanceOf(PostgresImpactAdapter);

    await expect(
      Test.createTestingModule({ providers: [IMPACT_PORT_PROVIDER] }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    await expect(
      Test.createTestingModule({
        providers: [
          IMPACT_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('resolves TelegramMemberPort to Mongo default, Postgres on DATA_STORE=postgres, and fails closed without POSTGRES_POOL', async () => {
    delete process.env.DATA_STORE;
    const mongoRef = await Test.createTestingModule({
      providers: [
        TELEGRAM_MEMBER_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: {} },
      ],
    }).compile();
    expect(mongoRef.get(TelegramMemberPort)).toBeInstanceOf(
      MongoTelegramMemberAdapter,
    );

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://test:test@127.0.0.1:5432/gogocash?sslmode=verify-full';
    const pgRef = await Test.createTestingModule({
      providers: [
        TELEGRAM_MEMBER_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();
    expect(pgRef.get(TelegramMemberPort)).toBeInstanceOf(
      PostgresTelegramMemberAdapter,
    );

    await expect(
      Test.createTestingModule({
        providers: [TELEGRAM_MEMBER_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    await expect(
      Test.createTestingModule({
        providers: [
          TELEGRAM_MEMBER_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('resolves ClosedBetaInvitePort to Mongo default, Postgres on DATA_STORE=postgres, and fails closed without POSTGRES_POOL', async () => {
    delete process.env.DATA_STORE;
    const mongoRef = await Test.createTestingModule({
      providers: [
        CLOSED_BETA_INVITE_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: {} },
      ],
    }).compile();
    expect(mongoRef.get(ClosedBetaInvitePort)).toBeInstanceOf(
      MongoClosedBetaInviteAdapter,
    );

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://test:test@127.0.0.1:5432/gogocash?sslmode=verify-full';
    const pgRef = await Test.createTestingModule({
      providers: [
        CLOSED_BETA_INVITE_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();
    expect(pgRef.get(ClosedBetaInvitePort)).toBeInstanceOf(
      PostgresClosedBetaInviteAdapter,
    );

    await expect(
      Test.createTestingModule({
        providers: [CLOSED_BETA_INVITE_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    await expect(
      Test.createTestingModule({
        providers: [
          CLOSED_BETA_INVITE_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
