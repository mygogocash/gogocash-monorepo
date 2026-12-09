import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { unavailableAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import {
  DirectPgTransactionAdapter,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import type { TestPostgres } from 'src/test-support/local-postgres';
import type { BrandTermsVersionReader } from 'src/withdraw/brand-terms-versions';

import { PostgresAffiliateCatalogueAdapter } from './affiliate-catalogue.postgres.adapter';
import type { AffiliateCataloguePort } from './affiliate-catalogue.port';
import {
  type CapCurrencyPlan,
  type HeldCapCurrency,
  capCurrencyGuardMode,
  capCurrencyMismatchFor,
  planCapCurrencyWrite,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from './cap-currency-guard';
import {
  auditCatalogueVisibility,
  auditPartnerSyncCommercialChange,
  catalogueSyncActor,
  hideProgrammesMissingFromFeed,
  readFeedBaseline,
  recordFeedVerdict,
  type CatalogueActor,
  type CatalogueVisibilityRow,
} from './catalogue-visibility';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
  saveEnv,
} from './testing/networks-recorded.postgres';

const BASE_CLOCK = new Date('2026-11-17T05:00:00.000Z');
const RECORDINGS_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'affiliate-p7a',
);

function clockOf(stepName: string): Date {
  const n = Number.parseInt(stepName.slice(0, 2), 10);
  return new Date(BASE_CLOCK.getTime() + n * 60_000);
}

const OLD_AT = new Date('2026-10-01T00:00:00.000Z');

const INVOLVE = '65e100000000000000000001';
const OPT_LIVE = '65e100000000000000000002';
const OPT_DRAFT = '65e100000000000000000003';
const OPT_OLD = '65e100000000000000000004';
const OPT_INFEED = '65e100000000000000000005';
const INVOLVE_TWIN = '65e100000000000000000006';
const CAPPED = '65e100000000000000000007';
const PLAIN = '65e100000000000000000008';
const UNCAPPED = '65e100000000000000000009';
const DRYRUN = '65e10000000000000000000a';
const HELD_ROW = '65e10000000000000000000b';
const RACE_ROW = '65e10000000000000000000c';
const UPSERT_CAP = '65e10000000000000000000d';
const UPSERT_NEW = '65e10000000000000000000e';
const OPT_DISPLAY = '65e100000000000000000014';
const OPT_NOCB = '65e100000000000000000015';
const OPT_PENDING = '65e100000000000000000016';
const MISMATCH_ROW = '65e100000000000000000017';
const MISMATCH_OPT = '65e100000000000000000018';
const OPT_REJECTED = '65e100000000000000000019';
const HISTORY_LIVE = '65e10000000000000000001a';
const HISTORY_EARLY = '65e10000000000000000001b';
const ENTRY_DONE_ROW = '65e10000000000000000001c';
const EMAIL_DONE_ROW = '65e10000000000000000001d';
const ALERT_FAIL_ROW = '65e10000000000000000001e';
const OPT_DISABLED = '65e10000000000000000001f';
const MISMATCH_DECOY = '65e100000000000000000020';
const MISMATCH_INVOLVE_OTHER = '65e100000000000000000021';
const MISMATCH_MANUAL = '65e100000000000000000022';
const DECOY_CAS = '65e100000000000000000023';
const DECOY_RECORD_CAP = '65e100000000000000000024';
const DECOY_HELD_WRITE = '65e100000000000000000025';
const DECOY_CLEAR_HELD = '65e100000000000000000026';
const DECOY_HELD_MARK = '65e100000000000000000027';
const INVOLVE_FLIP = '65e100000000000000000028';
const INVOLVE_DRAFT_ABORT = '65e100000000000000000029';
const INVOLVE_UNAVAIL_ABORT = '65e10000000000000000002a';
const MISMATCH_UPSIZE = '65e10000000000000000002b';
const MISMATCH_BAD_ID = '65e10000000000000000002c';
const OPT_NO_AVAILABILITY = '65e10000000000000000002d';
const OPT_NO_AVAILABILITY_OFF = '65e10000000000000000002e';
const OPT_NO_DISABLED = '65e10000000000000000002f';
const OPT_NO_STATUS = '65e100000000000000000030';
const OPT_NO_CASHBACK = '65e100000000000000000031';
const UNCAPPED_NO_CAPS = '65e100000000000000000032';
const DECOY_CAS_NO_CAPS = '65e100000000000000000033';
const CAPPED_NO_CURRENCY = '65e100000000000000000034';
const DECOY_HELD_NO_CURRENCY = '65e100000000000000000035';
const UPSERT_NO_CURRENCY = '65e100000000000000000036';
const BRAND_LIVE = '65e200000000000000000099';

const HISTORY_FROM = new Date('2026-01-01T00:00:00.000Z');
const BOUGHT_IN_HISTORY = new Date('2026-11-04T03:00:00.000Z');
const BOUGHT_BEFORE_HISTORY = new Date('2025-12-31T00:00:00.000Z');

const ACTOR: CatalogueActor = {
  type: 'system',
  id: `catalogue-sync:optimise:${'n'.repeat(180)}`,
  label: `Optimise catalogue sync ${'L'.repeat(400)}`,
};
const INVOLVE_ACTOR = catalogueSyncActor('involve');

const GOOD_VERDICT = { hide: true as const, feedCount: 2, baselineCount: 4 };
const REFUSED_VERDICT = {
  hide: false as const,
  why: 'short_list' as const,
  feedCount: 1,
  baselineCount: 4,
  minimumCount: 4,
};
const BASELINE_DOWN = {
  hide: false as const,
  why: 'baseline_unavailable' as const,
  feedCount: 1,
  baselineCount: null,
  minimumCount: null,
};
const FEED_INCOMPLETE = {
  hide: false as const,
  why: 'feed_incomplete' as const,
  feedCount: 3,
  baselineCount: 4,
  minimumCount: null,
};

const oid = (hex: string) => new Types.ObjectId(hex);

function heldPlan(clearHeld: boolean): CapCurrencyPlan {
  return {
    $set: { currency: 'SGD' },
    guarded: clearHeld
      ? null
      : {
          partnerCurrency: 'SGD',
          from: 'THB',
          to: 'SGD',
          capCurrency: 'THB',
          partnerCapCurrency: 'USD',
        },
    wouldHold: null,
    clearHeld,
  };
}

class AbortTxSentinel extends Error {
  constructor() {
    super('abort tx sentinel');
  }
}

type RecordedStepFile = {
  call: unknown;
  output: { ok: boolean; value?: unknown; name?: string; message?: string };
  effects: {
    logs: Array<{ level: string; message: string }>;
    activityCalls: unknown[];
    alertCalls: unknown[];
  };
};

describeWhenPg(
  'affiliate catalogue recorded parity against PostgreSQL (#6424)',
  () => {
    jest.setTimeout(120_000);

    let pool: ReturnType<TestPostgres['newPool']>;
    let stopPg: (() => Promise<void>) | undefined;
    let catalogue: PostgresAffiliateCatalogueAdapter;
    let brokenCatalogue: AffiliateCataloguePort;
    let txAdapter: DirectPgTransactionAdapter;
    let restoreEnv: (() => void) | undefined;

    const replayed = new Set<string>();
    const spies: jest.SpyInstance[] = [];
    const activityCalls: unknown[] = [];
    const alertCalls: unknown[] = [];

    beforeAll(async () => {
      jest.useFakeTimers({
        now: BASE_CLOCK,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      restoreEnv = saveEnv([
        'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
        'BRAND_TERMS_HISTORY_FROM',
      ]);
      const booted = await bootPgTestServer();
      pool = booted.pool;
      stopPg = booted.stop;
      catalogue = new PostgresAffiliateCatalogueAdapter(pool);
      brokenCatalogue = new PostgresAffiliateCatalogueAdapter(
        pool,
        'missing_schema',
      );
      txAdapter = new DirectPgTransactionAdapter(pool);
    });

    afterAll(async () => {
      for (const spy of spies.splice(0)) spy.mockRestore();
      jest.useRealTimers();
      try {
        assertReplayedAll(RECORDINGS_DIR, replayed);
      } finally {
        await stopPg?.().catch(() => undefined);
        restoreEnv?.();
      }
    });

    function pinnedHiddenRows(rows: CatalogueVisibilityRow[]) {
      return [...rows]
        .sort((a, b) => String(a._id).localeCompare(String(b._id)))
        .map((row) => ({
          _id: String(row._id),
          offer_id: row.offer_id,
          source: row.source ?? null,
          brand_id: row.brand_id ?? null,
          name: row.name,
          live: row.live,
          ...(row.unreviewed === true ? { unreviewed: true as const } : {}),
        }));
    }

    async function withEnv(
      vars: Record<string, string | null>,
      run: () => Promise<unknown>,
    ) {
      const before = new Map<string, string | undefined>();
      for (const [key, value] of Object.entries(vars)) {
        before.set(key, process.env[key]);
        if (value === null) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        return await run();
      } finally {
        for (const [key, value] of before) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }

    async function insertOffer(doc: Record<string, unknown>) {
      const row = { ...doc };
      if (row._id instanceof Types.ObjectId) {
        row.id = row._id.toHexString();
      } else if (typeof row._id === 'string') {
        row.id = row._id;
      }
      delete row._id;
      if (row.brand_id instanceof Types.ObjectId) {
        row.brand_id = row.brand_id.toHexString();
      }
      const jsonCols = new Set([
        'commissions',
        'special_commissions',
        'product_type',
        'competitor_rates',
        'countries_iso',
        'upsize_product_types',
        'partner_currency_held',
      ]);
      const arrayCols = new Set(['merchant_domains']);
      const cols: string[] = [];
      const vals: unknown[] = [];
      for (const [k, v] of Object.entries(row)) {
        if (v === undefined) continue;
        cols.push(k);
        if (jsonCols.has(k)) {
          vals.push(JSON.stringify(v));
        } else {
          vals.push(v);
        }
      }
      const placeholders = cols
        .map((c, idx) => {
          const n = `$${idx + 1}`;
          if (jsonCols.has(c)) return `${n}::jsonb`;
          if (arrayCols.has(c)) return `${n}::text[]`;
          return n;
        })
        .join(', ');
      await pool.query(
        `INSERT INTO offers (${cols.join(', ')}) VALUES (${placeholders})`,
        vals,
      );
    }

    async function seedOffer(doc: Record<string, unknown>) {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : String(doc._id);
      await pool.query(`DELETE FROM offers WHERE id = $1`, [id]);
      const now = new Date();
      await insertOffer({
        created_at: now,
        updated_at: now,
        ...doc,
      });
    }

    async function seedRawOffer(doc: Record<string, unknown>) {
      const now = new Date();
      await insertOffer({
        created_at: now,
        updated_at: now,
        ...doc,
      });
    }

    async function readOffer(
      id: string,
    ): Promise<Record<string, unknown> | null> {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT * FROM offers WHERE id = $1`,
        [id],
      );
      const row = rows[0];
      if (!row) return null;
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(String(row.id)),
      };
      for (const [k, v] of Object.entries(row)) {
        if (k === 'id' || k === 'seq' || v === null || v === undefined)
          continue;
        if (k === 'brand_id') out.brand_id = new Types.ObjectId(String(v));
        else if (
          k === 'offer_id' ||
          k === 'merchant_id' ||
          k === 'max_cap' ||
          k === 'upsize_max_cap'
        ) {
          out[k] = Number(v);
        } else if (k === 'created_at') out.createdAt = v;
        else if (k === 'updated_at') out.updatedAt = v;
        else out[k] = v;
      }
      return out;
    }

    async function readBaseline(source: string) {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT * FROM partner_feed_baselines WHERE id = $1`,
        [source],
      );
      const row = rows[0];
      if (!row) return null;
      const out: Record<string, unknown> = { _id: row.id };
      for (const [k, v] of Object.entries(row)) {
        if (
          k === 'id' ||
          k === 'row_id' ||
          k === 'created_at' ||
          k === 'updated_at' ||
          v === null ||
          v === undefined
        ) {
          continue;
        }
        out[k] = v;
      }
      return out;
    }

    async function seedBaselines(
      rows: Array<{
        _id: string;
        last_good_count: number;
        last_good_at: Date;
      }>,
    ) {
      await pool.query(`TRUNCATE TABLE partner_feed_baselines`);
      for (const r of rows) {
        await pool.query(
          `INSERT INTO partner_feed_baselines (id, last_good_count, last_good_at, created_at, updated_at)
           VALUES ($1, $2, $3::timestamptz, now(), now())`,
          [r._id, r.last_good_count, r.last_good_at.toISOString()],
        );
      }
    }

    async function seedHideWorld() {
      await pool.query(`TRUNCATE TABLE offers`);
      const rows = [
        {
          _id: oid(INVOLVE_TWIN),
          source: 'involve',
          offer_id: 2002,
          merchant_id: 20020,
          offer_name: 'Involve Twin',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: oid(OPT_LIVE),
          source: 'optimise',
          offer_id: 2002,
          merchant_id: 20021,
          offer_name: 'Live Shop',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          brand_id: oid(BRAND_LIVE),
        },
        {
          _id: oid(OPT_DRAFT),
          source: 'optimise',
          offer_id: 2003,
          merchant_id: 20030,
          offer_name: 'Draft Shop',
          status: 'pending_review',
          disabled: true,
          partner_availability: 'available',
        },
        {
          _id: oid(OPT_OLD),
          source: 'optimise',
          offer_id: 2004,
          merchant_id: 20040,
          offer_name: 'Old Hidden',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: OLD_AT,
          partner_hidden_by_type: 'system',
          partner_hidden_by_id: 'earlier',
          partner_hidden_by_label: 'Earlier sync',
          partner_hidden_was_live: true,
        },
        {
          _id: oid(OPT_INFEED),
          source: 'optimise',
          offer_id: 3001,
          merchant_id: 30010,
          offer_name: 'In Feed',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: oid('65e10000000000000000000f'),
          source: 'optimise',
          offer_id: 3001,
          merchant_id: 30011,
          offer_name: 'Decoy In Feed Dup',
          status: 'approved',
          disabled: true,
          partner_availability: 'available',
        },
        {
          _id: oid('65e100000000000000000010'),
          source: 'optimise',
          offer_id: 2999,
          merchant_id: 29990,
          offer_name: 'Decoy Rejected',
          status: 'rejected',
          disabled: false,
          partner_availability: 'available',
        },
        {
          _id: oid('65e100000000000000000011'),
          source: 'optimise',
          offer_id: 2998,
          merchant_id: 29980,
          offer_name: 'Decoy Already Unavailable',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
        },
        {
          _id: oid(OPT_DISPLAY),
          source: 'optimise',
          offer_id: 2005,
          merchant_id: 20050,
          offer_name: 'Hidden Back',
          offer_name_display: '  Pretty Display  ',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          brand_id: oid(BRAND_LIVE),
        },
        {
          _id: oid(OPT_NOCB),
          source: 'optimise',
          offer_id: 2006,
          merchant_id: 20060,
          offer_name: 'No Cashback',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: false,
        },
        {
          _id: oid(OPT_PENDING),
          source: 'optimise',
          offer_id: 2007,
          merchant_id: 20070,
          offer_name: 'Pending Live',
          status: 'pending_review',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: oid(OPT_REJECTED),
          source: 'optimise',
          offer_id: 2008,
          merchant_id: 20080,
          offer_name: 'Rejected Live',
          status: 'rejected',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: oid(OPT_DISABLED),
          source: 'optimise',
          offer_id: 2009,
          merchant_id: 20090,
          offer_name: 'Disabled Approved',
          status: 'approved',
          disabled: true,
          partner_availability: 'available',
          cashback_allowed: true,
        },
      ];
      for (const row of rows) await seedOffer(row);
    }

    async function hiddenMark(id: string) {
      const row = await readOffer(id);
      return {
        reason: row?.partner_hidden_reason ?? null,
        wasLive: row?.partner_hidden_was_live ?? null,
      };
    }

    function seedCasDecoy() {
      return seedOffer({
        _id: oid(DECOY_CAS),
        source: 'optimise',
        offer_id: 5901,
        merchant_id: 59010,
        offer_name: 'Decoy Uncapped CAS',
        currency: 'USD',
        max_cap: 0,
        cap_currency: 'USD',
      });
    }

    function seedRecordCapDecoy() {
      return seedOffer({
        _id: oid(DECOY_RECORD_CAP),
        source: 'optimise',
        offer_id: 5902,
        merchant_id: 59020,
        offer_name: 'Decoy Empty Cap Currency',
        currency: 'USD',
        max_cap: 500,
      });
    }

    function seedHeldWriteDecoy() {
      return seedOffer({
        _id: oid(DECOY_HELD_WRITE),
        source: 'optimise',
        offer_id: 5903,
        merchant_id: 59030,
        offer_name: 'Decoy Held Write',
        currency: 'THB',
        max_cap: 500,
        cap_currency: 'THB',
      });
    }

    function seedClearHeldDecoy() {
      return seedOffer({
        _id: oid(DECOY_CLEAR_HELD),
        source: 'optimise',
        offer_id: 5904,
        merchant_id: 59040,
        offer_name: 'Decoy Clear Held',
        currency: 'THB',
        max_cap: 500,
        cap_currency: 'THB',
        partner_currency_held: {
          currency: 'SGD',
          kept: 'THB',
          since: OLD_AT,
        },
      });
    }

    function seedHeldMarkDecoy() {
      return seedOffer({
        _id: oid(DECOY_HELD_MARK),
        source: 'optimise',
        offer_id: 5905,
        merchant_id: 59050,
        offer_name: 'Decoy Held Mark',
        currency: 'USD',
        max_cap: 500,
        cap_currency: 'THB',
        partner_currency_held: {
          currency: 'SGD',
          kept: 'THB',
          since: OLD_AT,
        },
      });
    }

    async function upsertOfferWithPlan(
      source: string,
      offerId: number,
      planned: {
        $set?: Record<string, unknown>;
        $setOnInsert?: Record<string, unknown>;
      },
      insertId: string,
    ) {
      const existing = await pool.query<{ id: string }>(
        `SELECT id FROM offers WHERE source = $1 AND offer_id = $2`,
        [source, offerId],
      );
      if (existing.rows[0]) {
        const set = planned.$set ?? {};
        const sets: string[] = ['updated_at = now()'];
        const vals: unknown[] = [existing.rows[0].id];
        for (const [k, v] of Object.entries(set)) {
          vals.push(k === 'commissions' ? JSON.stringify(v) : v);
          sets.push(
            k === 'commissions'
              ? `${k} = $${vals.length}::jsonb`
              : `${k} = $${vals.length}`,
          );
        }
        await pool.query(
          `UPDATE offers SET ${sets.join(', ')} WHERE id = $1`,
          vals,
        );
      } else {
        await seedOffer({
          _id: oid(insertId),
          source,
          offer_id: offerId,
          ...(planned.$setOnInsert ?? {}),
          ...(planned.$set ?? {}),
        });
      }
    }

    async function replayStep(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
      opts?: { checkReturnSubset?: boolean; normalizeWarn?: boolean },
    ) {
      replayed.add(`${name}.json`);
      const savedEnv = { ...process.env };
      try {
        for (const spy of spies.splice(0)) spy.mockRestore();
        jest.setSystemTime(clockOf(name));
        activityCalls.length = 0;
        alertCalls.length = 0;
        await pool.query(
          `TRUNCATE TABLE offers, partner_feed_baselines, brand_terms_versions`,
        );
        if (prepare) await prepare();

        const logs: Array<{ level: string; message: string }> = [];
        const logSpies: jest.SpyInstance[] = [];
        for (const level of ['log', 'warn', 'error', 'debug'] as const) {
          logSpies.push(
            jest
              .spyOn(Logger.prototype, level)
              .mockImplementation((message: unknown) => {
                logs.push({
                  level,
                  message: String(message).split('\n    at ')[0],
                });
              }),
          );
        }

        let output: {
          ok: boolean;
          value?: unknown;
          name?: string;
          message?: string;
        };
        try {
          const value = await run();
          output = { ok: true, value: value === undefined ? null : value };
        } catch (error) {
          output = {
            ok: false,
            name: error instanceof Error ? error.name : 'unknown',
            message: error instanceof Error ? error.message : String(error),
          };
        } finally {
          for (const s of logSpies) s.mockRestore();
        }

        const filePath = path.join(RECORDINGS_DIR, `${name}.json`);
        if (!existsSync(filePath)) {
          throw new Error(`Missing recording ${filePath}`);
        }
        const recorded = JSON.parse(
          readFileSync(filePath, 'utf8'),
        ) as RecordedStepFile;

        expect(encodeJson(call)).toStrictEqual(recorded.call);
        expect(output.ok).toBe(recorded.output.ok);

        if (!opts?.checkReturnSubset) {
          // Compare output values, normalizing Mongo-only `__v` and null/undefined
          // differences in readOffer snapshots when comparing `after`/`row`/`live`/`draft`.
          const normalizedOutput = normalizeOfferSnapshots(encodeJson(output));
          const normalizedRecorded = normalizeOfferSnapshots(recorded.output);
          expect(normalizedOutput).toStrictEqual(normalizedRecorded);
        }

        const actualLogs = opts?.normalizeWarn
          ? logs.map((l) => ({
              ...l,
              message: l.message.replace(
                /baseline: .+$/,
                'baseline: baseline error',
              ),
            }))
          : logs;
        const expectedLogs = opts?.normalizeWarn
          ? recorded.effects.logs.map((l) => ({
              ...l,
              message: l.message.replace(
                /baseline: .+$/,
                'baseline: baseline error',
              ),
            }))
          : recorded.effects.logs;
        expect(actualLogs).toStrictEqual(expectedLogs);
        expect(encodeJson(activityCalls)).toStrictEqual(
          recorded.effects.activityCalls,
        );
        expect(encodeJson(alertCalls)).toStrictEqual(
          recorded.effects.alertCalls,
        );
      } finally {
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        for (const [key, val] of Object.entries(savedEnv)) {
          if (val !== undefined) process.env[key] = val;
        }
      }
    }

    const recordStep = (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
      opts?: { checkReturnSubset?: boolean; normalizeWarn?: boolean },
    ) => {
      it(name, async () => {
        await replayStep(name, call, run, prepare, opts);
      });
    };

    // --- steps 01 to 09: baselines ---------------------------------------

    recordStep(
      '01-read-baseline-no-row',
      { fn: 'readFeedBaseline', source: 'involve' },
      () => readFeedBaseline(catalogue, 'involve'),
    );

    recordStep(
      '02-read-baseline-involve',
      { fn: 'readFeedBaseline', source: 'involve' },
      () => readFeedBaseline(catalogue, 'involve'),
      () =>
        seedBaselines([
          { _id: 'involve', last_good_count: 141, last_good_at: OLD_AT },
          { _id: 'optimise', last_good_count: 88, last_good_at: OLD_AT },
          { _id: 'accesstrade', last_good_count: 5, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '03-read-baseline-optimise-not-involve',
      { fn: 'readFeedBaseline', source: 'optimise' },
      async () => ({
        involve: await readFeedBaseline(catalogue, 'involve'),
        optimise: await readFeedBaseline(catalogue, 'optimise'),
      }),
      () =>
        seedBaselines([
          { _id: 'involve', last_good_count: 9, last_good_at: OLD_AT },
          { _id: 'optimise', last_good_count: 4, last_good_at: OLD_AT },
          { _id: 'accesstrade', last_good_count: 2, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '04-read-baseline-unavailable-no-model',
      { fn: 'readFeedBaseline', source: 'involve', model: 'absent' },
      () => readFeedBaseline(undefined, 'involve'),
    );

    recordStep(
      '05-read-baseline-unavailable-read-fails',
      { fn: 'readFeedBaseline', source: 'optimise', broken: true },
      () => readFeedBaseline(brokenCatalogue, 'optimise'),
      () =>
        seedBaselines([
          { _id: 'optimise', last_good_count: 4, last_good_at: OLD_AT },
        ]),
      { normalizeWarn: true },
    );

    recordStep(
      '06-record-feed-verdict-good-optimise',
      { fn: 'recordFeedVerdict', verdict: 'good' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'optimise',
          GOOD_VERDICT,
          new Date(),
        );
        return readBaseline('optimise');
      },
      () =>
        seedBaselines([
          { _id: 'involve', last_good_count: 9, last_good_at: OLD_AT },
          { _id: 'optimise', last_good_count: 4, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '07-record-feed-verdict-refused-involve',
      { fn: 'recordFeedVerdict', verdict: 'refused' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'involve',
          REFUSED_VERDICT,
          new Date(),
        );
        return readBaseline('involve');
      },
      () =>
        seedBaselines([
          { _id: 'involve', last_good_count: 4, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '08-record-feed-verdict-baseline-unavailable-skips',
      { fn: 'recordFeedVerdict', verdict: 'baseline_unavailable' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'optimise',
          BASELINE_DOWN,
          new Date(),
        );
        return readBaseline('optimise');
      },
      () =>
        seedBaselines([
          { _id: 'optimise', last_good_count: 4, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '09-record-feed-verdict-write-fails',
      { fn: 'recordFeedVerdict', broken: 'write' },
      async () => {
        const before = await readBaseline('involve');
        const poolExec = (
          catalogue as unknown as { poolExecutor: PgPoolExecutor }
        ).poolExecutor;
        const spy = jest
          .spyOn(poolExec, 'execute')
          .mockRejectedValueOnce(new Error('baseline down'));
        try {
          await recordFeedVerdict(
            catalogue,
            'involve',
            GOOD_VERDICT,
            new Date(),
          );
        } finally {
          spy.mockRestore();
        }
        return { before, after: await readBaseline('involve') };
      },
      () =>
        seedBaselines([
          { _id: 'involve', last_good_count: 4, last_good_at: OLD_AT },
        ]),
    );

    // --- steps 10 to 15: hideProgrammesMissingFromFeed --------------------

    async function withDroppedOfferSourceIndex(run: () => Promise<void>) {
      await pool.query(`DROP INDEX IF EXISTS source_1_offer_id_1`);
      try {
        await run();
      } finally {
        await pool.query(`TRUNCATE TABLE offers`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS source_1_offer_id_1 ON offers (source, offer_id) NULLS NOT DISTINCT`,
        );
      }
    }

    it('10-hide-missing-live-and-draft', async () => {
      await withDroppedOfferSourceIndex(() =>
        replayStep(
          '10-hide-missing-live-and-draft',
          { fn: 'hideProgrammesMissingFromFeed' },
          async () => {
            const patch = unavailableAffiliateSyncPatch(new Date());
            const hidden = await hideProgrammesMissingFromFeed({
              catalogue,
              filter: { source: 'optimise', offer_id: { $nin: [3001] } },
              patch,
              actor: ACTOR,
              now: new Date(),
            });
            return {
              hidden: pinnedHiddenRows(hidden),
              live: await readOffer(OPT_LIVE),
              draft: await readOffer(OPT_DRAFT),
              old: await readOffer(OPT_OLD),
              infeed: await readOffer(OPT_INFEED),
              twin: await readOffer(INVOLVE_TWIN),
            };
          },
          seedHideWorld,
        ),
      );
    });

    recordStep(
      '11-hide-missing-already-hidden-only-stamp',
      { fn: 'hideProgrammesMissingFromFeed', alreadyHidden: true },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await hideProgrammesMissingFromFeed({
          catalogue,
          filter: {
            source: 'optimise',
            offer_id: { $nin: [3001, 2003] },
          },
          patch,
          actor: ACTOR,
          now: new Date(),
        });
        return {
          hidden: pinnedHiddenRows(hidden),
          row: await readOffer(OPT_LIVE),
        };
      },
      async () => {
        await seedOffer({
          _id: oid(OPT_LIVE),
          source: 'optimise',
          offer_id: 2002,
          merchant_id: 20020,
          offer_name: 'Already Hidden',
          partner_availability: 'unavailable',
          partner_hidden_reason: 'partner_dropped',
          partner_hidden_at: OLD_AT,
        });
      },
    );

    recordStep(
      '12-hide-missing-with-session',
      { fn: 'hideProgrammesMissingFromFeed', session: true },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await txAdapter.run((tx) =>
          hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session: tx,
          }),
        );
        return {
          hidden: pinnedHiddenRows(hidden),
          row: await readOffer(INVOLVE),
        };
      },
      async () => {
        await seedOffer({
          _id: oid(INVOLVE),
          source: 'involve',
          offer_id: 9002,
          merchant_id: 90020,
          offer_name: 'Involve Missing',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        });
      },
    );

    function mockNthExecuteFail(nth: number, message: string) {
      const poolExec = (
        catalogue as unknown as { poolExecutor: PgPoolExecutor }
      ).poolExecutor;
      const origExecute = poolExec.execute.bind(poolExec);
      let calls = 0;
      spies.push(
        jest.spyOn(poolExec, 'execute').mockImplementation(async (stmt) => {
          calls += 1;
          if (calls === nth) throw new Error(message);
          return origExecute(stmt);
        }),
      );
    }

    it('13-hide-missing-first-write-fails', async () => {
      await withDroppedOfferSourceIndex(() =>
        replayStep(
          '13-hide-missing-first-write-fails',
          { fn: 'hideProgrammesMissingFromFeed', broken: 'hide-1' },
          async () => {
            const patch = unavailableAffiliateSyncPatch(new Date());
            try {
              await hideProgrammesMissingFromFeed({
                catalogue,
                filter: { source: 'optimise', offer_id: { $nin: [3001] } },
                patch,
                actor: ACTOR,
                now: new Date(),
              });
              return { ok: true };
            } catch (error) {
              return {
                ok: false,
                message: error instanceof Error ? error.message : String(error),
              };
            }
          },
          async () => {
            await seedHideWorld();
            mockNthExecuteFail(1, 'hide-1 down');
          },
        ),
      );
    });

    it('14-hide-missing-second-write-fails', async () => {
      await withDroppedOfferSourceIndex(() =>
        replayStep(
          '14-hide-missing-second-write-fails',
          { fn: 'hideProgrammesMissingFromFeed', broken: 'hide-2' },
          async () => {
            const patch = unavailableAffiliateSyncPatch(new Date());
            try {
              await hideProgrammesMissingFromFeed({
                catalogue,
                filter: { source: 'optimise', offer_id: { $nin: [3001] } },
                patch,
                actor: ACTOR,
                now: new Date(),
              });
              return { ok: true };
            } catch (error) {
              return {
                ok: false,
                message: error instanceof Error ? error.message : String(error),
                live: await readOffer(OPT_LIVE),
              };
            }
          },
          async () => {
            await seedHideWorld();
            mockNthExecuteFail(2, 'hide-2 down');
          },
        ),
      );
    });

    it('15-hide-missing-third-write-fails', async () => {
      await withDroppedOfferSourceIndex(() =>
        replayStep(
          '15-hide-missing-third-write-fails',
          { fn: 'hideProgrammesMissingFromFeed', broken: 'hide-3' },
          async () => {
            const patch = unavailableAffiliateSyncPatch(new Date());
            try {
              await hideProgrammesMissingFromFeed({
                catalogue,
                filter: { source: 'optimise', offer_id: { $nin: [3001] } },
                patch,
                actor: ACTOR,
                now: new Date(),
              });
              return { ok: true };
            } catch (error) {
              return {
                ok: false,
                message: error instanceof Error ? error.message : String(error),
                live: await readOffer(OPT_LIVE),
                draft: await readOffer(OPT_DRAFT),
              };
            }
          },
          async () => {
            await seedHideWorld();
            mockNthExecuteFail(3, 'hide-3 down');
          },
        ),
      );
    });

    // --- steps 16 to 38 ---------------------------------------------------

    recordStep(
      '16-settle-no-before-row',
      { fn: 'settleCapCurrency', before: null },
      async () => {
        const held: HeldCapCurrency[] = [];
        const patch = await settleCapCurrency(
          catalogue,
          heldPlan(false),
          null,
          held,
        );
        return { patch, held };
      },
    );

    recordStep(
      '17-settle-uncapped-writes-partner-currency',
      { fn: 'settleCapCurrency', capped: false },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(PLAIN))!;
        const patch = await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return { patch, held, after: await readOffer(PLAIN) };
      },
      async () => {
        await seedCasDecoy();
        await seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'THB',
          max_cap: 0,
          cap_currency: 'THB',
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '18-settle-capped-keeps-currency',
      { fn: 'settleCapCurrency', capped: true },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return { held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '19-settle-dry-run-records-cap-currency',
      { fn: 'settleCapCurrency', mode: 'dry-run' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(DRYRUN))!;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        await pool.query(`UPDATE offers SET currency = $1 WHERE id = $2`, [
          plan.$set.currency,
          DRYRUN,
        ]);
        await settleCapCurrency(catalogue, plan, before, held);
        return { held, after: await readOffer(DRYRUN) };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'involve',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Dry Run Shop',
          currency: 'THB',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '20-settle-clear-held',
      { fn: 'settleCapCurrency', clearHeld: true },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(HELD_ROW))!;
        await settleCapCurrency(catalogue, heldPlan(true), before, held);
        return { held, after: await readOffer(HELD_ROW) };
      },
      async () => {
        await seedClearHeldDecoy();
        await seedOffer({
          _id: oid(HELD_ROW),
          source: 'optimise',
          offer_id: 5104,
          merchant_id: 51040,
          offer_name: 'Held Row',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '21-settle-cap-race-after-read',
      { fn: 'settleCapCurrency', race: 'admin-cap' },
      async () => {
        const before = (await readOffer(RACE_ROW))!;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        await pool.query(
          `UPDATE offers SET max_cap = 500 WHERE offer_id = 5105`,
        );
        const held: HeldCapCurrency[] = [];
        await settleCapCurrency(catalogue, plan, before, held);
        return { held, after: await readOffer(RACE_ROW) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(RACE_ROW),
          source: 'involve',
          offer_id: 5105,
          merchant_id: 51050,
          offer_name: 'Race Row',
          currency: 'THB',
        });
      },
    );

    recordStep(
      '22-report-held-empty',
      { fn: 'reportHeldCapCurrencies', held: 0 },
      async () => {
        await reportHeldCapCurrencies(undefined, undefined, {
          source: 'optimise',
          actor: ACTOR,
          held: [],
          now: new Date(),
          catalogue,
        });
        return { activityCalls: activityCalls.length };
      },
    );

    recordStep(
      '23-report-held-on-with-activity',
      { fn: 'reportHeldCapCurrencies', mode: 'on' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeldCapCurrencies(
          {
            append: async (entry: unknown) => {
              activityCalls.push(entry);
            },
          },
          {
            dispatch: async (input: unknown) => {
              alertCalls.push(input);
              return { status: 'sent' };
            },
          } as never,
          {
            source: 'optimise',
            actor: ACTOR,
            held,
            now: new Date(),
            catalogue,
          },
        );
        return { heldCount: held.length, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '24-upsert-with-cap-plan-capped',
      { fn: 'withCapCurrencyPlan', upsert: 'capped' },
      async () => {
        const before = (await readOffer(UPSERT_CAP))!;
        const upd = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: { merchant_id: 778, offer_name: 'Upsert Capped' },
        };
        const plan = planCapCurrencyWrite('on', before, upd.$set);
        const planned = withCapCurrencyPlan(upd, plan);
        await upsertOfferWithPlan('optimise', 5106, planned, UPSERT_CAP);
        return { after: await readOffer(UPSERT_CAP) };
      },
      () =>
        seedOffer({
          _id: oid(UPSERT_CAP),
          source: 'optimise',
          offer_id: 5106,
          merchant_id: 51060,
          offer_name: 'Upsert Capped',
          currency: 'THB',
          max_cap: 500,
        }),
    );

    recordStep(
      '25-upsert-with-cap-plan-insert',
      { fn: 'withCapCurrencyPlan', upsert: 'insert' },
      async () => {
        const upd = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: {
            merchant_id: 779,
            offer_name: 'Upsert New',
            source: 'optimise',
          },
        };
        const plan = planCapCurrencyWrite('on', null, upd.$set);
        const planned = withCapCurrencyPlan(upd, plan);
        await upsertOfferWithPlan('optimise', 5107, planned, UPSERT_NEW);
        return { after: await readOffer(UPSERT_NEW) };
      },
    );

    recordStep(
      '26-settle-with-session',
      { fn: 'settleCapCurrency', session: true },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(UNCAPPED))!;
        const patch = await txAdapter.run((tx) =>
          settleCapCurrency(
            catalogue,
            planCapCurrencyWrite('on', before, { currency: 'VND' }),
            before,
            held,
            tx,
          ),
        );
        return { patch, held, after: await readOffer(UNCAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedOffer({
          _id: oid(UNCAPPED),
          source: 'accesstrade',
          offer_id: 5108,
          merchant_id: 51080,
          offer_name: 'Session Row',
          currency: 'THB',
          max_cap: 0,
        });
      },
    );

    recordStep(
      '27-plan-write-without-currency',
      { fn: 'planCapCurrencyWrite', gate: 'B18' },
      async () => {
        const before = (await readOffer(PLAIN))!;
        const plan = planCapCurrencyWrite('on', before, {
          commissions: [{ Commission: '5%' }],
        });
        const held: HeldCapCurrency[] = [];
        const patch = await settleCapCurrency(catalogue, plan, before, held);
        return { plan, patch, held };
      },
      () =>
        seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'USD',
          max_cap: 0,
        }),
    );

    recordStep(
      '28-guard-mode-off-writes-currency',
      { fn: 'settleCapCurrency', mode: 'off', gate: 'B19' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(PLAIN))!;
        return withEnv(
          { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: null },
          async () => {
            const plan = planCapCurrencyWrite(capCurrencyGuardMode(), before, {
              currency: 'SGD',
            });
            const patch = await settleCapCurrency(
              catalogue,
              plan,
              before,
              held,
            );
            return {
              plan,
              patch,
              held,
              after: await readOffer(PLAIN),
            };
          },
        );
      },
      () =>
        seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'THB',
          max_cap: 0,
        }),
    );

    recordStep(
      '29-cap-currency-same-class-no-switch',
      { fn: 'planCapCurrencyWrite', gate: 'B17' },
      async () => {
        const before = (await readOffer(CAPPED))!;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        const held: HeldCapCurrency[] = [];
        await settleCapCurrency(catalogue, plan, before, held);
        return { plan, held, after: await readOffer(CAPPED) };
      },
      () =>
        seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'VND',
          max_cap: 250,
        }),
    );

    recordStep(
      '30-cap-mismatch-involve-null-source',
      { fn: 'capCurrencyMismatchFor', branch: 'involve-null' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 5200,
          currency: 'USD',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_ROW),
          offer_id: 5200,
          merchant_id: 52001,
          offer_name: 'Legacy No Source',
          currency: 'THB',
          max_cap: 400,
          cap_currency: 'THB',
        }),
    );

    recordStep(
      '31-cap-mismatch-optimise-program',
      { fn: 'capCurrencyMismatchFor', branch: 'mismatch' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'optimise', {
          offer_id: 5201,
          currency: 'USD',
        }),
        otherSourceSameOffer: await capCurrencyMismatchFor(
          catalogue,
          'optimise',
          {
            offer_id: 5201,
            currency: 'THB',
          },
        ),
      }),
      async () => {
        await seedOffer({
          _id: oid(MISMATCH_INVOLVE_OTHER),
          source: 'involve',
          offer_id: 5201,
          merchant_id: 52012,
          offer_name: 'Involve Same Offer USD',
          currency: 'USD',
          max_cap: 300,
          cap_currency: 'USD',
        });
        await seedOffer({
          _id: oid(MISMATCH_OPT),
          source: 'optimise',
          offer_id: 5201,
          merchant_id: 52011,
          offer_name: 'Optimise Cap THB',
          currency: 'USD',
          max_cap: 300,
          cap_currency: 'THB',
        });
      },
    );

    recordStep(
      '32-cap-mismatch-manual-purchase-skips',
      { fn: 'capCurrencyMismatchFor', branch: 'manual' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 5202,
          currency: 'USD',
          catalog_offer_source: 'manual',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_MANUAL),
          source: 'involve',
          offer_id: 5202,
          merchant_id: 52021,
          offer_name: 'Manual Gate Decoy',
          currency: 'THB',
          max_cap: 300,
          cap_currency: 'THB',
        }),
    );

    recordStep(
      '35-dry-run-no-cap-would-hold-false',
      { fn: 'planCapCurrencyWrite', gate: 'B14' },
      async () => {
        const before = (await readOffer(PLAIN))!;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        return { plan, hasCap: before.max_cap ?? before.upsize_max_cap };
      },
      () =>
        seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'THB',
          max_cap: 0,
        }),
    );

    recordStep(
      '36-settle-from-equals-to-no-held-write',
      { fn: 'settleCapCurrency', gate: 'B23' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        const patch = await settleCapCurrency(catalogue, plan, before, held);
        return { patch, held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'SGD',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '37-record-feed-refused-feed-incomplete',
      { fn: 'recordFeedVerdict', why: 'feed_incomplete' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'optimise',
          FEED_INCOMPLETE,
          new Date(),
        );
        return readBaseline('optimise');
      },
      () =>
        seedBaselines([
          { _id: 'optimise', last_good_count: 4, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '38-record-feed-verdict-upsert-insert',
      { fn: 'recordFeedVerdict', upsert: 'insert' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'involve',
          { hide: true, feedCount: 9, baselineCount: null },
          new Date(),
        );
        return readBaseline('involve');
      },
    );

    recordStep(
      '33-report-held-accesstrade-partner-name',
      { fn: 'reportHeldCapCurrencies', gate: 'B37' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeldCapCurrencies(
          {
            append: async (entry: unknown) => {
              activityCalls.push(entry);
            },
          },
          {
            dispatch: async (input: unknown) => {
              alertCalls.push(input);
              return { status: 'sent' };
            },
          } as never,
          {
            source: 'accesstrade',
            actor: ACTOR,
            held,
            now: new Date(),
            catalogue,
          },
        );
        const alert = alertCalls[0] as
          { vars?: { partner?: string } } | undefined;
        return {
          partnerInAlert: alert?.vars?.partner === 'AccessTrade',
          activityCalls: activityCalls.length,
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'accesstrade',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '34-report-held-activity-fails-releases-claim',
      { fn: 'reportHeldCapCurrencies', gate: 'heldMarks.release' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        try {
          await reportHeldCapCurrencies(
            {
              append: async () => {
                throw new Error('activity down');
              },
            },
            {
              dispatch: async (input: unknown) => {
                alertCalls.push(input);
                return { status: 'sent' };
              },
            } as never,
            {
              source: 'optimise',
              actor: ACTOR,
              held,
              now: new Date(),
              catalogue,
            },
          );
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    function capHistory(from: Date): {
      from: Date;
      reader: BrandTermsVersionReader;
    } {
      return {
        from,
        reader: {
          findOne(filter, _projection, options) {
            return {
              lean: async () => {
                const eff = filter.effective_from as { $gt?: Date };
                const dir =
                  options.sort?.effective_from === -1 ? 'DESC' : 'ASC';
                const { rows } = await pool.query<Record<string, unknown>>(
                  `SELECT before, after, effective_from
                   FROM brand_terms_versions
                   WHERE scope = $1
                     AND offer_source = $2
                     AND offer_id = $3
                     AND effective_from > $4::timestamptz
                   ORDER BY effective_from ${dir}
                   LIMIT 1`,
                  [
                    filter.scope,
                    filter.offer_source,
                    filter.offer_id,
                    (eff.$gt as Date).toISOString(),
                  ],
                );
                return (rows[0] ?? null) as never;
              },
            };
          },
        },
      };
    }

    async function seedTerms(
      rows: Array<{
        effective_from: Date;
        offer_id: number;
        max_cap: number | null;
        cap_currency: 'THB' | 'USD';
      }>,
    ) {
      await pool.query(`TRUNCATE TABLE brand_terms_versions`);
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        await pool.query(
          `INSERT INTO brand_terms_versions (
             id, scope, effective_from, effective_from_kind, before, after,
             offer_source, offer_id, offer_id_kind, recorded_at
           ) VALUES ($1, 'offer', $2::timestamptz, 'date', $3::jsonb, $4::jsonb, 'optimise', $5, 'number', now())`,
          [
            `65e90000000000000000000${i + 1}`,
            row.effective_from.toISOString(),
            JSON.stringify({
              max_cap: row.max_cap,
              member_rate: 3,
              cap_currency: row.cap_currency,
            }),
            JSON.stringify({
              max_cap: 15,
              member_rate: 3,
              cap_currency: 'USD',
            }),
            row.offer_id,
          ],
        );
      }
    }

    function liveUsdProgram(id: string, offerId: number) {
      return seedOffer({
        _id: oid(id),
        source: 'optimise',
        offer_id: offerId,
        merchant_id: offerId * 10,
        offer_name: 'History Live USD',
        currency: 'USD',
        max_cap: 15,
      });
    }

    async function reportHeld(held: HeldCapCurrency[], status: string) {
      await reportHeldCapCurrencies(
        {
          append: async (entry: unknown) => {
            activityCalls.push(entry);
          },
        },
        {
          dispatch: async (input: unknown) => {
            alertCalls.push(input);
            return { status };
          },
        } as never,
        {
          source: 'optimise',
          actor: ACTOR,
          held,
          now: new Date(),
          catalogue,
        },
      );
    }

    function heldFlags(row: unknown) {
      const record = (
        row as { partner_currency_held?: Record<string, unknown> } | null
      )?.partner_currency_held;
      return {
        entry_at: record?.entry_at ?? null,
        reported_at: record?.reported_at ?? null,
      };
    }

    recordStep(
      '39-cap-mismatch-history-cap-in-force',
      { fn: 'capCurrencyMismatchFor', gate: 'offerCapInForce' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(
          catalogue,
          'optimise',
          {
            offer_id: 5301,
            currency: 'USD',
            datetime_conversion: BOUGHT_IN_HISTORY,
          },
          capHistory(HISTORY_FROM),
        ),
      }),
      async () => {
        await liveUsdProgram(HISTORY_LIVE, 5301);
        await seedTerms([
          {
            effective_from: new Date('2026-11-04T04:00:00.000Z'),
            offer_id: 9999,
            max_cap: 1,
            cap_currency: 'USD',
          },
          {
            effective_from: new Date('2026-10-01T00:00:00.000Z'),
            offer_id: 5301,
            max_cap: 9,
            cap_currency: 'USD',
          },
          {
            effective_from: new Date('2026-11-06T00:00:00.000Z'),
            offer_id: 5301,
            max_cap: 10,
            cap_currency: 'USD',
          },
          {
            effective_from: new Date('2026-11-05T00:00:00.000Z'),
            offer_id: 5301,
            max_cap: 500,
            cap_currency: 'THB',
          },
        ]);
      },
    );

    recordStep(
      '40-cap-mismatch-purchase-before-history',
      { fn: 'capCurrencyMismatchFor', gate: 'purchase-before-history' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(
          catalogue,
          'optimise',
          {
            offer_id: 5302,
            currency: 'USD',
            datetime_conversion: BOUGHT_BEFORE_HISTORY,
          },
          capHistory(HISTORY_FROM),
        ),
      }),
      async () => {
        await liveUsdProgram(HISTORY_EARLY, 5302);
        await seedOffer({
          _id: oid(MISMATCH_DECOY),
          source: 'optimise',
          offer_id: 5299,
          merchant_id: 52990,
          offer_name: 'Mismatch Decoy THB',
          currency: 'THB',
          max_cap: 500,
        });
        await seedTerms([
          {
            effective_from: new Date('2026-11-05T00:00:00.000Z'),
            offer_id: 5302,
            max_cap: 500,
            cap_currency: 'THB',
          },
        ]);
      },
    );

    recordStep(
      '41-report-held-entry-already-saved',
      { fn: 'reportHeldCapCurrencies', gate: 'entryDone' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(ENTRY_DONE_ROW))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(ENTRY_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(ENTRY_DONE_ROW),
          source: 'optimise',
          offer_id: 5303,
          merchant_id: 53030,
          offer_name: 'Entry Already Saved',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            entry_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '42-report-held-email-already-sent',
      { fn: 'reportHeldCapCurrencies', gate: 'emailDone' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(EMAIL_DONE_ROW))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(EMAIL_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(EMAIL_DONE_ROW),
          source: 'optimise',
          offer_id: 5304,
          merchant_id: 53040,
          offer_name: 'Email Already Sent',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            reported_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '43-report-held-alert-failed-releases-email',
      { fn: 'reportHeldCapCurrencies', gate: 'alert-status' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(ALERT_FAIL_ROW))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeld(held, 'failed');
        return {
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(ALERT_FAIL_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(ALERT_FAIL_ROW),
          source: 'optimise',
          offer_id: 5305,
          merchant_id: 53050,
          offer_name: 'Alert Failed',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '44-settle-capped-with-session',
      { fn: 'settleCapCurrency', session: true, capped: true },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        const patch = await txAdapter.run((tx) =>
          settleCapCurrency(
            catalogue,
            planCapCurrencyWrite('on', before, { currency: 'SGD' }),
            before,
            held,
            tx,
          ),
        );
        return { patch, held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Session Row',
          currency: 'THB',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '55-settle-dry-run-with-session',
      { fn: 'settleCapCurrency', session: true, mode: 'dry-run' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(DRYRUN))!;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        const patch = await txAdapter.run((tx) =>
          settleCapCurrency(catalogue, plan, before, held, tx),
        );
        return { patch, held, after: await readOffer(DRYRUN) };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'optimise',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Dry Run Session Row',
          currency: 'THB',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '45-settle-clear-held-with-session',
      { fn: 'settleCapCurrency', session: true, clearHeld: true },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(HELD_ROW))!;
        const patch = await txAdapter.run((tx) =>
          settleCapCurrency(catalogue, heldPlan(true), before, held, tx),
        );
        return { patch, held, after: await readOffer(HELD_ROW) };
      },
      async () => {
        await seedClearHeldDecoy();
        await seedOffer({
          _id: oid(HELD_ROW),
          source: 'optimise',
          offer_id: 5104,
          merchant_id: 51040,
          offer_name: 'Held Session Row',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '46-read-baseline-zero-count-ignored',
      { fn: 'readFeedBaseline', gate: 'A07', lastGoodCount: 0 },
      () => readFeedBaseline(catalogue, 'involve'),
      () =>
        seedBaselines([
          { _id: 'involve', last_good_count: 0, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '47-read-baseline-non-integer-ignored',
      { fn: 'readFeedBaseline', gate: 'A08', lastGoodCount: 12.5 },
      () => readFeedBaseline(catalogue, 'optimise'),
      () =>
        seedBaselines([
          { _id: 'optimise', last_good_count: 12.5, last_good_at: OLD_AT },
        ]),
    );

    recordStep(
      '48-audit-catalogue-visibility-hidden-and-returned',
      { fn: 'auditCatalogueVisibility', gate: 'A40' },
      async () => {
        const writer = {
          append: async (entry: unknown) => {
            activityCalls.push(entry);
          },
        };
        await auditCatalogueVisibility(writer, {
          kind: 'hidden',
          reason: 'partner_dropped',
          actor: ACTOR,
          rows: [
            {
              _id: oid(OPT_LIVE),
              offer_id: 2002,
              source: 'optimise',
              brand_id: BRAND_LIVE,
              name: 'Live Shop',
              live: true,
            },
            {
              _id: oid(OPT_DRAFT),
              offer_id: 2003,
              source: 'optimise',
              brand_id: null,
              name: 'Draft Shop',
              live: false,
            },
          ],
          now: new Date(),
        });
        await auditCatalogueVisibility(writer, {
          kind: 'returned',
          reason: 'mint_failures',
          actor: INVOLVE_ACTOR,
          rows: [
            {
              _id: oid(INVOLVE),
              offer_id: 9002,
              source: 'involve',
              name: 'Involve Missing',
              live: true,
              unreviewed: true,
            },
          ],
          now: new Date(),
        });
        await auditCatalogueVisibility(
          {
            append: async () => {
              throw new Error('audit down');
            },
          },
          {
            kind: 'hidden',
            reason: 'link_paused',
            actor: INVOLVE_ACTOR,
            rows: [
              {
                _id: oid(INVOLVE_TWIN),
                offer_id: 2002,
                source: 'involve',
                name: 'Involve Twin',
                live: true,
              },
            ],
            now: new Date(),
          },
        );
        return { activityCalls: activityCalls.length };
      },
    );

    recordStep(
      '49-audit-partner-sync-commercial-change',
      { fn: 'auditPartnerSyncCommercialChange' },
      async () => {
        const before = {
          _id: oid(OPT_LIVE),
          source: 'optimise',
          offer_id: 2002,
          offer_name: 'Live Shop',
          brand_id: BRAND_LIVE,
          currency: 'THB',
          max_cap: 500,
        };
        const writer = {
          append: async (entry: unknown) => {
            activityCalls.push(entry);
          },
        };
        await auditPartnerSyncCommercialChange(writer, {
          actor: ACTOR,
          before,
          afterPatch: { max_cap: 900 },
          now: new Date(),
        });
        await auditPartnerSyncCommercialChange(writer, {
          actor: ACTOR,
          before,
          afterPatch: { max_cap: 500 },
          now: new Date(),
        });
        await auditPartnerSyncCommercialChange(
          {
            append: async () => {
              throw new Error('commercial audit down');
            },
          },
          {
            actor: ACTOR,
            before,
            afterPatch: { max_cap: 750 },
            now: new Date(),
          },
        );
        return { activityCalls: activityCalls.length };
      },
    );

    recordStep(
      '50-dry-run-upsize-cap-only-would-hold',
      { fn: 'reportHeldCapCurrencies', mode: 'dry-run', gates: ['B15', 'B36'] },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(DRYRUN))!;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        await pool.query(`UPDATE offers SET currency = $1 WHERE id = $2`, [
          plan.$set.currency,
          DRYRUN,
        ]);
        await settleCapCurrency(catalogue, plan, before, held);
        await reportHeld(held, 'sent');
        return {
          plan,
          held,
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          after: await readOffer(DRYRUN),
        };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'optimise',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Dry Run Upsize',
          currency: 'THB',
          max_cap: 0,
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '51-settle-duplicate-program-in-one-run',
      { fn: 'settleCapCurrency', gate: 'B24' },
      async () => {
        const held: HeldCapCurrency[] = [];
        for (let pass = 0; pass < 2; pass += 1) {
          const before = (await readOffer(CAPPED))!;
          await settleCapCurrency(
            catalogue,
            planCapCurrencyWrite('on', before, { currency: 'SGD' }),
            before,
            held,
          );
        }
        return { heldCount: held.length, held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '52-report-held-claim-lost-to-concurrent-run',
      { fn: 'reportHeldCapCurrencies', gate: 'B32' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await pool.query(
          `UPDATE offers
           SET partner_currency_held = partner_currency_held || jsonb_build_object('entry_at', $1::text, 'reported_at', $1::text)
           WHERE id = $2`,
          [OLD_AT.toISOString(), CAPPED],
        );
        await reportHeld(held, 'sent');
        return {
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(CAPPED)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '53-record-feed-verdict-no-model-skips',
      { fn: 'recordFeedVerdict', model: 'absent' },
      async () => {
        await recordFeedVerdict(undefined, 'involve', GOOD_VERDICT, new Date());
        return { ok: true };
      },
    );

    recordStep(
      '54-hide-missing-empty-with-session',
      { fn: 'hideProgrammesMissingFromFeed', empty: true, session: true },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await txAdapter.run((tx) =>
          hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'optimise', offer_id: { $nin: [3001] } },
            patch,
            actor: ACTOR,
            now: new Date(),
            session: tx,
          }),
        );
        return {
          hidden: pinnedHiddenRows(hidden),
          row: await readOffer(OPT_INFEED),
        };
      },
      () =>
        seedOffer({
          _id: oid(OPT_INFEED),
          source: 'optimise',
          offer_id: 3001,
          merchant_id: 30010,
          offer_name: 'In Feed',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        }),
    );

    recordStep(
      '56-hide-missing-session-reads-uncommitted-flip',
      { fn: 'hideProgrammesMissingFromFeed', gate: 'A21', session: true },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await txAdapter.run(async (tx) => {
          await catalogue.saveRateRefresh(INVOLVE_FLIP, {
            partner_availability: 'available',
          });
          // Update inside the transaction directly so only tx sees it:
          const client = (
            tx as unknown as {
              client?: {
                query: (sql: string, params: unknown[]) => Promise<unknown>;
              };
            }
          ).client;
          if (client) {
            await client.query(
              `UPDATE offers SET partner_availability = 'available' WHERE id = $1`,
              [INVOLVE_FLIP],
            );
          }
          return hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session: tx,
          });
        });
        return {
          hidden: pinnedHiddenRows(hidden),
          row: await readOffer(INVOLVE_FLIP),
        };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE_FLIP),
          source: 'involve',
          offer_id: 9010,
          merchant_id: 90100,
          offer_name: 'Involve Flipped In Session',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          cashback_allowed: true,
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: OLD_AT,
        }),
    );

    async function runAndAbort(
      fn: (
        tx: Parameters<Parameters<DirectPgTransactionAdapter['run']>[0]>[0],
      ) => Promise<unknown>,
    ) {
      try {
        await txAdapter.run(async (tx) => {
          await fn(tx);
          throw new AbortTxSentinel();
        });
      } catch (err) {
        if (!(err instanceof AbortTxSentinel)) throw err;
      }
    }

    recordStep(
      '57-hide-missing-abort-rolls-back-live',
      { fn: 'hideProgrammesMissingFromFeed', abort: 'write-1' },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        await runAndAbort((tx) =>
          hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session: tx,
          }),
        );
        return { row: await readOffer(INVOLVE) };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE),
          source: 'involve',
          offer_id: 9002,
          merchant_id: 90020,
          offer_name: 'Involve Live Abort',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        }),
    );

    recordStep(
      '58-hide-missing-abort-rolls-back-draft',
      { fn: 'hideProgrammesMissingFromFeed', abort: 'write-2' },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        await runAndAbort((tx) =>
          hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session: tx,
          }),
        );
        return { row: await readOffer(INVOLVE_DRAFT_ABORT) };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE_DRAFT_ABORT),
          source: 'involve',
          offer_id: 9011,
          merchant_id: 90110,
          offer_name: 'Involve Draft Abort',
          status: 'pending_review',
          disabled: true,
          partner_availability: 'available',
        }),
    );

    recordStep(
      '59-hide-missing-abort-rolls-back-already-hidden',
      { fn: 'hideProgrammesMissingFromFeed', abort: 'write-3' },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        await runAndAbort((tx) =>
          hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session: tx,
          }),
        );
        return { row: await readOffer(INVOLVE_UNAVAIL_ABORT) };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE_UNAVAIL_ABORT),
          source: 'involve',
          offer_id: 9012,
          merchant_id: 90120,
          offer_name: 'Involve Unavailable Abort',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: OLD_AT,
        }),
    );

    recordStep(
      '60-settle-uncapped-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'cas' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(UNCAPPED))!;
        const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });
        await runAndAbort((tx) =>
          settleCapCurrency(catalogue, plan, before, held, tx),
        );
        return { after: await readOffer(UNCAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedOffer({
          _id: oid(UNCAPPED),
          source: 'accesstrade',
          offer_id: 5108,
          merchant_id: 51080,
          offer_name: 'Session Abort Uncapped',
          currency: 'THB',
          max_cap: 0,
        });
      },
    );

    recordStep(
      '61-settle-dry-run-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'recordCapCurrency' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(DRYRUN))!;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        await runAndAbort((tx) =>
          settleCapCurrency(catalogue, plan, before, held, tx),
        );
        return { after: await readOffer(DRYRUN) };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'optimise',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Session Abort Dry Run',
          currency: 'THB',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '62-settle-held-record-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'held-record' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        await runAndAbort((tx) =>
          settleCapCurrency(catalogue, plan, before, held, tx),
        );
        return { after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Session Abort Held Record',
          currency: 'THB',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '63-settle-clear-held-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'clearHeld' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(HELD_ROW))!;
        await runAndAbort((tx) =>
          settleCapCurrency(catalogue, heldPlan(true), before, held, tx),
        );
        return { after: await readOffer(HELD_ROW) };
      },
      async () => {
        await seedClearHeldDecoy();
        await seedOffer({
          _id: oid(HELD_ROW),
          source: 'optimise',
          offer_id: 5104,
          merchant_id: 51040,
          offer_name: 'Session Abort Clear Held',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '64-report-held-entry-done-skips-even-if-mark-cleared',
      { fn: 'reportHeldCapCurrencies', gate: 'B33' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(ENTRY_DONE_ROW))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await pool.query(
          `UPDATE offers SET partner_currency_held = partner_currency_held - 'entry_at' WHERE id = $1`,
          [ENTRY_DONE_ROW],
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(ENTRY_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(ENTRY_DONE_ROW),
          source: 'optimise',
          offer_id: 5303,
          merchant_id: 53030,
          offer_name: 'Entry Already Saved Cleared',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            entry_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '65-cap-mismatch-upsize-cap-only',
      { fn: 'capCurrencyMismatchFor', gate: 'X18' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'optimise', {
          offer_id: 5203,
          currency: 'USD',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_UPSIZE),
          source: 'optimise',
          offer_id: 5203,
          merchant_id: 52030,
          offer_name: 'Mismatch Upsize Only',
          currency: 'THB',
          max_cap: 0,
          upsize_max_cap: 250,
        }),
    );

    recordStep(
      '66-cap-mismatch-shop-detail-manual-skips',
      { fn: 'capCurrencyMismatchFor', gate: 'X19b' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 5202,
          currency: 'USD',
          attribution_source: 'shop_detail_manual',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_MANUAL),
          source: 'involve',
          offer_id: 5202,
          merchant_id: 52021,
          offer_name: 'Manual Gate Decoy',
          currency: 'THB',
          max_cap: 300,
          cap_currency: 'THB',
        }),
    );

    recordStep(
      '67-cap-mismatch-non-positive-offer-id-skips',
      { fn: 'capCurrencyMismatchFor', gate: 'X20' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 0,
          currency: 'USD',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_BAD_ID),
          source: 'involve',
          offer_id: 0,
          merchant_id: 52000,
          offer_name: 'Zero Offer Id',
          currency: 'THB',
          max_cap: 300,
          cap_currency: 'THB',
        }),
    );

    recordStep(
      '68-report-held-email-done-skips-even-if-mark-cleared',
      { fn: 'reportHeldCapCurrencies', gate: 'X29' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(EMAIL_DONE_ROW))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await pool.query(
          `UPDATE offers SET partner_currency_held = partner_currency_held - 'reported_at' WHERE id = $1`,
          [EMAIL_DONE_ROW],
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(EMAIL_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(EMAIL_DONE_ROW),
          source: 'optimise',
          offer_id: 5304,
          merchant_id: 53040,
          offer_name: 'Email Already Sent Cleared',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            reported_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '69-settle-held-write-skips-when-stored-currency-changed',
      { fn: 'settleCapCurrency', gate: 'B11' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        await pool.query(`UPDATE offers SET currency = 'USD' WHERE id = $1`, [
          CAPPED,
        ]);
        await settleCapCurrency(catalogue, plan, before, held);
        return { held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Currency Changed',
          currency: 'THB',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '70-upsert-with-cap-plan-deleted-after-read',
      { fn: 'withCapCurrencyPlan', gate: 'B21' },
      async () => {
        const before = (await readOffer(UPSERT_CAP))!;
        const upd = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: { merchant_id: 51060, offer_name: 'Upsert Reborn' },
        };
        const plan = planCapCurrencyWrite('on', before, upd.$set);
        await pool.query(`DELETE FROM offers WHERE id = $1`, [UPSERT_CAP]);
        const planned = withCapCurrencyPlan(upd, plan);
        await upsertOfferWithPlan('optimise', 5106, planned, UPSERT_CAP);
        return { after: await readOffer(UPSERT_CAP) };
      },
      () =>
        seedOffer({
          _id: oid(UPSERT_CAP),
          source: 'optimise',
          offer_id: 5106,
          merchant_id: 51060,
          offer_name: 'Upsert Reborn',
          currency: 'THB',
          max_cap: 500,
        }),
    );

    recordStep(
      '71-report-held-claim-skips-when-held-currency-changed',
      { fn: 'reportHeldCapCurrencies', gate: 'D07' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await pool.query(
          `UPDATE offers SET partner_currency_held = jsonb_set(partner_currency_held, '{currency}', '"MYR"') WHERE id = $1`,
          [CAPPED],
        );
        await reportHeld(held, 'sent');
        return {
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(CAPPED)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Held Currency Changed',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '72-hide-missing-rows-without-liveness-fields',
      {
        fn: 'hideProgrammesMissingFromFeed',
        missing: [
          'partner_availability',
          'disabled',
          'status',
          'cashback_allowed',
        ],
      },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await hideProgrammesMissingFromFeed({
          catalogue,
          filter: { source: 'optimise', offer_id: { $nin: [3001] } },
          patch,
          actor: ACTOR,
          now: new Date(),
        });
        return {
          hidden: pinnedHiddenRows(hidden),
          marks: {
            noAvailability: await hiddenMark(OPT_NO_AVAILABILITY),
            noAvailabilityOff: await hiddenMark(OPT_NO_AVAILABILITY_OFF),
            noDisabled: await hiddenMark(OPT_NO_DISABLED),
            noStatus: await hiddenMark(OPT_NO_STATUS),
            noCashbackAnswer: await hiddenMark(OPT_NO_CASHBACK),
          },
        };
      },
      async () => {
        await seedRawOffer({
          _id: oid(OPT_NO_AVAILABILITY),
          source: 'optimise',
          offer_id: 2101,
          merchant_id: 21010,
          offer_name: 'No Availability Live',
          status: 'approved',
          disabled: false,
          cashback_allowed: true,
        });
        await seedRawOffer({
          _id: oid(OPT_NO_AVAILABILITY_OFF),
          source: 'optimise',
          offer_id: 2102,
          merchant_id: 21020,
          offer_name: 'No Availability Switched Off',
          status: 'approved',
          disabled: true,
          cashback_allowed: true,
        });
        await seedRawOffer({
          _id: oid(OPT_NO_DISABLED),
          source: 'optimise',
          offer_id: 2103,
          merchant_id: 21030,
          offer_name: 'No Disabled Field',
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        });
        await seedRawOffer({
          _id: oid(OPT_NO_STATUS),
          source: 'optimise',
          offer_id: 2104,
          merchant_id: 21040,
          offer_name: 'No Status Field',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        });
        await seedRawOffer({
          _id: oid(OPT_NO_CASHBACK),
          source: 'optimise',
          offer_id: 2105,
          merchant_id: 21050,
          offer_name: 'No Cashback Answer',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
        });
      },
    );

    recordStep(
      '73-settle-uncapped-without-cap-fields',
      {
        fn: 'settleCapCurrency',
        capped: false,
        missing: ['max_cap', 'upsize_max_cap'],
      },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(UNCAPPED_NO_CAPS))!;
        const patch = await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return { patch, held, after: await readOffer(UNCAPPED_NO_CAPS) };
      },
      async () => {
        await seedRawOffer({
          _id: oid(DECOY_CAS_NO_CAPS),
          source: 'optimise',
          offer_id: 5906,
          merchant_id: 59060,
          offer_name: 'Decoy Uncapped No Cap Fields',
          currency: 'USD',
        });
        await seedRawOffer({
          _id: oid(UNCAPPED_NO_CAPS),
          source: 'optimise',
          offer_id: 5109,
          merchant_id: 51090,
          offer_name: 'Uncapped No Cap Fields',
          currency: 'THB',
        });
      },
    );

    recordStep(
      '74-settle-capped-without-currency-records-held',
      { fn: 'settleCapCurrency', capped: true, missing: ['currency'] },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await readOffer(CAPPED_NO_CURRENCY))!;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return { held, after: await readOffer(CAPPED_NO_CURRENCY) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedRawOffer({
          _id: oid(DECOY_HELD_NO_CURRENCY),
          source: 'optimise',
          offer_id: 5907,
          merchant_id: 59070,
          offer_name: 'Decoy Held Write No Currency',
          max_cap: 500,
          cap_currency: 'THB',
        });
        await seedRawOffer({
          _id: oid(CAPPED_NO_CURRENCY),
          source: 'optimise',
          offer_id: 5110,
          merchant_id: 51100,
          offer_name: 'Capped No Currency',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '75-upsert-with-cap-plan-matched-row-without-currency',
      { fn: 'withCapCurrencyPlan', upsert: 'capped', missing: ['currency'] },
      async () => {
        const before = (await readOffer(UPSERT_NO_CURRENCY))!;
        const upd = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: { merchant_id: 780, offer_name: 'Upsert No Currency' },
        };
        const plan = planCapCurrencyWrite('on', before, upd.$set);
        const planned = withCapCurrencyPlan(upd, plan);
        await upsertOfferWithPlan(
          'optimise',
          5111,
          planned,
          UPSERT_NO_CURRENCY,
        );
        return { plan, after: await readOffer(UPSERT_NO_CURRENCY) };
      },
      () =>
        seedRawOffer({
          _id: oid(UPSERT_NO_CURRENCY),
          source: 'optimise',
          offer_id: 5111,
          merchant_id: 51110,
          offer_name: 'Upsert No Currency',
          max_cap: 500,
        }),
    );
  },
);

const MONGOOSE_DEFAULTS = new Set([
  'is_require_approval',
  'tracking_period_mode',
  'flow_type',
  'marketplace_store_offer',
  'extra_point',
  'partner_last_sync_state',
  'is_global',
  'is_platform',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
]);

function normalizeOfferSnapshots(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeOfferSnapshots);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const isOffer = Boolean(obj._id && obj.offer_id !== undefined);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (
        (obj._id !== undefined &&
          (k === '__v' || k === 'createdAt' || k === 'updatedAt')) ||
        (isOffer && k === 'seq')
      ) {
        continue;
      }
      if (isOffer) {
        if (v === null || (Array.isArray(v) && v.length === 0)) continue;
        if (
          MONGOOSE_DEFAULTS.has(k) &&
          (v === 0 ||
            v === 1 ||
            v === false ||
            v === true ||
            v === 'auto' ||
            v === 'three_step' ||
            v === 'never' ||
            v === 'approved' ||
            v === 'available' ||
            v === 'unknown')
        ) {
          continue;
        }
      }
      out[k] = normalizeOfferSnapshots(v);
    }
    return out;
  }
  return value;
}
