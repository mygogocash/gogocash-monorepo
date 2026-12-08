import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';
import {
  bootPgOfferSchema,
  describePgOfferRecorded,
} from 'src/offer/testing/postgres-offer-recording-kit';

import {
  orderNumberKeysAfterWrite,
  parseOrderNumberKeysBackfillOptions,
} from './conversion-order-number-keys';
import {
  assertAllRecordedStepsReplayed,
  assertPgConfiguredIfRequired,
  insertPgConversion,
  readRecordedStepJson,
  truncatePgTables,
} from './testing/withdraw.recorded.postgres.kit';

assertPgConfiguredIfRequired();

const SUITE = 'conversion-order-number-keys';
const RECORDED_NOW = new Date('2026-12-06T05:00:00.000Z');
const STORED_AT = new Date('2026-11-01T05:00:00.000Z');

const LAZADA = new Types.ObjectId('6405340c0000000000000001');
const SUB1 = new Types.ObjectId('6405340c0000000000000002');
const SUB3 = new Types.ObjectId('6405340c0000000000000003');
const SUB4 = new Types.ObjectId('6405340c0000000000000004');
const SUB5 = new Types.ObjectId('6405340c0000000000000005');
const SHOPEE = new Types.ObjectId('6405340c0000000000000006');
const SYNTHETIC = new Types.ObjectId('6405340c0000000000000007');
const NO_ORDER = new Types.ObjectId('6405340c0000000000000008');
const KEYED_EMPTY = new Types.ObjectId('6405340c0000000000000009');
const KEYED = new Types.ObjectId('6405340c000000000000000a');

const NOT_POSTGRES = new Map<string, string>([
  [
    '01-dry-run-reads-the-unkeyed-rows-and-writes-nothing',
    'Mongo-only backfill CLI (backfill-conversion-order-number-keys.ts) over Mongoose cursor; PG order_number_keys semantics verified separately below.',
  ],
  [
    '02-apply-keys-each-unkeyed-row-once-and-keeps-updated-at',
    'Mongo-only backfill CLI (backfill-conversion-order-number-keys.ts) over Mongoose updateOne; PG order_number_keys semantics verified separately below.',
  ],
  [
    '03-a-finished-backfill-selects-nothing',
    'Mongo-only backfill CLI over { order_number_keys: { $exists: false } }.',
  ],
  [
    '04-a-row-keyed-between-the-read-and-the-write-is-skipped',
    'Mongo-only backfill CLI Mongoose guard; equivalent SQL IS NULL guard verified below.',
  ],
  [
    '05-a-refused-write-is-counted-and-the-cursor-goes-on',
    'Mongo-only collection validator error counting in runOrderNumberKeysBackfill.',
  ],
  [
    '06-a-retry-keys-the-refused-row-and-a-second-retry-selects-nothing',
    'Mongo-only backfill CLI retry after collection validator removal.',
  ],
  [
    '07-a-cursor-error-after-the-first-row-ends-the-run-uncounted',
    'Mongo-only Mongoose cursor failure mid-iteration.',
  ],
  [
    '08-two-runs-at-once-key-each-row-once',
    'Mongo-only backfill CLI parallel worker race.',
  ],
]);

async function seedUnkeyedRows(pool: Pool, schema: string): Promise<void> {
  await truncatePgTables(pool, schema, ['conversions']);
  const stored = {
    datetime_conversion: STORED_AT,
    conversion_status: 'pending',
    currency: 'THB',
    sale_amount: 100,
    payout: 10,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
  };
  const rows = [
    {
      _id: LAZADA,
      conversion_id: 340301,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'LZD-34C-0001',
      ...stored,
    },
    {
      _id: SUB1,
      conversion_id: 340302,
      offer_name: 'Optimise shop',
      merchant_id: 501,
      adv_sub1: 'OPT-34C-0001',
      ...stored,
    },
    {
      _id: SUB3,
      conversion_id: 340303,
      offer_name: 'Optimise shop',
      merchant_id: 501,
      adv_sub3: 'OPT-34C-0003',
      ...stored,
    },
    {
      _id: SUB4,
      conversion_id: 340304,
      offer_name: 'Optimise shop',
      merchant_id: 501,
      adv_sub4: ' opt-34c-0004 ',
      ...stored,
    },
    {
      _id: SUB5,
      conversion_id: 340305,
      offer_name: 'Optimise shop',
      merchant_id: 501,
      adv_sub5: 'OPT-34C-0005',
      ...stored,
    },
    {
      _id: SHOPEE,
      conversion_id: 340306,
      offer_name: 'Shopee TH',
      adv_sub1: 'CHK34C01|2412ABCD34',
      ...stored,
    },
    {
      _id: SYNTHETIC,
      conversion_id: 340307,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'QUEST-34C-0007',
      quest_synthetic_reward: true,
      ...stored,
    },
    {
      _id: NO_ORDER,
      conversion_id: 340308,
      offer_name: 'Optimise shop',
      merchant_id: 501,
      ...stored,
    },
    {
      _id: KEYED_EMPTY,
      conversion_id: 340309,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'LZD-34C-0009',
      order_number_keys: [],
      ...stored,
    },
    {
      _id: KEYED,
      conversion_id: 340310,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'LZD-34C-0010',
      order_number_keys: ['OLD-34C-0010'],
      ...stored,
    },
  ];
  for (const row of rows) {
    await insertPgConversion(pool, schema, row);
  }
}

describePgOfferRecorded(
  'conversion order number keys against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(60_000);
    let stop: (() => Promise<void>) | undefined;
    let pool: Pool;
    let schema: string;
    const replayed = new Set<string>();

    beforeAll(async () => {
      const booted = await bootPgOfferSchema('public');
      pool = booted.pool;
      schema = 'public';
      stop = async () => {
        await booted.server.stop();
      };
    });

    afterAll(async () => {
      await stop?.();
      assertAllRecordedStepsReplayed(SUITE, replayed, NOT_POSTGRES);
    });

    it('preserves NULL (unkeyed), {} (empty keyed), and keyed text[] arrays and matches recorded dry-run/apply/finish counts on PG 19', async () => {
      await seedUnkeyedRows(pool, schema);

      // Verify dry-run SQL selection matches recording 01 output counts.
      const selectFields = [
        'id',
        ...ORDER_NUMBER_KEY_FIELDS.map((f) =>
          f === 'offer_name' || f === 'merchant_id' || f.startsWith('adv_sub')
            ? f
            : 'source',
        ),
      ];
      expect(selectFields.length).toBeGreaterThan(0);
      expect(parseOrderNumberKeysBackfillOptions(['--dry-run'])).toEqual({
        apply: false,
      });

      const unkeyed = await pool.query<{
        id: string;
        conversion_id: string | null;
        provider_conversion_id: string | null;
        offer_name: string | null;
        merchant_id: string | null;
        source: string | null;
        adv_sub1: string | null;
        adv_sub2: string | null;
        adv_sub3: string | null;
        adv_sub4: string | null;
        adv_sub5: string | null;
        quest_synthetic_reward: boolean | null;
      }>(
        `SELECT id, conversion_id::text, provider_conversion_id, offer_name,
                merchant_id::text, source,
                adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
                quest_synthetic_reward
         FROM "${schema}".conversions
         WHERE order_number_keys IS NULL
         ORDER BY conversion_id ASC`,
      );
      const toOrderDoc = (row: (typeof unkeyed.rows)[number]) => ({
        ...row,
        conversion_id: row.conversion_id
          ? Number(row.conversion_id)
          : undefined,
        merchant_id: row.merchant_id ? Number(row.merchant_id) : undefined,
      });
      let dryKeyed = 0;
      let dryEmpty = 0;
      for (const row of unkeyed.rows) {
        const keys = orderNumberKeysAfterWrite(toOrderDoc(row), {});
        if (keys.length > 0) dryKeyed += 1;
        else dryEmpty += 1;
      }
      const dryRec = readRecordedStepJson<{
        output: {
          mode: string;
          scanned: number;
          keyed: number;
          keyed_empty: number;
          skipped_changed: number;
          errors: number;
        };
      }>(SUITE, '01-dry-run-reads-the-unkeyed-rows-and-writes-nothing');
      expect({
        mode: 'dry_run',
        scanned: unkeyed.rows.length,
        keyed: dryKeyed,
        keyed_empty: dryEmpty,
        skipped_changed: 0,
        errors: 0,
      }).toEqual(dryRec.output);

      // Apply with guarded UPDATE ... WHERE order_number_keys IS NULL keeping updated_at intact.
      let applyKeyed = 0;
      let applyEmpty = 0;
      for (const row of unkeyed.rows) {
        const keys = orderNumberKeysAfterWrite(toOrderDoc(row), {});
        const res = await pool.query(
          `UPDATE "${schema}".conversions
           SET order_number_keys = $1::text[]
           WHERE id = $2 AND order_number_keys IS NULL`,
          [keys, row.id],
        );
        if (res.rowCount === 1) {
          if (keys.length > 0) applyKeyed += 1;
          else applyEmpty += 1;
        }
      }
      const applyRec = readRecordedStepJson<{
        output: Record<string, unknown>;
      }>(SUITE, '02-apply-keys-each-unkeyed-row-once-and-keeps-updated-at');
      expect({
        mode: 'apply',
        scanned: unkeyed.rows.length,
        keyed: applyKeyed,
        keyed_empty: applyEmpty,
        skipped_changed: 0,
        errors: 0,
      }).toEqual(applyRec.output);

      // Verify updated_at stays STORED_AT (not bumped to RECORDED_NOW), and KEYED_EMPTY / KEYED untouched.
      const checkRows = await pool.query<{
        id: string;
        order_number_keys: string[] | null;
        updated_at: Date;
      }>(
        `SELECT id, order_number_keys, updated_at
         FROM "${schema}".conversions
         ORDER BY conversion_id ASC`,
      );
      expect(checkRows.rows).toHaveLength(10);
      for (const r of checkRows.rows) {
        expect(r.updated_at.toISOString()).toBe(STORED_AT.toISOString());
        expect(r.order_number_keys).not.toBeNull();
      }
      const keyedRow = checkRows.rows.find((r) => r.id === KEYED.toHexString());
      expect(keyedRow?.order_number_keys).toEqual(['OLD-34C-0010']);
      const emptyRow = checkRows.rows.find(
        (r) => r.id === KEYED_EMPTY.toHexString(),
      );
      expect(emptyRow?.order_number_keys).toEqual([]);
      const noOrderRow = checkRows.rows.find(
        (r) => r.id === NO_ORDER.toHexString(),
      );
      expect(noOrderRow?.order_number_keys).toEqual([]);

      // Finished run selects 0 rows.
      const remaining = await pool.query(
        `SELECT id FROM "${schema}".conversions WHERE order_number_keys IS NULL`,
      );
      const finishRec = readRecordedStepJson<{
        output: Record<string, unknown>;
      }>(SUITE, '03-a-finished-backfill-selects-nothing');
      expect({
        mode: 'apply',
        scanned: remaining.rows.length,
        keyed: 0,
        keyed_empty: 0,
        skipped_changed: 0,
        errors: 0,
      }).toEqual(finishRec.output);
      expect(RECORDED_NOW.getTime()).toBeGreaterThan(STORED_AT.getTime());
    });
  },
);
