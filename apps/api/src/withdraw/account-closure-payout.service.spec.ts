import {
  ConflictException,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { resolveMarketAvailability } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { WriteFenceLostError } from 'src/common/scheduler-lock/scheduler-fence';
import { UserModule } from 'src/user/user.module';
import {
  ACCOUNT_CLOSURE_ALREADY_FILED,
  ACCOUNT_CLOSURE_BALANCE_CHANGED,
} from './account-closure-payout';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { WithdrawModule } from './withdraw.module';
import { BALANCE_READ_FX } from './withdraw.service';

const USER_ID = '64b0000000000000000a3113';
const WITHDRAW_ID = '64b0000000000000000b3113';

const KBANK = {
  _id: 'm1',
  account_no: '0012345678',
  account_name: 'Alice',
  bank_name: 'KBANK',
  is_default: true,
  needs_update_at: null,
};

const lean = <T>(value: T) => ({ lean: jest.fn().mockResolvedValue(value) });

const filed = (reused: boolean) => ({
  message: 'Withdraw request created',
  data: { _id: new Types.ObjectId(WITHDRAW_ID) },
  status: 'success',
  reused,
});

function arrange(
  options: {
    member?: Record<string, unknown>;
    balanceThb?: number;
    minimumThb?: number;
    existing?: unknown;
    priorPayouts?: Array<Record<string, unknown>>;
    methods?: unknown[];
    /** #5862 L-6: members whose deletion was cancelled with a closure payout unsent. */
    cancelled?: unknown[];
  } = {},
) {
  const member = {
    _id: new Types.ObjectId(USER_ID),
    market: 'TH',
    wallet_frozen: false,
    anonymized_at: null,
    deletion_requested_at: new Date('2026-10-30T03:00:00Z'),
    ...options.member,
  };
  const userModel = {
    findById: jest.fn().mockReturnValue(lean(member)),
    // #5862 L-6: the sweep's read of the members whose deletion was cancelled.
    find: jest.fn().mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue(options.cancelled ?? []),
      }),
    }),
  };
  const existingRows =
    options.priorPayouts ??
    (options.existing ? [options.existing as Record<string, unknown>] : []);
  const withdrawModel = {
    find: jest.fn().mockReturnValue(lean(existingRows)),
    // #5862 L-6: the sweep's read of the members with an unsent closure payout.
    distinct: jest.fn().mockReturnValue({
      exec: jest
        .fn()
        .mockResolvedValue(
          (options.cancelled ?? []).map((row) => (row as { _id: unknown })._id),
        ),
    }),
  };
  const withdrawMethodModel = {
    find: jest.fn().mockReturnValue(lean(options.methods ?? [KBANK])),
  };
  const withdrawService = {
    checkWithdraw: jest.fn().mockResolvedValue({
      netAmountTHB: options.balanceThb ?? 1234.567,
      fee: {
        minimum_withdraw_thb: options.minimumThb ?? 50,
        fee_withdraw_thb: 20,
      },
    }),
    createBankTransfer: jest.fn().mockResolvedValue(filed(false)),
    rejectAccountClosurePayoutOnCancel: jest
      .fn()
      .mockResolvedValue({ kind: 'absent' }),
  };
  const marketAvailability = {
    getAvailability: jest.fn().mockResolvedValue(resolveMarketAvailability([])),
  };
  const userService = {
    setAccountClosurePayout: jest.fn(),
    setAccountClosurePayoutCancel: jest.fn(),
    setAccountClosurePayoutSweep: jest.fn(),
  };
  const service = new AccountClosurePayoutService(
    new MongoAccountClosurePayoutAdapter(
      userModel as never,
      withdrawModel as never,
      withdrawMethodModel as never,
    ),
    withdrawService as never,
    marketAvailability as never,
    userService as never,
  );
  return { service, userModel, withdrawModel, withdrawService, userService };
}

const ENV_KEYS = [
  'ACCOUNT_CLOSURE_PAYOUT_ENABLED',
  'WITHDRAWAL_REQUESTS_ENABLED',
  'WITHDRAWALS_ENABLED',
  'WITHDRAW_PAYOUT_VALIDATION',
] as const;

describe('AccountClosurePayoutService (#3113 decision 17)', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED = '1';
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    jest.restoreAllMocks();
  });

  it.each([undefined, '0', 'TRUE', 'yes'])(
    'given the switch is %p > then it files nothing and reads nothing',
    async (value) => {
      if (value === undefined)
        delete process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED;
      else process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED = value;
      const { service, userModel, withdrawService } = arrange();

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'skipped',
        reason: 'switch_off',
      });
      expect(userModel.findById).not.toHaveBeenCalled();
      expect(withdrawService.checkWithdraw).not.toHaveBeenCalled();
      expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
    },
  );

  it('given a member deleting their account with 1234.567 THB Confirmed and a saved bank method > then it files one fee-free bank withdrawal of 1234.56 THB under the closure key', async () => {
    const { service, userModel, withdrawModel, withdrawService } = arrange();

    const outcome = await service.fileForDeletion(USER_ID);

    expect(outcome).toEqual({
      kind: 'filed',
      withdrawId: WITHDRAW_ID,
      amount: 1234.56,
      currency: 'THB',
      replayed: false,
    });
    expect(userModel.findById).toHaveBeenCalledTimes(1);
    expect(withdrawService.checkWithdraw).toHaveBeenCalledWith(USER_ID);
    expect(withdrawModel.find).toHaveBeenCalledWith(
      {
        user_id: new Types.ObjectId(USER_ID),
        $or: [
          { idempotency_key: 'account-closure:v1' },
          {
            idempotency_key: {
              $gte: 'account-closure:v1:',
              $lt: 'account-closure:v1;',
            },
          },
        ],
      },
      { _id: 1, idempotency_key: 1, status: 1 },
    );
    expect(withdrawService.createBankTransfer).toHaveBeenCalledTimes(1);
    expect(withdrawService.createBankTransfer).toHaveBeenCalledWith(
      {
        account_name: 'Alice',
        account_number: '0012345678',
        bank_name: 'KBANK',
        amount_net: 1234.56,
        amount_total: 1234.56,
        currency: 'THB',
      },
      USER_ID,
      'account-closure:v1',
      { accountClosure: true },
    );
  });

  it('given the closure command replays an earlier one > then it reports that payout, not a second one', async () => {
    const { service, withdrawService } = arrange();
    withdrawService.createBankTransfer.mockResolvedValue(filed(true));

    await expect(service.fileForDeletion(USER_ID)).resolves.toMatchObject({
      kind: 'filed',
      replayed: true,
    });
  });

  it('given two deletion taps at once > then both use the one closure key, so the second can only replay the first', async () => {
    const { service, withdrawService } = arrange();
    withdrawService.createBankTransfer
      .mockResolvedValueOnce(filed(false))
      .mockResolvedValueOnce(filed(true));

    const [first, second] = await Promise.all([
      service.fileForDeletion(USER_ID),
      service.fileForDeletion(USER_ID),
    ]);

    expect(first).toMatchObject({ kind: 'filed', replayed: false });
    expect(second).toMatchObject({ kind: 'filed', replayed: true });
    expect(
      withdrawService.createBankTransfer.mock.calls.map((call) => call[2]),
    ).toEqual(['account-closure:v1', 'account-closure:v1']);
  });

  it.each([
    'pending',
    'awaiting_payout_details',
    'approved',
    'paid',
    'completed',
  ])(
    'given a %s closure payout already exists for this account > then it files nothing (already_filed)',
    async (status) => {
      const { service, withdrawService } = arrange({
        priorPayouts: [
          {
            _id: new Types.ObjectId(WITHDRAW_ID),
            idempotency_key: 'account-closure:v1',
            status,
          },
        ],
      });

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'skipped',
        reason: 'already_filed',
      });
      expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
    },
  );

  it.each(['rejected', 'returned'])(
    '#3113 Call 4: given the prior closure payout ended in %s > then it re-files under account-closure:v1:2',
    async (status) => {
      const { service, withdrawService } = arrange({
        priorPayouts: [
          {
            _id: new Types.ObjectId(WITHDRAW_ID),
            idempotency_key: 'account-closure:v1',
            status,
          },
        ],
      });

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'filed',
        withdrawId: WITHDRAW_ID,
        amount: 1234.56,
        currency: 'THB',
        replayed: false,
      });
      expect(withdrawService.createBankTransfer).toHaveBeenCalledTimes(1);
      expect(withdrawService.createBankTransfer).toHaveBeenCalledWith(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          bank_name: 'KBANK',
          amount_net: 1234.56,
          amount_total: 1234.56,
          currency: 'THB',
        },
        USER_ID,
        'account-closure:v1:2',
        { accountClosure: true },
      );
    },
  );

  it('#3113 Call 4: given two prior released closure payouts (rejected then returned) > then it re-files under account-closure:v1:3', async () => {
    const { service, withdrawService } = arrange({
      priorPayouts: [
        {
          _id: new Types.ObjectId(),
          idempotency_key: 'account-closure:v1',
          status: 'rejected',
        },
        {
          _id: new Types.ObjectId(),
          idempotency_key: 'account-closure:v1:2',
          status: 'returned',
        },
      ],
    });

    await expect(service.fileForDeletion(USER_ID)).resolves.toMatchObject({
      kind: 'filed',
      amount: 1234.56,
      replayed: false,
    });
    expect(withdrawService.createBankTransfer.mock.calls[0][2]).toBe(
      'account-closure:v1:3',
    );
  });

  it('#3113 Call 4: given attempt 1 rejected and attempt 2 approved or paid > then re-filing is blocked (already_filed)', async () => {
    for (const status of ['pending', 'approved', 'paid', 'completed']) {
      const { service, withdrawService } = arrange({
        priorPayouts: [
          {
            _id: new Types.ObjectId(),
            idempotency_key: 'account-closure:v1',
            status: 'rejected',
          },
          {
            _id: new Types.ObjectId(),
            idempotency_key: 'account-closure:v1:2',
            status,
          },
        ],
      });

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'skipped',
        reason: 'already_filed',
      });
      expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
    }
  });

  it('#3113 Call 4: given two concurrent re-file taps after a rejected attempt > both derive account-closure:v1:2 so the second replays', async () => {
    const { service, withdrawService } = arrange({
      priorPayouts: [
        {
          _id: new Types.ObjectId(),
          idempotency_key: 'account-closure:v1',
          status: 'rejected',
        },
      ],
    });
    withdrawService.createBankTransfer
      .mockResolvedValueOnce(filed(false))
      .mockResolvedValueOnce(filed(true));

    const [first, second] = await Promise.all([
      service.fileForDeletion(USER_ID),
      service.fileForDeletion(USER_ID),
    ]);

    expect(first).toMatchObject({ kind: 'filed', replayed: false });
    expect(second).toMatchObject({ kind: 'filed', replayed: true });
    expect(
      withdrawService.createBankTransfer.mock.calls.map((call) => call[2]),
    ).toEqual(['account-closure:v1:2', 'account-closure:v1:2']);
  });

  it('#3113 Call 4: given attempt 1 releases between balance read and history read so locked balance increases > re-plans once and files full unlocked balance', async () => {
    const { service, withdrawService, withdrawModel } = arrange({
      priorPayouts: [],
      balanceThb: 200,
    });
    // First planWithSlot read saw no prior payouts and 200 THB; second sees rejected attempt 1 and 500 THB.
    withdrawModel.find.mockReturnValueOnce(lean([])).mockReturnValueOnce(
      lean([
        {
          _id: new Types.ObjectId(WITHDRAW_ID),
          idempotency_key: 'account-closure:v1',
          status: 'rejected',
        },
      ]),
    );
    withdrawService.checkWithdraw
      .mockResolvedValueOnce({
        netAmountTHB: 200,
        fee: { minimum_withdraw_thb: 50, fee_withdraw_thb: 20 },
      })
      .mockResolvedValueOnce({
        netAmountTHB: 500,
        fee: { minimum_withdraw_thb: 50, fee_withdraw_thb: 20 },
      });
    withdrawService.createBankTransfer
      .mockRejectedValueOnce(
        new ConflictException({
          statusCode: 409,
          code: ACCOUNT_CLOSURE_BALANCE_CHANGED,
          message: 'changed',
        }),
      )
      .mockResolvedValueOnce(filed(false));

    await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
      kind: 'filed',
      withdrawId: WITHDRAW_ID,
      amount: 500,
      currency: 'THB',
      replayed: false,
    });
    expect(withdrawService.createBankTransfer).toHaveBeenCalledTimes(2);
    expect(withdrawService.createBankTransfer.mock.calls[1][0]).toMatchObject({
      amount_net: 500,
      amount_total: 500,
    });
    expect(withdrawService.createBankTransfer.mock.calls[1][2]).toBe(
      'account-closure:v1:2',
    );
  });

  it('#3113 Call 4: given repeated ACCOUNT_CLOSURE_BALANCE_CHANGED conflicts > skips as balance_changed without throwing', async () => {
    const { service, withdrawService } = arrange({ balanceThb: 200 });
    const conflict = new ConflictException({
      statusCode: 409,
      code: ACCOUNT_CLOSURE_BALANCE_CHANGED,
      message: 'changed',
    });
    withdrawService.createBankTransfer
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict);

    await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'balance_changed',
    });
    expect(withdrawService.createBankTransfer).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'no deletion was requested',
      { deletion_requested_at: null },
      'not_pending_deletion',
    ],
    [
      'the account is already erased',
      { anonymized_at: new Date('2026-10-01T00:00:00Z') },
      'anonymized',
    ],
    ['the wallet is frozen', { wallet_frozen: true }, 'wallet_frozen'],
    ['the market has no bank rail', { market: 'VN' }, 'no_bank_rail'],
  ])(
    'given %s > then it files nothing (%s)',
    async (_label, member, reason) => {
      const { service, withdrawService } = arrange({ member });

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'skipped',
        reason,
      });
      expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
    },
  );

  it.each<[number, string]>([
    [0, 'no_balance'],
    [49.999, 'below_minimum'],
  ])(
    'given a Confirmed balance of %p THB > then it files nothing (%s) and the balance stays held',
    async (balanceThb, reason) => {
      const { service, withdrawService } = arrange({ balanceThb });

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'skipped',
        reason,
      });
      expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
    },
  );

  it('given exactly the 50 THB minimum > then it files 50 THB ("50 THB or more")', async () => {
    const { service, withdrawService } = arrange({ balanceThb: 50 });

    await expect(service.fileForDeletion(USER_ID)).resolves.toMatchObject({
      kind: 'filed',
      amount: 50,
    });
    expect(withdrawService.createBankTransfer.mock.calls[0][0]).toMatchObject({
      amount_net: 50,
      amount_total: 50,
    });
  });

  it('given the THB minimum is 100 > then an 80 THB balance is below it (the threshold is the live minimum, not a copy)', async () => {
    const { service } = arrange({ balanceThb: 80, minimumThb: 100 });

    await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'below_minimum',
    });
  });

  it.each<[string, unknown[]]>([
    ['no saved method', []],
    [
      'only a method a returned transfer flagged',
      [{ ...KBANK, needs_update_at: new Date('2026-10-20T00:00:00Z') }],
    ],
  ])(
    'given %s > then it files nothing (no_bank_method)',
    async (_label, methods) => {
      const { service, withdrawService } = arrange({ methods });

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'skipped',
        reason: 'no_bank_method',
      });
      expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
    },
  );

  it('given payout validation is enforced and the saved account number is malformed > then it files nothing; in shadow mode it files, as a normal request would', async () => {
    const methods = [{ ...KBANK, account_no: '12' }];
    process.env.WITHDRAW_PAYOUT_VALIDATION = 'enforce';
    const enforced = arrange({ methods });

    await expect(enforced.service.fileForDeletion(USER_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'payout_details_invalid',
    });
    expect(enforced.withdrawService.createBankTransfer).not.toHaveBeenCalled();

    process.env.WITHDRAW_PAYOUT_VALIDATION = 'shadow';
    const shadow = arrange({ methods });
    await expect(
      shadow.service.fileForDeletion(USER_ID),
    ).resolves.toMatchObject({
      kind: 'filed',
    });
  });

  it('given withdrawal requests are paused > then it files nothing (withdrawals_paused)', async () => {
    process.env.WITHDRAWAL_REQUESTS_ENABLED = 'false';
    const { service, withdrawService } = arrange();

    await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'withdrawals_paused',
    });
    expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
  });

  it.each<[string, unknown, string]>([
    [
      'the bank returned the last transfer to that account',
      new ConflictException({
        statusCode: 409,
        code: 'PAYOUT_ACCOUNT_RETURNED',
        message: 'x',
      }),
      'account_returned',
    ],
    [
      'the closure key is bound to a different payout',
      new ConflictException({
        statusCode: 409,
        code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH',
        message: 'x',
      }),
      'already_filed',
    ],
    [
      'a blocking closure payout appeared under the member lock (#3113 Call 4)',
      new ConflictException({
        statusCode: 409,
        code: ACCOUNT_CLOSURE_ALREADY_FILED,
        message: 'x',
      }),
      'already_filed',
    ],
    [
      'a duplicate key error on the closure attempt key',
      new DuplicateKeyError(),
      'already_filed',
    ],
  ])(
    'given %s > then it reports a skip, not an error',
    async (_label, error, reason) => {
      const { service, withdrawService } = arrange();
      withdrawService.createBankTransfer.mockRejectedValue(error);

      await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
        kind: 'skipped',
        reason,
      });
    },
  );

  it('given the balance cannot be read while an offer policy is checked > then it reports balance_unavailable', async () => {
    const { service, withdrawService } = arrange();
    withdrawService.checkWithdraw.mockRejectedValue(
      new HttpException(
        {
          statusCode: 503,
          code: 'MANUAL_CASHBACK_POLICY_UNRESOLVED',
          message: 'x',
        },
        503,
      ),
    );

    await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'balance_unavailable',
    });
  });

  it('given an unexpected failure > then it rethrows (the deletion caller logs it)', async () => {
    const { service, withdrawService } = arrange();
    withdrawService.createBankTransfer.mockRejectedValue(new Error('db down'));

    await expect(service.fileForDeletion(USER_ID)).rejects.toThrow('db down');
  });

  it('logs carry the outcome only, never the member id or bank details', async () => {
    const logged = [
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
    ];

    await arrange().service.fileForDeletion(USER_ID);
    await arrange({ methods: [] }).service.fileForDeletion(USER_ID);

    const text = JSON.stringify(logged.map((spy) => spy.mock.calls));
    expect(text).toContain('account_closure_payout');
    for (const secret of [USER_ID, '0012345678', 'Alice', 'KBANK']) {
      expect(text).not.toContain(secret);
    }
  });

  it('plan > answers without filing, without a deletion request and whatever the switch says (the balance step reads it later)', async () => {
    delete process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED;
    const { service, withdrawService } = arrange({
      member: { deletion_requested_at: null },
    });

    await expect(service.plan(USER_ID)).resolves.toEqual({
      kind: 'payable',
      amount: 1234.56,
      currency: 'THB',
      minWithdraw: 50,
      method: {
        account_name: 'Alice',
        account_number: '0012345678',
        bank_name: 'KBANK',
      },
    });
    expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
  });

  it('onModuleInit > registers fileForDeletion as the account-closure payout on UserService', async () => {
    const { service, userService, withdrawService } = arrange();

    service.onModuleInit();

    expect(userService.setAccountClosurePayout).toHaveBeenCalledTimes(1);
    const handler = userService.setAccountClosurePayout.mock.calls[0][0] as (
      userId: string,
    ) => Promise<unknown>;
    await expect(handler(USER_ID)).resolves.toMatchObject({ kind: 'filed' });
    expect(withdrawService.createBankTransfer).toHaveBeenCalledTimes(1);
  });

  // #5862 R-L6: a cancelled deletion rejects the still-unsent closure payout.
  describe('cancelForDeletion (#5862 R-L6)', () => {
    it('onModuleInit > registers cancelForDeletion as the closure payout cancel on UserService', async () => {
      const { service, userService, withdrawService } = arrange();
      withdrawService.rejectAccountClosurePayoutOnCancel.mockResolvedValue({
        kind: 'rejected',
        withdrawId: WITHDRAW_ID,
        companions: 0,
      });

      service.onModuleInit();

      expect(userService.setAccountClosurePayoutCancel).toHaveBeenCalledTimes(
        1,
      );
      const handler = userService.setAccountClosurePayoutCancel.mock
        .calls[0][0] as (userId: string) => Promise<unknown>;
      await expect(handler(USER_ID)).resolves.toMatchObject({
        kind: 'rejected',
      });
      expect(
        withdrawService.rejectAccountClosurePayoutOnCancel,
      ).toHaveBeenCalledWith(USER_ID);
    });

    it('given a pending closure payout > then it is rejected and one line says so with userRef only', async () => {
      const { service, withdrawService } = arrange();
      withdrawService.rejectAccountClosurePayoutOnCancel.mockResolvedValue({
        kind: 'rejected',
        withdrawId: WITHDRAW_ID,
        companions: 0,
      });
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      await expect(service.cancelForDeletion(USER_ID)).resolves.toMatchObject({
        kind: 'rejected',
      });

      expect(log.mock.calls.map((call) => String(call[0]))).toEqual([
        `account_closure_payout cancelled userRef=${USER_ID.slice(-6)}`,
      ]);
      expect(JSON.stringify(log.mock.calls)).not.toContain(USER_ID);
    });

    it('given an approved or paid closure payout > then it is left alone and a warning names its status and userRef, never the member', async () => {
      const { service, withdrawService } = arrange();
      withdrawService.rejectAccountClosurePayoutOnCancel.mockResolvedValue({
        kind: 'left',
        status: 'approved',
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(service.cancelForDeletion(USER_ID)).resolves.toEqual({
        kind: 'left',
        status: 'approved',
      });

      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        `account_closure_payout left_on_cancel status=approved userRef=${USER_ID.slice(-6)}`,
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(USER_ID);
    });

    it.each([
      [{ kind: 'absent' }],
      [{ kind: 'already_released', status: 'rejected' }],
    ])('given %p > then nothing is logged', async (outcome) => {
      const { service, withdrawService } = arrange();
      withdrawService.rejectAccountClosurePayoutOnCancel.mockResolvedValue(
        outcome,
      );
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(service.cancelForDeletion(USER_ID)).resolves.toEqual(
        outcome,
      );

      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  // #5862 review round 1, L-6: the daily deletion run takes back every
  // still-unsent closure payout whose deletion was cancelled, even when the
  // cancel's own reject failed.
  describe('sweepCancelledDeletions (#5862 L-6)', () => {
    const OTHER_ID = '64b0000000000000000d5862';

    it('onModuleInit > registers the sweep on UserService, which runs it with the daily deletion run', async () => {
      const { service, userService } = arrange();

      service.onModuleInit();

      expect(userService.setAccountClosurePayoutSweep).toHaveBeenCalledTimes(1);
      const handler = userService.setAccountClosurePayoutSweep.mock
        .calls[0][0] as () => Promise<unknown>;
      await expect(handler()).resolves.toEqual({
        found: 0,
        rejected: 0,
        kept: 0,
        failed: 0,
      });
    });

    it('rejects each found closure payout as the daily sweep; one that throws never stops the next, and the logs carry userRef only', async () => {
      const { service, withdrawService } = arrange({
        cancelled: [
          { _id: new Types.ObjectId(USER_ID) },
          { _id: new Types.ObjectId(OTHER_ID) },
        ],
      });
      withdrawService.rejectAccountClosurePayoutOnCancel
        .mockRejectedValueOnce(new TypeError(`boom for ${USER_ID}`))
        .mockResolvedValueOnce({
          kind: 'rejected',
          withdrawId: WITHDRAW_ID,
          companions: 0,
        });
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      await expect(service.sweepCancelledDeletions()).resolves.toEqual({
        found: 2,
        rejected: 1,
        kept: 0,
        failed: 1,
      });

      expect(
        withdrawService.rejectAccountClosurePayoutOnCancel.mock.calls,
      ).toEqual([
        [USER_ID, 'daily_sweep'],
        [OTHER_ID, 'daily_sweep'],
      ]);
      expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
        `account_closure_payout sweep_failed TypeError userRef=${USER_ID.slice(-6)}`,
      ]);
      expect(log.mock.calls.map((call) => String(call[0]))).toEqual([
        `account_closure_payout cancelled source=daily_sweep userRef=${OTHER_ID.slice(-6)}`,
        'account_closure_payout sweep found=2 rejected=1 kept=0 failed=1',
      ]);
      const lines = JSON.stringify([errors.mock.calls, log.mock.calls]);
      expect(lines).not.toContain(USER_ID);
      expect(lines).not.toContain(OTHER_ID);
    });

    it('a member who asked to delete again since > the payout is kept, counted as kept', async () => {
      const { service, withdrawService } = arrange({
        cancelled: [{ _id: new Types.ObjectId(USER_ID) }],
      });
      withdrawService.rejectAccountClosurePayoutOnCancel.mockResolvedValueOnce({
        kind: 'deletion_pending',
      });

      await expect(service.sweepCancelledDeletions()).resolves.toEqual({
        found: 1,
        rejected: 0,
        kept: 1,
        failed: 0,
      });
    });

    it('nothing found > no reject and no log line', async () => {
      const { service, withdrawService } = arrange();
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      await service.sweepCancelledDeletions();

      expect(
        withdrawService.rejectAccountClosurePayoutOnCancel,
      ).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });

    it('#6358 Part 2 D: a reject refused by the write fence > the sweep ends there, not counted as failed, with one scheduler_fence_refused warning', async () => {
      const { service, withdrawService } = arrange({
        cancelled: [
          { _id: new Types.ObjectId(USER_ID) },
          { _id: new Types.ObjectId(OTHER_ID) },
        ],
      });
      withdrawService.rejectAccountClosurePayoutOnCancel.mockRejectedValueOnce(
        new WriteFenceLostError(),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      await expect(service.sweepCancelledDeletions()).resolves.toEqual({
        found: 2,
        rejected: 0,
        kept: 0,
        failed: 0,
      });

      expect(
        withdrawService.rejectAccountClosurePayoutOnCancel.mock.calls,
      ).toEqual([[USER_ID, 'daily_sweep']]);
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        'account_closure_payout sweep scheduler_fence_refused found=2 rejected=0 kept=0 failed=0',
      ]);
      expect(errors).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });
  });

  // #3113 slice 2: the read the app's "withdraw first" step makes before a
  // deletion. One source of truth: answer() is plan(), the plan the filing runs.
  describe('answer (GET /withdraw/account-closure-payout, #3113 slice 2)', () => {
    const PAYABLE_ANSWER = {
      amount: 1234.56,
      currency: 'THB',
      min_withdraw: 50,
      payable: true,
      reason: null,
      bank: { bank_name: 'KBANK', account_last4: '5678' },
      files_on_delete: true,
    };

    it('given 1234.567 THB Confirmed, a saved KBANK account, no deletion pending and the switch on > then 1234.56 THB, the 50 THB minimum, the bank ending 5678 and files_on_delete true, read like POST /withdraw/check', async () => {
      const { service, withdrawService } = arrange({
        member: { deletion_requested_at: null },
      });

      await expect(service.answer(USER_ID)).resolves.toEqual(PAYABLE_ANSWER);
      expect(withdrawService.checkWithdraw).toHaveBeenCalledTimes(1);
      expect(withdrawService.checkWithdraw).toHaveBeenCalledWith(
        USER_ID,
        undefined,
        BALANCE_READ_FX,
      );
      expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
    });

    it.each([undefined, '0', 'TRUE'])(
      'given the switch is %p > then the balance, the minimum and the bank still come back, with files_on_delete false',
      async (value) => {
        if (value === undefined) {
          delete process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED;
        } else {
          process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED = value;
        }
        const { service, withdrawService } = arrange();

        await expect(service.answer(USER_ID)).resolves.toEqual({
          ...PAYABLE_ANSWER,
          files_on_delete: false,
        });
        expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
      },
    );

    it.each<[string, Parameters<typeof arrange>[0], Record<string, unknown>]>([
      [
        '30 THB, under the 50 THB minimum',
        { balanceThb: 30 },
        { amount: 30, min_withdraw: 50, reason: 'below_minimum' },
      ],
      [
        'no Confirmed balance',
        { balanceThb: 0 },
        { amount: 0, min_withdraw: 50, reason: 'no_balance' },
      ],
      [
        'a closure payout already filed (pending)',
        {
          existing: {
            _id: new Types.ObjectId(WITHDRAW_ID),
            idempotency_key: 'account-closure:v1',
            status: 'pending',
          },
        },
        { amount: 1234.56, min_withdraw: 50, reason: 'already_filed' },
      ],
      [
        'no saved bank method',
        { methods: [] },
        { amount: 1234.56, min_withdraw: 50, reason: 'no_bank_method' },
      ],
      [
        'a frozen wallet (the balance is not read)',
        { member: { wallet_frozen: true } },
        { amount: 0, min_withdraw: null, reason: 'wallet_frozen' },
      ],
      [
        'a market with no bank rail (the balance is not read)',
        { member: { market: 'VN' } },
        { amount: 0, min_withdraw: null, reason: 'no_bank_rail' },
      ],
    ])(
      'given %s > then not payable: the reason, no bank and files_on_delete false',
      async (_label, options, expected) => {
        const { service } = arrange(options);

        await expect(service.answer(USER_ID)).resolves.toEqual({
          currency: 'THB',
          payable: false,
          bank: null,
          files_on_delete: false,
          ...expected,
        });
      },
    );

    it.each(['rejected', 'returned'])(
      '#3113 Call 4: given only a %s closure payout > then answer reports payable and files_on_delete true when switch is on',
      async (status) => {
        const { service } = arrange({
          priorPayouts: [
            {
              _id: new Types.ObjectId(WITHDRAW_ID),
              idempotency_key: 'account-closure:v1',
              status,
            },
          ],
        });

        await expect(service.answer(USER_ID)).resolves.toEqual(PAYABLE_ANSWER);
      },
    );

    it('given an id that is not a member id > then 401, and nothing is read', async () => {
      const { service, userModel, withdrawService } = arrange();

      await expect(service.answer('not-an-id')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(userModel.findById).not.toHaveBeenCalled();
      expect(withdrawService.checkWithdraw).not.toHaveBeenCalled();
    });

    it('given the balance cannot be read > then the error reaches the route, as on POST /withdraw/check', async () => {
      const { service, withdrawService } = arrange();
      const unavailable = new HttpException(
        {
          statusCode: 503,
          code: 'MANUAL_CASHBACK_POLICY_UNRESOLVED',
          message: 'x',
        },
        503,
      );
      withdrawService.checkWithdraw.mockRejectedValue(unavailable);

      await expect(service.answer(USER_ID)).rejects.toBe(unavailable);
    });

    it('never carries the account name, the full account number or the member id', async () => {
      const text = JSON.stringify(await arrange().service.answer(USER_ID));

      for (const secret of ['Alice', '0012345678', USER_ID]) {
        expect(text).not.toContain(secret);
      }
    });
  });

  it('plan > given 30 THB > then not payable (below_minimum), carrying the balance and the live minimum (#3113 slice 2)', async () => {
    const { service } = arrange({ balanceThb: 30 });

    await expect(service.plan(USER_ID)).resolves.toEqual({
      kind: 'not_payable',
      reason: 'below_minimum',
      amount: 30,
      currency: 'THB',
      minWithdraw: 50,
    });
  });

  it('plan > given a frozen wallet > then not payable before the balance read: amount 0 and minWithdraw null (#3113 slice 2)', async () => {
    const { service, withdrawService } = arrange({
      member: { wallet_frozen: true },
    });

    await expect(service.plan(USER_ID)).resolves.toEqual({
      kind: 'not_payable',
      reason: 'wallet_frozen',
      amount: 0,
      currency: 'THB',
      minWithdraw: null,
    });
    expect(withdrawService.checkWithdraw).not.toHaveBeenCalled();
  });

  it('logs carry userRef, the last 6 characters of the member id, so support can match a held balance to its member (#3113 slice 2, review LOW 4)', async () => {
    const logged = [
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
    ];

    await arrange().service.fileForDeletion(USER_ID);
    await arrange({ methods: [] }).service.fileForDeletion(USER_ID);

    const lines = logged.flatMap((spy) =>
      spy.mock.calls.map((call) => String(call[0])),
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        'account_closure_payout filed replayed=false userRef=0a3113',
        'account_closure_payout skipped reason=no_bank_method userRef=0a3113',
      ]),
    );
    const text = JSON.stringify(lines);
    for (const secret of [USER_ID, '0012345678', 'Alice', 'KBANK']) {
      expect(text).not.toContain(secret);
    }
  });

  it('WithdrawModule provides the service and imports UserModule, so the payout is registered at boot', () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      WithdrawModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      WithdrawModule,
    ) ?? []) as unknown[];
    expect(imports).toContain(UserModule);
    expect(providers).toContain(AccountClosurePayoutService);
  });
});
