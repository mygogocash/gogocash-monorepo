import { Types } from 'mongoose';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import {
  TRACKING_TEST_ORDER_PLATFORMS,
  TRACKING_TEST_ORDER_RESULTS,
} from './schemas/tracking-test-order.schema';
import type {
  TrackingTestOrderResultUpdate,
  TrackingTestOrdersPort,
} from './tracking-test-orders.port';

/**
 * The contract every `TrackingTestOrdersPort` adapter keeps (#6767; scaffold written by the
 * stage-1 codemod, finished by hand). The fake store runs it in CI
 * (`tracking-test-orders.port.contract.fake.spec.ts`); a real replica set runs it with
 * `npm run test:mongo` (`tracking-test-orders.port.contract.mongo.spec.ts`), which also
 * pins the time limit and the schema's validators, since the fake models neither. Data is
 * synthetic.
 *
 * The codemod wrote the limit + 1 rows, the sort order, the decoy for the id
 * and the database failure; the rest was written by hand.
 */
export interface TrackingTestOrdersContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): TrackingTestOrdersPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Every row, read outside the port, without `__v`. */
  stored(): Promise<Row[]>;
  /** Writes rows exactly as given, outside the port. */
  store(...rows: Row[]): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): TrackingTestOrdersPort;
}

type Row = Record<string, unknown>;

/** A synthetic TrackingTestOrder row with every required field. */
function trackingTestOrderRow(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    tested_at: new Date('2026-01-01T00:00:00.000Z'),
    platform: TRACKING_TEST_ORDER_PLATFORMS[0],
    app_version: 'app_version-1',
    shop_name: 'shop_name-1',
    result: TRACKING_TEST_ORDER_RESULTS[0],
    recorded_by_id: 'recorded_by_id-1',
    recorded_by_label: 'recorded_by_label-1',
    ...overrides,
  };
}

const idsOf = (rows: unknown): string[] =>
  (rows as Row[]).map((row) => String(row._id));

const hexId = (n: number) =>
  `65a1000000000000000000${String(n).padStart(2, '0')}`;
const idAt = (n: number) => new Types.ObjectId(hexId(n));

/** Every field of a stored row, with the id as the port answers it. */
const asAnswered = (row: Row): Row => ({
  ...row,
  _id: (row._id as Types.ObjectId).toHexString(),
});

/** Every optional field set, so a field the adapter drops shows. */
const FULL_ROW = {
  _id: idAt(1),
  tested_at: new Date('2026-11-12T03:00:00.000Z'),
  platform: 'ios',
  app_version: '1.0.13 (52)',
  device: 'Synthetic Phone',
  shop_name: 'Synthetic Shop',
  offer_id: 42,
  order_number: 'ORD-1',
  result: 'tracked',
  conversion_id: '123456',
  note: 'seen in the app',
  recorded_by_id: 'admin-1',
  recorded_by_label: 'Ops One',
  result_updated_at: new Date('2026-11-13T03:00:00.000Z'),
  result_updated_by_id: 'admin-2',
  result_updated_by_label: 'Ops Two',
  createdAt: new Date('2026-11-12T04:00:00.000Z'),
  updatedAt: new Date('2026-11-13T03:00:00.000Z'),
};

const CHANGE: TrackingTestOrderResultUpdate = {
  result: 'not_tracked',
  updatedAt: new Date('2026-11-15T05:00:00.000Z'),
  updatedById: 'admin-3',
  updatedByLabel: 'Ops Three',
};

export function describeTrackingTestOrdersPortContract(
  name: string,
  harness: () => TrackingTestOrdersContractHarness,
): void {
  describe(`TrackingTestOrdersPort contract: ${name}`, () => {
    let h: TrackingTestOrdersContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('list', () => {
      it('answers no rows for an empty store', async () => {
        await expect(h.port().list(10)).resolves.toEqual([]);
      });

      it('answers every field as stored, the id as 24 hex characters, as plain rows', async () => {
        await h.store(FULL_ROW);
        const rows = await h.port().list(10);
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], Object.keys(FULL_ROW));
        expect(rows[0]).toEqual(asAnswered(FULL_ROW));
      });

      it('answers at most 2 rows when 3 match', async () => {
        for (let i = 0; i < 3; i += 1) await h.store(trackingTestOrderRow());
        const rows = await h.port().list(2);
        expect(rows).toHaveLength(2);
      });

      it('orders by tested_at descending', async () => {
        const low = trackingTestOrderRow({
          tested_at: new Date('2026-01-01T00:00:00.000Z'),
        });
        const high = trackingTestOrderRow({
          tested_at: new Date('2026-01-02T00:00:00.000Z'),
        });
        await h.store(low, high);
        const rows = await h.port().list(10);
        expect(idsOf(rows)).toEqual([String(high._id), String(low._id)]);
      });

      it('then the id descending when tested_at ties, for two tie sets stored out of order', async () => {
        const older = new Date('2026-01-01T00:00:00.000Z');
        const newer = new Date('2026-01-02T00:00:00.000Z');
        // Neither the stored order nor ascending ids matches the answer.
        for (const [n, at] of [
          [2, older],
          [5, newer],
          [1, older],
          [6, newer],
          [3, older],
          [4, newer],
        ] as const) {
          await h.store(trackingTestOrderRow({ _id: idAt(n), tested_at: at }));
        }
        const rows = await h.port().list(10);
        expect(idsOf(rows)).toEqual([6, 5, 4, 3, 2, 1].map(hexId));
      });
    });

    describe('record', () => {
      it('stores the row and answers it with a new hex id, the store times and the default result', async () => {
        const doc = {
          tested_at: new Date('2026-11-14T09:15:00.000Z'),
          platform: 'android',
          app_version: '1.0.13',
          shop_name: 'Synthetic Shopee',
          recorded_by_id: 'admin-1',
          recorded_by_label: 'Ops One',
        };
        const row = await h.port().record(doc);
        expectPlainRow(row);
        expect(row._id).toMatch(/^[0-9a-f]{24}$/);
        expect(row).toMatchObject({ ...doc, result: 'waiting' });
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.updatedAt).toBeInstanceOf(Date);
        const stored = await h.stored();
        expect(stored).toHaveLength(1);
        expect(asAnswered(stored[0])).toEqual(row);
      });

      it('keeps every optional field it is given', async () => {
        const { _id: _omit, createdAt: _c, updatedAt: _u, ...doc } = FULL_ROW;
        const row = await h.port().record(doc);
        expect(row).toMatchObject(doc);
        const stored = await h.stored();
        expect(stored[0]).toMatchObject(doc);
      });
    });

    describe('updateResult', () => {
      it('excludes a row that differs only in _id', async () => {
        const target = trackingTestOrderRow({ _id: idAt(1) });
        const decoy = trackingTestOrderRow({ _id: idAt(2) });
        await h.store(target, decoy);
        await h.port().updateResult(hexId(1), CHANGE);
        const after = await h.stored();
        expect(
          after.find((row) => String(row._id) === String(decoy._id)),
        ).toEqual(decoy);
      });

      it('sets the result, who set it and when, the link and the note, and answers the row after the write', async () => {
        await h.store(FULL_ROW);
        const row = await h.port().updateResult(hexId(1), {
          ...CHANGE,
          conversionId: '777',
          note: 'a new note',
        });
        expectPlainRow(row);
        const expected = {
          result: 'not_tracked',
          result_updated_at: CHANGE.updatedAt,
          result_updated_by_id: 'admin-3',
          result_updated_by_label: 'Ops Three',
          conversion_id: '777',
          note: 'a new note',
        };
        expect(row).toMatchObject({ ...expected, _id: hexId(1) });
        expect(row?.shop_name).toBe(FULL_ROW.shop_name);
        const [stored] = await h.stored();
        expect(stored).toMatchObject({
          ...expected,
          shop_name: FULL_ROW.shop_name,
          recorded_by_id: FULL_ROW.recorded_by_id,
        });
      });

      it('removes the stored link for a null conversion id', async () => {
        await h.store(FULL_ROW);
        const row = await h.port().updateResult(hexId(1), {
          ...CHANGE,
          conversionId: null,
        });
        expect(row).not.toHaveProperty('conversion_id');
        const [stored] = await h.stored();
        expect(stored).not.toHaveProperty('conversion_id');
        expect(stored.note).toBe(FULL_ROW.note);
      });

      it('leaves the stored link and note when the change has none, or an empty one', async () => {
        await h.store(FULL_ROW);
        await h.port().updateResult(hexId(1), CHANGE);
        await h.port().updateResult(hexId(1), {
          ...CHANGE,
          conversionId: '',
          note: '',
        });
        const [stored] = await h.stored();
        expect(stored.conversion_id).toBe(FULL_ROW.conversion_id);
        expect(stored.note).toBe(FULL_ROW.note);
        expect(stored.result).toBe('not_tracked');
      });

      it('answers null and writes nothing when no row has the id', async () => {
        await h.store(FULL_ROW);
        await expect(
          h.port().updateResult(hexId(9), CHANGE),
        ).resolves.toBeNull();
        expect(await h.stored()).toEqual([FULL_ROW]);
      });
    });

    describe('a database failure', () => {
      it('makes every method throw, never an empty or zero answer', async () => {
        const broken = h.brokenPort();
        await expect(broken.list(10)).rejects.toThrow();
        await expect(
          broken.record(
            (() => {
              const { _id: _omit, ...rest } = trackingTestOrderRow();
              return rest;
            })(),
          ),
        ).rejects.toThrow();
        await expect(broken.updateResult(hexId(1), CHANGE)).rejects.toThrow();
      });
    });
  });
}
