import { ConflictException, HttpException, Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { resolveMarketAvailability } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { UserModule } from 'src/user/user.module';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { WithdrawModule } from './withdraw.module';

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
    methods?: unknown[];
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
  const userModel = { findById: jest.fn().mockReturnValue(lean(member)) };
  const withdrawModel = {
    findOne: jest.fn().mockReturnValue(lean(options.existing ?? null)),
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
  };
  const marketAvailability = {
    getAvailability: jest.fn().mockResolvedValue(resolveMarketAvailability([])),
  };
  const userService = { setAccountClosurePayout: jest.fn() };
  const service = new AccountClosurePayoutService(
    userModel as never,
    withdrawModel as never,
    withdrawMethodModel as never,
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
    expect(withdrawModel.findOne).toHaveBeenCalledWith(
      {
        user_id: new Types.ObjectId(USER_ID),
        idempotency_key: 'account-closure:v1',
      },
      { _id: 1 },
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

  it('given a closure payout already exists for this account > then it files nothing (one per account, a request after a cancel included)', async () => {
    const { service, withdrawService } = arrange({
      existing: { _id: new Types.ObjectId(WITHDRAW_ID) },
    });

    await expect(service.fileForDeletion(USER_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'already_filed',
    });
    expect(withdrawService.createBankTransfer).not.toHaveBeenCalled();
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
