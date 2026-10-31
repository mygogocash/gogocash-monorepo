import {
  type DynamicModule,
  HttpException,
  type Provider,
  UnauthorizedException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Types } from 'mongoose';

import {
  CLOSURE_COUNT_HELD_REASONS,
  ClosureCountRefusedError,
  ClosureCountWriteRefusedError,
  closureCountModule,
  formatAccountClosurePayoutCount,
  refuseDatabaseWrites,
  refusingStandIn,
  runAccountClosurePayoutCount,
  runClosureCountCli,
  type ClosureCountPlanner,
  type ClosureCountResult,
} from '../../scripts/count-account-closure-payouts';
import type { ReadOnlyCollection } from '../../scripts/read-only-audit-cli';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { CountriesService } from '../countries/countries.service';
import { CountryEntry } from '../countries/schemas/country.schema';
import { GoGoPassIndexReadinessService } from '../customer-billing/gogopass-index-readiness.service';
import { REVENUECAT_OPTIONS } from '../customer-billing/revenuecat.types';
import { InvolveService } from '../involve/involve.service';
import { MarketAvailabilityService } from '../market-availability/market-availability.service';
import { NotificationService } from '../notification/notification.service';
import { OpsAlertService } from '../ops-alert/ops-alert.service';
import { PointService } from '../point/point.service';
import { UserService } from '../user/user.service';
import type { AccountClosurePayoutPlan } from './account-closure-payout';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { WithdrawService } from './withdraw.service';

/*
 * #3113 decision 17, slice 4: the read-only count the founder runs before
 * ACCOUNT_CLOSURE_PAYOUT_ENABLED goes on. A fake `users` collection and a
 * fake plan service stand in for Mongo here; the real-Mongo twin is
 * account-closure-payout-count.mongo.spec.ts. The script import comes first,
 * so modules load in the order the production command loads them.
 */

const NOW = new Date('2026-11-01T03:00:00.000Z');
const THIRTY_DAYS_EARLIER = new Date('2026-10-02T03:00:00.000Z');
const PENDING = {
  deletion_requested_at: { $type: 'date' },
  anonymized_at: null,
};
const KBANK = {
  account_name: 'Alice Example',
  account_number: '0012345678',
  bank_name: 'KBANK',
};

function payable(amount: number): AccountClosurePayoutPlan {
  return {
    kind: 'payable',
    amount,
    currency: 'THB',
    minWithdraw: 50,
    method: KBANK,
  };
}

function held(
  reason: 'no_balance' | 'below_minimum' | 'no_bank_rail',
  amount: number,
  minWithdraw: number | null,
): AccountClosurePayoutPlan {
  return { kind: 'not_payable', reason, amount, currency: 'THB', minWithdraw };
}

/** Synthetic member ids, in ascending order. */
function idsOf(count: number): Types.ObjectId[] {
  return Array.from(
    { length: count },
    (_, index) =>
      new Types.ObjectId(
        `64b0000000000000000${String(index).padStart(5, '0')}`,
      ),
  );
}

function fakeUsers(
  ids: readonly Types.ObjectId[],
  counts: { pending?: number; newRequests?: number } = {},
) {
  const countCalls: Record<string, unknown>[] = [];
  const findCalls: Array<{
    filter: Record<string, unknown>;
    projection: Record<string, 1 | 0>;
    options: unknown;
  }> = [];
  const users: ReadOnlyCollection = {
    countDocuments: async (filter) => {
      countCalls.push(filter);
      return 'anonymized_at' in filter
        ? (counts.pending ?? ids.length)
        : (counts.newRequests ?? 0);
    },
    find: (filter, projection, options = {}) => {
      findCalls.push({ filter, projection, options });
      const after = (filter._id as { $gt?: Types.ObjectId } | undefined)?.$gt;
      const rows = ids
        .filter((id) => !after || id.toHexString() > after.toHexString())
        .slice(0, options.limit ?? ids.length)
        .map((_id) => ({ _id }));
      return { toArray: async () => rows } as never;
    },
  };
  return { users, countCalls, findCalls };
}

function fakePlanner(
  answer: (userId: string) => AccountClosurePayoutPlan | Error,
) {
  const plan = jest.fn(async (userId: string) => {
    const outcome = answer(userId);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  const planner: ClosureCountPlanner = { plan };
  return { planner, plan };
}

const printed = (result: ClosureCountResult) =>
  formatAccountClosurePayoutCount(result, { now: NOW, switchOn: false });

describe('runAccountClosurePayoutCount (#3113 slice 4)', () => {
  it('selects pending deletions exactly as the filing sees them, and the requests of the last 30 days', async () => {
    const { users, countCalls, findCalls } = fakeUsers(idsOf(1), {
      newRequests: 4,
    });
    const { planner } = fakePlanner(() => held('no_balance', 0, 50));
    const out = printed(
      await runAccountClosurePayoutCount({ users, planner, now: NOW }),
    );
    expect(countCalls).toEqual([
      PENDING,
      { deletion_requested_at: { $gte: THIRTY_DAYS_EARLIER } },
    ]);
    expect(findCalls[0]).toEqual({
      filter: PENDING,
      projection: { _id: 1 },
      options: { sort: { _id: 1 }, limit: 100 },
    });
    expect(out).toMatchObject({
      pending_deletions: 1,
      new_requests_last_30_days: 4,
    });
  });

  it('plans each member with its id alone, so the balance is read as the filing reads it', async () => {
    const ids = idsOf(2);
    const { users } = fakeUsers(ids);
    const { planner, plan } = fakePlanner(() => held('no_balance', 0, 50));
    await runAccountClosurePayoutCount({ users, planner, now: NOW });
    expect(plan.mock.calls).toEqual([
      [ids[0].toHexString()],
      [ids[1].toHexString()],
    ]);
  });

  it('counts payable plans as would be paid, adding whole satang (1234.56 + 0.29 = 1234.85)', async () => {
    const ids = idsOf(2);
    const amounts = new Map([
      [ids[0].toHexString(), 1234.56],
      [ids[1].toHexString(), 0.29],
    ]);
    const { users } = fakeUsers(ids);
    const { planner } = fakePlanner((userId) =>
      payable(amounts.get(userId) ?? 0),
    );
    const out = printed(
      await runAccountClosurePayoutCount({ users, planner, now: NOW }),
    );
    expect(out.would_be_paid).toEqual({ count: 2, thb_total: '1234.85' });
  });

  it('counts held plans by reason, with the THB total it read and the balances it did not read', async () => {
    const ids = idsOf(3);
    const plans = new Map([
      [ids[0].toHexString(), held('below_minimum', 20.5, 50)],
      [ids[1].toHexString(), held('no_bank_rail', 0, null)],
      [ids[2].toHexString(), held('no_balance', 0, 50)],
    ]);
    const { users } = fakeUsers(ids);
    const { planner } = fakePlanner(
      (userId) => plans.get(userId) ?? payable(0),
    );
    const out = printed(
      await runAccountClosurePayoutCount({ users, planner, now: NOW }),
    );
    expect(Object.keys(out.held as object)).toEqual([
      ...CLOSURE_COUNT_HELD_REASONS,
    ]);
    expect(out.held).toMatchObject({
      below_minimum: { count: 1, thb_total: '20.50', balance_not_read: 0 },
      no_bank_rail: { count: 1, thb_total: '0.00', balance_not_read: 1 },
      no_balance: { count: 1, thb_total: '0.00', balance_not_read: 0 },
      already_filed: { count: 0, thb_total: '0.00', balance_not_read: 0 },
    });
    expect(out.would_be_paid).toEqual({ count: 0, thb_total: '0.00' });
  });

  it('holds a refusal as the filing does, and counts other errors by class and status, never by message', async () => {
    const ids = idsOf(4);
    const outcomes = new Map<string, AccountClosurePayoutPlan | Error>([
      [
        ids[0].toHexString(),
        new HttpException(
          {
            statusCode: 503,
            code: 'MANUAL_CASHBACK_POLICY_UNRESOLVED',
            message:
              'Cashback balance is temporarily unavailable while an offer policy is verified.',
          },
          503,
        ),
      ],
      [
        ids[1].toHexString(),
        new UnauthorizedException({ message: 'User not found' }),
      ],
      [
        ids[2].toHexString(),
        new Error(
          `member ${ids[2].toHexString()} bank 0012345678 Alice Example`,
        ),
      ],
      [ids[3].toHexString(), payable(100)],
    ]);
    const { users } = fakeUsers(ids);
    const { planner } = fakePlanner(
      (userId) => outcomes.get(userId) ?? payable(0),
    );
    const out = printed(
      await runAccountClosurePayoutCount({ users, planner, now: NOW }),
    );
    expect(out.held).toMatchObject({
      balance_unavailable: { count: 1, thb_total: '0.00', balance_not_read: 1 },
    });
    expect(out.errors).toEqual({ 'UnauthorizedException:401': 1, Error: 1 });
    expect(out).toMatchObject({
      pending_deletions: 4,
      would_be_paid: { count: 1, thb_total: '100.00' },
    });
    const text = JSON.stringify(out);
    for (const id of ids) expect(text).not.toContain(id.toHexString());
    for (const secret of ['0012345678', 'Alice', 'KBANK', 'User not found']) {
      expect(text).not.toContain(secret);
    }
  });

  it('refuses above the cap before planning anyone', async () => {
    const { users, findCalls } = fakeUsers(idsOf(1), { pending: 501 });
    const { planner, plan } = fakePlanner(() => payable(100));
    const result = await runAccountClosurePayoutCount({
      users,
      planner,
      now: NOW,
    });
    expect(printed(result)).toEqual({
      script: 'count-account-closure-payouts',
      issue: 3113,
      read_only: true,
      read_at: '2026-11-01T03:00:00.000Z',
      switch_on_now: false,
      refused: 'pending_over_cap',
      pending_deletions: 501,
      cap: 500,
    });
    expect(plan).not.toHaveBeenCalled();
    expect(findCalls).toEqual([]);
  });

  it('reads pending members in _id pages of 100 and plans each exactly once', async () => {
    const ids = idsOf(250);
    const { users, findCalls } = fakeUsers(ids);
    const { planner, plan } = fakePlanner(() => held('no_balance', 0, 50));
    const out = printed(
      await runAccountClosurePayoutCount({ users, planner, now: NOW }),
    );
    expect(
      findCalls.map(
        (call) =>
          (
            call.filter._id as { $gt?: Types.ObjectId } | undefined
          )?.$gt?.toHexString() ?? null,
      ),
    ).toEqual([null, ids[99].toHexString(), ids[199].toHexString()]);
    expect(plan.mock.calls.map(([userId]) => userId)).toEqual(
      ids.map((id) => id.toHexString()),
    );
    expect(out.pending_deletions).toBe(250);
  });

  it('refuses when more pending members turn up than the cap allows', async () => {
    const { users } = fakeUsers(idsOf(4), { pending: 2 });
    const { planner, plan } = fakePlanner(() => payable(100));
    const result = await runAccountClosurePayoutCount({
      users,
      planner,
      now: NOW,
      cap: 3,
    });
    expect(printed(result)).toMatchObject({
      refused: 'pending_over_cap',
      pending_deletions: 4,
      cap: 3,
    });
    expect(plan).not.toHaveBeenCalled();
  });

  it('PIN: prints counts only, under these keys', async () => {
    const { users } = fakeUsers([]);
    const { planner } = fakePlanner(() => payable(1));
    const out = formatAccountClosurePayoutCount(
      await runAccountClosurePayoutCount({ users, planner, now: NOW }),
      { now: NOW, switchOn: true },
    );
    expect(Object.keys(out)).toEqual([
      'script',
      'issue',
      'read_only',
      'read_at',
      'switch_on_now',
      'pending_deletions',
      'would_be_paid',
      'held',
      'errors',
      'new_requests_last_30_days',
    ]);
    expect(out).toMatchObject({
      switch_on_now: true,
      pending_deletions: 0,
      would_be_paid: { count: 0, thb_total: '0.00' },
      errors: {},
    });
  });
});

describe('closureCountModule (#3113 slice 4)', () => {
  const built = closureCountModule(
    'mongodb://127.0.0.1:27017/closure_count_shape',
  );
  const providers = (built.providers ?? []) as unknown[];
  const tokenOf = (provider: unknown): unknown =>
    typeof provider === 'function'
      ? provider
      : (provider as { provide: unknown }).provide;
  const providerOf = (token: unknown) =>
    providers.find((provider) => tokenOf(provider) === token);
  const valueOf = (token: unknown) =>
    (providerOf(token) as { useValue: Record<string, unknown> }).useValue;
  const STAND_INS = [
    AdminActivityService,
    InvolveService,
    PointService,
    NotificationService,
    OpsAlertService,
    GoGoPassIndexReadinessService,
    REVENUECAT_OPTIONS,
  ];

  it('builds the real plan, balance, market and countries reads over the connection and models only', () => {
    expect(providers.map(tokenOf)).toEqual([
      AccountClosurePayoutService,
      WithdrawService,
      MarketAvailabilityService,
      CountriesService,
      UserService,
      ...STAND_INS,
    ]);
    // forRoot and forFeature only. No FxModule: the FX helper keeps no
    // stored table and sends no alert.
    expect(built.imports).toHaveLength(2);
  });

  it('resolves every constructor of the real plan from the module tokens, with no database', async () => {
    const features = built.imports?.[1] as DynamicModule;
    const modelTokens = (features.providers ?? []) as unknown as Array<{
      provide: string;
    }>;
    expect(modelTokens).toHaveLength(18);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...((built.providers ?? []) as Provider[]),
        ...modelTokens.map(({ provide }) => ({ provide, useValue: {} })),
        { provide: getConnectionToken(), useValue: {} },
      ],
    }).compile();
    expect(moduleRef.get(AccountClosurePayoutService)).toBeInstanceOf(
      AccountClosurePayoutService,
    );
    await moduleRef.close();
  });

  it('gives every other dependency a stand-in that refuses any call and offers Nest no hook', () => {
    for (const token of STAND_INS) {
      const standIn = valueOf(token);
      expect(standIn.then).toBeUndefined();
      expect(standIn.onModuleInit).toBeUndefined();
      expect(standIn.onApplicationBootstrap).toBeUndefined();
      expect(() => (standIn.dispatch as () => unknown)()).toThrow(
        ClosureCountRefusedError,
      );
      expect(() => (standIn.appendRequired as () => unknown)()).toThrow(
        ClosureCountRefusedError,
      );
    }
  });

  it('hands the filing function to nobody', () => {
    const userService = valueOf(UserService);
    expect(Object.keys(userService)).toEqual(['setAccountClosurePayout']);
    expect(
      (userService.setAccountClosurePayout as (handler: unknown) => unknown)(
        jest.fn(),
      ),
    ).toBeUndefined();
  });

  it('reads the countries registry the way the API does, without its boot seed', async () => {
    const provider = providerOf(CountriesService) as {
      useFactory: (...deps: unknown[]) => CountriesService;
      inject: unknown[];
    };
    expect(provider.inject).toEqual([
      getModelToken(CountryEntry.name),
      getModelToken(AdminRegion.name),
      AdminActivityService,
    ]);
    const bulkWrite = jest.fn();
    const rows = [
      {
        iso2: 'TH',
        name: 'Thailand',
        timezone: 'Asia/Bangkok',
        locale_ids: [],
        payout_rails: ['bank'],
        fee_lane: 'THB',
      },
    ];
    const entryModel = {
      bulkWrite,
      find: () => ({
        sort: () => ({ lean: () => ({ exec: async () => rows }) }),
      }),
    };
    const countries = provider.useFactory(
      entryModel,
      {},
      refusingStandIn('AdminActivityService'),
    );
    countries.onApplicationBootstrap();
    expect(bulkWrite).not.toHaveBeenCalled();
    await expect(countries.list()).resolves.toEqual({
      countries: [expect.objectContaining({ iso2: 'TH' })],
    });
  });
});

describe('refuseDatabaseWrites (#3113 slice 4)', () => {
  it('makes every collection and database write throw, leaves reads alone, and undoes cleanly', () => {
    const collection = mongoose.mongo.Collection.prototype as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const db = mongoose.mongo.Db.prototype as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const originalFind = collection.find;
    const originalInsertOne = collection.insertOne;
    const restore = refuseDatabaseWrites();
    try {
      // First, so a missing refusal fails here before any real driver call.
      expect(collection.insertOne).not.toBe(originalInsertOne);
      for (const name of [
        'insertOne',
        'insertMany',
        'updateOne',
        'updateMany',
        'replaceOne',
        'deleteOne',
        'deleteMany',
        'findOneAndUpdate',
        'findOneAndReplace',
        'findOneAndDelete',
        'bulkWrite',
        'createIndex',
        'createIndexes',
        'dropIndex',
        'drop',
        'rename',
      ]) {
        expect(() => collection[name].call({})).toThrow(
          ClosureCountWriteRefusedError,
        );
      }
      for (const name of [
        'createCollection',
        'dropCollection',
        'dropDatabase',
        'createIndex',
      ]) {
        expect(() => db[name].call({})).toThrow(ClosureCountWriteRefusedError);
      }
      expect(collection.find).toBe(originalFind);
    } finally {
      restore();
    }
    expect(collection.insertOne).toBe(originalInsertOne);
  });
});

describe('runClosureCountCli (#3113 slice 4)', () => {
  let createContext: jest.SpyInstance;
  let errors: jest.SpyInstance;
  let logs: jest.SpyInstance;

  beforeEach(() => {
    createContext = jest
      .spyOn(NestFactory, 'createApplicationContext')
      .mockRejectedValue(new Error('unit tests never connect'));
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    logs = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(['--apply', '--confirm', '--write', '--payout'])(
    'given %s > then it refuses, as there is no apply mode, and never connects',
    async (flag) => {
      await expect(
        runClosureCountCli([flag], {
          MONGO_URI: 'mongodb://127.0.0.1:27017/closure_count',
        }),
      ).resolves.toBe(2);
      expect(errors).toHaveBeenCalledWith(
        `Refusing ${flag}: this audit is read-only and has no apply mode.`,
      );
      expect(createContext).not.toHaveBeenCalled();
    },
  );

  it('given an unknown flag, or no MONGO_URI > then it refuses and never connects', async () => {
    await expect(
      runClosureCountCli(['--limit=5'], {
        MONGO_URI: 'mongodb://127.0.0.1:27017/closure_count',
      }),
    ).resolves.toBe(2);
    expect(errors).toHaveBeenCalledWith('Unknown argument: --limit=5');
    await expect(runClosureCountCli([], {})).resolves.toBe(2);
    expect(errors).toHaveBeenCalledWith(
      'MONGO_URI is required (run it in the gogocash-api container).',
    );
    expect(createContext).not.toHaveBeenCalled();
  });

  it('given --help > then it prints the usage, which says there is no apply mode, and never connects', async () => {
    await expect(runClosureCountCli(['--help'], {})).resolves.toBe(0);
    expect(String(logs.mock.calls[0]?.[0])).toContain('There is no apply mode');
    expect(createContext).not.toHaveBeenCalled();
  });
});
