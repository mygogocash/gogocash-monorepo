import 'reflect-metadata';
import { type Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { TermsAcceptance } from 'src/legal-documents/schemas/terms-acceptance.schema';
import { TermsDecision } from 'src/legal-documents/schemas/terms-decision.schema';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { User } from 'src/user/schemas/user.schema';

import { MongoAccountRegistrationAdapter } from './account-registration.mongo.adapter';
import { AccountRegistrationPort } from './account-registration.port';
import { PostgresAccountRegistrationAdapter } from './account-registration.postgres.adapter';
import { AccountRegistrationService } from './account-registration.service';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import { QuestAccountTransition } from './schemas/quest-account-transition.schema';
import { QuestOutbox } from './schemas/quest-outbox.schema';

const VALID_POSTGRES_URL =
  'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

function findFactoryProvider(
  providers: Provider[],
  token: unknown,
): Provider | undefined {
  return providers.find(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
}

/**
 * #6403 Part 4. AccountRegistrationService takes the registration port.
 * The Mongo adapter injects five models (distinct tokens verified), and
 * QuestTaskEngineModule switches AccountRegistrationPort on DATA_STORE and
 * fails closed when POSTGRES_POOL is absent under DATA_STORE=postgres.
 */
describe('AccountRegistrationPort wiring (#6403 Part 4)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, QuestTaskEngineModule) as
      unknown[] | undefined) ?? [];

  const portFactory = (): Provider =>
    findFactoryProvider(
      metadata(MODULE_METADATA.PROVIDERS) as Provider[],
      AccountRegistrationPort,
    )!;

  it('lists the store-switched registration port on QuestTaskEngineModule', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    expect(providers).toContain(MongoAccountRegistrationAdapter);
    expect(portFactory()).toBeDefined();
  });

  const stubs = () => ({
    users: { who: 'users' },
    terms: { who: 'terms' },
    decisions: { who: 'decisions' },
    transitions: { who: 'transitions' },
    outbox: { who: 'outbox' },
  });

  const providers = (model: ReturnType<typeof stubs>) => [
    AccountRegistrationService,
    { provide: getConnectionToken(), useValue: {} },
    { provide: QuestTaskTransactionService, useValue: {} },
    { provide: QuestRevisionFenceService, useValue: {} },
    { provide: MarketAvailabilityService, useValue: {} },
    { provide: getModelToken(User.name), useValue: model.users },
    { provide: getModelToken(TermsAcceptance.name), useValue: model.terms },
    { provide: getModelToken(TermsDecision.name), useValue: model.decisions },
    {
      provide: getModelToken(QuestAccountTransition.name),
      useValue: model.transitions,
    },
    { provide: getModelToken(QuestOutbox.name), useValue: model.outbox },
  ];

  it('cannot resolve the service without the port', async () => {
    await expect(
      Test.createTestingModule({ providers: providers(stubs()) }).compile(),
    ).rejects.toThrow(/AccountRegistrationPort/);
  });

  it('resolves the service from the Mongo port and keeps each model on its own token', async () => {
    delete process.env.DATA_STORE;
    const model = stubs();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...providers(model),
        MongoAccountRegistrationAdapter,
        portFactory(),
      ],
    }).compile();
    const service = moduleRef.get(AccountRegistrationService);
    const port = moduleRef.get(AccountRegistrationPort);
    expect(service).toBeInstanceOf(AccountRegistrationService);
    expect(port).toBeInstanceOf(MongoAccountRegistrationAdapter);
    const adapter = port as unknown as Record<string, unknown>;
    expect(adapter.userModel).toBe(model.users);
    expect(adapter.termsAcceptanceModel).toBe(model.terms);
    expect(adapter.termsDecisionModel).toBe(model.decisions);
    expect(adapter.accountTransitionModel).toBe(model.transitions);
    expect(adapter.outboxModel).toBe(model.outbox);
    await moduleRef.close();
  });

  it('resolves PostgresAccountRegistrationAdapter on DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const model = stubs();
    const pgRef = await Test.createTestingModule({
      providers: [
        ...providers(model),
        { provide: POSTGRES_POOL, useValue: fakePool },
        MongoAccountRegistrationAdapter,
        portFactory(),
      ],
    }).compile();
    expect(pgRef.get(AccountRegistrationPort)).toBeInstanceOf(
      PostgresAccountRegistrationAdapter,
    );
    await pgRef.close();

    await expect(
      Test.createTestingModule({
        providers: [
          ...providers(model),
          { provide: POSTGRES_POOL, useValue: null },
          MongoAccountRegistrationAdapter,
          portFactory(),
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
