import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminMoneyPort } from './admin-money.port';

/**
 * The contract every `AdminMoneyPort` adapter keeps (#6405 Part 32, the fee
 * singleton slice). In CI the real MongoDB adapter runs it over in-memory
 * models and the real transaction adapter
 * (`admin-money.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`admin-money.port.contract.mongo.spec.ts`).
 * Data is synthetic.
 *
 * - A read by id stores a twin of its target below it and one above it
 *   (every field the same but the id and one value), so a dropped or
 *   widened id reaches another row. An id no row has is probed between
 *   stored ids.
 * - A schema read answers the schema's defaults for the fields a row lacks,
 *   each value cast to its path's type, and every stored field, declared or
 *   not (`asRead`); a lean read answers each value as stored (a text where
 *   the schema says number, no default).
 * - A call that takes a token runs in its run: an in-run read sees the
 *   run's own write and a read without the token does not; a write with the
 *   token is gone when the run throws after it. A duplicate key a write
 *   meets inside a run rejects with `DuplicateKeyError`, spoils the token
 *   and ends the run, after one attempt even when the caller swallows it
 *   (#7278). The fee upsert writes by `_id`, which never meets a duplicate,
 *   so its case adds a test-only unique key on `system` (`uniqueSystemKey`).
 * - Every method rejects on a store that is down, and none throws at once;
 *   a write rejects with the store's own error, not `DuplicateKeyError`.
 */
export interface AdminMoneyContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminMoneyPort;
  /** A port over the same stores whose adapter has no terms history store. */
  portWithoutTerms(): AdminMoneyPort;
  /** The transaction port over the same stores, for the runs a token comes from. */
  transactions(): TransactionPort;
  /** Empties every store and drops the test-only key of `uniqueSystemKey`. */
  reset(): Promise<void>;
  /**
   * Makes `system` unique among the fee records until the next `reset`, a
   * key only the contract adds, so a write by `_id` can meet a duplicate.
   */
  uniqueSystemKey(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: AdminMoneyStore, ...rows: Row[]): Promise<void>;
  /** Every committed row of a store as stored, read outside the port, in the order stored. */
  stored(kind: AdminMoneyStore): Promise<Row[]>;
  /**
   * A stored fee record as the fee schema reads it back: the schema's
   * defaults for the paths the row lacks, each value cast to its path's
   * type, every stored field kept.
   */
  asRead(row: Row): Row;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminMoneyPort;
}

export type AdminMoneyStore = 'feeRates' | 'terms';

type Row = Record<string, unknown>;

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A fee record's id, as the port takes it. */
const feeKey = (n: number) => hexOf('6405f3', n);
const versionKey = (n: number) => hexOf('6405f4', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const EFFECTIVE = new Date('2026-11-15T05:11:00.000Z');

/** A stored fee record: most declared fields, one region, and one field the schema does not declare. */
function feeRate(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(feeKey(n)),
    system: 20 + n,
    store: 5,
    minimum_withdraw: 100,
    fee_withdraw_thb: 15,
    max_cap: 300,
    withdraw_regions: [
      {
        id: `region-${n}`,
        countryCode: 'TH',
        currency: 'THB',
        feeWithdraw: 15,
        minimumWithdraw: 100,
        max_cap_mode: 'percent',
        max_cap_percent: 50,
        max_cap_amount: 0,
        max_cap_currency: 'THB',
      },
    ],
    global_max_cap_mode: 'fixed',
    global_max_cap_percent: 0,
    global_max_cap_amount: 900,
    global_max_cap_currency: 'USD',
    withdraw_processing_days_min: 2,
    withdraw_processing_days_max: 6,
    referral_bonus_percent: 12,
    legacy_note: `synthetic note ${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** A fee structure terms version, as `brandTermsVersionRecord` builds it. */
function termsVersion(overrides: Row = {}): Row {
  return {
    scope: 'fee_structure',
    effective_from: EFFECTIVE,
    before: { fee_percent: 20, max_cap: 300 },
    after: { fee_percent: 25, max_cap: 300 },
    actor_id: 'synthetic-admin-1',
    actor_label: 'Synthetic Admin',
    actor_role: 'super_admin',
    fee_rate_id: feeKey(1),
    ...overrides,
  };
}

/** A run that throws after `fn`'s writes: everything it wrote must be gone. */
const ROLLED_BACK = 'synthetic failure after the write';

/** What `settled` answers for a run that is still running after 20 s. */
const STILL_RUNNING = 'the run had not settled after 20 s';

export function describeAdminMoneyPortContract(
  name: string,
  harness: () => AdminMoneyContractHarness,
): void {
  describe(`AdminMoneyPort contract: ${name}`, () => {
    let h: AdminMoneyContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** Runs `fn` in a run of the harness's transaction port. */
    const inRun = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    /** Runs `fn` in a run that throws after it, and expects the throw. */
    const rolledBack = async (fn: (tx: TransactionToken) => Promise<unknown>) =>
      expect(
        inRun(async (tx) => {
          await fn(tx);
          throw new Error(ROLLED_BACK);
        }),
      ).rejects.toThrow(ROLLED_BACK);

    /**
     * What a run settles to: its answer, its error, or `STILL_RUNNING` when
     * it has not settled after 20 s. The driver re-runs a run whose
     * transaction a swallowed failure ended, so such a run fails the case's
     * assertion here instead of the test's time limit.
     */
    const settled = async (run: Promise<unknown>): Promise<unknown> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stillRunning = new Promise<unknown>((resolve) => {
        timer = setTimeout(() => resolve(STILL_RUNNING), 20_000);
      });
      try {
        return await Promise.race([
          run.then(
            (answer: unknown) => answer,
            (error: unknown) => error,
          ),
          stillRunning,
        ]);
      } finally {
        clearTimeout(timer);
      }
    };

    /**
     * Runs `fn` in a run that swallows what `fn` throws and returns normally:
     * a duplicate must still end the run, after one attempt (#7278).
     */
    const swallowed = async (
      fn: (tx: TransactionToken) => Promise<unknown>,
    ) => {
      let attempts = 0;
      const failure = await settled(
        inRun(async (tx) => {
          attempts += 1;
          await fn(tx).catch(() => undefined);
          return 'the run went on';
        }),
      );
      return { failure, attempts };
    };

    /** What a call in a run on the store that is down rejects with. */
    const brokenInRun = (fn: (tx: TransactionToken) => Promise<unknown>) =>
      settled(inRun(fn).then(() => 'resolved'));

    describe('listFeeRates', () => {
      it('answers an empty list when no fee record is stored', async () => {
        await expect(h.port().listFeeRates()).resolves.toEqual([]);
      });

      it('answers every fee record in the order stored, each through the schema, with a field it does not declare', async () => {
        const full = feeRate(2);
        const sparse: Row = {
          _id: oid(feeKey(1)),
          system: '7',
          legacy_note: 'only a note',
        };
        await h.store('feeRates', full, sparse);

        const rows = await h.port().listFeeRates();

        expectPlainRow(rows);
        expect(rows).toEqual([h.asRead(full), h.asRead(sparse)]);
        expect(rows[1]).toMatchObject({
          system: 7,
          withdraw_regions: [],
          global_max_cap_mode: 'percent',
          global_max_cap_currency: 'THB',
          referral_bonus_percent: 10,
          withdraw_processing_days_min: 3,
          withdraw_processing_days_max: 5,
          legacy_note: 'only a note',
        });
        expect(rows[0]._id).toBeInstanceOf(Types.ObjectId);
        expect(rows[0].createdAt).toBeInstanceOf(Date);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        const pending = h.brokenPort().listFeeRates();
        await expect(pending).rejects.toThrow();
      });
    });

    describe('firstFeeRate', () => {
      it('answers null when no fee record is stored', async () => {
        await expect(h.port().firstFeeRate()).resolves.toBeNull();
      });

      it('answers the first fee record stored, through the schema, not the one stored after it', async () => {
        const first = feeRate(5, {
          system: '9',
          global_max_cap_mode: undefined,
        });
        delete first.global_max_cap_mode;
        const second = feeRate(1, { system: 40 });
        await h.store('feeRates', first, second);

        const row = await h.port().firstFeeRate();

        expectPlainRow(row);
        expect(row).toEqual(h.asRead(first));
        expect(row).toMatchObject({
          system: 9,
          global_max_cap_mode: 'percent',
          legacy_note: 'synthetic note 5',
        });
      });

      it('rejects on a failing store instead of answering null', async () => {
        const pending = h.brokenPort().firstFeeRate();
        await expect(pending).rejects.toThrow();
      });
    });

    describe('referralBonusPercentRow', () => {
      it('answers null when no fee record is stored', async () => {
        await expect(h.port().referralBonusPercentRow()).resolves.toBeNull();
      });

      it("answers the first fee record's id and referral bonus only, as stored", async () => {
        await h.store(
          'feeRates',
          feeRate(5, { referral_bonus_percent: 15 }),
          feeRate(1, { referral_bonus_percent: 30 }),
        );

        const row = await h.port().referralBonusPercentRow();

        expectPlainRow(row);
        expect(row).toEqual({
          _id: oid(feeKey(5)),
          referral_bonus_percent: 15,
        });
      });

      it('reads the value as stored: a text stays text and a missing field stays absent, with no default', async () => {
        await h.store('feeRates', feeRate(1, { referral_bonus_percent: '12' }));
        await expect(h.port().referralBonusPercentRow()).resolves.toEqual({
          _id: oid(feeKey(1)),
          referral_bonus_percent: '12',
        });

        await h.reset();
        const bare = feeRate(1);
        delete bare.referral_bonus_percent;
        await h.store('feeRates', bare);
        await expect(h.port().referralBonusPercentRow()).resolves.toEqual({
          _id: oid(feeKey(1)),
        });
      });

      it('rejects on a failing store instead of answering null', async () => {
        const pending = h.brokenPort().referralBonusPercentRow();
        await expect(pending).rejects.toThrow();
      });
    });

    describe('feeRateInRun', () => {
      it('answers the fee record with this id as stored, not its twins', async () => {
        const target = feeRate(2, {
          system: '21',
          global_max_cap_mode: undefined,
        });
        delete target.global_max_cap_mode;
        await h.store(
          'feeRates',
          feeRate(1, { system: 1 }),
          target,
          feeRate(3, { system: 3 }),
        );

        const row = await inRun((tx) => h.port().feeRateInRun(feeKey(2), tx));

        expectPlainRow(row);
        expect(row).toEqual(target);
      });

      it('answers null for an id no fee record has', async () => {
        await h.store('feeRates', feeRate(1), feeRate(3));
        await expect(
          inRun((tx) => h.port().feeRateInRun(feeKey(2), tx)),
        ).resolves.toBeNull();
      });

      it("sees the run's own write", async () => {
        await h.store('feeRates', feeRate(1));
        const row = await inRun(async (tx) => {
          await h.port().setFeeRate(feeKey(1), { system: 33 }, tx);
          return h.port().feeRateInRun(feeKey(1), tx);
        });
        expect(row).toMatchObject({ system: 33 });
      });

      it('rejects on a failing store instead of answering null', async () => {
        const failure = await brokenInRun((tx) =>
          h.brokenPort().feeRateInRun(feeKey(1), tx),
        );
        expect(failure).toBeInstanceOf(Error);
      });
    });

    describe('setFeeRate', () => {
      it('sets the fields on the fee record with this id only and answers it after the write, through the schema', async () => {
        await h.store(
          'feeRates',
          feeRate(1, { system: 1 }),
          feeRate(2),
          feeRate(3, { system: 3 }),
        );

        const answer = await inRun((tx) =>
          h
            .port()
            .setFeeRate(
              feeKey(2),
              { system: 25, global_max_cap_mode: 'percent' },
              tx,
            ),
        );

        const [below, target, above] = await h.stored('feeRates');
        expect(below).toEqual(feeRate(1, { system: 1 }));
        expect(above).toEqual(feeRate(3, { system: 3 }));
        expect(target).toMatchObject({
          system: 25,
          global_max_cap_mode: 'percent',
          store: 5,
          legacy_note: 'synthetic note 2',
          createdAt: SEEDED,
        });
        expect(target.updatedAt).toBeInstanceOf(Date);
        expect((target.updatedAt as Date).getTime()).toBeGreaterThan(
          SEEDED.getTime(),
        );
        expectPlainRow(answer);
        expect(answer).toEqual(h.asRead(target));
      });

      it("casts each field to its path's type but runs no other schema check, as the save's update did", async () => {
        await h.store('feeRates', feeRate(1));

        await inRun((tx) =>
          h
            .port()
            .setFeeRate(
              feeKey(1),
              { system: '26', referral_bonus_percent: 150 },
              tx,
            ),
        );

        const [row] = await h.stored('feeRates');
        expect(row.system).toBe(26);
        expect(row.referral_bonus_percent).toBe(150);
      });

      it("creates the record with the id, the fields and the schema's defaults when no record has the id", async () => {
        await h.store('feeRates', feeRate(1));

        const answer = await inRun((tx) =>
          h.port().setFeeRate(feeKey(2), { system: 30 }, tx),
        );

        const rows = await h.stored('feeRates');
        expect(rows).toHaveLength(2);
        const created = rows[1];
        expect(created._id).toEqual(oid(feeKey(2)));
        expect(created).toMatchObject({
          system: 30,
          referral_bonus_percent: 10,
          global_max_cap_mode: 'percent',
        });
        expect(created.createdAt).toBeInstanceOf(Date);
        expect(answer).toEqual(h.asRead(created));
      });

      it('is not seen outside the run before the run commits', async () => {
        await h.store('feeRates', feeRate(1, { system: 21 }));

        const outside = await inRun(async (tx) => {
          await h.port().setFeeRate(feeKey(1), { system: 44 }, tx);
          return h.port().firstFeeRate();
        });

        expect(outside).toMatchObject({ system: 21 });
        await expect(h.port().firstFeeRate()).resolves.toMatchObject({
          system: 44,
        });
      });

      it('is gone when the run throws after it', async () => {
        await h.store('feeRates', feeRate(1));
        await rolledBack((tx) =>
          h.port().setFeeRate(feeKey(1), { system: 99 }, tx),
        );
        await expect(h.stored('feeRates')).resolves.toEqual([feeRate(1)]);
      });

      it('rejects a duplicate key with DuplicateKeyError, spoils the token and ends the run with nothing written', async () => {
        await h.store('feeRates', feeRate(1));
        await h.uniqueSystemKey();
        let duplicate: unknown;
        let afterDuplicate: unknown;

        const failure = await inRun(async (tx) => {
          duplicate = await h
            .port()
            .setFeeRate(feeKey(2), { system: 21 }, tx)
            .catch((error: unknown) => error);
          afterDuplicate = await h
            .port()
            .feeRateInRun(feeKey(1), tx)
            .catch((error: unknown) => error);
          throw duplicate;
        }).catch((error: unknown) => error);

        expect(duplicate).toBeInstanceOf(DuplicateKeyError);
        expect(afterDuplicate).toBe(duplicate);
        expect(failure).toBe(duplicate);
        await expect(h.stored('feeRates')).resolves.toEqual([feeRate(1)]);
      });

      it('ends the run after one attempt when the caller swallows a duplicate key', async () => {
        await h.store('feeRates', feeRate(1));
        await h.uniqueSystemKey();

        const { failure, attempts } = await swallowed((tx) =>
          h.port().setFeeRate(feeKey(2), { system: 21 }, tx),
        );

        expect(failure).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        await expect(h.stored('feeRates')).resolves.toEqual([feeRate(1)]);
      });

      it("rejects on a failing store with the store's own error, not DuplicateKeyError", async () => {
        const failure = await brokenInRun((tx) =>
          h.brokenPort().setFeeRate(feeKey(1), { system: 1 }, tx),
        );
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(DuplicateKeyError);
      });
    });

    describe('createFeeRate', () => {
      it("saves a new fee record of the fields with the schema's defaults, and answers its id and the record as saved", async () => {
        await h.store('feeRates', feeRate(1));

        const answer = await inRun((tx) =>
          h.port().createFeeRate({ system: 18, store: 4 }, tx),
        );

        const rows = await h.stored('feeRates');
        expect(rows).toHaveLength(2);
        const created = rows[1];
        expect(answer.id).toMatch(/^[0-9a-f]{24}$/);
        expect(created._id).toEqual(oid(answer.id));
        expect(created).toMatchObject({
          system: 18,
          store: 4,
          referral_bonus_percent: 10,
          withdraw_regions: [],
          global_max_cap_currency: 'THB',
        });
        expect(created.createdAt).toBeInstanceOf(Date);
        expect(created.updatedAt).toBeInstanceOf(Date);
        expectPlainRow(answer.row);
        expect(answer.row).toEqual(h.asRead(created));
      });

      it("refuses a record the schema refuses with the schema's own error, and stores nothing", async () => {
        const failure = await inRun((tx) =>
          h.port().createFeeRate({ referral_bonus_percent: 150 }, tx),
        ).catch((error: unknown) => error);

        expect((failure as Error).name).toBe('ValidationError');
        await expect(h.stored('feeRates')).resolves.toEqual([]);
      });

      it('is gone when the run throws after it', async () => {
        await rolledBack((tx) => h.port().createFeeRate({ system: 18 }, tx));
        await expect(h.stored('feeRates')).resolves.toEqual([]);
      });

      it('rejects a duplicate id with DuplicateKeyError, spoils the token and ends the run with nothing written', async () => {
        await h.store('feeRates', feeRate(1));
        let afterDuplicate: unknown;

        const failure = await inRun(async (tx) => {
          await h.port().createFeeRate({ system: 50 }, tx);
          const duplicate = await h
            .port()
            .createFeeRate({ _id: oid(feeKey(1)), system: 51 }, tx)
            .catch((error: unknown) => error);
          afterDuplicate = await h
            .port()
            .feeRateInRun(feeKey(1), tx)
            .catch((error: unknown) => error);
          throw duplicate;
        }).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(DuplicateKeyError);
        expect(afterDuplicate).toBe(failure);
        await expect(h.stored('feeRates')).resolves.toEqual([feeRate(1)]);
      });

      it('ends the run after one attempt when the caller swallows a duplicate id', async () => {
        await h.store('feeRates', feeRate(1));

        const { failure, attempts } = await swallowed((tx) =>
          h.port().createFeeRate({ _id: oid(feeKey(1)), system: 51 }, tx),
        );

        expect(failure).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        await expect(h.stored('feeRates')).resolves.toEqual([feeRate(1)]);
      });

      it("rejects on a failing store with the store's own error, not DuplicateKeyError", async () => {
        const failure = await brokenInRun((tx) =>
          h.brokenPort().createFeeRate({ system: 1 }, tx),
        );
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(DuplicateKeyError);
      });
    });

    describe('addFeeTermsVersion', () => {
      it("appends one version as given, stamped recorded_at, and answers 'added'", async () => {
        const at = Date.now();

        const answer = await inRun((tx) =>
          h.port().addFeeTermsVersion(termsVersion(), tx),
        );

        expect(answer).toBe('added');
        const rows = await h.stored('terms');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject(termsVersion());
        expect(rows[0]._id).toBeInstanceOf(Types.ObjectId);
        expect(rows[0].recorded_at).toBeInstanceOf(Date);
        expect((rows[0].recorded_at as Date).getTime()).toBeGreaterThanOrEqual(
          at - 1000,
        );
        expect(rows[0]).not.toHaveProperty('updatedAt');
      });

      it("refuses a version the schema refuses with the schema's own error, and stores nothing", async () => {
        const failure = await inRun((tx) =>
          h
            .port()
            .addFeeTermsVersion(termsVersion({ scope: 'not_a_scope' }), tx),
        ).catch((error: unknown) => error);

        expect((failure as Error).name).toBe('ValidationError');
        await expect(h.stored('terms')).resolves.toEqual([]);
      });

      it('is gone when the run throws after it', async () => {
        await rolledBack((tx) =>
          h.port().addFeeTermsVersion(termsVersion(), tx),
        );
        await expect(h.stored('terms')).resolves.toEqual([]);
      });

      it('rejects a duplicate id with DuplicateKeyError, spoils the token and ends the run with nothing written', async () => {
        const stored = { ...termsVersion(), _id: oid(versionKey(1)) };
        await h.store('terms', stored);
        let duplicate: unknown;
        let afterDuplicate: unknown;

        const failure = await inRun(async (tx) => {
          await h.port().addFeeTermsVersion(termsVersion(), tx);
          duplicate = await h
            .port()
            .addFeeTermsVersion(
              { ...termsVersion(), _id: oid(versionKey(1)) },
              tx,
            )
            .catch((error: unknown) => error);
          afterDuplicate = await h
            .port()
            .addFeeTermsVersion(termsVersion(), tx)
            .catch((error: unknown) => error);
          throw duplicate;
        }).catch((error: unknown) => error);

        // The method's own rejection, not only what leaves the run: the run
        // also turns a duplicate that escapes it into DuplicateKeyError.
        expect(duplicate).toBeInstanceOf(DuplicateKeyError);
        expect(afterDuplicate).toBe(duplicate);
        expect(failure).toBe(duplicate);
        await expect(h.stored('terms')).resolves.toEqual([stored]);
      });

      it('answers undefined and writes nothing without a terms history store', async () => {
        const answer = await inRun((tx) =>
          h.portWithoutTerms().addFeeTermsVersion(termsVersion(), tx),
        );
        expect(answer).toBeUndefined();
        await expect(h.stored('terms')).resolves.toEqual([]);
      });

      it('ends the run after one attempt when the caller swallows a duplicate id', async () => {
        const stored = { ...termsVersion(), _id: oid(versionKey(1)) };
        await h.store('terms', stored);

        const { failure, attempts } = await swallowed((tx) =>
          h
            .port()
            .addFeeTermsVersion(
              { ...termsVersion(), _id: oid(versionKey(1)) },
              tx,
            ),
        );

        expect(failure).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        await expect(h.stored('terms')).resolves.toEqual([stored]);
      });

      it("rejects on a failing store with the store's own error, not DuplicateKeyError", async () => {
        const failure = await brokenInRun((tx) =>
          h.brokenPort().addFeeTermsVersion(termsVersion(), tx),
        );
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(DuplicateKeyError);
      });
    });
  });
}
