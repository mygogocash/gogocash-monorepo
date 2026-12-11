import { HttpException, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';

import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  pinObjectIds,
  rowChanges,
} from 'src/admin/brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from 'src/admin/brand-grouping/testing/recording-kit';
import {
  rejectAtExec,
  withEnv,
} from 'src/admin/gogopass/testing/recorded-reads';
import {
  STEP_CLOCK,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { MarketAvailabilityEntry } from 'src/market-availability/schemas/market-availability.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  useRecordedApp,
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
import { WithdrawService } from './withdraw.service';

/**
 * #6405 Part 10: what `GET /withdraw/account-closure-payout` answers, which
 * driver commands it sends and what it logs, recorded on today's code before
 * `AccountClosurePayoutService` moves behind the data-access layer (Part 20).
 *
 * `AccountClosurePayoutRecordedModule` wires what `WithdrawModule` wires for
 * this route: the controller, the real service and its three models (`User`,
 * `Withdraw`, `WithdrawMethod`), and the real `CountriesModule` and
 * `MarketAvailabilityModule`, which are already behind their own ports.
 * `FirebaseAuthGuard` and `TermsAcceptanceGuard` are replaced; the caller's
 * `sub` is set per step.
 *
 * TWO STAND-INS:
 * - `WithdrawService` (the rest of `withdraw/` is founder-locked, and the
 *   harness cannot boot it). The route calls its `checkWithdraw` once, after
 *   the member, rail and country checks. Each step keeps what the stand-in
 *   was called with (`balanceGate`); the balance and the fee document it
 *   answers are the step's own (`gate`), not the real gate's.
 * - `UserService`: the service hands it three callbacks at boot and the route
 *   never calls it.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); every driver command on `users`, `withdraws` and `withdrawmethods`,
 * whole; every row change of those three collections (none: the route writes
 * nothing, read through a second connection); every log line; and the
 * stand-in's calls.
 *
 * NOT RECORDED HERE: the filing (`fileForDeletion`), the cancel
 * (`cancelForDeletion`) and the daily sweep (`sweepCancelledDeletions`). No
 * route reaches them; `account-closure-payout-cancel.mongo.spec.ts`,
 * `account-closure-payout-count.mongo.spec.ts` and
 * `account-closure-sweep-takeover.mongo.spec.ts` pin them on real MongoDB and
 * Part 20 keeps them passing. Nor the six `withdraw/*.migration.ts` index
 * migrations: only the `apps/api/scripts/migrate-*.ts` command-line entry
 * points import them, so no route or service reaches them at run time.
 */

/** 6405, group 0x0a, then the member's number: the same id on every run. */
const memberId = (n: number) =>
  new Types.ObjectId(`64050a${n.toString(16).padStart(18, '0')}`);
const hex = (n: number) => memberId(n).toHexString();
const rowId = (group: number, n: number) =>
  new Types.ObjectId(
    `6405${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
const at = (iso: string) => new Date(iso);

/**
 * The row without its `undefined` keys: the driver would store each as
 * `null`, and a step named for an absent field must not read a null one.
 */
const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** The fee document the stand-in answers unless a step gives its own. */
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

/** The balance gate refuses with `status`, and `code` when one is given. */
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

/** The balance gate fails with an error that is not an HTTP answer. */
function gateBreaks(): never {
  throw new Error('mongo down');
}

const balanceGate = balanceGateStandIn();
const userService = {
  setAccountClosurePayout: () => undefined,
  setAccountClosurePayoutCancel: () => undefined,
  setAccountClosurePayoutSweep: () => undefined,
};

@Module({
  imports: [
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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// ── Seeds ────────────────────────────────────────────────────────────────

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
  // 1: the default wins over a newer one that is not the default.
  method(1, {
    is_default: true,
    account_no: '123-4-56789-0',
    account_name: 'Synthetic Holder One',
    bank_name: 'Synthetic Kasikorn',
  }),
  method(1, { updatedAt: at('2099-06-01T05:00:00.000Z') }),
  // Every member who reaches the method read has one usable method.
  ...[4, 7, 8, 9, 10, 11, 12, 13, 14, 21].map((owner) =>
    method(owner, { is_default: true }),
  ),
  // 15: no method at all (none seeded).
  // 16: every method unusable (flagged, or a blank field).
  method(16, { needs_update_at: at('2099-06-01T05:00:00.000Z') }),
  method(16, { account_name: '   ' }),
  method(16, { bank_name: '' }),
  method(16, { account_no: '', is_default: true }),
  // 17: no default; the most recently saved wins, a flagged newer one is
  // skipped, and `needs_update_at: null` counts as not flagged.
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
  // 18: two defaults saved at the same instant: the higher id wins; a method
  // with no `updatedAt` is dated by its `createdAt`.
  method(18, { is_default: true, account_no: '111-1-11111-1' }),
  method(18, { is_default: true, account_no: '222-2-22222-2' }),
  method(18, {
    updatedAt: undefined,
    createdAt: at('2099-12-01T05:00:00.000Z'),
  }),
  // 19: a number that is not digits only (refused only when enforced).
  method(19, { is_default: true, account_no: 'ABCD-5678' }),
  // 20: a number of four digits or fewer shows no last four; padded fields
  // are trimmed.
  method(20, {
    is_default: true,
    account_no: ' 1234 ',
    account_name: '  Synthetic Padded  ',
    bank_name: '  Synthetic Padded Bank ',
  }),
];

const WITHDRAWALS: Row[] = [
  // 12: the closure payout was filed already.
  withdrawal(1, 12, { idempotency_key: CLOSURE_KEY }),
  // 13: an ordinary withdrawal, and another member's closure payout.
  withdrawal(2, 13, { idempotency_key: 'member-key-1' }),
  withdrawal(3, 14, { idempotency_key: CLOSURE_KEY }),
  // 13: a key in another letter case is not the closure key.
  withdrawal(4, 13, { idempotency_key: 'ACCOUNT-CLOSURE:V1' }),
  // 21: a rejected closure payout allows re-filing (#3113 Call 4 Option A).
  withdrawal(5, 21, { idempotency_key: CLOSURE_KEY, status: 'rejected' }),
];

const paused = (market: string): Row => ({
  market,
  withdrawals_enabled: false,
  updated_at: at('2099-01-01T05:00:00.000Z'),
  updated_by: 'synthetic-admin',
});

// ── Steps ────────────────────────────────────────────────────────────────

type Fail = { model: string; method: string };
type Opts = {
  /** The caller's `sub` (a member number, or any value as it is). */
  as?: number | Row;
  env?: Record<string, string | undefined>;
  gate?: Gate;
  availability?: Row[];
  fail?: Fail;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const PATH = '/withdraw/account-closure-payout';
const get = (path = PATH): RecordedRequest => ({ method: 'GET', path });
const SWITCH = 'ACCOUNT_CLOSURE_PAYOUT_ENABLED';

const PAYABLE_STEPS: Step[] = [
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
];

const AMOUNT_STEPS: Step[] = [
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
];

const NOT_PAYABLE_STEPS: Step[] = [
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
  ['36-a-rejected-closure-payout-is-refileable', get(), { as: 21 }],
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
];

const METHOD_STEPS: Step[] = [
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
];

const CALLER_STEPS: Step[] = [
  ['60-no-member-id-is-refused', get(), { as: { sub: undefined } }],
  [
    '61-member-id-that-is-not-an-id-is-refused',
    get(),
    { as: { sub: 'not-an-id' } },
  ],
  ['62-member-that-no-account-holds-is-refused', get(), { as: 99 }],
  ['63-empty-member-id-is-refused', get(), { as: { sub: '' } }],
];

const GATE_STEPS: Step[] = [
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
];

const read = (model: string, method: string): Opts => ({
  fail: { model, method },
});

const FAILURE_STEPS: Step[] = [
  [
    '80-member-read-failing-is-a-server-error',
    get(),
    read(User.name, 'findById'),
  ],
  [
    '81-closure-payout-read-failing-is-a-server-error',
    get(),
    read(Withdraw.name, 'find'),
  ],
  [
    '82-method-read-failing-is-a-server-error',
    get(),
    read(WithdrawMethod.name, 'find'),
  ],
];

const STEPS: Step[] = [
  ...PAYABLE_STEPS,
  ...AMOUNT_STEPS,
  ...NOT_PAYABLE_STEPS,
  ...METHOD_STEPS,
  ...CALLER_STEPS,
  ...GATE_STEPS,
  ...FAILURE_STEPS,
];

describeLocalMongo(
  'account closure payout, recorded responses (#6405 Part 10)',
  () => {
    const caller: Row = { sub: hex(1) };
    let side: Connection | undefined;
    const sideConnection = () => side!;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () =>
      [User.name, Withdraw.name, WithdrawMethod.name].map(collectionOf);
    const commands = wireCommands(() => connection(), collections);

    const { replay, connection } = useRecordedApp(
      'account-closure-payout',
      baseMongoUri!,
      {
        modules: [AdminGuardAccountsModule, AccountClosurePayoutRecordedModule],
        guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
        user: caller,
        mongo: { monitorCommands: true },
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
          [SWITCH]: undefined,
          WITHDRAW_PAYOUT_VALIDATION: undefined,
          WITHDRAWAL_REQUESTS_ENABLED: undefined,
          WITHDRAWALS_ENABLED: undefined,
          CRON_ENABLED: undefined,
        },
        newRowsIn: [],
        effects: {
          commands,
          rows: rowChanges(sideConnection, collections),
          logs: everyLogEffect(),
          balanceGate: balanceGate.calls,
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every unique index exists before a seed, so a row the real
      // collection could not hold is refused here.
      for (const model of [User.name, Withdraw.name, WithdrawMethod.name]) {
        await connection().model(model).createIndexes();
      }
      await warmPool(connection());
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      await replaceRows(side!, collectionOf(User.name), USERS);
      await replaceRows(side!, collectionOf(Withdraw.name), WITHDRAWALS);
      await replaceRows(side!, collectionOf(WithdrawMethod.name), METHODS);
      await replaceRows(
        side!,
        collectionOf(MarketAvailabilityEntry.name),
        opts.availability ?? [],
      );
      balanceGate.reset(opts.gate);
      pinObjectIds();
      const as =
        opts.as === undefined
          ? {}
          : typeof opts.as === 'number'
            ? { sub: hex(opts.as) }
            : opts.as;
      const spy = opts.fail
        ? rejectAtExec(
            connection().model(opts.fail.model),
            opts.fail.method,
            [1],
          )
        : undefined;
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, () => replay(name, req)),
        );
      } finally {
        spy?.mockRestore();
      }
    });
  },
);
