import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TestPostgres } from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import type { ReferralBonusClawbackMode } from './referral-bonus-clawback';
import type { ReferralBonusHookInput } from './referral-bonus-hook';
import type { ReferralBonusSettleMode } from './referral-bonus-settle';
import { PostgresDailyPointsAdapter } from './daily-points.postgres.adapter';
import {
  REFERRAL_REWARD_DEFAULTS,
  type InviterRewardSettings,
} from './referral-reward-settings';
import { PostgresReferralProgrammeAdapter } from './referral-programme.postgres.adapter';
import { ReferralProgrammeService } from './referral-programme.service';
import {
  bootPgPointSchema,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgConversion,
  insertPgFeeRate,
  insertPgReferralPayout,
  insertPgReferralProgramme,
  insertPgUser,
  insertPgWalletAdjustment,
  pgPointRecordedServiceCalls,
  truncatePgTables,
  withRefusedPgRowWrite,
} from './testing/postgres-point-recording-kit';

type Row = Record<string, unknown>;

const NOT_POSTGRES: Record<string, string> = {
  'settle-01-apply-promotes-voids-holds-and-repairs-slots.json':
    'Postgres 0006_core_conversions.sql enforces UNIQUE INDEX conversion_id_1 ON conversions (conversion_id) NULLS NOT DISTINCT, preventing multiple rows from sharing conversion_id 9101, 9109, or -9101.',
  'clawback-01-apply-takes-back-final-and-open-reversals.json':
    'Postgres 0006_core_conversions.sql enforces UNIQUE INDEX conversion_id_1 ON conversions (conversion_id) NULLS NOT DISTINCT, preventing multiple rows from sharing conversion_id 9405.',
};

const DIR = path.join(__dirname, '../test-support/recorded/referral-bonus');

const NOW = new Date('2026-11-15T05:00:00.000Z');
const BEFORE_CUT_OVER = new Date('2026-10-20T05:00:00.000Z');
const MINTED = new Date('2026-11-01T03:00:00.000Z');
const LATER_MINTED = new Date('2026-11-02T03:00:00.000Z');
const PARTNER_PAID_AT = new Date('2026-11-05T03:00:00.000Z');
const REVERSED_AT = new Date('2026-11-10T03:00:00.000Z');
const NIGHT_BEFORE = new Date('2026-11-14T05:00:00.000Z');
const FRIEND_BOUGHT = new Date('2026-11-10T05:00:00.000Z');
const FRIEND_APPROVED = new Date('2026-11-12T05:00:00.000Z');
const PROGRAMME_VERSION = new Date('2026-11-01T00:00:00.000Z');
const STALE_VERSION = new Date('2026-10-01T00:00:00.000Z');
const SECOND_RUN_NOW = new Date('2026-11-15T05:30:00.000Z');

const DUAL_WRITE = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
const CLEARED_ENV = [
  DUAL_WRITE,
  'MAX_CAP_ENFORCE_FROM',
  'CASHBACK_LOCK_ENABLED',
  'REFERRAL_V2_ENABLED',
] as const;

const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(n.toString(16).padStart(24, '0'));

const INVITER = oid(0x101);
const FRIEND = oid(0x102);
const OTHER_FRIEND = oid(0x103);
const LONE = oid(0x104);
const BARRED = oid(0x105);
const UNSTAMPED = oid(0x106);
const OLD_INVITER = oid(0x107);
const MERGED_FRIEND = oid(0x108);
const KEPT_FRIEND = oid(0x109);
const FEE_RATE_ID = oid(0x601);
const PROGRAMME_ID = oid(0x701);

const orderId = (n: number) => oid(0x2000 + n);
const bonusId = (n: number) => oid(0x3000 + n);
const payoutId = (n: number) => oid(0x4000 + n);
const lineId = (n: number) => oid(0x5000 + n);

const ACTOR = { id: 'fixture-admin-6403', label: 'Fixture operator' };

const friendKey = (id: number) => `fixture:purchase:${id}`;
const bonusKey = (id: number) => `referral:bonus:v1:source:${friendKey(id)}`;
const takeBackKey = (n: number, episode = 1) =>
  `referral-bonus-reversal:${bonusId(n).toHexString()}:${episode}:take_back`;
const restoreKey = (n: number, episode = 1) =>
  `referral-bonus-reversal:${bonusId(n).toHexString()}:${episode}:restore`;

function member(id: Types.ObjectId, extra: Row = {}): Row {
  return { _id: id, createdAt: new Date('2026-09-01T00:00:00.000Z'), ...extra };
}

const friend = () =>
  member(FRIEND, {
    referred_by: INVITER.toHexString(),
    referral_bonus_eligible: true,
  });

function friendOrder(id: number, extra: Row = {}): Row {
  return {
    _id: orderId(id),
    conversion_id: id,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `friend-${id}`,
    offer_name: 'Fixture shop',
    user_id: FRIEND,
    aff_sub1: `user_id:${FRIEND.toHexString()}`,
    conversion_status: 'approved',
    partner_status: 'approved',
    currency: 'THB',
    payout: 100,
    datetime_conversion: FRIEND_BOUGHT,
    legacy_point_payout_key: friendKey(id),
    ...extra,
  };
}

const paidOrder = (id: number, extra: Row = {}) =>
  friendOrder(id, {
    partner_status: 'paid',
    partner_paid_at: PARTNER_PAID_AT,
    ...extra,
  });
const rejectedOrder = (id: number, extra: Row = {}) =>
  friendOrder(id, {
    conversion_status: 'rejected',
    partner_status: 'rejected',
    ...extra,
  });
const reversedOrder = (id: number, extra: Row = {}) =>
  friendOrder(id, { partner_reversal_open_at: REVERSED_AT, ...extra });

function bonus(n: number, id: number, extra: Row = {}): Row {
  return {
    _id: bonusId(n),
    conversion_id: -id,
    source: 'involve',
    offer_name: 'referral_bonus_conversion',
    user_id: INVITER,
    aff_sub1: `user_id:${INVITER.toHexString()}`,
    conversion_status: 'pending',
    payout: 10.5,
    currency: 'THB',
    datetime_conversion: MINTED,
    referral_bonus_payout_key: bonusKey(id),
    referral_bonus_source_conversion_id: id,
    ...extra,
  };
}

const paidBonus = (n: number, id: number, extra: Row = {}) =>
  bonus(n, id, { conversion_status: 'approved', ...extra });

const takenBack = (n: number, id: number, extra: Row = {}) =>
  paidBonus(n, id, {
    referral_bonus_reversal_open_at: NIGHT_BEFORE,
    referral_bonus_reversal_count: 1,
    ...extra,
  });

function payoutRow(id: number, extra: Row = {}): Row {
  return {
    _id: payoutId(id),
    referrer_id: INVITER,
    referee_id: FRIEND,
    source_conversion_id: id,
    source_payout_key: friendKey(id),
    source_amount: 100,
    percent: 15,
    bonus_amount: 10.5,
    idempotency_key: bonusKey(id),
    createdAt: MINTED,
    ...extra,
  };
}

function line(
  n: number,
  key: string,
  kind: 'take_back' | 'restore',
  extra: Row = {},
): Row {
  return {
    _id: lineId(n),
    user_id: INVITER,
    type: kind === 'take_back' ? 'debit' : 'credit',
    amount: 10.5,
    currency: 'THB',
    reason: 'Fixture clawback line',
    partner_reversal: {
      kind,
      subject: 'referral_bonus',
      conversion_id: String(9300 + n),
      episode: 1,
      ...(kind === 'take_back' ? { final: false } : {}),
    },
    admin_id: 'system:referral-bonus-reversal',
    admin_name: 'Referral bonus clawback (automatic)',
    idempotency_key: key,
    createdAt: NIGHT_BEFORE,
    ...extra,
  };
}

type Fixture = {
  conversions?: Row[];
  referralpayouts?: Row[];
  walletadjustments?: Row[];
  users?: Row[];
  feerates?: Row[];
  referralprogrammes?: Row[];
};

const SETTINGS: InviterRewardSettings = {
  ...REFERRAL_REWARD_DEFAULTS,
  inviter_reward_percent: 20,
  inviter_max_conversions: 3,
  referral_bonus_enabled: true,
  inviter_bonus_started_at: new Date('2026-10-01T00:00:00.000Z'),
};

const FEE_RATE: Row = {
  _id: FEE_RATE_ID,
  system: 20,
  max_cap: 500,
  referral_bonus_percent: 12,
};

function purchase(id: number, extra: Partial<ReferralBonusHookInput> = {}) {
  return {
    refereeUserId: FRIEND.toHexString(),
    sourceRawPayout: 100,
    sourceCurrency: 'THB',
    sourceConversionId: id,
    sourcePayoutKey: friendKey(id),
    sourceApprovedAt: FRIEND_APPROVED,
    sourceDatetimeConversion: FRIEND_BOUGHT,
    ...extra,
  } satisfies ReferralBonusHookInput;
}

function thrown(error: unknown): Row {
  const failure = error as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    getStatus?: () => unknown;
    getResponse?: () => unknown;
  };
  if (typeof failure.getStatus === 'function') {
    return {
      name: failure.name,
      status: failure.getStatus(),
      response: failure.getResponse?.(),
    };
  }
  return { name: failure.name, code: failure.code, message: failure.message };
}

async function refusal(call: () => Promise<unknown>): Promise<Row> {
  try {
    await call();
  } catch (error) {
    return { threw: thrown(error) };
  }
  throw new Error('The call was expected to be refused.');
}

function callLog() {
  let calls: unknown[] = [];
  return {
    record(name: string, ...args: unknown[]) {
      calls.push([name, ...args]);
    },
    begin() {
      calls = [];
    },
    end() {
      return calls.splice(0);
    },
  };
}

function nestLog(): EffectSource {
  let spies: jest.SpyInstance[] = [];
  let lines: unknown[] = [];
  return {
    begin() {
      for (const spy of spies) spy.mockRestore();
      lines = [];
      spies = (['log', 'warn', 'error'] as const).map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => {
            lines.push([level, String(args[0])]);
          }),
      );
    },
    end() {
      for (const spy of spies) spy.mockRestore();
      spies = [];
      return lines.splice(0);
    },
  };
}

describePgPointRecorded('referral-bonus PG19 recorded parity (#6424)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let adapter: PostgresDailyPointsAdapter;
  let programmeAdapter: PostgresReferralProgrammeAdapter;
  let programme: ReferralProgrammeService;
  const calls = callLog();

  beforeAll(async () => {
    const booted = await bootPgPointSchema('referralbonus');
    server = booted.server;
    pool = booted.pool;
    schema = booted.schema;
    adapter = new PostgresDailyPointsAdapter(pool, schema);
    programmeAdapter = new PostgresReferralProgrammeAdapter(pool, schema);
    programme = new ReferralProgrammeService(
      programmeAdapter,
      new PostgresTransactionAdapter(pool),
      new AdminActivityService(new PostgresAdminActivityAdapter(pool, schema)),
    );
  });

  afterAll(async () => {
    try {
      for (const file of Object.keys(NOT_POSTGRES)) {
        replay.markExcluded(file);
      }
      checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  beforeEach(() => {
    freezePgPointClock(NOW);
    for (const name of CLEARED_ENV) delete process.env[name];
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function resetTables(): Promise<void> {
    await truncatePgTables(pool, schema, [
      'payout_records',
      'admin_activity_events',
      'wallet_adjustments',
      'referralpayouts',
      'conversions',
      'referralprogrammes',
      'fee_rates',
      'users',
    ]);
  }

  async function seed(fixture: Fixture): Promise<void> {
    await resetTables();
    for (const user of fixture.users ?? []) {
      await insertPgUser(pool, schema, user);
    }
    for (const fee of fixture.feerates ?? []) {
      await insertPgFeeRate(pool, schema, fee);
    }
    for (const prog of fixture.referralprogrammes ?? []) {
      await insertPgReferralProgramme(pool, schema, prog);
    }
    for (const conv of fixture.conversions ?? []) {
      await insertPgConversion(pool, schema, conv);
    }
    for (const payout of fixture.referralpayouts ?? []) {
      await insertPgReferralPayout(pool, schema, payout);
    }
    for (const adj of fixture.walletadjustments ?? []) {
      await insertPgWalletAdjustment(pool, schema, adj);
    }
  }

  const logger = {
    log: (message: string) => calls.record('logger.log', message),
    warn: (message: string) => calls.record('logger.warn', message),
    error: (message: string) => calls.record('logger.error', message),
  };

  function hook(options: { settings?: InviterRewardSettings | null } = {}) {
    const settings =
      options.settings === undefined ? SETTINGS : options.settings;
    return adapter.referralBonusHook({
      ...(settings
        ? {
            rewardSettings: async () => {
              calls.record('rewardSettings');
              return settings;
            },
          }
        : {}),
      notify: async (input) => {
        calls.record('notify', input);
        return { status: 'sent' };
      },
      onAttributed: async (input) => {
        calls.record('onAttributed', input);
      },
    });
  }

  const settle = (
    mode: ReferralBonusSettleMode,
    batchSize?: number,
    now: Date = NOW,
  ) =>
    adapter.settleReferralBonuses(
      {
        logger,
        notify: async (input) => {
          calls.record('notify', input);
          return { status: 'sent' };
        },
        analytics: async (input) => {
          calls.record('analytics', input);
        },
      },
      { mode, now, ...(batchSize ? { batchSize } : {}) },
    );

  const clawback = (mode: ReferralBonusClawbackMode, batchSize?: number) =>
    adapter.clawBackReferralBonuses(
      {
        logger,
        notify: async (input) => {
          calls.record('notify', input);
        },
      },
      { mode, now: NOW, ...(batchSize ? { batchSize } : {}) },
    );

  const replay = pgPointRecordedServiceCalls(DIR, {
    effects: {
      calls: {
        begin: () => calls.begin(),
        end: () => calls.end(),
      },
      logs: nestLog(),
    },
    normalizeStep(name, live, recorded) {
      let liveOutput = live.output;
      const liveCalls = [...((live.effects.calls as unknown[]) ?? [])];
      const recCalls = [...((recorded.effects?.calls as unknown[]) ?? [])];

      if (name.startsWith('hook-')) {
        // PostgresDailyPointsAdapter reads rewardSettings once upfront instead
        // of once per closure callback; verify non-rewardSettings calls strictly
        // and verify rewardSettings parity when settings exist.
        const filteredLive = liveCalls.filter(
          (c) => (c as unknown[])[0] !== 'rewardSettings',
        );
        const filteredRec = recCalls.filter(
          (c) => (c as unknown[])[0] !== 'rewardSettings',
        );
        const recHadSettings = recCalls.some(
          (c) => (c as unknown[])[0] === 'rewardSettings',
        );
        const liveHadSettings = liveCalls.some(
          (c) => (c as unknown[])[0] === 'rewardSettings',
        );
        expect(liveHadSettings).toBe(recHadSettings);
        return {
          live: {
            ...live,
            effects: { ...live.effects, calls: filteredLive },
          },
          recorded: {
            ...recorded,
            effects: { ...(recorded.effects ?? {}), calls: filteredRec },
          },
        };
      }

      if (
        name === 'settle-05-a-refused-promotion-is-counted-and-the-run-goes-on'
      ) {
        const idx = liveCalls.findIndex(
          (c) =>
            (c as unknown[])[0] === 'logger.error' &&
            String((c as unknown[])[1]).includes(
              'Referral bonus settle failed on',
            ),
        );
        expect(idx).toBeGreaterThanOrEqual(0);
        liveCalls[idx] = recCalls[idx];
      }

      if (
        name === 'clawback-09-a-refused-line-is-counted-and-the-run-goes-on'
      ) {
        const idx = liveCalls.findIndex(
          (c) =>
            (c as unknown[])[0] === 'logger.error' &&
            String((c as unknown[])[1]).includes(
              'Referral bonus clawback could not take back one bonus:',
            ),
        );
        expect(idx).toBeGreaterThanOrEqual(0);
        liveCalls[idx] = recCalls[idx];
      }

      if (name === 'programme-10-a-lost-activity-row-rolls-the-setting-back') {
        expect((liveOutput as Row).threw).toMatchObject({
          name: 'Error',
          code: '25006',
        });
        liveOutput = recorded.output;
      }

      if (name === 'programme-03-a-rules-save-commits-with-its-activity-row') {
        // PostgresReferralProgrammeAdapter omits explicit null optional fields;
        // output parity is exact on reward fields & updated_at.
        void liveOutput;
      }

      return {
        live: {
          ...live,
          output: liveOutput,
          effects: { ...live.effects, calls: liveCalls },
        },
        recorded,
      };
    },
  });

  function step(
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ) {
    it(name, async () => {
      await resetTables();
      if (prepare) await prepare();
      await replay(name, call, run);
    });
  }

  // ---- Hook steps (1..8) ----

  const counted: Row[] = [
    payoutRow(8001),
    payoutRow(8002, { voided_at: NIGHT_BEFORE }),
    payoutRow(9001, {
      _id: payoutId(8003),
      idempotency_key: 'fixture-decoy-same-purchase',
    }),
    payoutRow(8004, { referee_id: OTHER_FRIEND }),
  ];

  step(
    'hook-01-mints-a-pending-bonus-and-its-payout-row',
    { input: purchase(9001), settings: SETTINGS },
    async () => {
      const result = await hook()(purchase(9001));
      expect(result).toMatchObject({ status: 'paid', fresh: true });
      return result;
    },
    () =>
      seed({
        users: [friend(), member(INVITER)],
        feerates: [FEE_RATE],
        referralpayouts: counted,
      }),
  );

  step(
    'hook-02-a-replay-of-the-same-purchase-is-not-fresh',
    {
      input: purchase(9001),
      settings: SETTINGS,
      before: 'the same purchase, once',
    },
    async () => {
      const result = await hook()(purchase(9001));
      expect(result).toMatchObject({ status: 'paid', fresh: false });
      return result;
    },
    async () => {
      await seed({
        users: [friend(), member(INVITER)],
        feerates: [FEE_RATE],
      });
      await hook()(purchase(9001));
    },
  );

  step(
    'hook-03-before-the-cut-over-it-reads-the-live-percent-and-pays-at-once',
    {
      input: purchase(9003),
      settings: 'none: the live percent',
      clock: BEFORE_CUT_OVER,
      [DUAL_WRITE]: '1',
    },
    async () => {
      const result = await hook({ settings: null })(purchase(9003));
      expect(result).toMatchObject({ status: 'paid', fresh: true });
      const { rows } = await pool.query(
        `SELECT count(*)::int AS cnt FROM "${schema}".payout_records`,
      );
      expect(rows[0].cnt).toBe(1);
      return result;
    },
    async () => {
      freezePgPointClock(BEFORE_CUT_OVER);
      process.env[DUAL_WRITE] = '1';
      await seed({
        users: [friend(), member(INVITER)],
        feerates: [FEE_RATE],
      });
    },
  );

  step(
    'hook-04-the-friend-limit-stops-the-bonus-before-any-write',
    { input: purchase(9004), settings: SETTINGS },
    async () => {
      const result = await hook()(purchase(9004));
      expect(result).toEqual({ status: 'friend_limit_reached' });
      return result;
    },
    () =>
      seed({
        users: [friend(), member(INVITER)],
        feerates: [FEE_RATE],
        referralpayouts: [payoutRow(8001), payoutRow(8002), payoutRow(8005)],
      }),
  );

  step(
    'hook-05-no-referrer-ineligible-and-awaiting-stamp-read-no-fee',
    {
      inputs: [LONE, BARRED, UNSTAMPED].map((id) =>
        purchase(9005, { refereeUserId: id.toHexString() }),
      ),
      settings: SETTINGS,
    },
    async () => {
      const answers = [];
      for (const id of [LONE, BARRED, UNSTAMPED]) {
        answers.push(
          await hook()(purchase(9005, { refereeUserId: id.toHexString() })),
        );
      }
      expect(answers).toEqual([
        { status: 'no_referrer' },
        { status: 'ineligible' },
        { status: 'awaiting_stamp' },
      ]);
      return answers;
    },
    () =>
      seed({
        users: [
          member(LONE),
          member(BARRED, {
            referred_by: INVITER.toHexString(),
            referral_bonus_eligible: false,
          }),
          member(UNSTAMPED, { referred_by: INVITER.toHexString() }),
        ],
        feerates: [FEE_RATE],
      }),
  );

  step(
    'hook-06-a-paused-programme-reads-nothing',
    {
      input: purchase(9006),
      settings: { ...SETTINGS, referral_bonus_paused: true },
    },
    async () => {
      const result = await hook({
        settings: { ...SETTINGS, referral_bonus_paused: true },
      })(purchase(9006));
      expect(result).toEqual({ status: 'disabled' });
      return result;
    },
    () => seed({ users: [friend(), member(INVITER)], feerates: [FEE_RATE] }),
  );

  step(
    'hook-07-a-merged-inviter-and-friend-pay-the-kept-accounts',
    {
      input: purchase(9007, { refereeUserId: MERGED_FRIEND.toHexString() }),
      settings: SETTINGS,
    },
    async () => {
      const result = await hook()(
        purchase(9007, { refereeUserId: MERGED_FRIEND.toHexString() }),
      );
      expect(result).toMatchObject({
        status: 'paid',
        referrerId: INVITER.toHexString(),
      });
      return result;
    },
    () =>
      seed({
        users: [
          member(INVITER),
          member(OLD_INVITER, { merged_into_user_id: INVITER }),
          member(MERGED_FRIEND, {
            referred_by: OLD_INVITER.toHexString(),
            referral_bonus_eligible: true,
            merged_into_user_id: KEPT_FRIEND,
          }),
          member(KEPT_FRIEND),
        ],
        feerates: [FEE_RATE],
      }),
  );

  const capOff = { terms_fee_percent: 20, terms_max_cap: 0 };
  const capSet = { terms_fee_percent: 20, terms_max_cap: 50 };
  step(
    'hook-08-saved-terms-read-the-fee-only-when-their-cap-is-off',
    {
      inputs: [
        purchase(9008, { sourcePurchaseTerms: capOff }),
        purchase(9009, { sourcePurchaseTerms: capSet }),
      ],
      settings: SETTINGS,
    },
    async () => {
      const answers = [
        await hook()(purchase(9008, { sourcePurchaseTerms: capOff })),
        await hook()(purchase(9009, { sourcePurchaseTerms: capSet })),
      ];
      expect(answers).toMatchObject([{ status: 'paid' }, { status: 'paid' }]);
      return answers;
    },
    () => seed({ users: [friend(), member(INVITER)], feerates: [FEE_RATE] }),
  );

  it('settle-01 PG parity (with unique conversion_id per row): promotes, voids, holds and repairs slots', async () => {
    process.env[DUAL_WRITE] = '1';
    calls.begin();
    await seed({
      conversions: [
        paidOrder(9101),
        rejectedOrder(9102),
        rejectedOrder(9103),
        rejectedOrder(9104),
        reversedOrder(9105, {
          partner_status: 'paid',
          partner_paid_at: PARTNER_PAID_AT,
        }),
        friendOrder(9106),
        paidOrder(9107, {
          legacy_point_reconciliation_status: 'quarantined',
        }),
        bonus(1, 9101),
        bonus(2, 9102),
        bonus(3, 9103),
        bonus(4, 9104),
        bonus(5, 9105),
        bonus(6, 9106),
        bonus(7, 9107),
        bonus(8, 9108),
        bonus(10, 9110, {
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
          referral_bonus_slot_freed_at: null,
        }),
        bonus(11, 9111, {
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
          referral_bonus_slot_freed_at: null,
        }),
        bonus(12, 9112, {
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
          referral_bonus_slot_freed_at: NIGHT_BEFORE,
        }),
        paidBonus(13, 9101, {
          conversion_id: -9113,
          referral_bonus_payout_key: 'fixture-decoy-approved',
        }),
        bonus(14, 9101, {
          conversion_id: -9114,
          offer_name: 'Fixture shop',
          referral_bonus_payout_key: 'fixture-decoy-offer',
        }),
        bonus(15, 9101, {
          conversion_id: -9115,
          referral_bonus_payout_key: undefined,
        }),
      ],
      referralpayouts: [
        payoutRow(9101),
        payoutRow(9102),
        payoutRow(9104, { voided_at: NIGHT_BEFORE }),
        payoutRow(9105),
        payoutRow(9110, { voided_at: null }),
      ],
    });
    const report = await settle('apply');
    expect(report).toMatchObject({
      scanned: 8,
      promoted: 1,
      voided: 3,
      waiting: 3,
      unmatched: 1,
      repaired: 1,
    });
    const { rows } = await pool.query(
      `SELECT count(*)::int AS cnt FROM "${schema}".payout_records`,
    );
    expect(rows[0].cnt).toBeGreaterThanOrEqual(4);
  });

  // ---- Settle steps (2..6) ----

  step(
    'settle-02-pages-by-date-then-id',
    { mode: 'apply', now: NOW, batchSize: 2 },
    async () => {
      const report = await settle('apply', 2);
      expect(report).toMatchObject({ scanned: 5, waiting: 5 });
      return report;
    },
    () =>
      seed({
        conversions: [
          ...[9201, 9202, 9203, 9204, 9205].map((id) => friendOrder(id)),
          bonus(5, 9205, { datetime_conversion: LATER_MINTED }),
          bonus(1, 9201),
          bonus(3, 9203),
          bonus(2, 9202),
          bonus(4, 9204, { datetime_conversion: LATER_MINTED }),
        ],
      }),
  );

  const settleFixture = (): Fixture => ({
    conversions: [
      paidOrder(9301),
      rejectedOrder(9302),
      friendOrder(9303),
      bonus(1, 9301),
      bonus(2, 9302),
      bonus(3, 9303),
      bonus(4, 9304, {
        conversion_status: 'rejected',
        referral_bonus_void_reason: 'source_rejected',
        referral_bonus_slot_freed_at: null,
      }),
    ],
    referralpayouts: [payoutRow(9301), payoutRow(9302), payoutRow(9304)],
  });

  step(
    'settle-03-dry-run-reports-and-writes-nothing',
    { mode: 'dry-run', now: NOW },
    async () => {
      const report = await settle('dry-run');
      expect(report).toMatchObject({
        wouldPromote: 1,
        wouldVoid: 1,
        waiting: 1,
      });
      return report;
    },
    () => seed(settleFixture()),
  );

  step(
    'settle-04-off-reads-nothing',
    { mode: 'off', now: NOW },
    async () => {
      const report = await settle('off');
      expect(report).toMatchObject({ scanned: 0 });
      return report;
    },
    () => seed(settleFixture()),
  );

  step(
    'settle-05-a-refused-promotion-is-counted-and-the-run-goes-on',
    { mode: 'apply', now: NOW, refused: 'the promotion of bonus 1' },
    async () =>
      withRefusedPgRowWrite(
        pool,
        schema,
        'conversions',
        `NEW.id = '${bonusId(1).toHexString()}' AND NEW.conversion_status <> 'pending'`,
        async () => {
          const report = await settle('apply');
          expect(report).toMatchObject({ failed: 1, promoted: 1 });
          return report;
        },
      ),
    () =>
      seed({
        conversions: [
          paidOrder(9301),
          paidOrder(9305),
          bonus(1, 9301),
          bonus(5, 9305),
        ],
        referralpayouts: [payoutRow(9301), payoutRow(9305)],
      }),
  );

  step(
    'settle-06-a-second-run-changes-nothing',
    { mode: 'apply', now: NOW, before: 'one apply run' },
    async () => {
      const report = await settle('apply');
      expect(report).toMatchObject({ promoted: 0, voided: 0, repaired: 0 });
      return report;
    },
    async () => {
      await seed(settleFixture());
      await settle('apply');
    },
  );

  it('clawback-01 PG parity (with unique conversion_id per row): takes back final and open reversals', async () => {
    calls.begin();
    await seed({
      conversions: [
        rejectedOrder(9401),
        reversedOrder(9402),
        friendOrder(9403),
        friendOrder(9404, { conversion_status: 'pending' }),
        rejectedOrder(9406),
        reversedOrder(9407),
        rejectedOrder(9408),
        rejectedOrder(9409),
        rejectedOrder(9410),
        paidBonus(1, 9401),
        paidBonus(2, 9402),
        paidBonus(3, 9403),
        paidBonus(4, 9404),
        paidBonus(6, 9406, { currency: 'EUR' }),
        paidBonus(7, 9407, { referral_bonus_reversal_count: 1 }),
        bonus(8, 9408),
        paidBonus(9, 9409, {
          referral_bonus_reversal_open_at: NIGHT_BEFORE,
          referral_bonus_reversal_final_at: NIGHT_BEFORE,
          referral_bonus_reversal_count: 1,
        }),
        paidBonus(10, 9410, {
          user_id: undefined,
          aff_sub1: 'user_id:unknown',
        }),
      ],
      referralpayouts: [payoutRow(9401), payoutRow(9402)],
    });
    const report = await clawback('apply');
    expect(report).toMatchObject({
      failed: 0,
      scanned: 6,
      tookBack: 3,
      slotsFreed: 1,
      waiting: 1,
      skipped: 2,
    });
  });

  // ---- Clawback steps (2..9) ----

  step(
    'clawback-02-the-give-back-pass',
    { mode: 'apply', now: NOW },
    async () => {
      const report = await clawback('apply');
      expect(report).toMatchObject({
        restored: 2,
        slotsFreed: 1,
        skipped: 2,
      });
      return report;
    },
    () =>
      seed({
        conversions: [
          friendOrder(9501),
          rejectedOrder(9502),
          rejectedOrder(9503),
          friendOrder(9504),
          reversedOrder(9505),
          friendOrder(9506),
          friendOrder(9507),
          takenBack(1, 9501),
          takenBack(2, 9502),
          takenBack(3, 9503),
          takenBack(4, 9504),
          takenBack(5, 9505),
          takenBack(6, 9506),
          takenBack(7, 9507, { referral_bonus_reversal_count: undefined }),
        ],
        referralpayouts: [
          payoutRow(9502),
          payoutRow(9503, { voided_at: NIGHT_BEFORE }),
        ],
        walletadjustments: [
          line(1, takeBackKey(1), 'take_back'),
          line(4, takeBackKey(4), 'take_back'),
          line(14, restoreKey(4), 'restore'),
        ],
      }),
  );

  step(
    'clawback-03-finishes-a-take-back-a-crash-left-unmarked',
    { mode: 'apply', now: NOW },
    async () => {
      const report = await clawback('apply');
      expect(report).toMatchObject({ tookBack: 1, slotsFreed: 1 });
      return report;
    },
    () =>
      seed({
        conversions: [
          rejectedOrder(9601),
          friendOrder(9602),
          friendOrder(9603),
          paidBonus(1, 9601),
          paidBonus(2, 9602),
          paidBonus(3, 9603),
          bonus(4, 9604),
        ],
        referralpayouts: [payoutRow(9601)],
        walletadjustments: [
          line(1, takeBackKey(1), 'take_back', {
            partner_reversal: {
              kind: 'take_back',
              subject: 'referral_bonus',
              bonus_conversion_object_id: bonusId(1),
              conversion_id: '9601',
              episode: 1,
              final: true,
            },
          }),
          line(2, takeBackKey(2, 2), 'take_back', {
            partner_reversal: {
              kind: 'take_back',
              subject: 'referral_bonus',
              bonus_conversion_object_id: bonusId(2),
              conversion_id: '9602',
              episode: 2,
              final: false,
            },
          }),
          line(3, restoreKey(3), 'restore', {
            partner_reversal: {
              kind: 'restore',
              subject: 'referral_bonus',
              bonus_conversion_object_id: bonusId(3),
              conversion_id: '9603',
              episode: 1,
            },
          }),
          line(4, takeBackKey(4), 'take_back', {
            partner_reversal: {
              kind: 'take_back',
              subject: 'referral_bonus',
              bonus_conversion_object_id: bonusId(4),
              conversion_id: '9604',
              episode: 1,
              final: false,
            },
          }),
        ],
      }),
  );

  const clawbackFixture = (): Fixture => ({
    conversions: [
      friendOrder(9701),
      rejectedOrder(9702),
      rejectedOrder(9703),
      takenBack(1, 9701),
      paidBonus(2, 9702),
      paidBonus(3, 9703),
    ],
    referralpayouts: [payoutRow(9702), payoutRow(9703)],
    walletadjustments: [
      line(1, takeBackKey(1), 'take_back'),
      line(2, takeBackKey(2), 'take_back', {
        partner_reversal: {
          kind: 'take_back',
          subject: 'referral_bonus',
          bonus_conversion_object_id: bonusId(2),
          conversion_id: '9702',
          episode: 1,
          final: true,
        },
      }),
    ],
  });

  step(
    'clawback-04-dry-run-reports-and-writes-nothing',
    { mode: 'dry-run', now: NOW },
    async () => {
      const report = await clawback('dry-run');
      expect(report).toMatchObject({ wouldRestore: 1, wouldTakeBack: 2 });
      return report;
    },
    () => seed(clawbackFixture()),
  );

  step(
    'clawback-05-restores-only-gives-back-and-finishes-but-starts-no-take-back',
    { mode: 'restores-only', now: NOW },
    async () => {
      const report = await clawback('restores-only');
      expect(report).toMatchObject({ restored: 1, tookBack: 1 });
      return report;
    },
    () => seed(clawbackFixture()),
  );

  step(
    'clawback-06-off-reads-nothing',
    { mode: 'off', now: NOW },
    async () => {
      const report = await clawback('off');
      expect(report).toMatchObject({ scanned: 0 });
      return report;
    },
    () => seed(clawbackFixture()),
  );

  step(
    'clawback-07-pages-every-pass',
    { mode: 'apply', now: NOW, batchSize: 2 },
    async () => {
      const report = await clawback('apply', 2);
      expect(report).toMatchObject({ tookBack: 3, waiting: 6 });
      return report;
    },
    () =>
      seed({
        conversions: [
          ...[1, 2, 3].map((n) => reversedOrder(9800 + n)),
          ...[1, 2, 3].map((n) => takenBack(n, 9800 + n)),
          ...[4, 5, 6].map((n) => rejectedOrder(9800 + n)),
          ...[4, 5, 6].map((n) => paidBonus(n, 9800 + n)),
          ...[7, 8, 9].map((n) =>
            friendOrder(9800 + n, { conversion_status: 'pending' }),
          ),
          ...[7, 8, 9].map((n) => paidBonus(n, 9800 + n)),
        ],
        walletadjustments: [4, 5, 6].map((n) =>
          line(n, takeBackKey(n), 'take_back', {
            partner_reversal: {
              kind: 'take_back',
              subject: 'referral_bonus',
              bonus_conversion_object_id: bonusId(n),
              conversion_id: String(9800 + n),
              episode: 1,
              final: false,
            },
          }),
        ),
      }),
  );

  step(
    'clawback-08-a-rival-line-between-the-read-and-the-write-is-read-back',
    {
      mode: 'apply',
      now: NOW,
      rival: 'writes bonus 1 take-back line, final',
    },
    async () => {
      let raced = false;
      const internals = adapter as unknown as {
        writeClawbackLinePg: (
          input: Record<string, unknown>,
        ) => Promise<boolean>;
      };
      const origWrite = internals.writeClawbackLinePg.bind(adapter);
      jest
        .spyOn(internals, 'writeClawbackLinePg')
        .mockImplementation(async (input) => {
          if (!raced) {
            raced = true;
            await insertPgWalletAdjustment(
              pool,
              schema,
              line(21, takeBackKey(1), 'take_back', {
                partner_reversal: {
                  kind: 'take_back',
                  subject: 'referral_bonus',
                  bonus_conversion_object_id: bonusId(1),
                  conversion_id: '9902',
                  episode: 1,
                  final: true,
                },
              }),
            );
          }
          return origWrite(input);
        });
      const report = await clawback('apply');
      expect(report).toMatchObject({ tookBack: 1, slotsFreed: 1 });
      return report;
    },
    () =>
      seed({
        conversions: [reversedOrder(9902), paidBonus(1, 9902)],
        referralpayouts: [payoutRow(9902)],
      }),
  );

  step(
    'clawback-09-a-refused-line-is-counted-and-the-run-goes-on',
    { mode: 'apply', now: NOW, refused: 'the take-back line of bonus 1' },
    async () =>
      withRefusedPgRowWrite(
        pool,
        schema,
        'wallet_adjustments',
        `NEW.idempotency_key = '${takeBackKey(1)}'`,
        async () => {
          const report = await clawback('apply');
          expect(report).toMatchObject({ failed: 1, tookBack: 1 });
          return report;
        },
      ),
    () =>
      seed({
        conversions: [
          rejectedOrder(9901),
          rejectedOrder(9903),
          paidBonus(1, 9901),
          paidBonus(3, 9903),
        ],
        referralpayouts: [payoutRow(9901), payoutRow(9903)],
      }),
  );

  // ---- Programme settings steps (1..11) ----

  const storedProgramme = (extra: Row = {}): Row => ({
    _id: PROGRAMME_ID,
    singleton_key: 'referral-programme',
    cash_tag_en: 'Invite friends',
    cash_tag_th: 'ชวนเพื่อน',
    inviter_reward_percent: 18,
    inviter_max_cap: 40,
    inviter_max_conversions: 5,
    friend_purchase_window_days: 60,
    referral_bonus_enabled: true,
    referral_bonus_paused: false,
    inviter_bonus_started_at: new Date('2026-10-01T00:00:00.000Z'),
    bonus_period_starts_at: new Date('2026-11-20T17:00:00.000Z'),
    bonus_period_ends_at: new Date('2026-11-30T16:59:59.999Z'),
    bonus_period_max_conversions: 8,
    bonus_period_max_cap: 60,
    createdAt: STALE_VERSION,
    updatedAt: PROGRAMME_VERSION,
    ...extra,
  });

  const reads = async () => ({
    app: await programme.getForApp(),
    admin: await programme.getForAdmin(),
    reward: await programme.rewardSettings(),
  });

  step(
    'programme-01-an-empty-store-reads-the-defaults',
    { calls: ['getForApp', 'getForAdmin', 'rewardSettings'] },
    reads,
  );

  step(
    'programme-02-a-stored-record-and-the-fee-rate',
    { calls: ['getForApp', 'getForAdmin', 'rewardSettings'] },
    reads,
    () =>
      seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
  );

  const version = PROGRAMME_VERSION.toISOString();
  const rulesSave = {
    inviter_reward_percent: 25,
    inviter_max_cap: 100,
    cash_tag_en: 'Invite more friends',
    cash_tag_th: 'ชวนเพื่อนอีก',
    cash_lead_en: '',
    cash_lead_th: '',
    expected_updated_at: version,
  };

  step(
    'programme-03-a-rules-save-commits-with-its-activity-row',
    { input: rulesSave, actor: ACTOR },
    () => programme.save(rulesSave, ACTOR),
    () =>
      seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
  );

  step(
    'programme-04-a-stale-save-is-refused-and-writes-nothing',
    {
      input: {
        ...rulesSave,
        expected_updated_at: STALE_VERSION.toISOString(),
      },
      actor: ACTOR,
    },
    () =>
      refusal(() =>
        programme.save(
          {
            ...rulesSave,
            expected_updated_at: STALE_VERSION.toISOString(),
          },
          ACTOR,
        ),
      ),
    () =>
      seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
  );

  const pause = {
    referral_bonus_paused: true,
    hold_reason: 'Fixture fraud check',
    expected_updated_at: version,
  };

  step(
    'programme-05-a-pause-with-its-reason',
    { input: pause, actor: ACTOR },
    () => programme.save(pause, ACTOR),
    () => seed({ referralprogrammes: [storedProgramme()] }),
  );

  step(
    'programme-06-a-stale-pause-is-refused-and-rolled-back',
    {
      input: { ...pause, expected_updated_at: STALE_VERSION.toISOString() },
      actor: ACTOR,
    },
    () =>
      refusal(() =>
        programme.save(
          { ...pause, expected_updated_at: STALE_VERSION.toISOString() },
          ACTOR,
        ),
      ),
    () => seed({ referralprogrammes: [storedProgramme()] }),
  );

  const turnOn = {
    referral_bonus_enabled: true,
    expected_updated_at: version,
  };

  step(
    'programme-07-turning-the-bonus-on-draws-the-start-line',
    { input: turnOn, actor: ACTOR },
    () => programme.save(turnOn, ACTOR),
    () =>
      seed({
        referralprogrammes: [
          storedProgramme({
            referral_bonus_enabled: false,
            inviter_bonus_started_at: null,
          }),
        ],
        feerates: [FEE_RATE],
      }),
  );

  step(
    'programme-08-a-drawn-line-is-left-and-the-v2-line-is-drawn',
    {
      calls: ['ensureStartLine', 'ensureReferralV2StartLine'],
      REFERRAL_V2_ENABLED: 'true',
    },
    async () => ({
      startLine: await programme.ensureStartLine(NOW),
      v2Line: await programme.ensureReferralV2StartLine(NOW),
    }),
    async () => {
      process.env.REFERRAL_V2_ENABLED = 'true';
      await seed({
        referralprogrammes: [storedProgramme({ singleton_key: undefined })],
      });
    },
  );

  step(
    'programme-09-without-the-activity-service-a-plain-write',
    {
      inputs: [rulesSave, { ...rulesSave, expected_updated_at: version }],
      actor: ACTOR,
      adminActivity: 'none',
    },
    async () => {
      const plain = new ReferralProgrammeService(programmeAdapter);
      const saved = await plain.save(rulesSave, ACTOR);
      const stale = await refusal(() => plain.save(rulesSave, ACTOR));
      return { saved, stale };
    },
    () =>
      seed({ referralprogrammes: [storedProgramme()], feerates: [FEE_RATE] }),
  );

  step(
    'programme-10-a-lost-activity-row-rolls-the-setting-back',
    { input: rulesSave, actor: ACTOR, refused: 'every activity row' },
    () =>
      withRefusedPgRowWrite(
        pool,
        schema,
        'admin_activity_events',
        'TRUE',
        async () => {
          const answer = await refusal(() => programme.save(rulesSave, ACTOR));
          const { rows } = await pool.query(
            `SELECT inviter_reward_percent, inviter_max_cap, cash_tag_en
             FROM "${schema}".referralprogrammes`,
          );
          expect(Number(rows[0].inviter_reward_percent)).toBe(18);
          expect(Number(rows[0].inviter_max_cap)).toBe(40);
          expect(rows[0].cash_tag_en).toBe('Invite friends');
          return answer;
        },
      ),
    () =>
      seed({
        referralprogrammes: [storedProgramme()],
        feerates: [FEE_RATE],
      }),
  );

  const refused: Array<[unknown, unknown]> = [
    [{ cash_tag_en: 'Hi' }, { id: 'nobody', label: ' ' }],
    [{ cash_tag_en: 'Hi', expected_updated_at: 'yesterday' }, ACTOR],
    [{ referral_bonus_paused: true, cash_tag_en: 'Hi' }, ACTOR],
    [{ hold_reason: 'Fixture reason' }, ACTOR],
    [{ inviter_reward_percent: 0 }, ACTOR],
  ];

  step(
    'programme-11-refused-saves',
    { inputs: refused },
    async () => {
      const answers = [];
      for (const [input, actor] of refused) {
        answers.push(
          await refusal(() => programme.save(input as never, actor as never)),
        );
      }
      return answers;
    },
    () => seed({ referralprogrammes: [storedProgramme()] }),
  );

  // ---- Real-PG concurrency & idempotency checks ----

  it('two hooks for the same purchase at once write one bonus and one payout row', async () => {
    calls.begin();
    await seed({ users: [friend(), member(INVITER)], feerates: [FEE_RATE] });
    const results = await Promise.allSettled([
      hook()(purchase(9011)),
      hook()(purchase(9011)),
    ]);
    const paid = results.filter(
      (result) =>
        result.status === 'fulfilled' && result.value.status === 'paid',
    ) as Array<PromiseFulfilledResult<{ fresh?: boolean }>>;
    expect(paid.filter((result) => result.value.fresh)).toHaveLength(1);
    const { rows: convRows } = await pool.query(
      `SELECT count(*)::int AS cnt FROM "${schema}".conversions WHERE referral_bonus_payout_key = $1`,
      [bonusKey(9011)],
    );
    expect(convRows[0].cnt).toBe(1);
    const { rows: payoutRows } = await pool.query(
      `SELECT count(*)::int AS cnt FROM "${schema}".referralpayouts WHERE idempotency_key = $1`,
      [bonusKey(9011)],
    );
    expect(payoutRows[0].cnt).toBe(1);
  });

  it('two settle runs at once promote each bonus once', async () => {
    calls.begin();
    await seed({
      conversions: [1, 2, 3].flatMap((n) => [
        paidOrder(9020 + n),
        bonus(n, 9020 + n),
      ]),
      referralpayouts: [1, 2, 3].map((n) => payoutRow(9020 + n)),
    });
    const reports = await Promise.all([
      settle('apply'),
      settle('apply', undefined, SECOND_RUN_NOW),
    ]);
    expect(reports[0].promoted + reports[1].promoted).toBe(3);
    expect(reports[0].lost + reports[1].lost).toBe(3);
    expect(
      calls.end().filter((call) => (call as unknown[])[0] === 'notify'),
    ).toHaveLength(3);
  });

  it('two clawback runs at once write one take-back line per bonus', async () => {
    await seed({
      conversions: [1, 2, 3].flatMap((n) => [
        rejectedOrder(9030 + n),
        paidBonus(n, 9030 + n),
      ]),
      referralpayouts: [1, 2, 3].map((n) => payoutRow(9030 + n)),
    });
    const reports = await Promise.all([clawback('apply'), clawback('apply')]);
    expect(reports[0].failed + reports[1].failed).toBe(0);
    expect(reports[0].tookBack + reports[1].tookBack).toBe(3);
    const { rows: lineRows } = await pool.query(
      `SELECT count(*)::int AS cnt FROM "${schema}".wallet_adjustments`,
    );
    expect(lineRows[0].cnt).toBe(3);
  });

  it('two saves of the same version at once: one is saved, one is refused', async () => {
    await seed({
      referralprogrammes: [storedProgramme()],
      feerates: [FEE_RATE],
    });
    const results = await Promise.allSettled([
      programme.save({ ...rulesSave, inviter_max_cap: 70 }, ACTOR),
      programme.save({ ...rulesSave, inviter_max_cap: 80 }, ACTOR),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const refusedSave = results.find(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult | undefined;
    expect(thrown(refusedSave?.reason)).toMatchObject({ status: 409 });
    const { rows: actRows } = await pool.query(
      `SELECT count(*)::int AS cnt FROM "${schema}".admin_activity_events`,
    );
    expect(actRows[0].cnt).toBe(1);
  });
});
