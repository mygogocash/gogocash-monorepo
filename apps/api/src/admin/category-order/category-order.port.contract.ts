import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  ActiveCategoryRow,
  CategoryOrderPort,
} from './category-order.port';

/**
 * The contract every `CategoryOrderPort` adapter keeps (#6402 Part 26). In CI
 * the real MongoDB adapter runs it over an in-memory Category model
 * (`category-order.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`category-order.port.contract.mongo.spec.ts`),
 * which also pins the collection name, the indexes and main's commands.
 * Data is synthetic.
 *
 * - The read's `$or` has one row kept through each branch alone: a category
 *   whose status is `'active'` (so it has the field) and one with no status
 *   (so it is not `'active'`). Each test that keeps them stores a decoy
 *   first that differs in the status alone.
 * - Every status the read leaves out has its own test: `retired`,
 *   `purging`, null (a read of "missing or null" widens the no-status
 *   branch), the empty text, and `'active'` in another case or with a
 *   space (a read that folds case or trims widens the `'active'` branch).
 * - Every stored row holds every field the schema has, so a read that
 *   answers one field more, or drops `sort_order`, fails on the exact keys.
 * - Every write has an unlisted twin stored BEFORE its targets, with an id
 *   below theirs, so a write that loses its id (or widens it downward,
 *   `$lte`) reaches the twin, and each test checks the twin is untouched.
 *   The id no category has sorts below every stored category, so a write
 *   whose id is widened upward (`$gte`) reaches a stored row and fails.
 * - Every method that sends a command rejects on a store that is down, and
 *   a write the store refuses part-way stops there: no category listed after
 *   it changes (an ordered write; a store that writes all or nothing keeps
 *   this too).
 * - The suite leaves the store as it found it: empty, refusing nothing.
 */
export interface CategoryOrderContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): CategoryOrderPort;
  /** Empties the store (its indexes stay). */
  reset(): Promise<void>;
  /** Writes rows exactly as given, in the order given, outside the port. */
  store(...rows: Row[]): Promise<void>;
  /** Every row as stored, read outside the port, its id as text, by id. */
  stored(): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): CategoryOrderPort;
  /**
   * From now until `reset`, the store refuses to store this `sort_order` in
   * any category (the store's own refusal, such as a validator), and stores
   * every other.
   */
  refusePosition(position: number): Promise<void>;
  /**
   * Set true on PostgreSQL where `0024_categories.sql` omits Mongoose's `__v`
   * key; MongoDB and Fake keep `false` and verify `__v`.
   */
  omitVersion?: boolean;
}

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const at = (iso: string) => new Date(`2026-11-${iso}Z`);
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A category's id, as the port takes and answers it. */
const categoryId = (n: number) => hexOf('6426c1', n);
/**
 * An id no stored category has. It sorts below every stored category
 * (`6426c1...`), so an adapter that widens the write's id clause upward
 * (`_id: { $gte: id }`) finds a stored row for it (#6858 review L1).
 */
const NO_SUCH_ID = hexOf('6426c0', 1);

/** A stored category with every field the schema has. */
function category(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(categoryId(n)),
    name: `Synthetic Category ${n}`,
    name_normalized: `synthetic category ${n}`,
    icon_key: 'shopping',
    lifecycle_status: 'active',
    revision: 2,
    retired_at: null,
    purge_after: null,
    image: `synthetic-image-${n}`,
    banner: `synthetic-banner-${n}`,
    sort_order: n,
    createdAt: at(`01T0${n % 10}:00:00.000`),
    updatedAt: at(`02T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

/** The row without these keys: a legacy row that never stored them. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** What `stored()` answers for a row: every field as stored, the id as text. */
const asStored = (row: Row): Row => ({
  ...row,
  _id: (row._id as Types.ObjectId).toHexString(),
});

/** What the read answers for a stored row: the id as text, and `sort_order` when stored. */
function answered(row: Row): ActiveCategoryRow {
  const answer: Row = { _id: (row._id as Types.ObjectId).toHexString() };
  if ('sort_order' in row) answer.sort_order = row.sort_order;
  return answer as ActiveCategoryRow;
}

const byId = <T extends { _id: unknown }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

/** Runs a write and answers the clock's bounds around it. */
async function timed<T>(
  run: () => Promise<T>,
): Promise<{ value: T; window: Window }> {
  const from = Date.now();
  const value = await run();
  return { value, window: { from, to: Date.now() } };
}

function expectWrittenWithin(value: unknown, window: Window): void {
  expect(value).toBeInstanceOf(Date);
  const ms = (value as Date).getTime();
  expect(ms).toBeGreaterThanOrEqual(window.from);
  expect(ms).toBeLessThanOrEqual(window.to);
}

/**
 * Statuses the read leaves out, each on its own row. Every one of them is
 * kept by some plausible rewrite of the `$or`: a read of everything that is
 * not retired (`purging`), of everything that is not retired or purging
 * (null, the empty text, a case or space variant), of "missing or null"
 * (null), or of `'active'` folded in case or trimmed.
 */
const LEFT_OUT_STATUSES: Array<[string, unknown]> = [
  ['retired', 'retired'],
  ['purging', 'purging'],
  ['null', null],
  ['the empty text', ''],
  ["'Active', in another case", 'Active'],
  ["'ACTIVE'", 'ACTIVE'],
  ["' active', with a leading space", ' active'],
  ["'active ', with a trailing space", 'active '],
];

export function describeCategoryOrderPortContract(
  name: string,
  makeHarness: () => CategoryOrderContractHarness,
): void {
  describe(`CategoryOrderPort contract: ${name}`, () => {
    let harness: CategoryOrderContractHarness;
    let port: CategoryOrderPort;

    const asStoredView = (row: Row): Row => {
      const base = asStored(row);
      if (!harness.omitVersion) return base;
      const { __v: _ignored, ...rest } = base;
      return rest;
    };

    beforeAll(() => {
      harness = makeHarness();
    });

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    afterAll(async () => {
      await harness.reset();
    });

    describe('activeCategories', () => {
      it("answers a category whose status is 'active', kept through that branch alone", async () => {
        // The decoy is stored first and differs in the status alone.
        const decoy = category(1, { lifecycle_status: 'retired' });
        const wanted = category(2, { lifecycle_status: 'active' });
        await harness.store(decoy, wanted);

        const rows = await port.activeCategories();

        expect(rows).toStrictEqual([answered(wanted)]);
      });

      it('answers a category with no status at all, kept through that branch alone', async () => {
        // The decoy is stored first and differs in the status alone: it has
        // the field, so only the no-status branch could keep the wanted row.
        const decoy = category(1, { lifecycle_status: null });
        const wanted = without(category(2), 'lifecycle_status');
        await harness.store(decoy, wanted);

        const rows = await port.activeCategories();

        expect(rows).toStrictEqual([answered(wanted)]);
      });

      it.each(LEFT_OUT_STATUSES)(
        'leaves out a category whose status is %s',
        async (_label, status) => {
          const decoy = category(1, { lifecycle_status: status });
          const active = category(2);
          const legacy = without(category(3), 'lifecycle_status');
          await harness.store(decoy, active, legacy);

          const rows = await port.activeCategories();

          expect(byId(rows)).toStrictEqual([
            answered(active),
            answered(legacy),
          ]);
        },
      );

      it('answers every active category, with exactly its id as text and its sort_order as stored', async () => {
        const stored = [
          category(1, { lifecycle_status: 'retired', sort_order: 0 }),
          category(2, { sort_order: 3 }),
          without(category(3), 'lifecycle_status'),
          category(4, { sort_order: null }),
          without(category(5, { sort_order: -1 }), 'lifecycle_status'),
          category(6, { sort_order: 1.5 }),
          // A legacy category that stored its name alone.
          without(
            category(7),
            'name_normalized',
            'icon_key',
            'lifecycle_status',
            'revision',
            'retired_at',
            'purge_after',
            'image',
            'banner',
            'sort_order',
            'createdAt',
            'updatedAt',
            '__v',
          ),
          category(8, { lifecycle_status: 'purging', sort_order: 2 }),
          category(9),
        ];
        await harness.store(...stored);

        const rows = await port.activeCategories();

        for (const row of rows) {
          expectExactPortRow(
            row,
            'sort_order' in row ? ['_id', 'sort_order'] : ['_id'],
          );
          expect(typeof row._id).toBe('string');
        }
        expect(byId(rows)).toStrictEqual([
          { _id: categoryId(2), sort_order: 3 },
          { _id: categoryId(3), sort_order: 3 },
          { _id: categoryId(4), sort_order: null },
          { _id: categoryId(5), sort_order: -1 },
          { _id: categoryId(6), sort_order: 1.5 },
          { _id: categoryId(7) },
          { _id: categoryId(9), sort_order: 9 },
        ]);
      });

      it('answers every active category past one batch of the store (150)', async () => {
        const many = Array.from({ length: 150 }, (_, i) =>
          i % 2 === 0
            ? category(i + 1)
            : without(category(i + 1), 'lifecycle_status'),
        );
        await harness.store(...many);

        const rows = await port.activeCategories();

        expect(byId(rows)).toStrictEqual(many.map(answered));
      });

      it('answers no category when none is stored, and none when none is active', async () => {
        await expect(port.activeCategories()).resolves.toStrictEqual([]);

        await harness.store(
          category(1, { lifecycle_status: 'retired' }),
          category(2, { lifecycle_status: 'purging' }),
        );

        await expect(port.activeCategories()).resolves.toStrictEqual([]);
      });

      it('rejects when the store is down, never an empty list', async () => {
        const answer = harness.brokenPort().activeCategories();

        await expect(answer).rejects.toThrow();
      });
    });

    describe('setPositions', () => {
      it('gives each listed category its position and the time of the write, keeps every other field, and leaves the unlisted twin stored before them', async () => {
        // The twin is stored first and its id sorts below the targets', so a
        // write that loses its id, or reads it as `$lte`, reaches it.
        const twin = category(1, { sort_order: 7 });
        const targets = [
          category(2, { sort_order: 7 }),
          without(category(3), 'lifecycle_status', 'sort_order'),
          category(4, { sort_order: null }),
        ];
        const after = category(5, { sort_order: 8 });
        await harness.store(twin, ...targets, after);
        const ids = Object.freeze([
          categoryId(4),
          categoryId(2),
          categoryId(3),
        ]);

        const { value, window } = await timed(() => port.setPositions(ids));

        expect(value).toBeUndefined();
        expect(ids).toEqual([categoryId(4), categoryId(2), categoryId(3)]);
        const stored = await harness.stored();
        expect(stored).toStrictEqual([
          asStoredView(twin),
          {
            ...asStoredView(targets[0]),
            sort_order: 1,
            updatedAt: expect.any(Date),
          },
          {
            ...asStoredView(targets[1]),
            sort_order: 2,
            updatedAt: expect.any(Date),
          },
          {
            ...asStoredView(targets[2]),
            sort_order: 0,
            updatedAt: expect.any(Date),
          },
          asStoredView(after),
        ]);
        for (const index of [1, 2, 3]) {
          expectWrittenWithin(stored[index].updatedAt, window);
        }
      });

      it('moves the time of the write even when the position does not change', async () => {
        const twin = category(1);
        const target = category(2, { sort_order: 0 });
        await harness.store(twin, target);

        const { window } = await timed(() =>
          port.setPositions([categoryId(2)]),
        );

        const stored = await harness.stored();
        expect(stored).toStrictEqual([
          asStoredView(twin),
          { ...asStoredView(target), updatedAt: expect.any(Date) },
        ]);
        expectWrittenWithin(stored[1].updatedAt, window);
      });

      it.each([
        ['retired', { lifecycle_status: 'retired' }],
        ['purging', { lifecycle_status: 'purging' }],
        ['null', { lifecycle_status: null }],
      ])(
        'places a listed category whatever its status (%s)',
        async (_label, status) => {
          const twin = category(1, status);
          const target = category(2, status);
          await harness.store(twin, target);

          await port.setPositions([categoryId(2)]);

          expect(await harness.stored()).toStrictEqual([
            asStoredView(twin),
            {
              ...asStoredView(target),
              sort_order: 0,
              updatedAt: expect.any(Date),
            },
          ]);
        },
      );

      it('leaves an id listed twice at its last position', async () => {
        await harness.store(category(1), category(2), category(3));

        await port.setPositions([categoryId(2), categoryId(3), categoryId(2)]);

        expect(
          (await harness.stored()).map((row) => row.sort_order),
        ).toStrictEqual([1, 2, 1]);
      });

      it('changes and creates nothing for an id no category has, and still places the others', async () => {
        // Every stored category sorts above this id, so a write whose id is
        // widened to `$gte` moves category 1.
        await harness.store(category(1), category(2));

        await port.setPositions([NO_SUCH_ID, categoryId(2)]);

        expect(await harness.stored()).toStrictEqual([
          asStoredView(category(1)),
          {
            ...asStoredView(category(2)),
            sort_order: 1,
            updatedAt: expect.any(Date),
          },
        ]);
      });

      it('changes and creates nothing when no listed id is a category', async () => {
        await harness.store(category(1), category(2));

        await port.setPositions([NO_SUCH_ID]);

        expect(await harness.stored()).toStrictEqual([
          asStoredView(category(1)),
          asStoredView(category(2)),
        ]);
      });

      it('writes nothing for an empty list, and needs no store for it', async () => {
        await harness.store(category(1));

        await expect(port.setPositions([])).resolves.toBeUndefined();
        await expect(
          harness.brokenPort().setPositions([]),
        ).resolves.toBeUndefined();
        expect(await harness.stored()).toStrictEqual([
          asStoredView(category(1)),
        ]);
      });

      it('rejects when the store is down', async () => {
        const answer = harness.brokenPort().setPositions([categoryId(1)]);

        await expect(answer).rejects.toThrow();
      });

      it('rejects when the store refuses one write, and changes no category listed after it', async () => {
        const rows = [1, 2, 3, 4].map((n) => category(n, { sort_order: 9 }));
        await harness.store(...rows);
        await harness.refusePosition(1);

        const answer = port.setPositions([
          categoryId(1),
          categoryId(2),
          categoryId(3),
          categoryId(4),
        ]);

        await expect(answer).rejects.toThrow();
        const stored = await harness.stored();
        // The first may stay written (an ordered store) or not (a store that
        // writes all or nothing); the refused one and every later one stay.
        const firstWritten = stored[0].sort_order === 0;
        expect(stored[0]).toStrictEqual(
          firstWritten
            ? {
                ...asStoredView(rows[0]),
                sort_order: 0,
                updatedAt: expect.any(Date),
              }
            : asStoredView(rows[0]),
        );
        expect(stored.slice(1)).toStrictEqual(rows.slice(1).map(asStoredView));
      });
    });
  });
}
