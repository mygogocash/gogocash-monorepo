import { Types } from 'mongoose';
import type { Pool, PoolClient, QueryResult } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  lineEffectHash,
  type PartnerReversalVerdict,
} from 'src/withdraw/partner-reversal-line';

import type { PartnerReversalNotice } from './conversion-ingest.port';
import {
  findPgWalletAdjustmentLine,
  matchesMongoFilter,
  PostgresConversionIngestAdapter,
  readPgConversionRows,
  readPgWalletAdjustmentRows,
  storePgConversionRows,
  storePgFeeStructureRows,
  storePgMemberRows,
  storePgWalletAdjustmentRows,
} from './conversion-ingest.postgres.adapter';

/**
 * The line lookup of a judged partner notice on PostgreSQL. Every judged
 * notice (the nightly Involve re-read judges each order it reads again) looks
 * its take-back and restore lines up through `walletAdjustmentModel.findOne`
 * (withdraw/partner-reversal-line.ts). That lookup read the whole
 * `wallet_adjustments` table and filtered it in memory, so each notice moved
 * the whole table out of the database. These cases seed a few thousand
 * lines, with decoys that share the member or the key of the wanted line,
 * and pin two things: the notice writes exactly the lines and order markers
 * it wrote before, and each lookup returns at most the rows its key names.
 */

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[wallet adjustment lookup postgres spec] skipped: ${skipReason}`,
  );
}

type Row = Record<string, unknown>;

const TABLES = [
  'wallet_adjustments',
  'conversions',
  'users',
  'fee_rates',
  'offers',
] as const;

/** The switches the withdraw/ rules read on every call: cleared before each case and put back after it. */
const SWITCHES = [
  'CASHBACK_LOCK_ENABLED',
  'PARTNER_REVERSAL_LINE_ENABLED',
  'PAID_ONLY_WITHDRAW_FROM',
  'BRAND_TERMS_HISTORY_FROM',
  'MAX_CAP_ENFORCE_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
] as const;

/** Lines of other members, about a production night's worth of rows to page through. */
const FILLER_LINES = 5000;

const hex = (n: number): string => `6466e${String(n).padStart(19, '0')}`;

/** A day of November 2026, at 05:00 UTC. */
const day = (d: number): Date => new Date(Date.UTC(2026, 10, d, 5));

const MEMBER = hex(1);
/** Merged into KEPT. */
const CLOSED = hex(2);
const KEPT = hex(3);
const OTHER = hex(4);

/** MEMBER's order, conversion id 9101. */
const ORDER = hex(101);
/** CLOSED's order, conversion id 9102: its lines go to KEPT. */
const MERGED_ORDER = hex(102);
/** An order that names no member, conversion id 9103. */
const BARE_ORDER = hex(103);

const takeBackKey = (orderId: string, episode = 1): string =>
  `partner-reversal:${orderId}:${episode}:take_back`;
const restoreKey = (orderId: string, episode = 1): string =>
  `partner-reversal:${orderId}:${episode}:restore`;

/** A Confirmed Involve order with saved terms (a 20% fee, a Max cap of 50) and a payout of 100: its member cashback is 50 THB. */
const order = (
  id: string,
  conversionId: number,
  member: string | null,
): Row => ({
  _id: new Types.ObjectId(id),
  conversion_id: conversionId,
  source: 'involve',
  conversion_status: 'approved',
  offer_id: 10,
  merchant_id: 77,
  offer_name: 'Synthetic Shop',
  currency: 'THB',
  payout: 100,
  sale_amount: 1000,
  terms_fee_percent: 20,
  terms_max_cap: 50,
  ingest_fx_pending: false,
  datetime_conversion: day(2),
  createdAt: day(2),
  updatedAt: day(2),
  ...(member === null
    ? {}
    : { user_id: member, aff_sub1: `user_id:${member}` }),
});

/** The partner's notice for an order, in `status`, with the type of its reason stamped. */
const notice = (
  conversionId: number,
  member: string | null,
  status: string,
): Row => ({
  conversion_id: conversionId,
  source: 'involve',
  conversion_status: status,
  rejection_reason_type: 'cancelled_or_returned',
  ...(member === null ? {} : { aff_sub1: `user_id:${member}` }),
});

const POSTBACK: PartnerReversalNotice = {
  adapter: 'postback',
  authoritative: false,
};
const PULL: PartnerReversalNotice = {
  adapter: 'authoritative_pull',
  authoritative: true,
};

/** A line that is not the one a lookup wants: an admin credit of 5 THB under `key` on `member`. */
const decoy = (n: number, member: string, key: string): Row => ({
  _id: new Types.ObjectId(hex(500 + n)),
  user_id: new Types.ObjectId(member),
  type: 'credit',
  amount: 5,
  currency: 'THB',
  reason: 'Decoy line',
  admin_id: 'admin:decoy',
  admin_name: 'Decoy',
  idempotency_key: key,
  idempotency_effect_hash: 'decoy',
  createdAt: day(5),
  updatedAt: day(5),
});

/**
 * Lines that share the member or the key of a wanted line, and differ in the
 * other: the member's lines for another order, for episode 11 (whose key
 * starts with episode 1's), under the key in another letter case and with no
 * key at all; and the wanted keys on other members.
 */
const DECOYS: Row[] = [
  decoy(1, MEMBER, takeBackKey(hex(199))),
  decoy(2, MEMBER, takeBackKey(ORDER, 11)),
  decoy(3, MEMBER, takeBackKey(ORDER.toUpperCase())),
  decoy(4, MEMBER, ''),
  decoy(5, OTHER, takeBackKey(ORDER)),
  decoy(6, OTHER, restoreKey(ORDER)),
  decoy(7, OTHER, takeBackKey(MERGED_ORDER)),
  decoy(8, OTHER, restoreKey(MERGED_ORDER)),
  decoy(9, KEPT, takeBackKey(MERGED_ORDER, 11)),
  decoy(10, CLOSED, ''),
];

/** A take-back line for episode 1 of `orderId` on `member`, as the rule writes it, of `amount` THB. */
const storedTakeBack = (
  n: number,
  orderId: string,
  conversionId: number,
  member: string,
  amount: number,
): Row => ({
  _id: new Types.ObjectId(hex(600 + n)),
  user_id: new Types.ObjectId(member),
  type: 'debit',
  amount,
  currency: 'THB',
  reason: 'Synthetic Shop notice: Order was cancelled or returned',
  admin_id: 'system:partner-reversal',
  admin_name: 'Partner notice (automatic)',
  idempotency_key: takeBackKey(orderId),
  idempotency_effect_hash: lineEffectHash({
    amount,
    currency: 'THB',
    episode: 1,
    kind: 'take_back',
    conversion: orderId,
  }),
  partner_reversal: {
    kind: 'take_back',
    conversion_object_id: orderId,
    conversion_id: String(conversionId),
    source: 'involve',
    episode: 1,
    partner_status: 'rejected',
    reason_type: 'cancelled_or_returned',
    brand: 'Synthetic Shop',
  },
  createdAt: day(9),
  updatedAt: day(9),
});

/** The take-back line the rule writes for episode 1 of `orderId` on `member`, ids as hex text. */
const writtenTakeBack = (
  orderId: string,
  conversionId: number,
  member: string,
): Row => ({
  _id: expect.stringMatching(/^[0-9a-f]{24}$/),
  user_id: member,
  type: 'debit',
  amount: 50,
  currency: 'THB',
  reason: 'Synthetic Shop notice: Order was cancelled or returned',
  admin_id: 'system:partner-reversal',
  admin_name: 'Partner notice (automatic)',
  idempotency_key: takeBackKey(orderId),
  idempotency_effect_hash: lineEffectHash({
    amount: 50,
    currency: 'THB',
    episode: 1,
    kind: 'take_back',
    conversion: orderId,
  }),
  partner_reversal: {
    kind: 'take_back',
    conversion_object_id: orderId,
    conversion_id: String(conversionId),
    source: 'involve',
    episode: 1,
    partner_status: 'rejected',
    reason_type: 'cancelled_or_returned',
    brand: 'Synthetic Shop',
  },
  createdAt: expect.any(Date),
  updatedAt: expect.any(Date),
});

/** The restore line the rule writes for episode 1 of `orderId` on `member`, ids as hex text. */
const writtenRestore = (
  orderId: string,
  conversionId: number,
  member: string,
): Row => ({
  _id: expect.stringMatching(/^[0-9a-f]{24}$/),
  user_id: member,
  type: 'credit',
  amount: 50,
  currency: 'THB',
  reason: 'Synthetic Shop notice: confirmed again',
  admin_id: 'system:partner-reversal',
  admin_name: 'Partner notice (automatic)',
  idempotency_key: restoreKey(orderId),
  idempotency_effect_hash: lineEffectHash({
    amount: 50,
    currency: 'THB',
    episode: 1,
    kind: 'restore',
    conversion: orderId,
  }),
  partner_reversal: {
    kind: 'restore',
    conversion_object_id: orderId,
    conversion_id: String(conversionId),
    source: 'involve',
    episode: 1,
    partner_status: 'approved',
    brand: 'Synthetic Shop',
  },
  createdAt: expect.any(Date),
  updatedAt: expect.any(Date),
});

/** `value` with every ObjectId in it as its hex text, so rows compare by value. */
function plain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) return value.map(plain);
  return Object.fromEntries(
    Object.entries(value as Row).map(([key, item]) => [key, plain(item)]),
  );
}

/** One statement the adapter sent that names `wallet_adjustments`, and the rows it returned. */
type LineStatement = {
  text: string;
  values: unknown[];
  command: string;
  rows: number;
};

/**
 * A pool on `schema` that keeps every statement naming `wallet_adjustments`
 * in `seen`, sent on the pool or on a client checked out of it (a caller's
 * transaction), with the number of rows it returned.
 */
function countingPool(
  rawPool: Pool,
  schema: string,
  seen: LineStatement[],
): PgConnection & Pick<Pool, 'connect'> {
  const setupSql = `SET search_path TO "${schema}";`;
  // `query(text, values)`, or `query({ text, values, types })` as the
  // transaction adapter sends it.
  const keep = (first: unknown, second: unknown, result: QueryResult): void => {
    const config =
      first !== null && typeof first === 'object'
        ? (first as { text?: unknown; values?: unknown })
        : null;
    const text = config ? config.text : first;
    const values = config ? config.values : second;
    if (typeof text === 'string' && /\bwallet_adjustments\b/.test(text)) {
      seen.push({
        text,
        values: Array.isArray(values) ? values : [],
        command: result.command,
        rows: result.rows.length,
      });
    }
  };
  const run = (client: PoolClient, text: unknown, values: unknown) =>
    (
      client.query as unknown as (
        this: PoolClient,
        text: unknown,
        values: unknown,
      ) => Promise<QueryResult>
    ).call(client, text, values);
  const counted = (client: PoolClient): PoolClient =>
    new Proxy(client, {
      get(target, prop) {
        if (prop === 'query') {
          return async (text: unknown, values?: unknown) => {
            const result = await run(target, text, values);
            keep(text, values, result);
            return result;
          };
        }
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        const result = await run(client, text, values);
        keep(text, values, result);
        return result;
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: (async () => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return counted(client);
      } catch (error) {
        client.release();
        throw error;
      }
    }) as Pool['connect'],
  };
}

describePostgres(
  'the line lookup of a judged partner notice (PostgreSQL 19)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let saved: Partial<Record<(typeof SWITCHES)[number], string>>;
    /** The ids of the lines stored before the notice. */
    let storedIds: Set<string>;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('walletlookup');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      saved = {};
      for (const name of SWITCHES) {
        const value = process.env[name];
        if (value !== undefined) saved[name] = value;
        delete process.env[name];
      }
      const exec = toPgExecutor(pool);
      const tables = TABLES.map((t) => `"${schema}"."${t}"`).join(', ');
      await pool.query(`TRUNCATE ${tables} CASCADE`);
      await storePgMemberRows(exec, schema, [
        { _id: new Types.ObjectId(MEMBER), id_firebase: MEMBER },
        {
          _id: new Types.ObjectId(CLOSED),
          id_firebase: CLOSED,
          merged_into_user_id: new Types.ObjectId(KEPT),
        },
        { _id: new Types.ObjectId(KEPT), id_firebase: KEPT },
        { _id: new Types.ObjectId(OTHER), id_firebase: OTHER },
      ]);
      await storePgFeeStructureRows(exec, schema, [
        { _id: hex(301), system: 20, max_cap: 100 },
      ]);
      await storePgConversionRows(
        exec,
        schema,
        [
          order(ORDER, 9101, MEMBER),
          order(MERGED_ORDER, 9102, CLOSED),
          order(BARE_ORDER, 9103, null),
        ],
        { current: -2_000_000_000_000n },
      );
      // Other members' lines: every seventh has no key, every eleventh no time.
      await pool.query(
        `
      INSERT INTO "${schema}".wallet_adjustments (
        id, user_id, type, amount, currency, reason, admin_id, admin_name,
        idempotency_key, idempotency_effect_hash, created_at, updated_at
      )
      SELECT
        lpad(to_hex(g), 24, '0'),
        lpad(to_hex(1048576 + g % 500), 24, '0'),
        CASE WHEN g % 2 = 0 THEN 'debit' ELSE 'credit' END,
        g % 90 + 1,
        'THB',
        'Filler line',
        'admin:filler',
        'Filler',
        CASE WHEN g % 7 = 0 THEN ''
          ELSE 'partner-reversal:' || lpad(to_hex(4194304 + g), 24, '0') || ':1:take_back'
        END,
        '',
        CASE WHEN g % 11 = 0 THEN NULL
          ELSE timestamptz '2026-10-01 00:00:00+00' + g * interval '1 minute'
        END,
        timestamptz '2026-10-01 00:00:00+00' + g * interval '1 minute'
      FROM generate_series(1, $1::int) AS g
      `,
        [FILLER_LINES],
      );
      await storePgWalletAdjustmentRows(exec, schema, DECOYS);
    });

    afterEach(() => {
      for (const name of SWITCHES) {
        const value = saved[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    async function storeLines(lines: Row[]): Promise<void> {
      await storePgWalletAdjustmentRows(toPgExecutor(pool), schema, lines);
    }

    /** Remembers every line stored before the notice. */
    async function rememberStoredLines(): Promise<void> {
      const before = await readPgWalletAdjustmentRows(
        toPgExecutor(pool),
        schema,
      );
      expect(before.length).toBeGreaterThanOrEqual(FILLER_LINES);
      storedIds = new Set(before.map((line) => String(line._id)));
    }

    /** The lines written since `rememberStoredLines`, oldest first, ids as hex text. */
    async function writtenLines(): Promise<unknown[]> {
      const after = await readPgWalletAdjustmentRows(
        toPgExecutor(pool),
        schema,
      );
      return after
        .filter((line) => !storedIds.has(String(line._id)))
        .map(plain);
    }

    /** The take-back marker of the order `orderId`. */
    async function markerOf(orderId: string): Promise<Row> {
      const rows = await readPgConversionRows(toPgExecutor(pool), schema);
      const stored = rows.find((r) => String(r._id) === orderId);
      if (!stored) throw new Error(`order ${orderId} is not stored`);
      return {
        open: stored.partner_reversal_open_at instanceof Date,
        count: stored.partner_reversal_count,
      };
    }

    type Mode = 'without a caller transaction' | 'in the caller transaction';
    const MODES: Mode[] = [
      'without a caller transaction',
      'in the caller transaction',
    ];

    /** Judges `payload` as the ingest does, and keeps the statements it sent on the lines in `seen`. */
    async function judge(
      mode: Mode,
      payload: Row,
      context: PartnerReversalNotice,
      seen: LineStatement[],
    ): Promise<PartnerReversalVerdict> {
      const conn = countingPool(pool, schema, seen);
      const port = new PostgresConversionIngestAdapter(conn, schema);
      if (mode === 'without a caller transaction') {
        return port.applyPartnerReversal(payload, context);
      }
      return new PostgresTransactionAdapter(conn as never).run((tx) =>
        port.applyPartnerReversal(payload, context, tx),
      );
    }

    /**
     * The line reads in `seen`: at least one ran, and none returned more rows
     * than `bound` (one per member account the lookup names).
     */
    function expectKeyedReads(seen: LineStatement[], bound: number): void {
      const reads = seen.filter((s) => s.command === 'SELECT');
      expect(reads.length).toBeGreaterThan(0);
      expect(Math.max(...reads.map((s) => s.rows))).toBeLessThanOrEqual(bound);
    }

    describe.each(MODES)('%s', (mode) => {
      it('a refusal with the switch off finds no line and writes nothing', async () => {
        await rememberStoredLines();
        const seen: LineStatement[] = [];

        const verdict = await judge(
          mode,
          notice(9101, MEMBER, 'rejected'),
          POSTBACK,
          seen,
        );

        expect(verdict).toEqual({ refuseNotice: false, outcome: 'off' });
        expect(await writtenLines()).toEqual([]);
        expect(await markerOf(ORDER)).toEqual({
          open: false,
          count: undefined,
        });
        expectKeyedReads(seen, 1);
      });

      it('a refusal with the switch off finds the take-back line a crash left without its marker, and writes the marker', async () => {
        await storeLines([storedTakeBack(1, ORDER, 9101, MEMBER, 50)]);
        await rememberStoredLines();
        const seen: LineStatement[] = [];

        const verdict = await judge(
          mode,
          notice(9101, MEMBER, 'rejected'),
          POSTBACK,
          seen,
        );

        expect(verdict).toEqual({
          refuseNotice: true,
          outcome: 'take_back_recorded',
          episode: 1,
          amount: 50,
          currency: 'THB',
        });
        expect(await writtenLines()).toEqual([]);
        expect(await markerOf(ORDER)).toEqual({ open: true, count: 1 });
        expectKeyedReads(seen, 1);
      });

      it('with the switch on, a refusal takes back once, its repeat writes nothing, and the pull restores it', async () => {
        process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
        await rememberStoredLines();
        const seen: LineStatement[] = [];

        const takenBack = await judge(
          mode,
          notice(9101, MEMBER, 'rejected'),
          POSTBACK,
          seen,
        );
        expect(takenBack).toEqual({
          refuseNotice: true,
          outcome: 'take_back_recorded',
          episode: 1,
          amount: 50,
          currency: 'THB',
        });
        expect(await writtenLines()).toEqual([
          writtenTakeBack(ORDER, 9101, MEMBER),
        ]);
        expect(await markerOf(ORDER)).toEqual({ open: true, count: 1 });

        const repeat = await judge(
          mode,
          notice(9101, MEMBER, 'rejected'),
          POSTBACK,
          seen,
        );
        expect(repeat).toEqual({
          refuseNotice: true,
          outcome: 'take_back_repeat',
          episode: 1,
        });
        expect(await writtenLines()).toEqual([
          writtenTakeBack(ORDER, 9101, MEMBER),
        ]);
        expect(await markerOf(ORDER)).toEqual({ open: true, count: 1 });

        const restored = await judge(
          mode,
          notice(9101, MEMBER, 'approved'),
          PULL,
          seen,
        );
        expect(restored).toEqual({
          refuseNotice: false,
          outcome: 'restored',
          episode: 1,
          amount: 50,
          currency: 'THB',
        });
        expect(await writtenLines()).toEqual([
          writtenTakeBack(ORDER, 9101, MEMBER),
          writtenRestore(ORDER, 9101, MEMBER),
        ]);
        expect(await markerOf(ORDER)).toEqual({ open: false, count: 1 });

        expectKeyedReads(seen, 1);
      });

      it("with the switch on, a merged member's take-back is written once, on the kept account", async () => {
        process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
        await rememberStoredLines();
        const seen: LineStatement[] = [];

        const verdict = await judge(
          mode,
          notice(9102, CLOSED, 'rejected'),
          POSTBACK,
          seen,
        );

        expect(verdict).toEqual({
          refuseNotice: true,
          outcome: 'take_back_recorded',
          episode: 1,
          amount: 50,
          currency: 'THB',
        });
        expect(await writtenLines()).toEqual([
          writtenTakeBack(MERGED_ORDER, 9102, KEPT),
        ]);
        expect(await markerOf(MERGED_ORDER)).toEqual({ open: true, count: 1 });
        expectKeyedReads(seen, 2);
      });

      it('with the switch on, a take-back line already on the closed account is found and not written again', async () => {
        process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
        await storeLines([storedTakeBack(2, MERGED_ORDER, 9102, CLOSED, 30)]);
        await rememberStoredLines();
        const seen: LineStatement[] = [];

        const verdict = await judge(
          mode,
          notice(9102, CLOSED, 'rejected'),
          POSTBACK,
          seen,
        );

        expect(verdict).toEqual({
          refuseNotice: true,
          outcome: 'take_back_recorded',
          episode: 1,
          amount: 30,
          currency: 'THB',
        });
        expect(await writtenLines()).toEqual([]);
        expect(await markerOf(MERGED_ORDER)).toEqual({ open: true, count: 1 });
        expectKeyedReads(seen, 2);
      });

      it('an order that names no member reads no line', async () => {
        process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
        await rememberStoredLines();
        const seen: LineStatement[] = [];

        const verdict = await judge(
          mode,
          notice(9103, null, 'rejected'),
          POSTBACK,
          seen,
        );

        expect(verdict).toEqual({
          refuseNotice: false,
          outcome: 'take_back_skipped',
          reason: 'no_member',
        });
        expect(await writtenLines()).toEqual([]);
        expect(await markerOf(BARE_ORDER)).toEqual({
          open: false,
          count: undefined,
        });
        expect(seen).toEqual([]);
      });
    });

    describe('findPgWalletAdjustmentLine', () => {
      const id = (hexId: string): Types.ObjectId => new Types.ObjectId(hexId);
      /** The key of the two lines stored at the same time. */
      const TIED_KEY = takeBackKey(hex(198));

      /**
       * Lines beside the decoys that several members hold under one key, so
       * the order of a lookup over several members shows: MERGED_ORDER's
       * take-back on the closed account (8 Nov) and on the kept one (10 Nov),
       * and with no time on MEMBER; and TIED_KEY on both accounts at the same
       * time, the closed account's line with the lower id.
       */
      const LINES: Row[] = [
        storedTakeBack(3, ORDER, 9101, MEMBER, 50),
        {
          ...storedTakeBack(4, MERGED_ORDER, 9102, CLOSED, 30),
          createdAt: day(8),
        },
        {
          ...storedTakeBack(5, MERGED_ORDER, 9102, KEPT, 20),
          createdAt: day(10),
        },
        {
          ...storedTakeBack(6, MERGED_ORDER, 9102, MEMBER, 10),
          createdAt: null,
        },
        { ...decoy(11, CLOSED, TIED_KEY), _id: id(hex(607)) },
        { ...decoy(12, KEPT, TIED_KEY), _id: id(hex(608)) },
      ];

      beforeEach(async () => {
        await storeLines(LINES);
      });

      /** `[case, filter, the _id of the line that answers, or null]` */
      const LOOKUPS: [string, Row, string | null][] = [
        [
          "the member's own line",
          { user_id: id(MEMBER), idempotency_key: takeBackKey(ORDER) },
          hex(603),
        ],
        [
          'the member named by its hex text in capitals',
          {
            user_id: MEMBER.toUpperCase(),
            idempotency_key: takeBackKey(ORDER),
          },
          hex(603),
        ],
        [
          'a key the member holds no line under',
          { user_id: id(MEMBER), idempotency_key: restoreKey(ORDER) },
          null,
        ],
        [
          'a member that holds no line under the key',
          { user_id: id(KEPT), idempotency_key: takeBackKey(ORDER) },
          null,
        ],
        [
          'the key with its order id in capitals, as one decoy holds it',
          {
            user_id: id(MEMBER),
            idempotency_key: takeBackKey(ORDER.toUpperCase()),
          },
          hex(503),
        ],
        [
          'the key all in capitals',
          {
            user_id: id(MEMBER),
            idempotency_key: takeBackKey(ORDER).toUpperCase(),
          },
          null,
        ],
        [
          'the start of a key',
          {
            user_id: id(MEMBER),
            idempotency_key: takeBackKey(ORDER, 1).slice(0, -2),
          },
          null,
        ],
        [
          'a key with a trailing space',
          { user_id: id(MEMBER), idempotency_key: `${takeBackKey(ORDER)} ` },
          null,
        ],
        [
          'both accounts of a merged member, each with a line: the older answers',
          {
            user_id: { $in: [id(KEPT), id(CLOSED)] },
            idempotency_key: takeBackKey(MERGED_ORDER),
          },
          hex(604),
        ],
        [
          'three accounts: the line with no time answers first',
          {
            user_id: { $in: [id(KEPT), id(CLOSED), id(MEMBER)] },
            idempotency_key: takeBackKey(MERGED_ORDER),
          },
          hex(606),
        ],
        [
          'two lines of the same time: the lower id answers',
          {
            user_id: { $in: [id(KEPT), id(CLOSED)] },
            idempotency_key: TIED_KEY,
          },
          hex(607),
        ],
        [
          'both accounts, no line under the key',
          {
            user_id: { $in: [id(KEPT), id(CLOSED)] },
            idempotency_key: restoreKey(MERGED_ORDER),
          },
          null,
        ],
        [
          'an empty member list',
          { user_id: { $in: [] }, idempotency_key: takeBackKey(ORDER) },
          null,
        ],
      ];

      it.each(LOOKUPS)(
        '%s: the line a read of the whole table finds, from at most one row per member',
        async (_case, filter, answer) => {
          const whole = await readPgWalletAdjustmentRows(
            toPgExecutor(pool),
            schema,
          );
          const before =
            whole.find((line) => matchesMongoFilter(line, filter)) ?? null;
          expect(before === null ? null : String(before._id)).toBe(answer);
          const seen: LineStatement[] = [];

          const found = await findPgWalletAdjustmentLine(
            toPgExecutor(countingPool(pool, schema, seen)),
            schema,
            filter,
          );

          expect(plain(found)).toEqual(plain(before));
          const members = (filter.user_id as { $in?: unknown[] }).$in ?? [
            filter.user_id,
          ];
          expect(seen).toHaveLength(1);
          expect(seen[0]?.command).toBe('SELECT');
          expect(seen[0]?.rows).toBeLessThanOrEqual(members.length);
        },
      );

      /** Filters the line rule never sends: each is refused before any read. */
      const UNSUPPORTED: [string, unknown][] = [
        ['no filter', null],
        ['an empty filter', {}],
        ['no key', { user_id: id(MEMBER) }],
        ['no member', { idempotency_key: takeBackKey(ORDER) }],
        [
          'another field',
          {
            user_id: id(MEMBER),
            idempotency_key: takeBackKey(ORDER),
            type: 'debit',
          },
        ],
        [
          'an $or',
          {
            $or: [{ user_id: id(MEMBER), idempotency_key: takeBackKey(ORDER) }],
          },
        ],
        ['an empty key', { user_id: id(MEMBER), idempotency_key: '' }],
        ['a 24-hex key', { user_id: id(MEMBER), idempotency_key: ORDER }],
        ['a key that is not text', { user_id: id(MEMBER), idempotency_key: 7 }],
        [
          'an operator on the key',
          {
            user_id: id(MEMBER),
            idempotency_key: { $in: [takeBackKey(ORDER)] },
          },
        ],
        [
          'a member that is not an id',
          { user_id: 'member-1', idempotency_key: takeBackKey(ORDER) },
        ],
        [
          'a null member',
          { user_id: null, idempotency_key: takeBackKey(ORDER) },
        ],
        [
          'a bare list of members',
          { user_id: [id(MEMBER)], idempotency_key: takeBackKey(ORDER) },
        ],
        [
          'a member list with an item that is not an id',
          {
            user_id: { $in: [id(MEMBER), 'member-1'] },
            idempotency_key: takeBackKey(ORDER),
          },
        ],
        [
          'a member list beside another operator',
          {
            user_id: { $in: [id(MEMBER)], $ne: id(KEPT) },
            idempotency_key: takeBackKey(ORDER),
          },
        ],
        [
          'an $eq on the member',
          {
            user_id: { $eq: id(MEMBER) },
            idempotency_key: takeBackKey(ORDER),
          },
        ],
        [
          'an object that only looks like an id',
          {
            user_id: { toHexString: () => MEMBER },
            idempotency_key: takeBackKey(ORDER),
          },
        ],
      ];

      it.each(UNSUPPORTED)(
        '%s: refused, and nothing is read',
        async (_case, filter) => {
          const seen: LineStatement[] = [];

          await expect(
            findPgWalletAdjustmentLine(
              toPgExecutor(countingPool(pool, schema, seen)),
              schema,
              filter as Row,
            ),
          ).rejects.toThrow('wallet_adjustments line lookup');
          expect(seen).toEqual([]);
        },
      );

      it.each([
        [
          'one member',
          { user_id: id(MEMBER), idempotency_key: takeBackKey(ORDER) },
        ],
        [
          'both accounts of a merged member',
          {
            user_id: { $in: [id(KEPT), id(CLOSED)] },
            idempotency_key: takeBackKey(MERGED_ORDER),
          },
        ],
      ] as [string, Row][])(
        '%s: the read goes through uniq_wallet_adjustment_user_command, planned with its values or without them',
        async (_case, filter) => {
          await pool.query(`ANALYZE "${schema}".wallet_adjustments`);
          const seen: LineStatement[] = [];
          await findPgWalletAdjustmentLine(
            toPgExecutor(countingPool(pool, schema, seen)),
            schema,
            filter,
          );
          expect(seen).toHaveLength(1);
          const text = seen[0]?.text ?? '';

          // The plan for the values sent, and the generic plan a prepared
          // statement can be given, which never sees the key.
          const plans = [
            await pool.query(`EXPLAIN (FORMAT JSON) ${text}`, seen[0]?.values),
            await pool.query(`EXPLAIN (GENERIC_PLAN, FORMAT JSON) ${text}`),
          ];

          for (const plan of plans) {
            const shown = JSON.stringify(plan.rows);
            expect(shown).toContain('uniq_wallet_adjustment_user_command');
            expect(shown).not.toContain('Seq Scan');
          }
        },
      );
    });
  },
);
