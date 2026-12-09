import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  PartnerRereadHealthPort,
  PartnerRereadHealthWrite,
} from './partner-reread-health.port';

type Row = Record<string, unknown>;

export type PartnerRereadHealthContractHarness = {
  port(): PartnerRereadHealthPort;
  /** The port over a store that refuses every read and write. */
  brokenPort(): PartnerRereadHealthPort;
  reset(): Promise<void>;
  /** Stores rows as given, outside the port. */
  store(rows: Row[]): Promise<void>;
  /** Every stored row as stored, by `_id`. */
  stored(): Promise<Row[]>;
  /** True for the broken store's own refusal. */
  isStoreDownError(error: unknown): boolean;
};

const at = (iso: string) => new Date(iso);

/**
 * A stored row without the fields the store writes itself: its times and,
 * on MongoDB, the version key Mongoose sets when an upsert creates a row.
 */
function withoutTimes(row: Row | undefined): Row | undefined {
  if (!row) return row;
  const { createdAt: _created, updatedAt: _updated, __v: _v, ...rest } = row;
  return rest;
}

const WRITE: PartnerRereadHealthWrite = {
  consecutive_failures: 2,
  consecutive_zero_row_runs: 0,
  first_zero_row_at: null,
  last_outcome: 'failed',
  last_reason: 'timeout',
  dropped_no_currency: 1,
};

const STORED_INVOLVE: Row = {
  _id: 'involve',
  consecutive_failures: 4,
  consecutive_zero_row_runs: 3,
  first_zero_row_at: at('2026-04-01T00:00:00.000Z'),
  last_outcome: 'ok',
  last_reason: null,
  dropped_no_currency: 0,
  failed_orders: [
    {
      conversion_id: '901',
      runs: 3,
      last_failed_at: at('2026-04-02T00:00:00.000Z'),
    },
  ],
  note: 'kept',
};

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => {
      throw new Error('the broken store answered');
    },
    (error: unknown) => error,
  );
}

/**
 * #6405 Part 18: what every `PartnerRereadHealthPort` adapter keeps: one row
 * per partner, read as stored and written field by field.
 */
export function describePartnerRereadHealthPortContract(
  name: string,
  harness: () => PartnerRereadHealthContractHarness,
): void {
  describe(`PartnerRereadHealthPort contract (${name})`, () => {
    let h: PartnerRereadHealthContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('findHealth answers null when the partner has no row', async () => {
      await h.store([STORED_INVOLVE]);

      await expect(h.port().findHealth('optimise')).resolves.toBeNull();
    });

    it('findHealth answers the stored row as stored', async () => {
      await h.store([
        STORED_INVOLVE,
        { _id: 'impact', consecutive_failures: '7', last_outcome: 'odd' },
      ]);

      const involve = await h.port().findHealth('involve');
      expectPlainRow(involve);
      expect(involve).toEqual(STORED_INVOLVE);
      // A value the schema would cast or refuse is answered as stored.
      await expect(h.port().findHealth('impact')).resolves.toEqual({
        _id: 'impact',
        consecutive_failures: '7',
        last_outcome: 'odd',
      });
    });

    it('writeHealth creates the row with the fields and the store times when the partner has none', async () => {
      await h.port().writeHealth('accesstrade', {
        ...WRITE,
        failed_orders: [
          {
            conversion_id: '77',
            runs: 1,
            last_failed_at: at('2026-05-05T00:00:00.000Z'),
          },
        ],
      });

      const [row] = await h.stored();
      expect(withoutTimes(row)).toEqual({
        _id: 'accesstrade',
        ...WRITE,
        failed_orders: [
          {
            conversion_id: '77',
            runs: 1,
            last_failed_at: at('2026-05-05T00:00:00.000Z'),
          },
        ],
      });
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.updatedAt).toBeInstanceOf(Date);
    });

    it('writeHealth without failed orders sets the fields and keeps the stored list and other fields', async () => {
      await h.store([STORED_INVOLVE]);

      await h.port().writeHealth('involve', WRITE);

      const [row] = await h.stored();
      expect(withoutTimes(row)).toEqual({
        ...STORED_INVOLVE,
        ...WRITE,
      });
      expect(row.updatedAt).toBeInstanceOf(Date);
    });

    it('writeHealth with failed orders replaces the stored list, an empty one too', async () => {
      await h.store([STORED_INVOLVE]);

      await h.port().writeHealth('involve', { ...WRITE, failed_orders: [] });

      const [row] = await h.stored();
      expect(withoutTimes(row)).toEqual({
        ...STORED_INVOLVE,
        ...WRITE,
        failed_orders: [],
      });
    });

    it('writeHealth changes only the row of the partner it is given', async () => {
      await h.store([
        STORED_INVOLVE,
        { _id: 'optimise', consecutive_failures: 9 },
      ]);

      await h.port().writeHealth('optimise', WRITE);

      const rows = await h.stored();
      expect(rows.map((row) => row._id)).toEqual(['involve', 'optimise']);
      expect(rows[0]).toEqual(STORED_INVOLVE);
      expect(withoutTimes(rows[1])).toEqual({ _id: 'optimise', ...WRITE });
    });

    it('writeHealth eight times at once for a partner with no row accepts every write and leaves one row holding one of the writes whole', async () => {
      // Eight writers, not two: two calls rarely interleave a read-then-insert
      // write, so it would pass. allSettled (not all) keeps a losing writer
      // from running on into the next case's reset.
      const writes: PartnerRereadHealthWrite[] = Array.from(
        { length: 8 },
        (_unused, index) => ({
          consecutive_failures: index,
          consecutive_zero_row_runs: index + 5,
          first_zero_row_at: at(`2026-06-0${index + 1}T00:00:00.000Z`),
          last_outcome: index % 2 === 0 ? 'ok' : 'failed',
          last_reason: index % 2 === 0 ? null : `reason ${index}`,
          dropped_no_currency: index + 3,
        }),
      );

      const settled = await Promise.allSettled(
        writes.map((write) => h.port().writeHealth('impact', write)),
      );

      // A rejected write shows its reason (a unique-key error, say) in the diff.
      expect(
        settled.map((result) =>
          result.status === 'fulfilled'
            ? 'fulfilled'
            : `rejected: ${String(result.reason)}`,
        ),
      ).toEqual(writes.map(() => 'fulfilled'));
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(
        writes.map((write) => ({ _id: 'impact', ...write })),
      ).toContainEqual(withoutTimes(rows[0]));
    });

    it('writeHealth sent twice leaves the row as one write left it', async () => {
      const port = h.port();
      await port.writeHealth('involve', WRITE);
      const once = withoutTimes((await h.stored())[0]);

      await port.writeHealth('involve', WRITE);

      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(withoutTimes(rows[0])).toEqual(once);
    });

    it('findHealth propagates a refused read', async () => {
      const error = await refusal(() => h.brokenPort().findHealth('involve'));
      expect(h.isStoreDownError(error)).toBe(true);
    });

    it('writeHealth propagates a refused write', async () => {
      const error = await refusal(() =>
        h.brokenPort().writeHealth('involve', WRITE),
      );
      expect(h.isStoreDownError(error)).toBe(true);
    });
  });
}
