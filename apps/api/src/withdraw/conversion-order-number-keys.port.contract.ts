import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  runOrderNumberKeysBackfill,
  type OrderNumberKeysBackfillRow,
} from './conversion-order-number-keys';
import type { OrderNumberKeysBackfillConversionModel } from './conversion-order-number-keys.mongo.adapter';
import type { ConversionOrderNumberKeysPort } from './conversion-order-number-keys.port';

type Row = Record<string, unknown>;

/** The find commands the store was sent since the last reset. */
export type SentOrderNumberKeysFind = { projection: unknown; sort: unknown };

export type ConversionOrderNumberKeysContractSetup = {
  /** The port over the conversions collection. */
  port(): ConversionOrderNumberKeysPort;
  /** The port over a store that fails every read and refuses every write. */
  brokenPort(): ConversionOrderNumberKeysPort;
  /**
   * The port over the conversions collection, whose read cursor hands over
   * the first `rows` stored rows and then rejects with `error` on the next
   * step (build it with `modelWhoseCursorFailsAfter`). Writes go to the
   * store as usual.
   */
  portWhoseReadFailsAfter(
    rows: number,
    error: Error,
  ): ConversionOrderNumberKeysPort;
  /** Empties the collection, accepts every write and forgets sent commands. */
  reset(): Promise<void>;
  /** Stores the rows as given, in order, with no cast. */
  seed(rows: Row[]): Promise<void>;
  /** Every stored row, whole and uncast, in `_id` order. */
  stored(): Promise<Row[]>;
  /** Another writer (the ingest) keys the row, outside the port. */
  keyMeanwhile(id: Types.ObjectId, keys: string[]): Promise<void>;
  /** From now on the store refuses any write that keys this row. */
  refuseKeyWrites(id: Types.ObjectId): Promise<void>;
  /** The find commands the store received since the last reset. */
  sentFinds(): SentOrderNumberKeysFind[];
};

/**
 * The model, with its read cursor failing late: the cursor hands over the
 * first `rows` rows the store reads, then rejects with `error` before the
 * next row is handed over (and closes the store cursor). Every call still
 * reaches the model with the adapter's own arguments.
 *
 * The failure is injected at the cursor, not by the server: MongoDB answers
 * the first batch (up to 101 rows) whole, so a read can fail only on a later
 * batch. The rows before the failure are the store's own.
 */
export function modelWhoseCursorFailsAfter(
  model: OrderNumberKeysBackfillConversionModel,
  rows: number,
  error: Error,
): OrderNumberKeysBackfillConversionModel {
  return {
    find: (filter, projection) => ({
      lean: () => ({
        cursor: () =>
          (async function* () {
            let handed = 0;
            for await (const row of model
              .find(filter, projection)
              .lean()
              .cursor()) {
              if (handed === rows) throw error;
              handed += 1;
              yield row;
            }
          })(),
      }),
    }),
    updateOne: (...args) => model.updateOne(...args),
  };
}

const STORED_AT = new Date('2026-11-01T05:00:00.000Z');

const LAZADA = new Types.ObjectId('6405340c00000000000000b1');
const OPTIMISE = new Types.ObjectId('6405340c00000000000000b2');
const NO_ORDER = new Types.ObjectId('6405340c00000000000000b3');
const KEYED_EMPTY = new Types.ObjectId('6405340c00000000000000b4');
const KEYED_NULL = new Types.ObjectId('6405340c00000000000000b5');
const KEYED = new Types.ObjectId('6405340c00000000000000b6');
const NOBODY = new Types.ObjectId('6405340c00000000000000bf');

/** A stored partner row, with the times a real write left on it. */
function conversion(_id: Types.ObjectId, fields: Row): Row {
  return { _id, ...fields, createdAt: STORED_AT, updatedAt: STORED_AT };
}

/**
 * Two unkeyed rows (one naming an order number, one naming none), an
 * unkeyed row with a Lazada order number first, and three keyed decoys: a
 * stored empty list, a stored null and stored keys. Each decoy names an order
 * number, so a widened filter would select it with keys.
 */
function world(): Row[] {
  return [
    conversion(LAZADA, {
      conversion_id: 340401,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'LZD-34C-B001',
      conversion_status: 'approved',
      payout: 12.5,
    }),
    conversion(OPTIMISE, {
      conversion_id: 340402,
      offer_name: 'Optimise shop',
      merchant_id: 501,
      adv_sub1: 'OPT-34C-B002',
      conversion_status: 'pending',
      payout: 4.25,
    }),
    conversion(NO_ORDER, {
      conversion_id: 340403,
      offer_name: 'Optimise shop',
      merchant_id: 501,
    }),
    conversion(KEYED_EMPTY, {
      conversion_id: 340404,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'LZD-34C-B004',
      order_number_keys: [],
    }),
    conversion(KEYED_NULL, {
      conversion_id: 340405,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'LZD-34C-B005',
      order_number_keys: null,
    }),
    conversion(KEYED, {
      conversion_id: 340406,
      offer_name: 'Lazada TH',
      merchant_id: 77,
      adv_sub2: 'LZD-34C-B006',
      order_number_keys: ['OLD-34C-B006'],
    }),
  ];
}

async function collect(
  rows: AsyncIterable<OrderNumberKeysBackfillRow>,
): Promise<OrderNumberKeysBackfillRow[]> {
  const seen: OrderNumberKeysBackfillRow[] = [];
  for await (const row of rows) seen.push(row);
  return seen;
}

function storedRow(rows: Row[], id: Types.ObjectId): Row | undefined {
  return rows.find((row) => String(row._id) === String(id));
}

/**
 * The shared contract of `ConversionOrderNumberKeysPort` (#6405 Part 34c),
 * run on the MongoDB adapter over in-memory collections in CI and over a
 * real replica set (`npm run test:mongo`). The backfill opens no
 * transaction, so no case aborts one.
 */
export function describeConversionOrderNumberKeysPortContract(
  label: string,
  makeSetup: () => ConversionOrderNumberKeysContractSetup,
): void {
  describe(`${label}: ConversionOrderNumberKeysPort contract`, () => {
    jest.setTimeout(60_000);
    const setup = makeSetup();

    beforeEach(async () => {
      await setup.reset();
      await setup.seed(world());
    });

    describe('unkeyedRows', () => {
      it('selects only the rows whose order_number_keys is absent: a stored empty list, a stored null and stored keys are keys', async () => {
        const rows = await collect(setup.port().unkeyedRows());
        expectPlainRow(rows);
        // Each row exactly as projected: a field the row does not store
        // stays absent (no null, no default), so the sparse rows pin it.
        expect(rows).toStrictEqual([
          {
            _id: LAZADA,
            conversion_id: 340401,
            merchant_id: 77,
            offer_name: 'Lazada TH',
            adv_sub2: 'LZD-34C-B001',
          },
          {
            _id: OPTIMISE,
            conversion_id: 340402,
            merchant_id: 501,
            offer_name: 'Optimise shop',
            adv_sub1: 'OPT-34C-B002',
          },
          {
            _id: NO_ORDER,
            conversion_id: 340403,
            merchant_id: 501,
            offer_name: 'Optimise shop',
          },
        ]);
      });

      it("answers each row's _id and order fields only, as stored", async () => {
        await setup.reset();
        const full = conversion(LAZADA, {
          conversion_id: 340411,
          provider_conversion_id: 'PRV-34C-B011',
          merchant_id: 77,
          offer_name: 'Lazada TH',
          adv_sub1: 'SUB1-34C-B011',
          adv_sub2: 'LZD-34C-B011',
          adv_sub3: 'SUB3-34C-B011',
          adv_sub4: ' sub4-34c-b011 ',
          adv_sub5: 'SUB5-34C-B011',
          quest_synthetic_reward: false,
          reward_idempotency_key: 'reward-one',
          quest_payout_key: 'quest-one',
          conversion_status: 'approved',
          payout: 12.5,
          currency: 'THB',
        });
        await setup.seed([full]);
        const rows = await collect(setup.port().unkeyedRows());
        // Plain rows first: a hydrated document in toStrictEqual throws a
        // TypeError or exhausts the Jest worker before any diff is printed.
        expectPlainRow(rows);
        expect(rows).toStrictEqual([
          {
            _id: LAZADA,
            conversion_id: 340411,
            provider_conversion_id: 'PRV-34C-B011',
            merchant_id: 77,
            offer_name: 'Lazada TH',
            adv_sub1: 'SUB1-34C-B011',
            adv_sub2: 'LZD-34C-B011',
            adv_sub3: 'SUB3-34C-B011',
            adv_sub4: ' sub4-34c-b011 ',
            adv_sub5: 'SUB5-34C-B011',
            quest_synthetic_reward: false,
            reward_idempotency_key: 'reward-one',
            quest_payout_key: 'quest-one',
          },
        ]);
      });

      it('sends one find, with _id first and then the order fields in their order, and no sort', async () => {
        // A recording compares parsed JSON, which ignores key order, so the
        // order the store receives is checked at the command boundary.
        await collect(setup.port().unkeyedRows());
        const finds = setup.sentFinds();
        expect(finds).toHaveLength(1);
        expect(JSON.stringify(finds[0].projection)).toBe(
          JSON.stringify({
            _id: 1,
            conversion_id: 1,
            provider_conversion_id: 1,
            merchant_id: 1,
            offer_name: 1,
            adv_sub1: 1,
            adv_sub2: 1,
            adv_sub3: 1,
            adv_sub4: 1,
            adv_sub5: 1,
            quest_synthetic_reward: 1,
            reward_idempotency_key: 1,
            quest_payout_key: 1,
          }),
        );
        expect(finds[0].sort).toBeUndefined();
      });

      it('selects nothing once every row is keyed', async () => {
        await setup.reset();
        await setup.seed(world().slice(3));
        const rows = await collect(setup.port().unkeyedRows());
        expectPlainRow(rows);
        expect(rows).toEqual([]);
      });

      it('rejects from the iteration when the store fails the read', async () => {
        await expect(
          collect(setup.brokenPort().unkeyedRows()),
        ).rejects.toBeDefined();
      });
    });

    describe('keyOnce', () => {
      it('keys the named unkeyed row and answers true, changing no other field (updatedAt included) and no other row', async () => {
        const before = await setup.stored();
        // OPTIMISE is the second unkeyed row: a write that lost its _id
        // clause would key LAZADA, the first. Three keys out of sorted order:
        // the stored list keeps every key, in the order sent.
        await expect(
          setup
            .port()
            .keyOnce(OPTIMISE, ['OPT-34C-B002', 'ZZ-34C-B002', 'AA-34C-B002']),
        ).resolves.toBe(true);
        const after = await setup.stored();
        expect(storedRow(after, OPTIMISE)).toEqual({
          ...storedRow(before, OPTIMISE),
          order_number_keys: ['OPT-34C-B002', 'ZZ-34C-B002', 'AA-34C-B002'],
        });
        expect(storedRow(after, OPTIMISE)?.updatedAt).toEqual(STORED_AT);
        expect(
          after.filter((row) => String(row._id) !== String(OPTIMISE)),
        ).toEqual(before.filter((row) => String(row._id) !== String(OPTIMISE)));
      });

      it('stores an empty list on a row that names no order number, and answers true', async () => {
        await expect(setup.port().keyOnce(NO_ORDER, [])).resolves.toBe(true);
        const after = await setup.stored();
        expect(storedRow(after, NO_ORDER)?.order_number_keys).toEqual([]);
        expect(storedRow(after, NO_ORDER)?.updatedAt).toEqual(STORED_AT);
      });

      it('answers false and keeps the stored keys when the row was keyed after it was read', async () => {
        const read = await collect(setup.port().unkeyedRows());
        expectPlainRow(read);
        const [first] = read;
        expect(String(first._id)).toBe(String(LAZADA));
        await setup.keyMeanwhile(LAZADA, ['LZD-34C-RIVAL']);
        const before = await setup.stored();
        await expect(
          setup.port().keyOnce(LAZADA, ['LZD-34C-B001']),
        ).resolves.toBe(false);
        // A stored empty list is a key too.
        await expect(
          setup.port().keyOnce(KEYED_EMPTY, ['LZD-34C-B004']),
        ).resolves.toBe(false);
        // So is a stored null: the guard is "absent", not "absent or null".
        await expect(
          setup.port().keyOnce(KEYED_NULL, ['LZD-34C-B005']),
        ).resolves.toBe(false);
        expect(await setup.stored()).toEqual(before);
        expect(storedRow(before, KEYED_NULL)).toHaveProperty(
          'order_number_keys',
          null,
        );
        expect(storedRow(before, LAZADA)?.order_number_keys).toEqual([
          'LZD-34C-RIVAL',
        ]);
      });

      it('answers false for an id no row has, and writes nothing', async () => {
        const before = await setup.stored();
        await expect(setup.port().keyOnce(NOBODY, ['X-34C'])).resolves.toBe(
          false,
        );
        expect(await setup.stored()).toEqual(before);
      });

      it('keys a row once when the same write is sent twice: true, then false (idempotency)', async () => {
        const port = setup.port();
        await expect(port.keyOnce(LAZADA, ['LZD-34C-B001'])).resolves.toBe(
          true,
        );
        const once = await setup.stored();
        await expect(port.keyOnce(LAZADA, ['LZD-34C-B001'])).resolves.toBe(
          false,
        );
        expect(await setup.stored()).toEqual(once);
      });

      it('two workers keying one row at once: one answers true, the other false, and the row keeps the winner keys (two-worker race)', async () => {
        const first = setup.port();
        const second = setup.port();
        // Warm the pool: two reads at once, so each worker has a connection.
        await Promise.all([
          collect(first.unkeyedRows()),
          collect(second.unkeyedRows()),
        ]);
        await setup.reset();
        const ids = Array.from(
          { length: 10 },
          (_, round) =>
            new Types.ObjectId(
              `6405340c00000000000001${round.toString(16).padStart(2, '0')}`,
            ),
        );
        await setup.seed(
          ids.map((id, round) =>
            conversion(id, {
              conversion_id: 340500 + round,
              offer_name: 'Lazada TH',
              merchant_id: 77,
              adv_sub2: `LZD-34C-R${round}`,
            }),
          ),
        );
        for (const [round, id] of ids.entries()) {
          const answers = await Promise.all([
            first.keyOnce(id, [`FIRST-${round}`]),
            second.keyOnce(id, [`SECOND-${round}`]),
          ]);
          expect([...answers].sort()).toEqual([false, true]);
          const winner = answers[0] ? `FIRST-${round}` : `SECOND-${round}`;
          const row = storedRow(await setup.stored(), id);
          expect(row?.order_number_keys).toEqual([winner]);
          expect(row?.updatedAt).toEqual(STORED_AT);
        }
      });

      it('rejects when the store refuses the write, and keys nothing', async () => {
        await setup.refuseKeyWrites(LAZADA);
        const before = await setup.stored();
        await expect(
          setup.port().keyOnce(LAZADA, ['LZD-34C-B001']),
        ).rejects.toMatchObject({ code: 121 });
        expect(await setup.stored()).toEqual(before);
      });

      it('rejects when the store fails', async () => {
        await expect(
          setup.brokenPort().keyOnce(LAZADA, ['LZD-34C-B001']),
        ).rejects.toBeDefined();
      });
    });

    describe('runOrderNumberKeysBackfill over the port', () => {
      it('a dry run reads every unkeyed row, writes nothing and counts what it would key', async () => {
        const before = await setup.stored();
        await expect(
          runOrderNumberKeysBackfill({ port: setup.port() }, { apply: false }),
        ).resolves.toEqual({
          mode: 'dry_run',
          scanned: 3,
          keyed: 2,
          keyed_empty: 1,
          skipped_changed: 0,
          errors: 0,
        });
        expect(await setup.stored()).toEqual(before);
      });

      it('apply keys each unkeyed row once with updatedAt kept, and a second run selects nothing', async () => {
        const before = await setup.stored();
        await expect(
          runOrderNumberKeysBackfill({ port: setup.port() }, { apply: true }),
        ).resolves.toEqual({
          mode: 'apply',
          scanned: 3,
          keyed: 2,
          keyed_empty: 1,
          skipped_changed: 0,
          errors: 0,
        });
        const after = await setup.stored();
        const keys: Record<string, string[]> = {
          [String(LAZADA)]: ['LZD-34C-B001'],
          [String(OPTIMISE)]: ['OPT-34C-B002'],
          [String(NO_ORDER)]: [],
        };
        expect(after).toEqual(
          before.map((row) =>
            keys[String(row._id)]
              ? { ...row, order_number_keys: keys[String(row._id)] }
              : row,
          ),
        );
        await expect(
          runOrderNumberKeysBackfill({ port: setup.port() }, { apply: true }),
        ).resolves.toMatchObject({ scanned: 0, keyed: 0, keyed_empty: 0 });
      });

      it('a refused write is counted and the run goes on to the next row', async () => {
        await setup.refuseKeyWrites(OPTIMISE);
        await expect(
          runOrderNumberKeysBackfill({ port: setup.port() }, { apply: true }),
        ).resolves.toEqual({
          mode: 'apply',
          scanned: 3,
          keyed: 1,
          keyed_empty: 1,
          skipped_changed: 0,
          errors: 1,
        });
        const after = await setup.stored();
        expect(storedRow(after, OPTIMISE)).not.toHaveProperty(
          'order_number_keys',
        );
        expect(storedRow(after, NO_ORDER)?.order_number_keys).toEqual([]);
      });

      it('a read the store fails ends the run with its error, uncounted', async () => {
        await expect(
          runOrderNumberKeysBackfill(
            { port: setup.brokenPort() },
            { apply: true },
          ),
        ).rejects.toBeDefined();
      });

      it('a read that fails after a row was handed over ends the run with that error; the row already keyed stays keyed and the later rows stay unkeyed', async () => {
        const before = await setup.stored();
        const failure = Object.assign(
          new Error('the conversions cursor failed after the first row'),
          { code: 43 },
        );
        await expect(
          runOrderNumberKeysBackfill(
            { port: setup.portWhoseReadFailsAfter(1, failure) },
            { apply: true },
          ),
        ).rejects.toBe(failure);
        const after = await setup.stored();
        // LAZADA, the first row, was keyed before the read failed (with
        // updatedAt kept); OPTIMISE and NO_ORDER were never handed over.
        expect(after).toEqual(
          before.map((row) =>
            String(row._id) === String(LAZADA)
              ? { ...row, order_number_keys: ['LZD-34C-B001'] }
              : row,
          ),
        );
        expect(storedRow(after, OPTIMISE)).not.toHaveProperty(
          'order_number_keys',
        );
        expect(storedRow(after, NO_ORDER)).not.toHaveProperty(
          'order_number_keys',
        );
      });
    });
  });
}
