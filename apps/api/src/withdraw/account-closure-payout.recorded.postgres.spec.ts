import { HttpException, Module, type INestApplication } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { asCaller } from 'src/admin/brand-grouping/testing/recording-kit';
import { withEnv } from 'src/admin/gogopass/testing/recorded-reads';
import {
  STEP_CLOCK,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { bootPgOfferApp } from 'src/offer/testing/postgres-offer-recording-kit';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserService } from 'src/user/user.service';

import { AccountClosurePayoutController } from './account-closure-payout.controller';
import { ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from './schemas/withdrawMethod.schema';
import {
  assertPgConfiguredIfRequired,
  describePgOfferRecorded,
  freezeStepClock,
  pgOfferRecordedHttp,
  recordedSuiteDir,
  replacePgMarketAvailability,
  replacePgUsers,
  replacePgWithdrawMethods,
  replacePgWithdraws,
  withBrokenPgTable,
} from './testing/withdraw.recorded.postgres.kit';
import { WithdrawService } from './withdraw.service';

assertPgConfiguredIfRequired();

const SUITE = 'account-closure-payout';

const memberId = (n: number) =>
  new Types.ObjectId(`64050a${n.toString(16).padStart(18, '0')}`);
const hex = (n: number) => memberId(n).toHexString();
const rowId = (group: number, n: number) =>
  new Types.ObjectId(
    `6405${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
const at = (iso: string) => new Date(iso);
const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const FEE: Row = { fee_withdraw_thb: 30, minimum_withdraw_thb: 100 };
type GateAnswer = { netAmountTHB?: unknown; fee?: Row };
type Gate = GateAnswer | (() => never);

function balanceGateStandIn() {
  const calls = callLog();
  let script: Gate = {};
  return {
    calls: calls.source,
    reset(next: Gate = {}) {
      script = next;
    },
    standIn: {
      checkWithdraw: async (id: string, access?: unknown, fx?: unknown) => {
        calls.record('checkWithdraw', id, access ?? null, fx ?? null);
        if (typeof script === 'function') script();
        const answer = script as GateAnswer;
        return {
          netAmountTHB:
            'netAmountTHB' in answer ? answer.netAmountTHB : 1234.567,
          fee: answer.fee ?? FEE,
        };
      },
    },
  };
}

function gateRefuses(status: number, code?: string): () => never {
  return () => {
    throw new HttpException(
      code
        ? { code, message: 'The balance cannot be read right now.' }
        : 'The balance cannot be read right now.',
      status,
    );
  };
}

function gateBreaks(): never {
  throw new Error('pg down');
}

const balanceGate = balanceGateStandIn();
const userService = {
  setAccountClosurePayout: () => undefined,
  setAccountClosurePayoutCancel: () => undefined,
  setAccountClosurePayoutSweep: () => undefined,
};

@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
    ]),
    CountriesModule,
    MarketAvailabilityModule,
  ],
  controllers: [AccountClosurePayoutController],
  providers: [
    ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
    AccountClosurePayoutService,
    { provide: WithdrawService, useValue: balanceGate.standIn },
    { provide: UserService, useValue: userService },
  ],
})
class AccountClosurePayoutRecordedModule {}

function member(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    market: 'TH',
    createdAt: at('2099-01-01T05:00:00.000Z'),
    updatedAt: at('2099-01-01T05:00:00.000Z'),
    ...extra,
  });
}

let methodCount = 0;
function method(owner: number, extra: Row = {}): Row {
  methodCount += 1;
  return absentKeysOut({
    _id: rowId(0x0c, methodCount),
    user_id: memberId(owner),
    account_no: `90000${String(methodCount).padStart(5, '0')}`,
    account_name: `Synthetic Holder ${owner}`,
    bank_name: 'Synthetic Bank',
    bank_code: '000',
    is_default: false,
    createdAt: at('2099-02-01T05:00:00.000Z'),
    updatedAt: at('2099-02-01T05:00:00.000Z'),
    ...extra,
  });
}

function withdrawal(n: number, owner: number, extra: Row = {}): Row {
  return {
    _id: rowId(0x0b, n),
    user_id: memberId(owner),
    status: 'pending',
    amount_total: 500,
    amount_net: 470,
    currency: 'THB',
    createdAt: at('2099-03-01T05:00:00.000Z'),
    updatedAt: at('2099-03-01T05:00:00.000Z'),
    ...extra,
  };
}

const CLOSURE_KEY = 'account-closure:v1';

const USERS: Row[] = [
  member(1),
  member(2, {
    anonymized_at: at('2099-04-01T05:00:00.000Z'),
    wallet_frozen: true,
    market: 'VN',
  }),
  member(3, { wallet_frozen: true, market: 'VN' }),
  member(4, { wallet_frozen: 'true' }),
  member(5, { market: 'VN' }),
  member(6, { market: 'ZZ' }),
  member(7, { market: '   ' }),
  member(8, { market: undefined }),
  member(9, { market: 'th' }),
  member(10, { deletion_requested_at: at('2099-05-01T05:00:00.000Z') }),
  member(11),
  member(12),
  member(13),
  member(14),
  member(15),
  member(16),
  member(17),
  member(18),
  member(19),
  member(20),
  member(21, { wallet_frozen: false, anonymized_at: null }),
];

const METHODS: Row[] = [
  method(1, {
    is_default: true,
    account_no: '123-4-56789-0',
    account_name: 'Synthetic Holder One',
    bank_name: 'Synthetic Kasikorn',
  }),
  method(1, { updatedAt: at('2099-06-01T05:00:00.000Z') }),
  ...[4, 7, 8, 9, 10, 11, 12, 13, 14, 21].map((owner) =>
    method(owner, { is_default: true }),
  ),
  method(16, { needs_update_at: at('2099-06-01T05:00:00.000Z') }),
  method(16, { account_name: '   ' }),
  method(16, { bank_name: '' }),
  method(16, { account_no: '', is_default: true }),
  method(17, { updatedAt: at('2099-02-02T05:00:00.000Z') }),
  method(17, {
    updatedAt: at('2099-02-03T05:00:00.000Z'),
    needs_update_at: null,
    account_no: '777-0-11111-7',
  }),
  method(17, {
    updatedAt: at('2099-02-04T05:00:00.000Z'),
    needs_update_at: at('2099-06-01T05:00:00.000Z'),
  }),
  method(18, { is_default: true, account_no: '111-1-11111-1' }),
  method(18, { is_default: true, account_no: '222-2-22222-2' }),
  method(18, {
    updatedAt: undefined,
    createdAt: at('2099-12-01T05:00:00.000Z'),
  }),
  method(19, { is_default: true, account_no: 'ABCD-5678' }),
  method(20, {
    is_default: true,
    account_no: ' 1234 ',
    account_name: '  Synthetic Padded  ',
    bank_name: '  Synthetic Padded Bank ',
  }),
];

const WITHDRAWALS: Row[] = [
  withdrawal(1, 12, { idempotency_key: CLOSURE_KEY }),
  withdrawal(2, 13, { idempotency_key: 'member-key-1' }),
  withdrawal(3, 14, { idempotency_key: CLOSURE_KEY }),
  withdrawal(4, 13, { idempotency_key: 'ACCOUNT-CLOSURE:V1' }),
  withdrawal(5, 21, { idempotency_key: CLOSURE_KEY, status: 'rejected' }),
];

const paused = (market: string): Row => ({
  market,
  withdrawals_enabled: false,
  updated_at: at('2099-01-01T05:00:00.000Z'),
  updated_by: 'synthetic-admin',
});

type Opts = {
  as?: number | Row;
  env?: Record<string, string | undefined>;
  gate?: Gate;
  availability?: Row[];
  failTable?: string;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const PATH = '/withdraw/account-closure-payout';
const get = (path = PATH): RecordedRequest => ({ method: 'GET', path });
const SWITCH = 'ACCOUNT_CLOSURE_PAYOUT_ENABLED';

const STEPS: Step[] = [
  ['01-payable-member-with-the-switch-off-is-told-it-will-not-file', get()],
  ['02-switch-on-with-1-files-on-delete', get(), { env: { [SWITCH]: '1' } }],
  [
    '03-switch-on-with-true-files-on-delete',
    get(),
    { env: { [SWITCH]: 'true' } },
  ],
  [
    '04-switch-set-to-true-in-capitals-reads-as-off',
    get(),
    { env: { [SWITCH]: 'TRUE' } },
  ],
  [
    '05-switch-set-to-1-with-a-space-reads-as-off',
    get(),
    { env: { [SWITCH]: ' 1' } },
  ],
  ['06-switch-set-to-yes-reads-as-off', get(), { env: { [SWITCH]: 'yes' } }],
  ['07-a-query-string-is-ignored', get(`${PATH}?userId=${hex(5)}&amount=1`)],
  [
    '08-member-id-in-capitals-is-the-same-member',
    get(),
    { as: { sub: hex(1).toUpperCase() } },
  ],
  [
    '09-member-who-asked-for-deletion-sees-the-same-answer',
    get(),
    { as: 10, env: { [SWITCH]: '1' } },
  ],
  ['10-wallet-frozen-stored-as-text-is-not-frozen', get(), { as: 4 }],
  ['11-blank-market-reads-as-thailand', get(), { as: 7 }],
  ['12-member-with-no-market-reads-as-thailand', get(), { as: 8 }],
  ['13-market-in-lower-case-reads-as-thailand', get(), { as: 9 }],
  [
    '20-balance-is-cut-to-whole-satang-never-rounded-up',
    get(),
    { gate: { netAmountTHB: 1000.999 } },
  ],
  ['21-balance-of-zero-is-no-balance', get(), { gate: { netAmountTHB: 0 } }],
  ['22-negative-balance-is-no-balance', get(), { gate: { netAmountTHB: -50 } }],
  [
    '23-balance-that-is-not-a-number-is-no-balance',
    get(),
    { gate: { netAmountTHB: '1234.56' } },
  ],
  [
    '24-balance-under-one-satang-is-no-balance',
    get(),
    { gate: { netAmountTHB: 0.009 } },
  ],
  [
    '25-balance-one-satang-under-the-minimum-is-below-minimum',
    get(),
    { gate: { netAmountTHB: 99.999 } },
  ],
  [
    '26-balance-equal-to-the-minimum-is-payable',
    get(),
    { gate: { netAmountTHB: 100 } },
  ],
  [
    '27-global-fee-rule-sets-the-minimum',
    get(),
    {
      gate: {
        fee: {
          ...FEE,
          global_withdraw_fee: 20,
          global_minimum_withdraw: 2000,
          global_withdraw_currency: 'THB',
        },
      },
    },
  ],
  [
    '28-fee-document-with-no-thai-minimum-reads-a-minimum-of-zero',
    get(),
    { gate: { netAmountTHB: 0.01, fee: {} } },
  ],
  [
    '29-switch-on-with-nothing-to-pay-does-not-file-on-delete',
    get(),
    { gate: { netAmountTHB: 0 }, env: { [SWITCH]: '1' } },
  ],
  [
    '30-erased-member-reads-no-balance-and-comes-before-a-frozen-wallet',
    get(),
    { as: 2 },
  ],
  ['31-frozen-wallet-reads-no-balance', get(), { as: 3 }],
  ['32-market-with-no-bank-rail-reads-no-balance', get(), { as: 5 }],
  ['33-market-the-registry-does-not-hold-has-no-bank-rail', get(), { as: 6 }],
  ['34-closure-payout-filed-already', get(), { as: 12 }],
  [
    '35-another-key-or-another-members-closure-payout-is-not-filed-already',
    get(),
    { as: 13 },
  ],
  ['36-a-rejected-closure-payout-still-counts-as-filed', get(), { as: 21 }],
  ['37-member-with-no-saved-method', get(), { as: 15 }],
  ['38-member-whose-every-method-is-unusable', get(), { as: 16 }],
  [
    '39-invalid-account-number-is-refused-when-validation-is-enforced',
    get(),
    { as: 19, env: { WITHDRAW_PAYOUT_VALIDATION: ' Enforce ' } },
  ],
  [
    '40-invalid-account-number-is-payable-while-validation-is-in-shadow',
    get(),
    { as: 19, env: { WITHDRAW_PAYOUT_VALIDATION: 'shadow' } },
  ],
  [
    '41-market-paused-by-its-availability-row',
    get(),
    { availability: [paused('TH')] },
  ],
  [
    '42-another-market-paused-does-not-pause-this-one',
    get(),
    { availability: [paused('VN')] },
  ],
  [
    '43-withdrawal-requests-switched-off-pause-it',
    get(),
    { env: { WITHDRAWAL_REQUESTS_ENABLED: 'false' } },
  ],
  [
    '44-master-withdrawals-brake-pauses-it',
    get(),
    { env: { WITHDRAWALS_ENABLED: 'false' } },
  ],
  [
    '45-member-with-no-market-is-not-paused-by-the-thai-row',
    get(),
    { as: 8, availability: [paused('TH')] },
  ],
  [
    '46-switch-on-while-paused-does-not-file-on-delete',
    get(),
    { availability: [paused('TH')], env: { [SWITCH]: '1' } },
  ],
  [
    '50-most-recently-saved-method-wins-when-none-is-default',
    get(),
    { as: 17 },
  ],
  ['51-of-two-defaults-saved-together-the-higher-id-wins', get(), { as: 18 }],
  [
    '52-short-account-number-shows-no-last-four-and-fields-are-trimmed',
    get(),
    { as: 20 },
  ],
  ['60-no-member-id-is-refused', get(), { as: { sub: undefined } }],
  [
    '61-member-id-that-is-not-an-id-is-refused',
    get(),
    { as: { sub: 'not-an-id' } },
  ],
  ['62-member-that-no-account-holds-is-refused', get(), { as: 99 }],
  ['63-empty-member-id-is-refused', get(), { as: { sub: '' } }],
  [
    '70-balance-gate-refusing-with-a-code-is-the-answer',
    get(),
    { gate: gateRefuses(503, 'FX_RATES_UNAVAILABLE') },
  ],
  [
    '71-balance-gate-refusing-without-a-code-is-the-answer',
    get(),
    { gate: gateRefuses(400) },
  ],
  ['72-balance-gate-breaking-is-a-server-error', get(), { gate: gateBreaks }],
  ['80-member-read-failing-is-a-server-error', get(), { failTable: 'users' }],
  [
    '81-closure-payout-read-failing-is-a-server-error',
    get(),
    { failTable: 'withdraws' },
  ],
  [
    '82-method-read-failing-is-a-server-error',
    get(),
    { failTable: 'withdraw_methods' },
  ],
];

describePgOfferRecorded(
  'account closure payout against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = { sub: hex(1) };
    const schema = 'public';
    let pool: Pool;
    let app: INestApplication;
    let closeAll: (() => Promise<void>) | undefined;

    const replayHttp = pgOfferRecordedHttp(
      () => app.getHttpServer(),
      recordedSuiteDir(SUITE),
      {
        effects: { balanceGate: balanceGate.calls },
      },
    );

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [AdminGuardAccountsModule, AccountClosurePayoutRecordedModule],
        guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
        user: caller,
        env: {
          [SWITCH]: undefined,
          WITHDRAW_PAYOUT_VALIDATION: undefined,
          WITHDRAWAL_REQUESTS_ENABLED: undefined,
          WITHDRAWALS_ENABLED: undefined,
          CRON_ENABLED: undefined,
        },
        schema,
      });
      pool = booted.pool;
      app = booted.app;
      closeAll = booted.close;
      await app.get(CountriesService).seedCompiledCountries();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await closeAll?.();
      expect(replayHttp.unreplayed()).toEqual([]);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      freezeStepClock(name, STEP_CLOCK);
      await replacePgUsers(pool, schema, USERS);
      await replacePgWithdraws(pool, schema, WITHDRAWALS);
      await replacePgWithdrawMethods(pool, schema, METHODS);
      await replacePgMarketAvailability(pool, schema, opts.availability ?? []);
      balanceGate.reset(opts.gate);
      const as =
        opts.as === undefined
          ? {}
          : typeof opts.as === 'number'
            ? { sub: hex(opts.as) }
            : opts.as;
      const run = () =>
        withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, () => replayHttp(name, req)),
        );
      if (opts.failTable) {
        await withBrokenPgTable(pool, schema, opts.failTable, run);
      } else {
        await run();
      }
    });
  },
);
