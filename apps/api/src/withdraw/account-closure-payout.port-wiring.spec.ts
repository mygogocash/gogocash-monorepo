import { UnauthorizedException } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { resolveMarketAvailability } from '@gogocash/contracts';
import { Types } from 'mongoose';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { User } from 'src/user/schemas/user.schema';
import { UserService } from 'src/user/user.service';
import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import {
  ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
  MongoAccountClosurePayoutAdapter,
} from './account-closure-payout.mongo.adapter';
import {
  type AccountClosureFiledPayout,
  type AccountClosureMember,
  AccountClosurePayoutPort,
  type AccountClosureSavedMethod,
} from './account-closure-payout.port';
import { PostgresAccountClosurePayoutAdapter } from './account-closure-payout.postgres.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { Withdraw } from './schemas/withdraw.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { WithdrawModule } from './withdraw.module';
import { WithdrawService } from './withdraw.service';

function declaredDependencies(target: object) {
  const deps: Array<{ index: number; param: unknown }> =
    Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? [];
  return [...deps].sort((a, b) => a.index - b.index);
}

describe('WithdrawModule account closure payout plan wiring (#6405 Part 20a, PR B)', () => {
  const models = [User, Withdraw, WithdrawMethod].map(({ name }) =>
    getModelToken(name),
  );

  it('provides the closure adapter over User, Withdraw and WithdrawMethod models and switches on DATA_STORE', async () => {
    const imports =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, WithdrawModule) ?? [];
    expect(imports).toContain(DataAccessModule);
    const providers: unknown[] = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      WithdrawModule,
    );
    expect(providers).toContain(ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER);
    expect(ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER).toMatchObject({
      provide: AccountClosurePayoutPort,
      useFactory: expect.any(Function),
    });
    expect(declaredDependencies(MongoAccountClosurePayoutAdapter)).toEqual(
      models.map((param, index) => ({ index, param })),
    );
    const modelImports: Array<{ providers?: Array<{ provide?: unknown }> }> =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, WithdrawModule);
    const registered = modelImports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(registered).toEqual(expect.arrayContaining(models));

    const savedStore = process.env.DATA_STORE;
    const savedUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      const fakePool = { query: jest.fn(), connect: jest.fn(), end: jest.fn() };
      const pgRef = await Test.createTestingModule({
        providers: [
          ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: fakePool },
        ],
      }).compile();
      expect(pgRef.get(AccountClosurePayoutPort)).toBeInstanceOf(
        PostgresAccountClosurePayoutAdapter,
      );
      await pgRef.close();

      await expect(
        Test.createTestingModule({
          providers: [
            ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (savedStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedStore;
      if (savedUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedUrl;
    }
  });

  // #6405 Part 20b: the daily sweep's read moved behind the port too, so
  // the service injects no model.
  it('requires the closure port in the service first slot, and injects no model', () => {
    const params: unknown[] = Reflect.getMetadata(
      'design:paramtypes',
      AccountClosurePayoutService,
    );
    expect(params[0]).toBe(AccountClosurePayoutPort);
    expect(params).toHaveLength(5);
    expect(declaredDependencies(AccountClosurePayoutService)).toEqual([]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        AccountClosurePayoutService,
      ) ?? [],
    ).toEqual([4]);
  });

  it('hands the service the adapter, and the adapter each model in its own slot', async () => {
    const [user, withdraw, withdrawMethod] = models.map((token) => ({
      token,
    }));
    const moduleRef = await Test.createTestingModule({
      providers: [
        ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
        AccountClosurePayoutService,
        { provide: models[0], useValue: user },
        { provide: models[1], useValue: withdraw },
        { provide: models[2], useValue: withdrawMethod },
        { provide: WithdrawService, useValue: {} },
        { provide: MarketAvailabilityService, useValue: {} },
        { provide: UserService, useValue: {} },
      ],
    }).compile();

    const port = moduleRef.get(AccountClosurePayoutPort);
    expect(port).toBeInstanceOf(MongoAccountClosurePayoutAdapter);
    expect(port).toMatchObject({
      userModel: user,
      withdrawModel: withdraw,
      withdrawMethodModel: withdrawMethod,
    });
    const service = moduleRef.get(
      AccountClosurePayoutService,
    ) as unknown as Record<string, unknown>;
    expect(service.store).toBe(port);
    // #6405 Part 20b: no model is held beside the port.
    expect(service).not.toHaveProperty('userModel');
    expect(service).not.toHaveProperty('withdrawModel');
    await moduleRef.close();
  });
});

const USER_ID = '64b0000000000000000a3113';
const KBANK: AccountClosureSavedMethod = {
  _id: 'm1',
  account_no: '0012345678',
  account_name: 'Alice',
  bank_name: 'KBANK',
  is_default: true,
  needs_update_at: null,
};

/** A port stand-in that keeps every read it is asked, in order. */
class RecordingClosurePort extends AccountClosurePayoutPort {
  readonly reads: Array<[string, ...unknown[]]> = [];

  constructor(
    private readonly answers: {
      member?: AccountClosureMember | null;
      filed?: AccountClosureFiledPayout[];
      methods?: AccountClosureSavedMethod[] | Error;
    } = {},
  ) {
    super();
  }

  async closureMember(userId: Types.ObjectId) {
    this.reads.push(['closureMember', userId]);
    return this.answers.member === undefined
      ? { _id: userId, market: 'TH', wallet_frozen: false }
      : this.answers.member;
  }

  async filedClosurePayouts(ownerId: Types.ObjectId, idempotencyKey: string) {
    this.reads.push(['filedClosurePayouts', ownerId, idempotencyKey]);
    return this.answers.filed ?? [];
  }

  async savedMethods(ownerId: Types.ObjectId) {
    this.reads.push(['savedMethods', ownerId]);
    const methods = this.answers.methods ?? [KBANK];
    if (methods instanceof Error) throw methods;
    return methods;
  }

  // #6405 Part 20b: the cancel's methods. The plan never calls them, so each
  // one refuses by name.
  closurePayoutOwnersInStatuses(): Promise<unknown[]> {
    return notThePlans('closurePayoutOwnersInStatuses');
  }

  membersWithNoDeletion(): Promise<Array<{ _id: unknown }>> {
    return notThePlans('membersWithNoDeletion');
  }

  assertWriteFence(): Promise<void> {
    return notThePlans('assertWriteFence');
  }

  closurePayoutsInTransaction(): Promise<[]> {
    return notThePlans('closurePayoutsInTransaction');
  }

  lockMemberWithNoDeletion(): Promise<null> {
    return notThePlans('lockMemberWithNoDeletion');
  }

  rejectClosurePayoutInStatus(): Promise<boolean> {
    return notThePlans('rejectClosurePayoutInStatus');
  }

  liveHalvesOf(): Promise<[]> {
    return notThePlans('liveHalvesOf');
  }

  rejectLiveHalvesInStatus(): Promise<number> {
    return notThePlans('rejectLiveHalvesInStatus');
  }
}

function notThePlans(method: string): Promise<never> {
  return Promise.reject(new Error(`the plan never calls ${method}`));
}

describe('AccountClosurePayoutService plan reads through AccountClosurePayoutPort (#6405 Part 20a)', () => {
  const ENV_KEYS = [
    'ACCOUNT_CLOSURE_PAYOUT_ENABLED',
    'WITHDRAWAL_REQUESTS_ENABLED',
    'WITHDRAWALS_ENABLED',
    'WITHDRAW_PAYOUT_VALIDATION',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function serviceOver(port: RecordingClosurePort) {
    const withdrawService = {
      checkWithdraw: jest.fn().mockResolvedValue({
        netAmountTHB: 1234.567,
        fee: { minimum_withdraw_thb: 50, fee_withdraw_thb: 20 },
      }),
    };
    const marketAvailability = {
      getAvailability: jest
        .fn()
        .mockResolvedValue(resolveMarketAvailability([])),
    };
    const unreached = {} as never;
    return new AccountClosurePayoutService(
      port,
      withdrawService as never,
      marketAvailability as never,
      unreached,
    );
  }

  it('reads the member, then the filed closure payout under the closure key, then the saved methods, each by the member ObjectId', async () => {
    const port = new RecordingClosurePort();

    const plan = await serviceOver(port).plan(USER_ID);

    expect(plan).toMatchObject({
      kind: 'payable',
      amount: 1234.56,
      method: {
        account_name: 'Alice',
        account_number: '0012345678',
        bank_name: 'KBANK',
      },
    });
    expect(port.reads.map(([read]) => read)).toEqual([
      'closureMember',
      'filedClosurePayouts',
      'savedMethods',
    ]);
    const owner = new Types.ObjectId(USER_ID);
    expect(port.reads).toEqual([
      ['closureMember', owner],
      ['filedClosurePayouts', owner, ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY],
      ['savedMethods', owner],
    ]);
    for (const [, id] of port.reads) {
      expect(id).toBeInstanceOf(Types.ObjectId);
    }
  });

  it('reads no saved method when a blocking closure payout was filed already', async () => {
    const port = new RecordingClosurePort({
      filed: [
        {
          _id: 'w1',
          idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
          status: 'pending',
        },
      ],
    });

    await expect(serviceOver(port).plan(USER_ID)).resolves.toMatchObject({
      kind: 'not_payable',
      reason: 'already_filed',
    });
    expect(port.reads.map(([read]) => read)).toEqual([
      'closureMember',
      'filedClosurePayouts',
    ]);
  });

  it('reads saved methods when prior closure payouts are all released (rejected or returned)', async () => {
    const port = new RecordingClosurePort({
      filed: [
        {
          _id: 'w1',
          idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
          status: 'rejected',
        },
        {
          _id: 'w2',
          idempotency_key: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
          status: 'returned',
        },
      ],
    });

    await expect(serviceOver(port).plan(USER_ID)).resolves.toMatchObject({
      kind: 'payable',
      amount: 1234.56,
    });
    expect(port.reads.map(([read]) => read)).toEqual([
      'closureMember',
      'filedClosurePayouts',
      'savedMethods',
    ]);
  });

  it('refuses an unknown member after the member read alone', async () => {
    const port = new RecordingClosurePort({ member: null });

    await expect(serviceOver(port).plan(USER_ID)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(port.reads.map(([read]) => read)).toEqual(['closureMember']);
  });

  it('rejects with the store error of a refused method read, never an empty plan', async () => {
    const refused = Object.assign(new Error('fixture read refused'), {
      code: 2,
    });
    const port = new RecordingClosurePort({ methods: refused });

    await expect(serviceOver(port).plan(USER_ID)).rejects.toBe(refused);
  });
});
