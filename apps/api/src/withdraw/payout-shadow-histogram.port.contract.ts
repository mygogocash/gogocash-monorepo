import type {
  PayoutShadowHistogramStorePort,
  PayoutShadowRejectionDay,
} from './payout-shadow-histogram.port';

/**
 * The behaviour every PayoutShadowHistogramStorePort adapter keeps (#6405
 * Part 8). It runs on the real MongoDB adapter over a replica set
 * (`payout-shadow-histogram.port.contract.mongo.spec.ts`) and on the same
 * adapter over an in-memory stand-in for its collection
 * (`payout-shadow-histogram.port.contract.fake.spec.ts`).
 *
 * The indexes are written with store-neutral names (`forgetAfterSeconds`),
 * which each harness translates, so this file adds no row to the Mongo
 * feature inventory.
 */

type Row = Record<string, unknown>;

export type HistogramIndex = {
  /** The indexed fields, in order, with their direction. */
  key: Record<string, number>;
  /** A row is forgotten this many seconds after the indexed time; absent: never. */
  forgetAfterSeconds?: number;
};

export type PayoutShadowHistogramContractHarness = {
  port(): PayoutShadowHistogramStorePort;
  /** Every write and every index build is refused. */
  brokenPort(): PayoutShadowHistogramStorePort;
  /** Empties the rows and drops every index but the id's. */
  reset(): Promise<void>;
  /** Stores rows as given, outside the port. */
  store(rows: Row[]): Promise<void>;
  /** Every stored row, ordered by `_id`. */
  stored(): Promise<Row[]>;
  /** The indexes but the id's, in the order they were built. */
  indexes(): Promise<HistogramIndex[]>;
  /** Whether `error` is the broken store's refusal. */
  isStoreDownError(error: unknown): boolean;
  /** Builds one index outside the port. */
  buildIndex(index: HistogramIndex): Promise<void>;
  /**
   * Whether `error` is the store refusing an index whose key is already
   * indexed with other options.
   */
  isIndexConflictError(error: unknown): boolean;
};

const DAY = '2026-08-25';
const AT = new Date('2026-08-25T12:00:00.000Z');
const LATER = new Date('2026-08-25T18:30:00.000Z');
const EXPIRES = new Date('2026-11-23T12:00:00.000Z');
const LATER_EXPIRES = new Date('2026-11-23T18:30:00.000Z');

const ROW: PayoutShadowRejectionDay = {
  _id: `${DAY}::CreateWithdrawDto::account_number::account_number_length`,
  day: DAY,
  dto: 'CreateWithdrawDto',
  field: 'account_number',
  reason: 'account_number_length',
};

const OTHER_ROW: PayoutShadowRejectionDay = {
  _id: `${DAY}::CreateWithdrawMethod::bank_name::too_long`,
  day: DAY,
  dto: 'CreateWithdrawMethod',
  field: 'bank_name',
  reason: 'too_long',
};

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

export function describePayoutShadowHistogramPortContract(
  name: string,
  harness: () => PayoutShadowHistogramContractHarness,
): void {
  describe(`PayoutShadowHistogramStorePort contract: ${name}`, () => {
    const h = harness();
    let port: PayoutShadowHistogramStorePort;

    beforeEach(async () => {
      await h.reset();
      port = h.port();
    });

    describe('countRejection', () => {
      it('creates a row with count 1, the day, dto, field and reason, and the times it is given', async () => {
        await expect(
          port.countRejection(ROW, AT, EXPIRES),
        ).resolves.toBeUndefined();
        expect(await h.stored()).toEqual([
          {
            _id: ROW._id,
            count: 1,
            day: DAY,
            dto: 'CreateWithdrawDto',
            field: 'account_number',
            reason: 'account_number_length',
            updatedAt: AT,
            expiresAt: EXPIRES,
          },
        ]);
      });

      it('adds one to a stored row, keeps its day, dto, field and reason, and moves its times', async () => {
        await port.countRejection(ROW, AT, EXPIRES);
        await port.countRejection(
          {
            _id: ROW._id,
            day: '2026-08-26',
            dto: 'CreateWithdrawMethod',
            field: 'bank_code',
            reason: 'bank_code_shape',
          },
          LATER,
          LATER_EXPIRES,
        );
        expect(await h.stored()).toEqual([
          {
            _id: ROW._id,
            count: 2,
            day: DAY,
            dto: 'CreateWithdrawDto',
            field: 'account_number',
            reason: 'account_number_length',
            updatedAt: LATER,
            expiresAt: LATER_EXPIRES,
          },
        ]);
      });

      it('counts only the row with its id', async () => {
        const decoy = {
          _id: OTHER_ROW._id,
          count: 7,
          day: DAY,
          dto: OTHER_ROW.dto,
          field: OTHER_ROW.field,
          reason: OTHER_ROW.reason,
          updatedAt: AT,
          expiresAt: EXPIRES,
        };
        await h.store([decoy]);
        await port.countRejection(ROW, LATER, LATER_EXPIRES);
        expect(await h.stored()).toEqual([
          {
            _id: ROW._id,
            count: 1,
            day: DAY,
            dto: 'CreateWithdrawDto',
            field: 'account_number',
            reason: 'account_number_length',
            updatedAt: LATER,
            expiresAt: LATER_EXPIRES,
          },
          decoy,
        ]);
      });

      it('counts every one of several calls at once for the same id', async () => {
        await Promise.all(
          Array.from({ length: 6 }, () =>
            port.countRejection(ROW, AT, EXPIRES),
          ),
        );
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ _id: ROW._id, count: 6 });
      });

      it('propagates a refused write', async () => {
        const error = await failureOf(() =>
          h.brokenPort().countRejection(ROW, AT, EXPIRES),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('ensureIndexes', () => {
      it('builds the expiry index on expiresAt (at that time), then the day, field and reason index', async () => {
        await expect(port.ensureIndexes()).resolves.toBeUndefined();
        expect(await h.indexes()).toEqual([
          { key: { expiresAt: 1 }, forgetAfterSeconds: 0 },
          { key: { day: 1, field: 1, reason: 1 } },
        ]);
      });

      it('succeeds again when the indexes are already there', async () => {
        await port.ensureIndexes();
        await expect(port.ensureIndexes()).resolves.toBeUndefined();
        expect(await h.indexes()).toEqual([
          { key: { expiresAt: 1 }, forgetAfterSeconds: 0 },
          { key: { day: 1, field: 1, reason: 1 } },
        ]);
      });

      it('propagates a refused expiry index build and does not build the second index', async () => {
        await h.buildIndex({ key: { expiresAt: 1 }, forgetAfterSeconds: 60 });
        const error = await failureOf(() => port.ensureIndexes());
        expect(h.isIndexConflictError(error)).toBe(true);
        expect(await h.indexes()).toEqual([
          { key: { expiresAt: 1 }, forgetAfterSeconds: 60 },
        ]);
      });

      it('propagates a refused index build', async () => {
        const error = await failureOf(() => h.brokenPort().ensureIndexes());
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
