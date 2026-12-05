import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { Types } from 'mongoose';

import type {
  NewWithdrawFeeCoupon,
  WithdrawFeeCouponEdit,
  WithdrawFeeCouponRecord,
  WithdrawFeeCouponsPort,
} from './withdraw-fee-coupons.port';

/**
 * The contract every `WithdrawFeeCouponsPort` adapter keeps (#6405 Part Q1a,
 * PR B). The MongoDB adapter runs it on a real replica set and on an
 * in-memory stand-in for its models and connection (CI); a later store runs
 * the same suite.
 *
 * Every read meets decoys: rows stored out of time order, a coupon whose
 * name differs from a wanted one only where an unescaped search would
 * match, a use of a coupon that is not asked about and a withdrawal that is
 * not named. Reads answer rows as stored, compared whole with their types
 * (the store's id, dates as Dates). Each write inside a run is undone when
 * the run fails after it, and a duplicate code ends the run with
 * `DuplicateKeyError` after one attempt, also when the run's work swallows
 * it. A store failure is a rejection from every method, never an empty
 * list, a zero or a null.
 */
export type SeedRow = { _id: string } & Record<string, unknown>;

export interface WithdrawFeeCouponsContractHarness {
  port(): WithdrawFeeCouponsPort;
  /** Runs work in a transaction of the same store. */
  transactions(): TransactionPort;
  /** Empties the coupons, the uses and the withdrawals (the unique code fence stays). */
  reset(): Promise<void>;
  /** Stores coupons outside the port, as given (`_id` as 24 hex digits), in order. */
  storeCoupons(rows: SeedRow[]): Promise<void>;
  /** Stores coupon uses (redemptions) outside the port, as given, in order. */
  storeUses(rows: SeedRow[]): Promise<void>;
  /** Stores withdrawals outside the port, as given, in order. */
  storeWithdrawals(rows: SeedRow[]): Promise<void>;
  /** Every coupon as stored, in stored order, `_id` the store's own id. */
  storedCoupons(): Promise<Array<Record<string, unknown>>>;
  /** The store's id for 24 hex digits (an ObjectId on MongoDB). */
  idOf(hex: string): Types.ObjectId;
  /** A port whose store fails every read and every write. */
  brokenPort(): WithdrawFeeCouponsPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /**
   * A port over the rows stored so far whose every read takes longer than
   * the summary's read time limit unless the read sets one.
   */
  slowPort(): Promise<WithdrawFeeCouponsPort>;
  /** True only for a read stopped at its time limit. */
  isTimeLimitError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

/** Row `n`'s id: 24 hex digits, a kind prefix then the counter. */
const couponHex = (n: number) => `6405c0${n.toString(16).padStart(18, '0')}`;
const useHex = (n: number) => `6405a5${n.toString(16).padStart(18, '0')}`;
const withdrawalHex = (n: number) =>
  `6405d0${n.toString(16).padStart(18, '0')}`;

const SEEDED = new Date('2099-11-01T05:00:00.000Z');
/** The clock the contract runs at: what a write stamps. */
const CONTRACT_NOW = new Date('2099-11-18T05:00:00.000Z');
const hoursAfterSeed = (hours: number) =>
  new Date(SEEDED.getTime() + hours * 3_600_000);

/** A coupon as stored, created `n` hours after the seed unless `row` says. */
function coupon(n: number, row: Record<string, unknown> = {}): SeedRow {
  return {
    _id: couponHex(n),
    code: `COUPON${n}`,
    name: `Synthetic coupon ${n}`,
    discount_mode: 'percent',
    discount_value: 10,
    currency: 'THB',
    start_at: new Date('2099-11-01T00:00:00.000Z'),
    end_at: new Date('2099-12-01T00:00:00.000Z'),
    disabled: false,
    quantity: 50,
    quantity_used: 3,
    unlimited_quantity: false,
    usage_per_user: 1,
    applies_to: ['bank_transfer'],
    createdAt: hoursAfterSeed(n),
    updatedAt: hoursAfterSeed(n),
    __v: 0,
    ...row,
  };
}

/**
 * The list's decoys, stored out of time order:
 * - 1 and 2 differ only in their name's `(a.b)` against `aXb`, so an
 *   unescaped `a.b` widens the match;
 * - 3 matches `live` by its code only, 4 by its name only, in another case;
 * - 5 is the newest and matches none of the searches.
 */
function listed(): SeedRow[] {
  return [
    coupon(3, { code: 'LIVENOW', name: 'Code only' }),
    coupon(1, { code: 'DOTTED', name: 'Promo (a.b) 7+' }),
    coupon(5, { code: 'NEWEST', name: 'Newest of all' }),
    coupon(2, { code: 'LOOKALIKE', name: 'Promo aXb' }),
    coupon(4, { code: 'NAMEONLY', name: 'Goes LIVE by name' }),
  ];
}

/** A use (redemption) of coupon `c` for withdrawal `w`. */
function use(
  n: number,
  c: number,
  w: number,
  row: Record<string, unknown> = {},
): SeedRow {
  return {
    _id: useHex(n),
    coupon_id: couponHex(c),
    withdraw_id: withdrawalHex(w),
    user_id: 'synthetic-member',
    code: `COUPON${c}`,
    discount_amount: 12.345,
    createdAt: hoursAfterSeed(n),
    updatedAt: hoursAfterSeed(n),
    ...row,
  };
}

function withdrawal(n: number, row: Record<string, unknown> = {}): SeedRow {
  return {
    _id: withdrawalHex(n),
    status: 'pending',
    currency: 'THB',
    amount: 100,
    createdAt: hoursAfterSeed(n),
    ...row,
  };
}

/** A new coupon's fields, as the service builds them. */
function newCoupon(
  row: Partial<NewWithdrawFeeCoupon> = {},
): NewWithdrawFeeCoupon {
  return {
    code: 'NEWTEN',
    name: 'New ten',
    description: 'Ten percent off the fee',
    discount_mode: 'percent',
    discount_value: 10,
    currency: 'THB',
    start_at: new Date('2099-11-20T00:00:00.000Z'),
    end_at: new Date('2099-12-20T00:00:00.000Z'),
    disabled: false,
    quantity: 20,
    quantity_used: 0,
    unlimited_quantity: false,
    usage_per_user: 1,
    applies_to: ['bank_transfer'],
    min_withdraw_amount: 100,
    ...row,
  };
}

function pick(
  row: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(row, field)) {
      out[field] = row[field];
    }
  }
  return out;
}

const STATUS_FIELDS = [
  '_id',
  'disabled',
  'start_at',
  'end_at',
  'quantity',
  'quantity_used',
  'unlimited_quantity',
] as const;
const USE_FIELDS = [
  '_id',
  'coupon_id',
  'withdraw_id',
  'discount_amount',
  'createdAt',
] as const;

export function describeWithdrawFeeCouponsPortContract(
  name: string,
  makeHarness: () => WithdrawFeeCouponsContractHarness,
): void {
  describe(`WithdrawFeeCouponsPort contract: ${name}`, () => {
    let h: WithdrawFeeCouponsContractHarness;

    beforeAll(() => {
      // Only the clock: the driver's own timers keep running.
      jest.useFakeTimers({
        now: CONTRACT_NOW,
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
    });
    afterAll(() => {
      jest.useRealTimers();
    });
    beforeEach(async () => {
      h = makeHarness();
      await h.reset();
    });

    /** A stored row as a read answers it: the ids the store's own. */
    const asStored = (row: SeedRow) => {
      const out: Record<string, unknown> = { ...row, _id: h.idOf(row._id) };
      for (const key of ['coupon_id', 'withdraw_id'] as const) {
        if (typeof row[key] === 'string') out[key] = h.idOf(row[key]);
      }
      return out;
    };
    const storeUsesAndWithdrawals = async (
      uses: SeedRow[],
      withdrawals: SeedRow[],
    ) => {
      await h.storeUses(uses.map(asStored) as SeedRow[]);
      await h.storeWithdrawals(withdrawals);
    };

    const expectStoreDown = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isStoreDownError(error)).toBe(true);
    };
    const expectTimeLimit = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isTimeLimitError(error)).toBe(true);
    };

    /** Runs `work` in a run that fails after it; answers the run's failure. */
    const failAfter = async (work: (tx: never) => Promise<unknown>) => {
      const failure = new Error('the next write of the run failed');
      const error = await failureOf(() =>
        h.transactions().run(async (tx) => {
          await work(tx as never);
          throw failure;
        }),
      );
      expect(error).toBe(failure);
    };

    describe('listNewestFirst', () => {
      it('answers every coupon, whole as stored, newest createdAt first, for no search', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        const page = await h.port().listNewestFirst(undefined, 0, 20);
        expectPlainRow(page);
        expect(page).toStrictEqual(
          [rows[2], rows[4], rows[0], rows[3], rows[1]].map(asStored),
        );
      });

      it('passes over `skip` rows and answers at most `limit`', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        expect(await h.port().listNewestFirst(undefined, 1, 2)).toStrictEqual(
          [rows[4], rows[0]].map(asStored),
        );
        expect(await h.port().listNewestFirst(undefined, 5, 2)).toStrictEqual(
          [],
        );
      });

      it('matches a search inside the code or the name, in any case, and only there', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        expect(await h.port().listNewestFirst('live', 0, 20)).toStrictEqual(
          [rows[4], rows[0]].map(asStored),
        );
      });

      it('matches each character of a search as itself, so `(a.b)` misses `aXb`', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        expect(await h.port().listNewestFirst('(a.b)', 0, 20)).toStrictEqual(
          [rows[1]].map(asStored),
        );
      });

      it('trims a search, reads a search of spaces as none and cuts a search at 100 characters', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        expect(
          await h.port().listNewestFirst('  newest  ', 0, 20),
        ).toStrictEqual([rows[2]].map(asStored));
        expect(await h.port().listNewestFirst('   ', 0, 20)).toHaveLength(5);
        expect(
          await h.port().listNewestFirst(`newest${'x'.repeat(200)}`, 0, 20),
        ).toStrictEqual([]);
        const long = coupon(6, { code: 'LONG', name: `n${'x'.repeat(99)}` });
        await h.storeCoupons([long]);
        expect(
          await h.port().listNewestFirst(`n${'x'.repeat(99)}yyyy`, 0, 20),
        ).toStrictEqual([long].map(asStored));
      });

      it('answers an empty list for no coupons', async () => {
        expect(await h.port().listNewestFirst(undefined, 0, 20)).toStrictEqual(
          [],
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().listNewestFirst(undefined, 0, 20),
        );
      });
    });

    describe('count', () => {
      it('counts the coupons a search matches by the list rule, and every coupon for none', async () => {
        await h.storeCoupons(listed());
        expect(await h.port().count(undefined)).toBe(5);
        expect(await h.port().count('  ')).toBe(5);
        expect(await h.port().count('live')).toBe(2);
        expect(await h.port().count('(a.b)')).toBe(1);
        expect(await h.port().count('nothing')).toBe(0);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().count(undefined));
      });
    });

    describe('findStatusRows', () => {
      it("answers each matching coupon's id and status fields only, in stored order, with no paging", async () => {
        const rows = [
          ...listed(),
          coupon(6, { quantity: undefined, unlimited_quantity: true }),
        ];
        delete rows[5].quantity;
        await h.storeCoupons(rows);
        const found = await h.port().findStatusRows(undefined);
        expectPlainRow(found);
        expect(found).toStrictEqual(
          rows.map((row) => pick(asStored(row), STATUS_FIELDS)),
        );
      });

      it('keeps the list rule for a search', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        expect(await h.port().findStatusRows('LIVE')).toStrictEqual(
          [rows[0], rows[4]].map((row) => pick(asStored(row), STATUS_FIELDS)),
        );
        expect(await h.port().findStatusRows('(a.b)')).toStrictEqual(
          [rows[1]].map((row) => pick(asStored(row), STATUS_FIELDS)),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().findStatusRows(undefined));
      });

      it('stops at the summary read time limit', async () => {
        await h.storeCoupons(listed().slice(0, 2));
        const slow = await h.slowPort();
        await expectTimeLimit(() => slow.findStatusRows(undefined));
      });
    });

    describe('findUses', () => {
      it('answers the uses of the named coupons only, each with its id, coupon, withdrawal, discount and time, in stored order', async () => {
        const uses = [
          use(1, 1, 1),
          use(2, 2, 2, { discount_amount: 'twelve' }),
          use(3, 3, 3),
          use(4, 1, 4, { discount_amount: undefined }),
        ];
        delete uses[3].discount_amount;
        await storeUsesAndWithdrawals(uses, []);
        const found = await h
          .port()
          .findUses([h.idOf(couponHex(1)), h.idOf(couponHex(2))]);
        expectPlainRow(found);
        expect(found).toStrictEqual(
          [uses[0], uses[1], uses[3]].map((row) =>
            pick(asStored(row), USE_FIELDS),
          ),
        );
      });

      it('answers an empty list when no use names the coupons', async () => {
        await storeUsesAndWithdrawals([use(1, 1, 1)], []);
        expect(await h.port().findUses([h.idOf(couponHex(9))])).toStrictEqual(
          [],
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findUses([h.idOf(couponHex(1))]),
        );
      });

      it('stops at the summary read time limit', async () => {
        await storeUsesAndWithdrawals([use(1, 1, 1), use(2, 1, 2)], []);
        const slow = await h.slowPort();
        await expectTimeLimit(() => slow.findUses([h.idOf(couponHex(1))]));
      });
    });

    describe('findWithdrawalCurrencies', () => {
      it('answers each named withdrawal that is stored with its id and currency only, in stored order, and no currency where none is stored', async () => {
        const rows = [
          withdrawal(1, { currency: 'USD' }),
          withdrawal(2),
          withdrawal(3),
          withdrawal(4),
        ];
        delete rows[3].currency;
        await h.storeWithdrawals(rows);
        const found = await h
          .port()
          .findWithdrawalCurrencies([
            h.idOf(withdrawalHex(4)),
            h.idOf(withdrawalHex(1)),
            h.idOf(withdrawalHex(9)),
            h.idOf(withdrawalHex(2)),
          ]);
        expectPlainRow(found);
        expect(found).toStrictEqual([
          { _id: h.idOf(withdrawalHex(1)), currency: 'USD' },
          { _id: h.idOf(withdrawalHex(2)), currency: 'THB' },
          { _id: h.idOf(withdrawalHex(4)) },
        ]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findWithdrawalCurrencies([h.idOf(withdrawalHex(1))]),
        );
      });

      it('stops at the summary read time limit', async () => {
        await h.storeWithdrawals([withdrawal(1), withdrawal(2)]);
        const slow = await h.slowPort();
        await expectTimeLimit(() =>
          slow.findWithdrawalCurrencies([
            h.idOf(withdrawalHex(1)),
            h.idOf(withdrawalHex(2)),
          ]),
        );
      });
    });

    describe('insertCoupon', () => {
      const insert = (row: Partial<NewWithdrawFeeCoupon> = {}) =>
        h.transactions().run((tx) => h.port().insertCoupon(newCoupon(row), tx));

      it('stores the coupon after the rows stored before it and answers it as stored, with its id, version and times', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        const created = await insert();
        expectPlainRow(created);
        const stored = await h.storedCoupons();
        expect(stored).toHaveLength(6);
        expect(stored.slice(0, 5)).toStrictEqual(rows.map(asStored));
        expect(created).toStrictEqual(stored[5]);
        expect(created).toStrictEqual({
          ...newCoupon(),
          _id: created._id,
          createdAt: CONTRACT_NOW,
          updatedAt: CONTRACT_NOW,
          __v: 0,
        });
      });

      it("stores the schema's casts: the code upper case and trimmed", async () => {
        const created = await insert({ code: '  lower7  ' });
        expect(created.code).toBe('LOWER7');
        expect((await h.storedCoupons())[0].code).toBe('LOWER7');
      });

      it('commits nothing when the run fails after the write', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        await failAfter((tx) => h.port().insertCoupon(newCoupon(), tx));
        expect(await h.storedCoupons()).toStrictEqual(rows.map(asStored));
      });

      it('ends the run with DuplicateKeyError for a code already stored, and stores nothing', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        const error = await failureOf(() => insert({ code: 'newest' }));
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(await h.storedCoupons()).toStrictEqual(rows.map(asStored));
      });

      it('ends the run after one attempt when its work swallows the duplicate, and commits nothing of it', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        let attempts = 0;
        const seen: unknown[] = [];
        const error = await failureOf(() =>
          h.transactions().run(async (tx) => {
            attempts += 1;
            await h.port().insertCoupon(newCoupon({ code: 'FIRSTOFRUN' }), tx);
            try {
              await h.port().insertCoupon(newCoupon({ code: 'NEWEST' }), tx);
            } catch (caught) {
              seen.push(caught);
            }
          }),
        );
        expect(seen).toHaveLength(1);
        expect(seen[0]).toBeInstanceOf(DuplicateKeyError);
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        expect(await h.storedCoupons()).toStrictEqual(rows.map(asStored));
      });

      it('stores one coupon when two runs race for one code; the other ends with DuplicateKeyError', async () => {
        const outcomes = await Promise.allSettled([
          insert({ name: 'First racer' }),
          insert({ name: 'Second racer' }),
        ]);
        const won = outcomes.filter((o) => o.status === 'fulfilled');
        const lost = outcomes.filter(
          (o): o is PromiseRejectedResult => o.status === 'rejected',
        );
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0].reason).toBeInstanceOf(DuplicateKeyError);
        const stored = await h.storedCoupons();
        expect(stored).toHaveLength(1);
        expect(stored[0]).toStrictEqual(
          (won[0] as PromiseFulfilledResult<WithdrawFeeCouponRecord>).value,
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .transactions()
            .run((tx) => h.brokenPort().insertCoupon(newCoupon(), tx)),
        );
      });
    });

    describe('editCoupon', () => {
      const edit = (
        n: number,
        decide: (
          row: Readonly<WithdrawFeeCouponRecord>,
        ) => WithdrawFeeCouponEdit,
      ) =>
        h
          .transactions()
          .run((tx) => h.port().editCoupon(couponHex(n), decide, tx));

      it('hands decide the coupon as stored, sets its answer on that coupon only and answers the row as written', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        // The coupon decide reads may be the store's own loaded row (a
        // Mongoose document on MongoDB): each stored field reads as stored
        // when decide runs.
        const read = asStored(rows[3]);
        const seen: unknown[] = [];
        const written = await edit(2, (row) => {
          seen.push(
            Object.fromEntries(
              Object.keys(read).map((key) => [
                key,
                (row as unknown as Record<string, unknown>)[key],
              ]),
            ),
          );
          return { name: 'Renamed', disabled: true, discount_value: 15 };
        });
        expect(seen).toEqual([read]);
        expectPlainRow(written);
        const stored = await h.storedCoupons();
        expect(written).toStrictEqual(stored[3]);
        expect(stored[3]).toStrictEqual({
          ...asStored(rows[3]),
          name: 'Renamed',
          disabled: true,
          discount_value: 15,
          updatedAt: CONTRACT_NOW,
        });
        expect(stored.filter((_, i) => i !== 3)).toStrictEqual(
          rows.filter((_, i) => i !== 3).map(asStored),
        );
      });

      it('removes the stored value of a field answered as undefined, and keeps every field it does not answer', async () => {
        const rows = [coupon(1, { description: 'Old text' })];
        await h.storeCoupons(rows);
        await edit(1, () => ({ description: undefined }));
        const stored = (await h.storedCoupons())[0];
        expect('description' in stored).toBe(false);
        const { description: _gone, ...kept } = asStored(rows[0]);
        expect(stored).toStrictEqual({ ...kept, updatedAt: CONTRACT_NOW });
      });

      it('replaces the list a decision answers', async () => {
        await h.storeCoupons([coupon(1)]);
        const written = await edit(1, () => ({
          applies_to: ['bank_transfer', 'promptpay'],
        }));
        expect(written?.applies_to).toStrictEqual([
          'bank_transfer',
          'promptpay',
        ]);
        expect((await h.storedCoupons())[0].applies_to).toStrictEqual([
          'bank_transfer',
          'promptpay',
        ]);
      });

      it('reads in the run: edits a coupon the same run stored before it', async () => {
        const written = await h.transactions().run(async (tx) => {
          const created = await h
            .port()
            .insertCoupon(newCoupon({ code: 'SAMERUN' }), tx);
          return h
            .port()
            .editCoupon(
              created._id.toHexString(),
              () => ({ name: 'Edited in the run' }),
              tx,
            );
        });
        expect(written?.code).toBe('SAMERUN');
        expect(written?.name).toBe('Edited in the run');
        const stored = await h.storedCoupons();
        expect(stored).toHaveLength(1);
        expect(stored[0]).toStrictEqual(written);
      });

      it('answers null without calling decide for an id no coupon holds, and writes nothing', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        const decide = jest.fn(() => ({ name: 'Never' }));
        expect(await edit(9, decide)).toBeNull();
        expect(decide).not.toHaveBeenCalled();
        expect(await h.storedCoupons()).toStrictEqual(rows.map(asStored));
      });

      it('lets an error decide throws reach the caller unchanged, and writes nothing', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        const refusal = new Error('the decision refused the edit');
        const error = await failureOf(() =>
          edit(1, () => {
            throw refusal;
          }),
        );
        expect(error).toBe(refusal);
        expect(await h.storedCoupons()).toStrictEqual(rows.map(asStored));
      });

      it("refuses a row the schema's checks fail, and writes nothing", async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        const error = await failureOf(() => edit(1, () => ({ quantity: 0 })));
        expect(error).not.toBe(ANSWERED);
        expect((error as Error).name).toBe('ValidationError');
        expect(await h.storedCoupons()).toStrictEqual(rows.map(asStored));
      });

      it('commits nothing when the run fails after the write', async () => {
        const rows = listed();
        await h.storeCoupons(rows);
        await failAfter((tx) =>
          h.port().editCoupon(couponHex(1), () => ({ disabled: true }), tx),
        );
        expect(await h.storedCoupons()).toStrictEqual(rows.map(asStored));
      });

      it('loses neither edit when two runs edit one coupon at once', async () => {
        await h.storeCoupons([coupon(1)]);
        await Promise.all([
          edit(1, () => ({ name: 'Renamed by one' })),
          edit(1, () => ({ disabled: true })),
        ]);
        expect(
          pick((await h.storedCoupons())[0], ['name', 'disabled']),
        ).toStrictEqual({ name: 'Renamed by one', disabled: true });
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .transactions()
            .run((tx) =>
              h
                .brokenPort()
                .editCoupon(couponHex(1), () => ({ disabled: true }), tx),
            ),
        );
      });
    });
  });
}
