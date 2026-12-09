import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { ClientSession } from 'mongoose';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  MongoRewardKeyReleaseAdapter,
  REWARD_KEY_RELEASE_PORT_PROVIDER,
} from './reward-key-release.mongo.adapter';
import { RewardKeyReleasePort } from './reward-key-release.port';
import { PostgresRewardKeyReleaseAdapter } from './reward-key-release.postgres.adapter';
import { RewardKeyReleaseService } from './reward-key-release.service';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from './schemas/reward-key.schema';
import { ScheduledReward } from './schemas/scheduled-reward.schema';

/**
 * #6405 Part 15b: AdminModule builds `MongoRewardKeyReleaseAdapter` for the
 * release service, the first time Nest builds it; every other spec builds it
 * by position. CI boots no Nest app against a database, so the wiring is
 * pinned here (fix round 1 of #8009, M1). Each model token gets its own
 * stand-in, which logs its own label, and each case calls one port method per
 * model, so a crossed or replaced `@InjectModel` sends a call to another
 * stand-in and fails here. The adapter's full model list is not pinned:
 * later Parts add models to it, and any token it declares beyond these six
 * gets a stand-in that fails when called.
 */

/** The six models the release reads and writes, with the label each stand-in logs. */
const RELEASE_MODELS = [
  RewardKeyRelease.name,
  RewardKeyRefusal.name,
  User.name,
  Conversion.name,
  WalletAdjustment.name,
  ScheduledReward.name,
] as const;

type Call = {
  label: string;
  method: 'findOne' | 'findOneAndUpdate';
  filter: unknown;
  session: unknown;
};

/**
 * A model stand-in for `label`: `findOne` and `findOneAndUpdate` both log the
 * label, the filter and the session, and answer a row that names the label,
 * so the call reaches its `.lean().exec()` whichever stand-in it lands on.
 */
function labelledModel(label: string, calls: Call[]): unknown {
  const answer = (
    method: Call['method'],
    filter: unknown,
    options: unknown,
  ): { lean: () => { exec: () => Promise<unknown> } } => {
    calls.push({
      label,
      method,
      filter,
      session: (options as { session?: unknown } | undefined)?.session,
    });
    const row = { _id: `${label}-row`, answered_by: label };
    return { lean: () => ({ exec: () => Promise.resolve(row) }) };
  };
  return {
    findOne: (filter: unknown, _projection?: unknown, options?: unknown) =>
      answer('findOne', filter, options),
    findOneAndUpdate: (filter: unknown, _update: unknown, options?: unknown) =>
      answer('findOneAndUpdate', filter, options),
  };
}

/** A stand-in for a token this spec does not know: any call on it fails. */
function refusingModel(token: string): unknown {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'then') return undefined;
        return () => {
          throw new Error(`${token}.${String(property)} was called`);
        };
      },
    },
  );
}

function declaredModelTokens(): string[] {
  return (
    (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      MongoRewardKeyReleaseAdapter,
    ) ?? []) as Array<{ index: number; param: unknown }>
  ).map((entry) => String(entry.param));
}

async function wiredPort() {
  const calls: Call[] = [];
  const known = RELEASE_MODELS.map((name) => getModelToken(name));
  const others = declaredModelTokens().filter(
    (token) => !known.includes(token),
  );
  const moduleRef = await Test.createTestingModule({
    providers: [
      REWARD_KEY_RELEASE_PORT_PROVIDER,
      ...RELEASE_MODELS.map((name) => ({
        provide: getModelToken(name),
        useValue: labelledModel(name, calls),
      })),
      ...others.map((token) => ({
        provide: token,
        useValue: refusingModel(token),
      })),
    ],
  }).compile();
  // A session whose transaction is open, so `mongoSessionOf` hands it over.
  const session = {
    transaction: { isActive: true },
  } as unknown as ClientSession;
  return {
    port: moduleRef.get(RewardKeyReleasePort),
    calls,
    session,
    tx: mongoTokenFor(session),
  };
}

describe('RewardKeyReleasePort wiring (#6405 Part 15b)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the port provider beside the release service, and the transaction port, in AdminModule', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS);
    const imports = metadata(MODULE_METADATA.IMPORTS);
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(RewardKeyReleaseService);
    expect(providers).toContain(REWARD_KEY_RELEASE_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(REWARD_KEY_RELEASE_PORT_PROVIDER.provide).toBe(RewardKeyReleasePort);
  });

  it('resolves PostgresRewardKeyReleaseAdapter when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    try {
      const moduleRef = await Test.createTestingModule({
        providers: [
          REWARD_KEY_RELEASE_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(moduleRef.get(RewardKeyReleasePort)).toBeInstanceOf(
        PostgresRewardKeyReleaseAdapter,
      );
      await moduleRef.close();

      await expect(
        Test.createTestingModule({
          providers: [
            REWARD_KEY_RELEASE_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });

  it('registers the six models the release reads and writes in AdminModule', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const name of RELEASE_MODELS) {
      expect(tokens).toContain(getModelToken(name));
    }
  });

  it('gives the release service the port, the transaction port and the activity service, none optional', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', RewardKeyReleaseService),
    ).toEqual([RewardKeyReleasePort, TransactionPort, AdminActivityService]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, RewardKeyReleaseService) ??
        [],
    ).toEqual([]);
  });

  it('declares an @InjectModel token for each of the six models', () => {
    expect(declaredModelTokens()).toEqual(
      expect.arrayContaining(RELEASE_MODELS.map((name) => getModelToken(name))),
    );
  });

  it('builds the adapter from the provider and reads each committed store from the model of its own token', async () => {
    const { port, calls } = await wiredPort();
    expect(port).toBeInstanceOf(MongoRewardKeyReleaseAdapter);

    await expect(port.findRefusal('wiring-key-a1')).resolves.toEqual({
      _id: 'RewardKeyRefusal-row',
      answered_by: 'RewardKeyRefusal',
    });
    await expect(port.hasCommittedRelease('wiring-key-b2')).resolves.toBe(true);

    expect(calls).toEqual([
      {
        label: 'RewardKeyRefusal',
        method: 'findOne',
        filter: { idempotency_key: 'wiring-key-a1' },
        session: undefined,
      },
      {
        label: 'RewardKeyRelease',
        method: 'findOne',
        filter: { idempotency_key: 'wiring-key-b2' },
        session: undefined,
      },
    ]);
  });

  it('locks the member and reads the three paid stores in the run, each on the model of its own token', async () => {
    const { port, calls, session, tx } = await wiredPort();
    const memberId = 'a1b2c3d4e5f6a7b8c9d0e1f2';

    await port.lockMember(memberId, tx);
    await expect(port.hasRewardConversion('wiring-key-c3', tx)).resolves.toBe(
      true,
    );
    await expect(port.hasRewardRecord('wiring-key-d4', tx)).resolves.toBe(true);
    await expect(port.hasScheduledReward('wiring-key-e5', tx)).resolves.toBe(
      true,
    );

    expect(
      calls.map((call) => ({
        label: call.label,
        method: call.method,
        session: call.session,
      })),
    ).toEqual([
      { label: 'User', method: 'findOneAndUpdate', session },
      { label: 'Conversion', method: 'findOne', session },
      { label: 'WalletAdjustment', method: 'findOne', session },
      { label: 'ScheduledReward', method: 'findOne', session },
    ]);
    expect(String((calls[0].filter as { _id: unknown })._id)).toBe(memberId);
    expect(calls.slice(1).map((call) => call.filter)).toEqual([
      { reward_idempotency_key: 'wiring-key-c3' },
      { idempotency_key: 'wiring-key-d4' },
      { idempotency_key: 'wiring-key-e5' },
    ]);
  });
});
