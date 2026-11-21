import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  NewSubscriptionPlan,
  SubscriptionPlansPort,
} from './subscription-plans.port';

/**
 * The contract every `SubscriptionPlansPort` adapter keeps (#6402 Part 22).
 * The MongoDB adapter runs it on a real replica set and on in-memory stand-ins
 * for its model (CI); a later store runs the same suite.
 *
 * Every read and write names its plan by id, so each one meets a decoy: a
 * plan that holds every other field of the plan asked for, under another id,
 * which the call must leave alone. Each write is checked inside a run that
 * commits, and inside a run that fails after it, which must leave the store as
 * it was. A store failure is a rejection from every method, never an empty
 * list, a null or a zero.
 *
 * Rows keep the store's own values: an id is the store's id (`idOf`), so the
 * answers and the audit event built from a row are the same on every store.
 */

type Row = Record<string, unknown>;

export interface SubscriptionPlansContractHarness {
  port(): SubscriptionPlansPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the plans. */
  reset(): Promise<void>;
  /** Stores plans outside the port, as given (ids as `idOf` makes them). */
  insert(rows: Row[]): Promise<void>;
  /** A plan as stored, every field, read outside any run, or null. */
  storedPlan(hex: string): Promise<Row | null>;
  /** The 24-hex ids of every stored plan, sorted. */
  storedIds(): Promise<string[]>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** The 24 hex characters of a store id. */
  hexOf(id: unknown): string;
  /** A 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): SubscriptionPlansPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass
 * (#6658's lesson).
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

const SEEDED = new Date('2026-10-01T05:00:00.000Z');

export function describeSubscriptionPlansPortContract(
  name: string,
  harness: () => SubscriptionPlansContractHarness,
): void {
  describe(`SubscriptionPlansPort contract: ${name}`, () => {
    let h: SubscriptionPlansContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const hexAt = (n: number) => h.idAt(100 + n);

    /**
     * A stored plan. `fields` are its fields besides the id; two plans built
     * from the same `fields` differ in their id alone.
     */
    const plan = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(hexAt(n)),
      name: 'Plus',
      description: 'Every perk',
      price: 790,
      currency: 'THB',
      billing_cycle: 'yearly',
      features: ['Perk A', 'Perk B'],
      trial_days: 7,
      is_active: true,
      createdAt: SEEDED,
      updatedAt: SEEDED,
      __v: 0,
      ...fields,
    });

    const required: NewSubscriptionPlan = {
      name: 'Basic',
      description: 'The first plan',
      price: 99,
      billing_cycle: 'monthly',
    };

    /** `work` in one run of the store's transaction port. */
    const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(work);

    /** `work` in a run that then fails: the run must leave nothing. */
    async function inFailedRun(
      work: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      const boom = new Error('the run fails after the write');
      await expect(
        inRun(async (tx) => {
          await work(tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
    }

    describe('listCheapestFirst', () => {
      it('answers every plan, cheapest first, each whole with every stored field', async () => {
        const dear = plan(1, { price: 300, legacy_note: 'kept' });
        const cheap = plan(2, { price: 100 });
        const middle = plan(3, { price: 200 });
        await h.insert([dear, cheap, middle]);

        const listed = await h.port().listCheapestFirst();

        expectPlainRow(listed);
        expect(listed).toStrictEqual([cheap, middle, dear]);
      });

      it('puts a free plan ahead of a priced one, and a plan with no stored price ahead of both', async () => {
        const priced = plan(1, { price: 5 });
        const free = plan(2, { price: 0 });
        const unpriced = plan(3);
        delete unpriced.price;
        await h.insert([priced, free, unpriced]);

        const listed = await h.port().listCheapestFirst();

        expect(listed.map((row) => h.hexOf(row._id))).toEqual([
          hexAt(3),
          hexAt(2),
          hexAt(1),
        ]);
      });

      it('answers an empty list when there is no plan', async () => {
        await expect(h.port().listCheapestFirst()).resolves.toEqual([]);
      });
    });

    describe('create', () => {
      it('stores a new plan with the store defaults, its id and its stamps, and answers it as stored', async () => {
        const before = Date.now();
        const created = await inRun((tx) => h.port().create(required, tx));

        expectPlainRow(created);
        expect(created).toEqual(
          expect.objectContaining({
            ...required,
            currency: 'THB',
            features: [],
            trial_days: 0,
            is_active: true,
          }),
        );
        expect(created.createdAt).toBeInstanceOf(Date);
        expect((created.createdAt as Date).getTime()).toBeGreaterThanOrEqual(
          before,
        );
        expect(created.updatedAt).toEqual(created.createdAt);
        const hex = h.hexOf(created._id);
        expect(await h.storedPlan(hex)).toStrictEqual(created);
        expect(await h.storedIds()).toEqual([hex]);
      });

      it('keeps every field the admin sent', async () => {
        const full: NewSubscriptionPlan = {
          name: 'Gold',
          description: 'All of it',
          price: 0,
          currency: 'USD',
          billing_cycle: 'quarterly',
          features: ['A', 'B'],
          trial_days: 14,
          is_active: false,
        };
        const created = await inRun((tx) => h.port().create(full, tx));

        expect(created).toEqual(expect.objectContaining(full));
        expect(await h.storedPlan(h.hexOf(created._id))).toStrictEqual(created);
      });

      it('adds a plan beside the stored ones and changes none of them', async () => {
        const kept = plan(1);
        await h.insert([kept]);

        const created = await inRun((tx) => h.port().create(required, tx));

        expect(await h.storedIds()).toEqual(
          [hexAt(1), h.hexOf(created._id)].sort(),
        );
        expect(await h.storedPlan(hexAt(1))).toStrictEqual(kept);
      });

      it('a create in a run that fails after it stores nothing', async () => {
        await inFailedRun((tx) => h.port().create(required, tx));
        expect(await h.storedIds()).toEqual([]);
      });

      it.each(['name', 'description', 'price', 'billing_cycle'] as const)(
        'refuses a plan with no %s and stores nothing, where the whole plan is stored',
        async (field) => {
          const missing: Row = { ...required };
          delete missing[field];
          const error = await failureOf(() =>
            inRun((tx) =>
              h.port().create(missing as unknown as NewSubscriptionPlan, tx),
            ),
          );
          expect(error).not.toBe(ANSWERED);
          expect(error).toBeInstanceOf(Error);
          expect(h.isStoreDownError(error)).toBe(false);
          expect(await h.storedIds()).toEqual([]);
          // The control: the same plan with the field is stored.
          const created = await inRun((tx) => h.port().create(required, tx));
          expect(await h.storedIds()).toEqual([h.hexOf(created._id)]);
        },
      );
    });

    describe('findById', () => {
      it('answers the plan with this id, whole, and not its twin under another id', async () => {
        const wanted = plan(1, { legacy_note: 'kept' });
        const twin = plan(2, { legacy_note: 'kept' });
        await h.insert([twin, wanted]);

        const outside = await h.port().findById(hexAt(1));
        const inside = await inRun((tx) => h.port().findById(hexAt(1), tx));

        expectPlainRow(outside);
        expectPlainRow(inside);
        expect(outside).toStrictEqual(wanted);
        expect(inside).toStrictEqual(wanted);
      });

      it('answers null for an id no plan has, with a plan stored on each side of it', async () => {
        // A read whose _id clause were widened to a range ($gte or $lte)
        // would take the plan above or below the id asked for (#6853 L1).
        await h.insert([plan(1), plan(3)]);

        await expect(h.port().findById(hexAt(2))).resolves.toBeNull();
        await expect(
          inRun((tx) => h.port().findById(hexAt(2), tx)),
        ).resolves.toBeNull();
      });

      it("a read with the token sees the run's own write; a read without it sees only what is committed", async () => {
        await h.insert([plan(1, { price: 100 })]);

        const seen = await inRun(async (tx) => {
          await h.port().update(hexAt(1), { price: 250 }, tx);
          return {
            inside: (await h.port().findById(hexAt(1), tx))?.price,
            outside: (await h.port().findById(hexAt(1)))?.price,
          };
        });

        expect(seen).toEqual({ inside: 250, outside: 100 });
        expect((await h.port().findById(hexAt(1)))?.price).toBe(250);
      });

      it('a read with the token sees a plan the run created', async () => {
        const found = await inRun(async (tx) => {
          const created = await h.port().create(required, tx);
          return h.port().findById(h.hexOf(created._id), tx);
        });
        expect(found).toEqual(expect.objectContaining(required));
      });
    });

    describe('update', () => {
      it("sets only the patch's fields on the plan with this id, moves its updatedAt and answers it after the write; its twin is left alone", async () => {
        const target = plan(1);
        const twin = plan(2);
        // The twin is stored first: a write that acts on its first match
        // would take it if the _id clause were dropped or widened (#6853 L1).
        await h.insert([twin, target]);
        const before = Date.now();

        const updated = await inRun((tx) =>
          h.port().update(hexAt(1), { name: 'Plus Renamed', price: 0 }, tx),
        );

        expectPlainRow(updated);
        const expected = {
          ...target,
          name: 'Plus Renamed',
          price: 0,
          updatedAt: updated?.updatedAt,
        };
        expect(updated).toStrictEqual(expected);
        const stamp = updated?.updatedAt;
        expect(stamp).toBeInstanceOf(Date);
        expect(stamp instanceof Date && stamp.getTime() >= before).toBe(true);
        expect(await h.storedPlan(hexAt(1))).toStrictEqual(expected);
        expect(await h.storedPlan(hexAt(2))).toStrictEqual(twin);
      });

      it('sets a list and a false value as given', async () => {
        await h.insert([plan(1)]);

        const updated = await inRun((tx) =>
          h.port().update(hexAt(1), { features: [], is_active: false }, tx),
        );

        expect(updated).toEqual(
          expect.objectContaining({ features: [], is_active: false }),
        );
        expect(await h.storedPlan(hexAt(1))).toEqual(
          expect.objectContaining({ features: [], is_active: false }),
        );
      });

      it('an empty patch moves only updatedAt and answers the plan', async () => {
        const target = plan(1);
        await h.insert([target]);

        const updated = await inRun((tx) => h.port().update(hexAt(1), {}, tx));

        expect(updated).toStrictEqual({
          ...target,
          updatedAt: updated?.updatedAt,
        });
        expect(updated?.updatedAt).not.toEqual(SEEDED);
      });

      it('answers null for an id no plan has and writes nothing, with a plan stored on each side of it', async () => {
        // An update whose _id clause were widened to a range ($gte or $lte)
        // would take the plan above or below the id asked for: on MongoDB the
        // range reads the _id index, so the twin stored first above cannot
        // show it when the target exists (#6853 L1).
        const below = plan(1);
        const above = plan(3);
        await h.insert([below, above]);

        await expect(
          inRun((tx) => h.port().update(hexAt(2), { price: 1 }, tx)),
        ).resolves.toBeNull();
        expect(await h.storedIds()).toEqual([hexAt(1), hexAt(3)]);
        expect(await h.storedPlan(hexAt(1))).toStrictEqual(below);
        expect(await h.storedPlan(hexAt(3))).toStrictEqual(above);
      });

      it('an update in a run that fails after it leaves the plan as it was', async () => {
        const kept = plan(1);
        await h.insert([kept]);

        await inFailedRun((tx) => h.port().update(hexAt(1), { price: 1 }, tx));

        expect(await h.storedPlan(hexAt(1))).toStrictEqual(kept);
      });
    });

    describe('deleteById', () => {
      it('deletes the plan with this id and answers 1; its twin stays', async () => {
        const twin = plan(2);
        // Stored first, as the update's twin is (#6853 L1).
        await h.insert([twin, plan(1)]);

        await expect(
          inRun((tx) => h.port().deleteById(hexAt(1), tx)),
        ).resolves.toBe(1);

        expect(await h.storedIds()).toEqual([hexAt(2)]);
        expect(await h.storedPlan(hexAt(2))).toStrictEqual(twin);
      });

      it('answers 0 for an id no plan has and deletes nothing, with a plan stored on each side of it', async () => {
        // As the update's: a range would take a plan above or below (#6853 L1).
        await h.insert([plan(1), plan(3)]);

        await expect(
          inRun((tx) => h.port().deleteById(hexAt(2), tx)),
        ).resolves.toBe(0);

        expect(await h.storedIds()).toEqual([hexAt(1), hexAt(3)]);
      });

      it('a delete in a run that fails after it keeps the plan', async () => {
        const kept = plan(1);
        await h.insert([kept]);

        await inFailedRun((tx) => h.port().deleteById(hexAt(1), tx));

        expect(await h.storedPlan(hexAt(1))).toStrictEqual(kept);
      });
    });

    it('commits every write of one run together', async () => {
      await h.insert([plan(1), plan(2)]);

      const created = await inRun(async (tx) => {
        const made = await h.port().create(required, tx);
        await h.port().update(hexAt(1), { price: 1 }, tx);
        await h.port().deleteById(hexAt(2), tx);
        return made;
      });

      expect(await h.storedIds()).toEqual(
        [hexAt(1), h.hexOf(created._id)].sort(),
      );
      expect((await h.storedPlan(hexAt(1)))?.price).toBe(1);
    });

    it('rejects from every method when the database fails, never an empty answer', async () => {
      await h.insert([plan(1)]);
      const port = h.brokenPort();
      const calls: Array<[string, () => Promise<unknown>]> = [
        ['listCheapestFirst', () => port.listCheapestFirst()],
        ['findById', () => port.findById(hexAt(1))],
        ['findById in a run', () => inRun((tx) => port.findById(hexAt(1), tx))],
        ['create', () => inRun((tx) => port.create(required, tx))],
        [
          'update',
          () => inRun((tx) => port.update(hexAt(1), { price: 1 }, tx)),
        ],
        ['deleteById', () => inRun((tx) => port.deleteById(hexAt(1), tx))],
      ];
      for (const [label, call] of calls) {
        const error = await failureOf(call);
        expect({ label, down: h.isStoreDownError(error) }).toEqual({
          label,
          down: true,
        });
      }
      expect(await h.storedIds()).toEqual([hexAt(1)]);
    });
  });
}
