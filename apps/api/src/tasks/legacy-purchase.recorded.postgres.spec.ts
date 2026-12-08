import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';

import {
  legacyPurchaseReversalKey,
  reverseCompletedPurchaseConversion,
} from './legacy-purchase-reversal';
import { awardReconciledPurchaseConversion } from './legacy-purchase-writer';
import { PostgresLegacyPurchaseAdapter } from './legacy-purchase.postgres.adapter';
import { legacyPurchasePointKey } from './legacy-reward-identity';

/*
 * #6403 Part 15, PR A: the legacy purchase writer and its reversal, recorded
 * on a real MongoDB before their Conversion and User calls move behind the
 * data-access layer (15a, 15b). Tests only: no product file changes.
 *
 * Each step calls `awardReconciledPurchaseConversion` or
 * `reverseCompletedPurchaseConversion` with the Mongoose models production
 * hands them (the Conversion and User schemas, `autoIndex: false`), and
 * records the answer, every command sent to `conversions` and `users`, the
 * `conversions` rows after the call, and each call to the injected
 * collaborators (the points ledger, the inviter's bonus, the rate lookup and
 * the member notice), which stay stand-ins here.
 *
 * Every step seeds its own rows. A step's snapshot is the row the caller read;
 * `store` is what the collection holds when the call runs, so a step can show
 * a rival's write landing between the caller's read and the writer's own.
 * Two neighbour rows share the target's payout key and every filter field
 * except `_id`, so a write or read that loses its `_id` clause lands on a
 * neighbour and changes the recorded rows.
 */

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const RECORDINGS = `${__dirname}/../test-support/recorded/legacy-purchase`;

const NOW = new Date('2026-12-02T03:00:00.000Z');
const EXPLICIT_NOW = new Date('2026-12-01T12:00:00.000Z');
const PURCHASED_AT = new Date('2026-11-20T09:00:00.000Z');
const APPROVED_AT = new Date('2026-11-24T09:00:00.000Z');
const STORED_AT = new Date('2026-11-20T10:00:00.000Z');
const FIRST_HELD_AT = new Date('2026-11-25T00:00:00.000Z');
const RIVAL_AT = new Date('2026-11-30T00:00:00.000Z');

const TARGET_ID = new Types.ObjectId('000000000000000000064150');
const NEIGHBOUR_OPEN_ID = new Types.ObjectId('00000000000000000006414a');
const NEIGHBOUR_FROZEN_ID = new Types.ObjectId('00000000000000000006414b');
const MEMBER_ID = new Types.ObjectId('000000000000000000064151');
const FRIEND_ID = new Types.ObjectId('000000000000000000064152');
const OTHER_MEMBER_ID = new Types.ObjectId('000000000000000000064153');

const OTHER_PAYOUT_KEY = 'legacy:purchase:conversion:involve:th:fixture-other';
const OTHER_REVERSAL_KEY =
  'legacy:purchase:reversal:conversion:involve:th:fixture-other';
const UPSIZE_ENV = 'UPSIZE_MAX_CAP_ENFORCE_FROM';

type Row = Record<string, unknown>;

/** What the injected collaborators do in one step. */
type Script = {
  /** `hasOtherPurchaseCredit`'s answer. */
  otherCredit?: boolean;
  creditFails?: boolean;
  debitFails?: boolean;
  /** Wires the inviter's bonus hook and says what it answers. */
  bonus?:
    | { status: string }
    | 'no-answer'
    | 'throws-type-error'
    | 'throws-plain-error';
  /** Wires the rate lookup: a number, `NaN`, or a failure. */
  percent?: number | 'nan' | 'throws';
  /** The batch's live Max caps, as `[source, offer_id, max_cap]`. */
  offerMaxCaps?: Array<[string, number, number]>;
  notify?: 'ok' | 'throws';
  /**
   * The bonus hook and the notice read the target row when they are called
   * and put its reconciliation status in their entry, so a recording shows
   * which side of the completion write each one ran on.
   */
  observeTarget?: boolean;
  thbPerUsd?: number | 'nan';
  /** Passed as `dependencies.now`; the clock is NOW otherwise. */
  explicitNow?: boolean;
  /** A `collMod` validator that refuses this dispatch status on update. */
  refuseDispatchStatus?: 'failed' | 'settled';
  /**
   * Replaces `users` with a view whose every read fails with a server error,
   * so the member hold lookup is refused rather than answered with no row.
   */
  memberReadFails?: boolean;
};

/** A ready purchase, as the payers read it; the payout key follows identity. */
function purchase(extra: Row = {}): Row {
  const row: Row = {
    _id: TARGET_ID,
    conversion_id: 640315,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: 'fixture-p15',
    offer_id: 15,
    offer_name: 'Fixture shop',
    user_id: MEMBER_ID,
    conversion_status: 'approved',
    datetime_conversion: PURCHASED_AT,
    currency: 'THB',
    sale_amount: 250,
    payout: 20,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
  };
  row.legacy_point_payout_key = legacyPurchasePointKey(row);
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete row[key];
    else row[key] = value;
  }
  return row;
}

/** A purchase the writer completed, as the reversal's callers read it. */
function completed(extra: Row = {}): Row {
  return purchase({
    conversion_status: 'rejected',
    add_point: true,
    legacy_point_amount: 250,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_completed_at: FIRST_HELD_AT,
    ...extra,
  });
}

/** `row` with `changes` applied; an `undefined` value removes the field. */
function changed(row: Row, changes: Row): Row {
  const next: Row = { ...row };
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

/** The same row under another identity, keeping the payout key text. */
function neighbour(row: Row, id: Types.ObjectId, conversionId: number): Row {
  return {
    ...row,
    _id: id,
    conversion_id: conversionId,
    provider_conversion_id: `fixture-p15-neighbour-${conversionId}`,
    datetime_conversion: new Date(PURCHASED_AT.getTime() - 60_000),
  };
}

function encodeError(error: unknown) {
  const thrown = error as { name?: unknown; message?: unknown };
  return { threw: { name: thrown?.name, message: thrown?.message } };
}

/** The collaborators' calls in one step, in the order they were made. */
function collaboratorLog(): EffectSource & { push(entry: unknown): void } {
  let calls: unknown[] = [];
  let open = false;
  return {
    begin() {
      calls = [];
      open = true;
    },
    end() {
      open = false;
      return calls.splice(0);
    },
    push(entry: unknown) {
      if (open) calls.push(JSON.parse(JSON.stringify(entry)));
    },
  };
}

(skipReason ? describe.skip : describe)(
  'legacy purchase writer and reversal, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    const savedUpsize = process.env[UPSIZE_ENV];
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let activeScript: Script = {};
    const seenFiles = new Set<string>();

    function makePool(script: Script): PgPoolConnection {
      const checkQuery = async (
        run: (sql: string, params?: unknown[]) => Promise<unknown>,
        sql: string,
        params?: unknown[],
      ) => {
        if (
          script.memberReadFails &&
          (sql.includes(`"${schema}"."users"`) ||
            sql.includes(`"${schema}".users`))
        ) {
          throw new Error('postgres down');
        }
        if (
          script.refuseDispatchStatus &&
          /UPDATE\s+"[^"]+"\."conversions"/i.test(sql) &&
          params?.includes(script.refuseDispatchStatus)
        ) {
          throw new Error(
            `Document failed validation: referral_bonus_dispatch_status=${script.refuseDispatchStatus}`,
          );
        }
        return run(sql, params);
      };
      return {
        query: (sql: string, params?: unknown[]) =>
          checkQuery((s, p) => pool.query(s, p), sql, params),
        connect: async () => {
          const client = await pool.connect();
          return new Proxy(client, {
            get(target, prop, receiver) {
              if (prop === 'query') {
                return (sql: string, params?: unknown[]) =>
                  checkQuery((s, p) => target.query(s, p), sql, params);
              }
              return Reflect.get(target, prop, receiver);
            },
          });
        },
      } as unknown as PgPoolConnection;
    }

    async function targetStatusNow() {
      const res = await pool.query<{
        legacy_point_reconciliation_status: string | null;
      }>(
        `SELECT legacy_point_reconciliation_status FROM "${schema}"."conversions" WHERE id = $1`,
        [TARGET_ID.toHexString()],
      );
      return res.rows[0]?.legacy_point_reconciliation_status ?? null;
    }

    const calls = collaboratorLog();

    async function recorded(
      name: string,
      call: unknown,
      fn: () => Promise<unknown>,
      seedFn: () => Promise<void>,
    ) {
      seenFiles.add(`${name}.json`);
      await seedFn();
      calls.begin();
      const out = await fn();
      const collaborators = await calls.end();

      const file = JSON.parse(
        readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: {
          collaborators: unknown[];
        };
      };

      expect(JSON.parse(JSON.stringify(call))).toEqual(file.call);
      if (activeScript.memberReadFails) {
        expect(JSON.parse(JSON.stringify(out))).toEqual({
          threw: { name: 'Error', message: 'postgres down' },
        });
      } else {
        expect(JSON.parse(JSON.stringify(out))).toEqual(file.output);
      }
      expect(collaborators).toEqual(file.effects.collaborators);
    }

    beforeAll(async () => {
      pg = await startTestPostgres();
      schema = await pg.createSchema('legacypurchase');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      try {
        const missing = existsSync(RECORDINGS)
          ? readdirSync(RECORDINGS)
              .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
              .sort()
          : [];
        checkEveryStepReplayed(missing, RECORDINGS, jestRunFilter());
      } finally {
        if (savedUpsize === undefined) delete process.env[UPSIZE_ENV];
        else process.env[UPSIZE_ENV] = savedUpsize;
        await pool?.end().catch(() => undefined);
        await pg?.stop().catch(() => undefined);
      }
    });

    beforeEach(() => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
      delete process.env[UPSIZE_ENV];
    });

    afterEach(() => {
      calls.end();
      jest.useRealTimers();
    });

    async function insertConversionRow(row: Row) {
      const id =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : String(row._id);
      const userId =
        row.user_id instanceof Types.ObjectId
          ? row.user_id.toHexString()
          : (row.user_id ?? null);
      const nullKeys: string[] = [];
      if (row.legacy_point_amount === null)
        nullKeys.push('legacy_point_amount');
      await pool.query(
        `INSERT INTO "${schema}"."conversions" (
           id, conversion_id, source, provider_account, provider_conversion_id,
           offer_id, merchant_id, offer_name, user_id, conversion_status, datetime_conversion,
           currency, sale_amount, payout, add_point,
           legacy_point_amount, legacy_point_payout_key,
           legacy_point_reconciliation_status, legacy_point_reconciliation_version,
           legacy_point_completed_at, legacy_point_reversed_at,
           legacy_point_reversal_key, legacy_point_balance_only,
           purchase_points_held_at, purchase_points_hold_reason,
           referral_bonus_dispatch_status, referral_bonus_payout_key,
           stored_null_keys, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11,
           $12, $13, $14, $15,
           $16, $17,
           $18, $19,
           $20, $21,
           $22, $23,
           $24, $25,
           $26, $27,
           $28, $29, $30
         )`,
        [
          id,
          row.conversion_id,
          row.source ?? null,
          row.provider_account ?? null,
          row.provider_conversion_id ?? null,
          row.offer_id,
          row.merchant_id ?? 0,
          row.offer_name,
          userId,
          row.conversion_status ?? '',
          row.datetime_conversion,
          row.currency ?? 'THB',
          row.sale_amount ?? 0,
          row.payout ?? 0,
          row.add_point ?? null,
          row.legacy_point_amount ?? null,
          row.legacy_point_payout_key ?? null,
          row.legacy_point_reconciliation_status ?? null,
          row.legacy_point_reconciliation_version ?? null,
          row.legacy_point_completed_at ?? null,
          row.legacy_point_reversed_at ?? null,
          row.legacy_point_reversal_key ?? null,
          row.legacy_point_balance_only ?? null,
          row.purchase_points_held_at ?? null,
          row.purchase_points_hold_reason ?? null,
          row.referral_bonus_dispatch_status ?? null,
          row.referral_bonus_payout_key ?? null,
          nullKeys.length > 0 ? nullKeys : null,
          row.createdAt ?? null,
          row.updatedAt ?? null,
        ],
      );
    }

    async function seed(input: {
      snapshot: Row;
      store?: Row | 'absent';
      neighbours: Row[];
      member?: Row | null;
      script: Script;
    }) {
      activeScript = input.script;
      await pool.query(
        `TRUNCATE "${schema}".conversions, "${schema}".users RESTART IDENTITY CASCADE`,
      );
      for (const row of input.neighbours) await insertConversionRow(row);
      if (input.store !== 'absent') {
        await insertConversionRow(changed(input.snapshot, input.store ?? {}));
      }
      if (input.script.memberReadFails) {
        return;
      }
      if (input.member !== null) {
        const m = input.member ?? {};
        const anonymizedAt = m.anonymized_at ?? null;
        const deletionAt = m.deletion_scheduled_for ?? null;
        const disabledVal = m.disabled;
        await pool.query(
          `INSERT INTO "${schema}"."users" (
             id, id_firebase, wallet_frozen,
             anonymized_at,
             deletion_scheduled_for, deletion_scheduled_for_kind,
             disabled, disabled_kind
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            MEMBER_ID.toHexString(),
            `fb-${MEMBER_ID.toHexString()}`,
            m.wallet_frozen ?? false,
            anonymizedAt instanceof Date ? anonymizedAt : null,
            deletionAt instanceof Date ? deletionAt : null,
            deletionAt instanceof Date ? 'date' : null,
            typeof disabledVal === 'boolean' ? disabledVal : false,
            typeof disabledVal === 'boolean' ? 'boolean' : null,
          ],
        );
      }
      await pool.query(
        `INSERT INTO "${schema}"."users" (id, id_firebase, wallet_frozen) VALUES ($1, $2, $3)`,
        [
          OTHER_MEMBER_ID.toHexString(),
          `fb-${OTHER_MEMBER_ID.toHexString()}`,
          true,
        ],
      );
    }

    function pointService(script: Script) {
      return {
        async hasOtherPurchaseCredit(...args: unknown[]) {
          calls.push({ hasOtherPurchaseCredit: args });
          return script.otherCredit === true;
        },
        async addPointsToUser(...args: unknown[]) {
          calls.push({ addPointsToUser: args });
          if (script.creditFails) throw new Error('fixture ledger refused');
          return { fixture: 'credited' };
        },
        async removePointsFromUser(...args: unknown[]) {
          calls.push({ removePointsFromUser: args });
          if (script.debitFails) throw new Error('fixture ledger refused');
          return { fixture: 'debited' };
        },
      };
    }

    function writerDependencies(script: Script) {
      const bonus = script.bonus;
      const percent = script.percent;
      return {
        purchases: new PostgresLegacyPurchaseAdapter(
          makePool(activeScript),
          schema,
        ),
        pointService: pointService(script),
        thbPerUsd:
          script.thbPerUsd === 'nan' ? Number.NaN : (script.thbPerUsd ?? 35),
        ...(script.explicitNow ? { now: EXPLICIT_NOW } : {}),
        ...(script.offerMaxCaps
          ? {
              offerMaxCaps: new Map(
                script.offerMaxCaps.map(([source, offerId, maxCap]) => [
                  `${source}\u0000${offerId}`,
                  { max_cap: maxCap },
                ]),
              ),
            }
          : {}),
        ...(percent === undefined
          ? {}
          : {
              referralBonusPercent: async () => {
                calls.push({ referralBonusPercent: [] });
                if (percent === 'throws') throw new Error('fixture rate down');
                return percent === 'nan' ? Number.NaN : percent;
              },
            }),
        ...(bonus === undefined
          ? {}
          : {
              referralBonus: async (input: Record<string, unknown>) => {
                const { sourceMaxCap, ...rest } = input;
                let maxCap: unknown;
                try {
                  maxCap = { value: (sourceMaxCap as () => unknown)() };
                } catch (error) {
                  maxCap = encodeError(error);
                }
                calls.push({
                  referralBonus: {
                    keys: Object.keys(input).sort(),
                    input: rest,
                    sourceMaxCap: maxCap,
                    ...(script.observeTarget
                      ? { targetStatus: await targetStatusNow() }
                      : {}),
                  },
                });
                if (bonus === 'throws-type-error') {
                  throw new TypeError('fixture bonus failed');
                }
                if (bonus === 'throws-plain-error') {
                  throw Object.assign(new Error('fixture bonus failed'), {
                    name: '',
                    code: 'FIXTURE',
                  });
                }
                return bonus === 'no-answer' ? undefined : bonus;
              },
            }),
        ...(script.notify === undefined
          ? {}
          : {
              notify: async (input: Record<string, unknown>) => {
                calls.push({
                  notify: input,
                  ...(script.observeTarget
                    ? { targetStatus: await targetStatusNow() }
                    : {}),
                });
                if (script.notify === 'throws') {
                  throw new Error('fixture mail down');
                }
              },
            }),
      };
    }

    function award(
      name: string,
      setup: {
        snapshot: Row;
        store?: Row | 'absent';
        member?: Row | null;
        script?: Script;
      },
    ) {
      const script = setup.script ?? {};
      it(name, async () => {
        await recorded(
          name,
          {
            writer: 'awardReconciledPurchaseConversion',
            snapshot: setup.snapshot,
            store: setup.store ?? null,
            member: setup.member === undefined ? {} : setup.member,
            script,
          },
          async () => {
            try {
              return await awardReconciledPurchaseConversion(
                setup.snapshot as never,
                writerDependencies(script) as never,
              );
            } catch (error) {
              return encodeError(error);
            }
          },
          () =>
            seed({
              ...setup,
              script,
              neighbours: [
                neighbour(
                  changed(setup.snapshot, {
                    legacy_point_amount: undefined,
                    add_point: undefined,
                  }),
                  NEIGHBOUR_OPEN_ID,
                  640313,
                ),
                neighbour(
                  changed(setup.snapshot, {
                    legacy_point_amount:
                      setup.snapshot.legacy_point_amount ?? 250,
                    add_point: undefined,
                  }),
                  NEIGHBOUR_FROZEN_ID,
                  640314,
                ),
              ],
            }),
        );
      });
    }

    function reverse(
      name: string,
      setup: { snapshot: Row; store?: Row | 'absent'; script?: Script },
    ) {
      const script = setup.script ?? {};
      it(name, async () => {
        await recorded(
          name,
          {
            writer: 'reverseCompletedPurchaseConversion',
            snapshot: setup.snapshot,
            store: setup.store ?? null,
            script,
          },
          async () => {
            try {
              return await reverseCompletedPurchaseConversion(
                setup.snapshot as never,
                {
                  purchases: new PostgresLegacyPurchaseAdapter(
                    makePool(activeScript),
                    schema,
                  ),
                  pointService: pointService(script),
                  ...(script.explicitNow ? { now: EXPLICIT_NOW } : {}),
                },
              );
            } catch (error) {
              return encodeError(error);
            }
          },
          () =>
            seed({
              ...setup,
              script,
              neighbours: [
                neighbour(
                  changed(setup.snapshot, {
                    legacy_point_reconciliation_status: 'completed',
                    add_point: true,
                    legacy_point_reversal_key: undefined,
                  }),
                  NEIGHBOUR_OPEN_ID,
                  640313,
                ),
              ],
            }),
        );
      });
    }

    const usd = { currency: 'USD', sale_amount: 10.5 };
    const frozenAt250 = { legacy_point_amount: 250 };

    // The writer: amount, currency and the two skips.
    award('w01-thb-sale-is-floored-frozen-and-completed', {
      snapshot: purchase({ sale_amount: 250.75 }),
    });
    award('w02-usd-sale-is-priced-at-the-rate-and-floored', {
      snapshot: purchase(usd),
      script: { thbPerUsd: 35.5 },
    });
    award('w03-lower-case-currency-is-read-as-usd', {
      snapshot: purchase({ ...usd, currency: 'usd' }),
      script: { thbPerUsd: 35.5 },
    });
    award('w04-missing-currency-is-thb', {
      snapshot: purchase({ currency: undefined }),
    });
    award('w05-unsupported-currency-is-refused', {
      snapshot: purchase({ currency: 'SGD' }),
    });
    award('w06-frozen-amount-skips-the-freeze', {
      snapshot: purchase(frozenAt250),
    });
    award('w07-frozen-usd-amount-pays-without-a-rate', {
      snapshot: purchase({ ...usd, legacy_point_amount: 300 }),
      script: { thbPerUsd: 0 },
    });
    award('w08-usd-without-a-rate-is-skipped', {
      snapshot: purchase(usd),
      script: { thbPerUsd: 0 },
    });
    award('w09-usd-with-a-nan-rate-is-skipped', {
      snapshot: purchase(usd),
      script: { thbPerUsd: 'nan' },
    });
    award('w10-usd-with-a-negative-rate-is-skipped', {
      snapshot: purchase(usd),
      script: { thbPerUsd: -1 },
    });
    award('w11-ledger-already-credits-it-under-another-key', {
      snapshot: purchase(),
      script: { otherCredit: true },
    });
    award('w12-zero-sale-pays-zero', {
      snapshot: purchase({ sale_amount: 0 }),
    });
    award('w13-missing-sale-amount-is-refused', {
      snapshot: purchase({ sale_amount: undefined }),
    });
    award('w14-negative-sale-amount-is-refused', {
      snapshot: purchase({ sale_amount: -5 }),
    });
    award('w15-fractional-frozen-amount-is-refused', {
      snapshot: purchase({ legacy_point_amount: 12.5 }),
    });
    award('w16-negative-frozen-amount-is-refused', {
      snapshot: purchase({ legacy_point_amount: -1 }),
    });
    award('w17-balance-only-purchase-credits-the-balance-only', {
      snapshot: purchase({ legacy_point_balance_only: true }),
    });
    award('w18-ledger-refuses-the-credit', {
      snapshot: purchase(),
      script: { creditFails: true },
    });
    award('w19-completes-at-the-explicit-now', {
      snapshot: purchase(),
      script: { explicitNow: true },
    });

    // The writer: identity.
    award('w20-row-not-ready-is-refused', {
      snapshot: purchase({ legacy_point_reconciliation_status: 'quarantined' }),
    });
    award('w21-wrong-reconciliation-version-is-refused', {
      snapshot: purchase({ legacy_point_reconciliation_version: 2 }),
    });
    award('w22-payout-key-not-the-identity-key-is-refused', {
      snapshot: purchase({ legacy_point_payout_key: OTHER_PAYOUT_KEY }),
    });
    award('w23-member-read-from-aff-sub1', {
      snapshot: purchase({
        user_id: undefined,
        aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
      }),
    });
    award('w24-conflicting-member-identity-is-refused', {
      snapshot: purchase({
        aff_sub1: `user_id:${OTHER_MEMBER_ID.toHexString()}`,
      }),
    });
    award('w25-missing-member-identity-is-refused', {
      snapshot: purchase({ user_id: undefined }),
    });

    // The writer: the member hold (#5602).
    award('w26-missing-member-row-is-paid', {
      snapshot: purchase(),
      member: null,
    });
    award('w27-anonymized-member-is-held-closed', {
      snapshot: purchase(),
      member: { anonymized_at: FIRST_HELD_AT },
    });
    award('w28-member-with-a-deletion-scheduled-is-held-closed', {
      snapshot: purchase(),
      member: { deletion_scheduled_for: RIVAL_AT },
    });
    award('w29-disabled-member-is-held-disabled', {
      snapshot: purchase(),
      member: { disabled: true },
    });
    award('w30-frozen-wallet-is-held-frozen', {
      snapshot: purchase(),
      member: { wallet_frozen: true },
    });
    award('w31-closed-comes-before-disabled-and-frozen', {
      snapshot: purchase(),
      member: {
        anonymized_at: FIRST_HELD_AT,
        disabled: true,
        wallet_frozen: true,
      },
    });
    award('w32-disabled-comes-before-frozen', {
      snapshot: purchase(),
      member: { disabled: true, wallet_frozen: true },
    });
    // The hold lookup is a money-path read: a refused read is not a missing
    // row (w26), so the writer rejects before any write, credit or completion.
    award('w79-a-refused-member-read-stops-the-purchase', {
      snapshot: purchase(),
      member: { wallet_frozen: true },
      script: { memberReadFails: true },
    });
    award('w33-a-hold-already-recorded-writes-nothing', {
      snapshot: purchase({
        purchase_points_held_at: FIRST_HELD_AT,
        purchase_points_hold_reason: 'frozen',
      }),
      member: { wallet_frozen: true },
    });
    award('w34-a-new-hold-reason-keeps-the-first-hold-time', {
      snapshot: purchase({
        purchase_points_held_at: FIRST_HELD_AT,
        purchase_points_hold_reason: 'frozen',
      }),
      member: { disabled: true },
    });
    award('w35-a-hold-reason-without-a-time-is-written-again', {
      snapshot: purchase({ purchase_points_hold_reason: 'frozen' }),
      member: { wallet_frozen: true },
    });
    award('w36-a-rivals-earlier-hold-time-is-kept', {
      snapshot: purchase(),
      store: { purchase_points_held_at: FIRST_HELD_AT },
      member: { wallet_frozen: true },
    });
    award('w37-hold-leaves-a-row-already-paid', {
      snapshot: purchase(),
      store: { add_point: true },
      member: { wallet_frozen: true },
    });
    award('w38-hold-leaves-a-row-no-longer-ready', {
      snapshot: purchase(),
      store: { legacy_point_reconciliation_status: 'quarantined' },
      member: { wallet_frozen: true },
    });
    award('w39-hold-leaves-a-row-with-another-payout-key', {
      snapshot: purchase(),
      store: { legacy_point_payout_key: OTHER_PAYOUT_KEY },
      member: { wallet_frozen: true },
    });
    award('w40-hold-at-the-explicit-now', {
      snapshot: purchase(),
      member: { wallet_frozen: true },
      script: { explicitNow: true },
    });
    award('w41-a-held-purchase-is-paid-once-the-member-is-open', {
      snapshot: purchase({
        purchase_points_held_at: FIRST_HELD_AT,
        purchase_points_hold_reason: 'frozen',
      }),
    });

    // The writer: the freeze fence.
    award('w42-a-rivals-frozen-amount-is-paid', {
      snapshot: purchase(),
      store: { legacy_point_amount: 300 },
    });
    award('w43-freeze-lost-to-a-row-no-longer-ready-is-refused', {
      snapshot: purchase(),
      store: { legacy_point_reconciliation_status: 'quarantined' },
    });
    award('w44-freeze-lost-to-a-new-reconciliation-version-is-refused', {
      snapshot: purchase(),
      store: { legacy_point_reconciliation_version: 2 },
    });
    award('w45-freeze-lost-to-a-new-payout-key-is-refused', {
      snapshot: purchase(),
      store: { legacy_point_payout_key: OTHER_PAYOUT_KEY },
    });
    award('w46-freeze-lost-to-a-deleted-row-is-refused', {
      snapshot: purchase(),
      store: 'absent',
    });

    // The writer: the completion fence.
    award('w47-completion-lost-to-a-row-no-longer-ready-is-refused', {
      snapshot: purchase(frozenAt250),
      store: { legacy_point_reconciliation_status: 'quarantined' },
    });
    award('w48-completion-lost-to-a-new-reconciliation-version-is-refused', {
      snapshot: purchase(frozenAt250),
      store: { legacy_point_reconciliation_version: 2 },
    });
    award('w49-completion-lost-to-a-new-payout-key-is-refused', {
      snapshot: purchase(frozenAt250),
      store: { legacy_point_payout_key: OTHER_PAYOUT_KEY },
    });
    award('w50-completion-lost-to-a-new-amount-is-refused', {
      snapshot: purchase(frozenAt250),
      store: { legacy_point_amount: 300 },
    });
    const rivalCompleted = {
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
      legacy_point_completed_at: RIVAL_AT,
    };
    award('w51-a-rivals-matching-completion-is-accepted', {
      snapshot: purchase(frozenAt250),
      store: rivalCompleted,
    });
    award('w52-a-rivals-completion-at-another-amount-is-refused', {
      snapshot: purchase(frozenAt250),
      store: { ...rivalCompleted, legacy_point_amount: 300 },
    });
    award('w53-a-rivals-completion-under-another-payout-key-is-refused', {
      snapshot: purchase(frozenAt250),
      store: { ...rivalCompleted, legacy_point_payout_key: OTHER_PAYOUT_KEY },
    });

    // The writer: the inviter's bonus after completion.
    const bonusPaid = {
      bonus: { status: 'paid' },
      percent: 15,
      offerMaxCaps: [['involve', 15, 40]] as Array<[string, number, number]>,
    };
    award('w54-bonus-paid-is-settled-at-the-pinned-rate', {
      snapshot: purchase({
        terms_fee_percent: 30,
        terms_max_cap: 45,
        locked_cashback: 12.5,
        lifecycle_occurred_at: APPROVED_AT,
      }),
      script: bonusPaid,
    });
    award('w55-bonus-without-the-cap-index-sees-the-cap-fail-closed', {
      snapshot: purchase(),
      script: { bonus: { status: 'paid' }, percent: 15 },
    });
    award('w56-manual-purchase-cap-is-its-click-time-snapshot', {
      snapshot: purchase({
        catalog_offer_source: 'manual',
        catalog_max_cap: 30,
      }),
      script: { bonus: { status: 'paid' }, percent: 12 },
    });
    award('w57-bonus-on-hold-stays-owed', {
      snapshot: purchase(),
      script: { ...bonusPaid, bonus: { status: 'disabled' } },
    });
    award('w58-friend-awaiting-a-stamp-stays-owed', {
      snapshot: purchase(),
      script: { ...bonusPaid, bonus: { status: 'awaiting_stamp' } },
    });
    award('w59-ineligible-friend-is-settled', {
      snapshot: purchase(),
      script: { ...bonusPaid, bonus: { status: 'ineligible' } },
    });
    award('w60-bonus-with-no-answer-is-settled-unknown', {
      snapshot: purchase(),
      script: { ...bonusPaid, bonus: 'no-answer' },
    });
    award('w61-bonus-failure-is-recorded-for-the-sweep', {
      snapshot: purchase(),
      script: { ...bonusPaid, bonus: 'throws-type-error' },
    });
    award('w62-bonus-failure-without-a-name-is-recorded-by-code', {
      snapshot: purchase(),
      script: { ...bonusPaid, bonus: 'throws-plain-error' },
    });
    award('w63-a-refused-failure-record-is-swallowed', {
      snapshot: purchase(),
      script: {
        ...bonusPaid,
        bonus: 'throws-type-error',
        refuseDispatchStatus: 'failed',
      },
    });
    award('w64-a-refused-settlement-is-recorded-as-a-failure', {
      snapshot: purchase(),
      script: { ...bonusPaid, refuseDispatchStatus: 'settled' },
    });
    award('w65-rate-lookup-failure-pins-no-rate', {
      snapshot: purchase(),
      script: { ...bonusPaid, percent: 'throws' },
    });
    award('w66-rate-that-is-not-a-number-pins-no-rate', {
      snapshot: purchase(),
      script: { ...bonusPaid, percent: 'nan' },
    });
    award('w67-bonus-without-a-rate-lookup-pins-no-rate', {
      snapshot: purchase(),
      script: {
        bonus: { status: 'paid' },
        offerMaxCaps: bonusPaid.offerMaxCaps,
      },
    });
    award('w68-rate-lookup-without-a-bonus-is-not-asked', {
      snapshot: purchase(),
      script: { percent: 15 },
    });
    award('w69-merge-pin-names-the-friend', {
      snapshot: purchase({ merged_from_user_id: FRIEND_ID }),
      script: bonusPaid,
    });
    award('w70-merge-pin-that-is-not-an-account-is-recorded-as-a-failure', {
      snapshot: purchase({ merged_from_user_id: 'not-an-account' }),
      script: bonusPaid,
    });
    award('w71-bonus-after-a-rivals-completion', {
      snapshot: purchase(frozenAt250),
      store: rivalCompleted,
      script: bonusPaid,
    });
    award('w72-bonus-at-the-explicit-now', {
      snapshot: purchase({ currency: 'usd', sale_amount: 10, payout: 3.5 }),
      script: { ...bonusPaid, explicitNow: true, thbPerUsd: 36 },
    });

    // The writer: the member notice.
    award('w73-member-is-told-after-completion', {
      snapshot: purchase(),
      script: { notify: 'ok' },
    });
    award('w74-a-notice-failure-is-swallowed', {
      snapshot: purchase(),
      script: { notify: 'throws' },
    });
    award('w75-notice-follows-the-bonus', {
      snapshot: purchase(),
      script: { ...bonusPaid, notify: 'ok' },
    });

    // The writer: where the hook and the notice run against the completion
    // write. The two logs (driver commands, collaborator calls) do not show
    // how they interleave, so these steps read the target when each is called.
    const observed = {
      ...bonusPaid,
      notify: 'ok',
      observeTarget: true,
    } as const;
    award('w76-bonus-and-notice-run-after-the-completion-write', {
      snapshot: purchase(),
      script: observed,
    });
    award('w77-bonus-and-notice-do-not-run-when-completion-is-lost', {
      snapshot: purchase(frozenAt250),
      store: { legacy_point_reconciliation_status: 'quarantined' },
      script: observed,
    });
    award('w78-bonus-and-notice-do-not-run-on-a-refused-rival-completion', {
      snapshot: purchase(frozenAt250),
      store: { ...rivalCompleted, legacy_point_amount: 300 },
      script: observed,
    });

    // The reversal.
    const reversalKey = legacyPurchaseReversalKey(completed());
    reverse('r01-rejected-purchase-is-claimed-and-debited', {
      snapshot: completed(),
    });
    reverse('r02-reversed-purchase-is-claimed-and-debited', {
      snapshot: completed({ conversion_status: 'reversed' }),
    });
    reverse('r03-padded-status-is-reversible', {
      snapshot: completed({ conversion_status: ' Rejected ' }),
    });
    reverse('r04-approved-purchase-is-not-reversible', {
      snapshot: completed({ conversion_status: 'approved' }),
    });
    reverse('r05-purchase-without-a-status-is-not-reversible', {
      snapshot: completed({ conversion_status: undefined }),
    });
    reverse('r06-purchase-never-completed-is-refused', {
      snapshot: completed({ legacy_point_reconciliation_status: 'ready' }),
    });
    reverse('r07-purchase-never-credited-is-refused', {
      snapshot: completed({ add_point: undefined }),
    });
    const ownClaim = {
      legacy_point_reconciliation_status: 'quarantined',
      legacy_point_reversal_key: reversalKey,
      legacy_point_reversed_at: FIRST_HELD_AT,
    };
    reverse('r08-its-own-earlier-claim-is-resumed', {
      snapshot: completed(ownClaim),
    });
    reverse('r09-another-quarantine-is-refused', {
      snapshot: completed({
        ...ownClaim,
        legacy_point_reversal_key: OTHER_REVERSAL_KEY,
      }),
    });
    reverse('r10-fractional-amount-is-refused', {
      snapshot: completed({ legacy_point_amount: 12.5 }),
    });
    reverse('r11-missing-amount-is-refused', {
      snapshot: completed({ legacy_point_amount: undefined }),
    });
    reverse('r12-missing-payout-key-is-refused', {
      snapshot: completed({ legacy_point_payout_key: undefined }),
    });
    reverse('r13-claim-lost-to-a-quarantine-is-refused', {
      snapshot: completed(),
      store: { legacy_point_reconciliation_status: 'quarantined' },
    });
    reverse('r14-claim-lost-to-a-cleared-credit-is-refused', {
      snapshot: completed(),
      store: { add_point: false },
    });
    reverse('r15-claim-lost-to-a-status-flipped-back-is-refused', {
      snapshot: completed(),
      store: { conversion_status: 'approved' },
    });
    reverse('r16-claim-lost-to-a-new-amount-is-refused', {
      snapshot: completed(),
      store: { legacy_point_amount: 300 },
    });
    reverse('r17-claim-lost-to-a-new-payout-key-is-refused', {
      snapshot: completed(),
      store: { legacy_point_payout_key: OTHER_PAYOUT_KEY },
    });
    reverse('r18-claim-lost-to-a-deleted-row-is-refused', {
      snapshot: completed(),
      store: 'absent',
    });
    reverse('r19-a-rivals-claim-under-this-key-is-debited', {
      snapshot: completed(),
      store: ownClaim,
    });
    reverse('r20-ledger-refuses-the-debit', {
      snapshot: completed(),
      script: { debitFails: true },
    });
    reverse('r21-claims-at-the-explicit-now', {
      snapshot: completed(),
      script: { explicitNow: true },
    });
    reverse('r22-member-read-from-aff-sub1', {
      snapshot: completed({
        user_id: undefined,
        aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
      }),
    });
  },
);
