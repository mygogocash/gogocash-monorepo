import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { CustomerBillingAccountPort } from './customer-billing-account.port';
import {
  CUSTOMER_BILLING_ACCOUNT_PORT_PROVIDER,
  MongoCustomerBillingAccountAdapter,
} from './customer-billing-account.mongo.adapter';
import { CustomerBillingModule } from './customer-billing.module';
import { GoGoPassBillingLedgerDataModule } from './gogopass-billing-ledger-data.module';
import {
  GOGOPASS_BILLING_LEDGER_PORT_PROVIDER,
  MongoGoGoPassBillingLedgerAdapter,
} from './gogopass-billing-ledger.mongo.adapter';
import { GoGoPassBillingLedgerPort } from './gogopass-billing-ledger.port';
import {
  GOGOPASS_BILLING_MEMBER_DATA_PORT_PROVIDER,
  MongoGoGoPassBillingMemberDataAdapter,
} from './gogopass-billing-member-data.mongo.adapter';
import { GoGoPassBillingMemberDataPort } from './gogopass-billing-member-data.port';
import { GoGoPassBillingMemberDataService } from './gogopass-billing-member-data.service';
import {
  GOGOPASS_INDEX_READINESS_PORT_PROVIDER,
  MongoGoGoPassIndexReadinessAdapter,
} from './gogopass-index-readiness.mongo.adapter';
import { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';
import { RevenueCatConfigurationModule } from './revenuecat-configuration.module';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';
import {
  FakeIndexConnection,
  FakeLedgerModel,
  FakeUserModel,
} from './testing/fake-customer-billing-store';

/**
 * #6404 Part 1b: the four ports are wired where their services live, each to
 * its MongoDB adapter, and each adapter takes the model it reads by its own
 * token: every model token gets its own stand-in, so an adapter whose
 * `@InjectModel` tokens were crossed sends its read to the wrong one and
 * fails here, in CI.
 */
const providersOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];
const exportsOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? [];

const HEX = '6404c0b10d00000000000001';

describe('customer-billing port wiring (#6404 Part 1b)', () => {
  it.each([
    [
      'CustomerBillingModule',
      CustomerBillingModule,
      CUSTOMER_BILLING_ACCOUNT_PORT_PROVIDER,
    ],
    [
      'CustomerBillingModule',
      CustomerBillingModule,
      GOGOPASS_BILLING_LEDGER_PORT_PROVIDER,
    ],
    [
      'RevenueCatConfigurationModule',
      RevenueCatConfigurationModule,
      GOGOPASS_INDEX_READINESS_PORT_PROVIDER,
    ],
    [
      'GoGoPassBillingLedgerDataModule',
      GoGoPassBillingLedgerDataModule,
      GOGOPASS_BILLING_MEMBER_DATA_PORT_PROVIDER,
    ],
  ])('%s provides its port, and does not export it', (_name, mod, provider) => {
    expect(providersOf(mod)).toContain(provider);
    const port = (provider as { provide: unknown }).provide;
    expect(exportsOf(mod)).not.toContain(port);
    expect(exportsOf(mod)).not.toContain(provider);
  });

  it.each([
    [
      CUSTOMER_BILLING_ACCOUNT_PORT_PROVIDER,
      CustomerBillingAccountPort,
      MongoCustomerBillingAccountAdapter,
    ],
    [
      GOGOPASS_BILLING_LEDGER_PORT_PROVIDER,
      GoGoPassBillingLedgerPort,
      MongoGoGoPassBillingLedgerAdapter,
    ],
    [
      GOGOPASS_BILLING_MEMBER_DATA_PORT_PROVIDER,
      GoGoPassBillingMemberDataPort,
      MongoGoGoPassBillingMemberDataAdapter,
    ],
    [
      GOGOPASS_INDEX_READINESS_PORT_PROVIDER,
      GoGoPassIndexReadinessPort,
      MongoGoGoPassIndexReadinessAdapter,
    ],
  ])('maps the port to its MongoDB adapter', (provider, port, adapter) => {
    expect(provider).toStrictEqual({ provide: port, useClass: adapter });
  });

  async function build<T>(
    provider: unknown,
    token: abstract new (...args: never[]) => T,
  ) {
    const users = new FakeUserModel();
    const ledger = new FakeLedgerModel();
    const connection = new FakeIndexConnection();
    const moduleRef = await Test.createTestingModule({
      providers: [
        provider as never,
        { provide: getModelToken(User.name), useValue: users },
        { provide: getModelToken(GoGoPassBillingEvent.name), useValue: ledger },
        { provide: getConnectionToken(), useValue: connection },
      ],
    }).compile();
    return { port: moduleRef.get(token), users, ledger, connection };
  }

  /**
   * The four service files, and the entitlement service since #6404 Part 6,
   * are on the data-access layer's lint list, so a model injected into one of
   * them again fails `lint:ci`; the folder is not, because the webhook and
   * the refresh have not moved. Read as the stage-1 audit reads the list.
   */
  it("lists the five service files, and not the folder, on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(
      entries.filter((entry) => entry.startsWith('customer-billing')),
    ).toStrictEqual([
      'customer-billing/customer-billing.service.ts',
      'customer-billing/gogopass-index-readiness.service.ts',
      'customer-billing/gogopass-billing-ledger.service.ts',
      'customer-billing/gogopass-billing-member-data.service.ts',
      'customer-billing/customer-entitlement.service.ts',
    ]);
  });

  it('the account adapter reads User by its own token', async () => {
    const { port, users, ledger } = await build(
      CUSTOMER_BILLING_ACCOUNT_PORT_PROVIDER,
      CustomerBillingAccountPort,
    );
    await port.findAccount(HEX);
    expect(users.calls.map((call) => call.method)).toStrictEqual(['findById']);
    expect(ledger.calls).toStrictEqual([]);
  });

  it('the ledger adapter reads members from User and writes and lists the ledger by its own token', async () => {
    const { port, users, ledger } = await build(
      GOGOPASS_BILLING_LEDGER_PORT_PROVIDER,
      GoGoPassBillingLedgerPort,
    );
    await port.findMembersByAppUserIds([
      '6404abcd-0000-4000-8000-0000000000d1',
    ]);
    expect(users.calls.map((call) => call.method)).toStrictEqual(['find']);
    expect(ledger.calls).toStrictEqual([]);
    ledger.indexList = [];
    await port.listLedgerIndexes();
    await port.insertEvent({ event_id: 'synthetic-wiring' } as never);
    expect(ledger.calls.map((call) => call.method)).toStrictEqual([
      'collection.indexes',
      'create',
    ]);
    expect(users.calls).toHaveLength(1);
  });

  it('the member data adapter reads the account from User and the rows from the ledger by their own tokens', async () => {
    const { port, users, ledger } = await build(
      GOGOPASS_BILLING_MEMBER_DATA_PORT_PROVIDER,
      GoGoPassBillingMemberDataPort,
    );
    await port.findAccount(HEX);
    expect(users.calls.map((call) => call.method)).toStrictEqual(['findById']);
    expect(ledger.calls).toStrictEqual([]);
    const key = { userId: HEX, revenueCatAppUserId: undefined };
    await port.memberRowsNewestFirst(key, 0, 20);
    await port.countMemberRows(key);
    await port.firstTrialRow(key);
    await port.memberRowsOldestFirst(key);
    expect(ledger.calls.map((call) => call.method)).toStrictEqual([
      'find',
      'countDocuments',
      'findOne',
      'find',
    ]);
    expect(users.calls).toHaveLength(1);
  });

  it('the readiness adapter lists indexes through the connection', async () => {
    const { port, connection, users, ledger } = await build(
      GOGOPASS_INDEX_READINESS_PORT_PROVIDER,
      GoGoPassIndexReadinessPort,
    );
    connection.collections.set('users', []);
    await expect(port.listIndexes('users')).resolves.toStrictEqual([]);
    expect(connection.calls.map((call) => call.args)).toStrictEqual([
      ['users'],
    ]);
    expect(users.calls).toStrictEqual([]);
    expect(ledger.calls).toStrictEqual([]);
  });

  it('hands the member reader its port through dependency injection', async () => {
    const users = new FakeUserModel();
    users.docs.push({ _id: new Types.ObjectId(HEX) });
    const moduleRef = await Test.createTestingModule({
      providers: [
        GoGoPassBillingMemberDataService,
        GOGOPASS_BILLING_MEMBER_DATA_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: users },
        {
          provide: getModelToken(GoGoPassBillingEvent.name),
          useValue: new FakeLedgerModel(),
        },
      ],
    }).compile();
    await expect(
      moduleRef.get(GoGoPassBillingMemberDataService).gatherForUser(HEX),
    ).resolves.toStrictEqual({ goGoPassBilling: [] });
    expect(users.calls.map((call) => call.method)).toStrictEqual(['findById']);
  });
});
