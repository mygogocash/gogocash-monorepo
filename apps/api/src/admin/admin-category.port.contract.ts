import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import type { AdminCategoryPort, CategoryRow } from './admin-category.port';

/**
 * The contract every `AdminCategoryPort` adapter keeps (#6402 Part 28). In CI
 * the real MongoDB adapter runs it over an in-memory model and the real
 * transaction adapter (`admin-category.port.contract.fake.spec.ts`); a real
 * replica set runs it with `npm run test:mongo`
 * (`admin-category.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * - Values keep their types: an id answers as the store's id and a date as a
 *   date, never as text (`typed` below compares each value with its type).
 * - Every read and write of a stored target by id stores the target's twin
 *   FIRST (every field the same but the id, which sorts just below, and the
 *   name and normalized name the store holds unique) and a row above it, so a
 *   dropped id, or one widened either way, reaches another row. An id no row
 *   has is probed between stored ids and below them, and an id that cannot
 *   be one rejects.
 * - A lean read answers values as stored (a number where the schema says
 *   text, a text where it says number, no default); a schema read answers the
 *   schema's defaults and casts.
 * - Each clause of a filter has its own decoy: the active read and the save
 *   by revision meet a target that differs in that clause alone (retired,
 *   purging, no lifecycle; another revision, a revision stored as text) with
 *   an active twin at the same revision stored first, and nothing is answered
 *   or written.
 * - A call that takes a token runs in its run: the active read sees the
 *   run's own save, which a read outside the run does not; a save with the
 *   token is gone when the run throws after it. A duplicate key inside a run,
 *   on the name or on the partial normalized-name index, rejects with
 *   `DuplicateKeyError`, spoils the token and commits nothing.
 * - The legacy save answers `'duplicate'` for a name another category holds
 *   as written, and saves a name another category holds in another case. A
 *   store that is down makes it reject with the store's own failure, never
 *   `'duplicate'`, for a save with a name and for one without. The rest of
 *   the service's old check (a duplicate refused on a save with no name, and
 *   any other code) cannot be made by a store-neutral case:
 *   `admin-category.mongo.adapter.spec.ts` pins it on the adapter.
 * - Every method rejects on a store that is down with that store's own
 *   failure (`isStoreFailure`, so a rejection of the adapter's own, such as a
 *   bug, fails the case), and none throws at once.
 */
export interface AdminCategoryContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): AdminCategoryPort;
  /** The transaction port over the same store, for the runs a token comes from. */
  transactions(): TransactionPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(...rows: Row[]): Promise<void>;
  /** Every committed row as stored, read outside the port, in the order stored. */
  stored(): Promise<Row[]>;
  /**
   * A stored category as the category schema reads it back: the schema's
   * defaults for the fields the row lacks, each value cast to its field's
   * type, the fields the row has and the schema lacks kept.
   */
  asRead(row: Row): Row;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminCategoryPort;
  /**
   * Whether `error` is the failure the broken port's database raises (a read
   * that fails, a write it refuses), and not an error of the adapter's own.
   */
  isStoreFailure(error: unknown): boolean;
  /** Whether `error` is the refusal of an id that cannot be a category id. */
  isRefusedId(error: unknown): boolean;
  /** True when the store does not persist Mongoose `__v` (`categories` on PG). */
  readonly omitVersion?: boolean;
}

type Row = Record<string, unknown>;

const hexOf = (n: number) => `6428c1${String(n).padStart(18, '0')}`;
/** A category's id, as the port takes it. */
const categoryKey = (n: number) => hexOf(n);
const oid = (hex: string) => new Types.ObjectId(hex);

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const MEDIA = 'https://media.example.invalid/categories';

/** A stored category: every field the schema has that the update methods touch, and one it lacks. */
function category(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(categoryKey(n)),
    name: `Synthetic Category ${n}`,
    name_normalized: `synthetic category ${n}`,
    icon_key: 'shopping',
    lifecycle_status: 'active',
    revision: 1,
    image: `${MEDIA}/${n}.png`,
    image_asset: {
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: `category-media:${categoryKey(n)}`,
      owner_attempt_token: `synthetic-attempt-${n}`,
      url: `${MEDIA}/${n}.png`,
      bucket: 'synthetic-bucket',
      object_key: `categories/${n}.png`,
      sha256: 'a'.repeat(64),
      original_name: `${n}.png`,
      content_type: 'image/png',
      uploaded_at: SEEDED,
      size_bytes: 1024,
    },
    banner: `${MEDIA}/${n}-wide.png`,
    sort_order: n,
    synthetic_unschemed: `kept ${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/** The twin of category `n`, stored first: id `n - 1`, every field the same but the unique ones. */
function twinOf(n: number, overrides: Row = {}): Row {
  return category(n, {
    _id: oid(categoryKey(n - 1)),
    name: `Synthetic Twin ${n}`,
    name_normalized: `synthetic twin ${n}`,
    ...overrides,
  });
}

/**
 * A value with each id and date marked with its type, at any depth, so a
 * comparison sees an id that became text, or a date that became a number.
 */
function typed(value: unknown): unknown {
  if (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return { $oid: (value as Types.ObjectId).toHexString() };
  }
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => typed(item));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, typed(item)]),
  );
}

/** A plain object: no document methods, no class. */
function expectPlainRow(row: unknown): void {
  expect(row).not.toBeNull();
  expect(typeof row).toBe('object');
  expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
  expect((row as { toObject?: unknown }).toObject).toBeUndefined();
  expect((row as { save?: unknown }).save).toBeUndefined();
}

/** Runs a call, failing the test (by name) if it throws at once; answers what it returned. */
function called<T>(call: () => Promise<T>): Promise<T> {
  let answer: Promise<T> | undefined;
  expect(() => {
    answer = call();
  }).not.toThrow();
  void Promise.resolve(answer).catch(() => undefined);
  return answer as Promise<T>;
}

/**
 * Runs a call inside a run and notes whether it threw at once. The note is
 * read after the run: an assertion failed inside the run would only reject
 * the run, which a test that asks for a rejection takes as a pass.
 */
function noteThrowAtOnce<T>(
  note: { atOnce: boolean },
  call: () => Promise<T>,
): Promise<T> {
  try {
    return call();
  } catch (error) {
    note.atOnce = true;
    throw error;
  }
}

/** What a promise rejected with; fails the test when it resolves. */
async function rejectionOf(answer: Promise<unknown>): Promise<unknown> {
  let error: unknown;
  let rejected = false;
  try {
    await answer;
  } catch (thrown) {
    rejected = true;
    error = thrown;
  }
  expect(rejected).toBe(true);
  return error;
}

/** A stored row's `updatedAt`, after checking a write stamped it, and the row without it. */
function stamped(row: Row | undefined): Row {
  expect(row).toBeDefined();
  const { updatedAt, ...rest } = row as Row;
  expect(updatedAt).toBeInstanceOf(Date);
  expect((updatedAt as Date).getTime()).toBeGreaterThan(SEEDED.getTime());
  return rest;
}

/** A row without its `updatedAt`. */
function unstamped(row: Row): Row {
  const { updatedAt: _stamp, ...rest } = row;
  void _stamp;
  return rest;
}

const isId = (row: Row, n: number) =>
  (row._id as Types.ObjectId).toHexString() === categoryKey(n);

/** Thrown inside a run after its writes, to roll the run back. */
class RollBack extends Error {}

type ByIdRead = [
  string,
  (port: AdminCategoryPort, id: string) => Promise<unknown>,
];
/**
 * The two reads by id that answer every field as stored: the audit's before
 * (by the route's id) and the committed owner. `categoryToEdit`, read
 * through the schema, has its own cases below.
 */
const AS_STORED: ByIdRead = ['storedCategory', (p, id) => p.storedCategory(id)];
const COMMITTED: ByIdRead = [
  'committedCategory',
  (p, id) => p.committedCategory(id),
];

/** The fields a save by revision sets: a new image and its asset, as the media commit sets them. */
function imageSet(n: number): Row {
  return {
    image: `${MEDIA}/fresh-${n}.png`,
    image_asset: {
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: `category-media:${categoryKey(n)}`,
      owner_attempt_token: `synthetic-fresh-${n}`,
      url: `${MEDIA}/fresh-${n}.png`,
      bucket: 'synthetic-bucket',
      object_key: `categories/fresh-${n}.png`,
      sha256: 'b'.repeat(64),
      original_name: `fresh-${n}.png`,
      content_type: 'image/png',
      uploaded_at: SEEDED,
      size_bytes: 2048,
    },
  };
}

/** The broken port's calls outside a run, one per method. */
type MethodCall = [string, (port: AdminCategoryPort) => Promise<unknown>];
const OUTSIDE_A_RUN: ReadonlyArray<MethodCall> = [
  ['storedCategory', (p) => p.storedCategory(categoryKey(1))],
  ['categoryToEdit', (p) => p.categoryToEdit(categoryKey(1))],
  [
    'saveLegacyCategory, with a name',
    (p) =>
      p.saveLegacyCategory(categoryKey(1), {
        name: 'Synthetic Down',
        image: `${MEDIA}/1.png`,
        banner: `${MEDIA}/1-wide.png`,
      }),
  ],
  [
    'saveLegacyCategory, with no name',
    (p) =>
      p.saveLegacyCategory(categoryKey(1), {
        image: `${MEDIA}/1.png`,
        banner: `${MEDIA}/1-wide.png`,
      }),
  ],
  ['committedCategory', (p) => p.committedCategory(categoryKey(1))],
];

type InRunCall = [
  string,
  (port: AdminCategoryPort, tx: TransactionToken) => Promise<unknown>,
];
const IN_A_RUN: ReadonlyArray<InRunCall> = [
  ['activeCategoryInRun', (p, tx) => p.activeCategoryInRun(categoryKey(1), tx)],
  [
    'saveCategoryAtRevision',
    (p, tx) => p.saveCategoryAtRevision(categoryKey(1), 1, imageSet(1), tx),
  ],
];

export function describeAdminCategoryPortContract(
  name: string,
  harness: () => AdminCategoryContractHarness,
): void {
  describe(`AdminCategoryPort contract: ${name}`, () => {
    let h: AdminCategoryContractHarness;
    let port: AdminCategoryPort;
    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    beforeAll(() => {
      h = harness();
    });

    beforeEach(async () => {
      await h.reset();
      port = h.port();
    });

    const storedCategory = async (n: number) =>
      (await h.stored()).find((row) => isId(row, n));
    const expectedTyped = (value: unknown): unknown => {
      if (!h.omitVersion) return typed(value);
      if (Array.isArray(value)) return value.map((item) => expectedTyped(item));
      if (value && typeof value === 'object') {
        const { __v: _omit, ...rest } = value as Record<string, unknown>;
        return typed(rest);
      }
      return typed(value);
    };

    // =======================================================================
    // The reads by id: the audit's before, the committed owner (as stored)
    // and the legacy save's read (as the schema reads it)
    // =======================================================================
    describe.each([AS_STORED, COMMITTED])('%s (as stored)', (_m, read) => {
      it('answers the category of the id, every field as stored, ids as ids and dates as dates, past a twin stored first', async () => {
        const target = category(21);
        await h.store(twinOf(21), target, category(22));
        expect(typed(await read(port, categoryKey(21)))).toStrictEqual(
          expectedTyped(target),
        );
      });

      it('answers each value as stored: a number image and banner, a text revision, no default for a missing lifecycle', async () => {
        const target = category(23, {
          image: 7,
          banner: 8,
          revision: '1',
          lifecycle_status: undefined,
        });
        delete target.lifecycle_status;
        await h.store(twinOf(23), target, category(24));
        const answer = (await read(port, categoryKey(23))) as Row;
        expect(answer.image).toBe(7);
        expect(answer.banner).toBe(8);
        expect(answer.revision).toBe('1');
        expect('lifecycle_status' in answer).toBe(false);
        expect(typed(answer)).toStrictEqual(expectedTyped(target));
      });

      it('answers no document: a plain object', async () => {
        await h.store(twinOf(24), category(24), category(25));
        expectPlainRow(await read(port, categoryKey(24)));
      });

      it('answers null for an id no category has, between stored ids and below them', async () => {
        await h.store(category(26), category(28));
        await expect(read(port, categoryKey(27))).resolves.toBeNull();
        await expect(read(port, categoryKey(25))).resolves.toBeNull();
      });

      it('takes the id in either case', async () => {
        const target = category(29);
        await h.store(twinOf(29), target, category(30));
        expect(
          typed(await read(port, categoryKey(29).toUpperCase())),
        ).toStrictEqual(expectedTyped(target));
      });
    });

    describe('storedCategory', () => {
      it('rejects an id that cannot be a category id, and does not throw at once', async () => {
        await h.store(category(31));
        const refused = await rejectionOf(
          called(() => port.storedCategory('not-an-objectid')),
        );
        expect(h.isRefusedId(refused)).toBe(true);
      });
    });

    describe('categoryToEdit (as the schema reads it)', () => {
      it('answers the category of the id as the schema reads it back, ids as ids and dates as dates, past a twin stored first', async () => {
        const target = category(41);
        await h.store(twinOf(41), target, category(42));
        expect(typed(await port.categoryToEdit(categoryKey(41)))).toStrictEqual(
          expectedTyped(h.asRead(target)),
        );
      });

      it("fills the schema's defaults and casts each value to its field's type: a number image and banner as text, a text revision as a number", async () => {
        const target = category(43, { image: 7, banner: 8, revision: '1' });
        delete target.lifecycle_status;
        await h.store(twinOf(43), target, category(44));
        const answer = (await port.categoryToEdit(categoryKey(43))) as Row;
        expect(answer.image).toBe('7');
        expect(answer.banner).toBe('8');
        expect(answer.revision).toBe(1);
        expect(answer.lifecycle_status).toBe('active');
        expect(answer.synthetic_unschemed).toBe('kept 43');
        expect(typed(answer)).toStrictEqual(expectedTyped(h.asRead(target)));
      });

      it('fills the default revision of a legacy row that stores none, and leaves out an image and a banner it does not store', async () => {
        const target = category(44);
        delete target.revision;
        delete target.image;
        delete target.image_asset;
        delete target.banner;
        await h.store(twinOf(44), target, category(45));
        const answer = (await port.categoryToEdit(categoryKey(44))) as Row;
        expect(answer.revision).toBe(1);
        expect('image' in answer).toBe(false);
        expect('banner' in answer).toBe(false);
        expect('image_asset' in answer).toBe(false);
      });

      it('answers no document: a plain object', async () => {
        await h.store(twinOf(45), category(45), category(46));
        expectPlainRow(await port.categoryToEdit(categoryKey(45)));
      });

      it('answers null for an id no category has, between stored ids and below them, and takes the id in either case', async () => {
        const target = category(47);
        await h.store(twinOf(47), target, category(49));
        await expect(port.categoryToEdit(categoryKey(48))).resolves.toBeNull();
        await expect(port.categoryToEdit(categoryKey(40))).resolves.toBeNull();
        expect(
          typed(await port.categoryToEdit(categoryKey(47).toUpperCase())),
        ).toStrictEqual(expectedTyped(h.asRead(target)));
      });

      it('rejects an id that cannot be a category id, and does not throw at once', async () => {
        await h.store(category(50));
        const refused = await rejectionOf(
          called(() => port.categoryToEdit('not-an-objectid')),
        );
        expect(h.isRefusedId(refused)).toBe(true);
      });
    });

    // =======================================================================
    // saveLegacyCategory
    // =======================================================================
    describe('saveLegacyCategory', () => {
      it('sets the name, the image and the banner, stamps updatedAt, changes no other field and no other category, and answers the row as written as the schema reads it back', async () => {
        const twin = twinOf(61);
        const above = category(62);
        await h.store(twin, category(61), above);
        const edit = {
          name: 'Synthetic Renamed 61',
          image: `${MEDIA}/new-61.png`,
          banner: `${MEDIA}/new-61-wide.png`,
        };
        const answer = await port.saveLegacyCategory(categoryKey(61), edit);
        const written = await storedCategory(61);
        expect(typed(stamped(written))).toStrictEqual(
          expectedTyped(unstamped({ ...category(61), ...edit })),
        );
        expect(answer).toStrictEqual({
          outcome: 'saved',
          category: expect.any(Object),
        });
        const saved = (answer as { category: CategoryRow }).category;
        expectPlainRow(saved);
        expect(typed(saved)).toStrictEqual(
          expectedTyped(h.asRead(written as Row)),
        );
        expect(typed(await storedCategory(60))).toStrictEqual(
          expectedTyped(twin),
        );
        expect(typed(await storedCategory(62))).toStrictEqual(
          expectedTyped(above),
        );
      });

      it('with no name, keeps the stored name and sets the image and the banner', async () => {
        await h.store(twinOf(63), category(63), category(64));
        const answer = await port.saveLegacyCategory(categoryKey(63), {
          image: `${MEDIA}/new-63.png`,
          banner: `${MEDIA}/new-63-wide.png`,
        });
        const written = await storedCategory(63);
        expect(typed(stamped(written))).toStrictEqual(
          expectedTyped(
            unstamped({
              ...category(63),
              image: `${MEDIA}/new-63.png`,
              banner: `${MEDIA}/new-63-wide.png`,
            }),
          ),
        );
        expect((answer as { category: Row }).category.name).toBe(
          'Synthetic Category 63',
        );
      });

      it('writes a number image as text, as the schema casts it', async () => {
        await h.store(twinOf(64), category(64, { image: 7 }), category(65));
        await port.saveLegacyCategory(categoryKey(64), {
          image: 7,
          banner: `${MEDIA}/64-wide.png`,
        });
        expect((await storedCategory(64))?.image).toBe('7');
      });

      it('writes no field whose value is undefined: the stored value stays, uncast', async () => {
        await h.store(twinOf(65), category(65, { banner: 8 }), category(66));
        const answer = await port.saveLegacyCategory(categoryKey(65), {
          image: `${MEDIA}/new-65.png`,
          banner: undefined,
        });
        const written = await storedCategory(65);
        expect(written?.banner).toBe(8);
        expect(written?.image).toBe(`${MEDIA}/new-65.png`);
        expect((answer as { category: Row }).category.banner).toBe('8');
      });

      it('answers saved with no category, and writes nothing, for an id no category has (between stored ids and below them)', async () => {
        await h.store(category(66), category(68));
        const before = await h.stored();
        for (const missing of [67, 60]) {
          await expect(
            port.saveLegacyCategory(categoryKey(missing), {
              name: 'Synthetic Nobody',
              image: `${MEDIA}/nobody.png`,
              banner: `${MEDIA}/nobody-wide.png`,
            }),
          ).resolves.toStrictEqual({ outcome: 'saved', category: null });
        }
        expect(typed(await h.stored())).toStrictEqual(typed(before));
      });

      it('takes the id in either case', async () => {
        await h.store(twinOf(69), category(69), category(70));
        await port.saveLegacyCategory(categoryKey(69).toUpperCase(), {
          image: `${MEDIA}/new-69.png`,
          banner: `${MEDIA}/new-69-wide.png`,
        });
        expect((await storedCategory(69))?.image).toBe(`${MEDIA}/new-69.png`);
      });

      it('rejects an id that cannot be a category id, and does not throw at once', async () => {
        await h.store(category(76));
        const before = await h.stored();
        const refused = await rejectionOf(
          called(() =>
            port.saveLegacyCategory('not-an-objectid', {
              image: `${MEDIA}/x.png`,
              banner: `${MEDIA}/x-wide.png`,
            }),
          ),
        );
        expect(h.isRefusedId(refused)).toBe(true);
        expect(typed(await h.stored())).toStrictEqual(typed(before));
      });

      it("answers 'duplicate', and writes nothing, for a name another category holds", async () => {
        await h.store(category(70), twinOf(72), category(72), category(73));
        const before = await h.stored();
        await expect(
          port.saveLegacyCategory(categoryKey(72), {
            name: 'Synthetic Category 70',
            image: `${MEDIA}/new-72.png`,
            banner: `${MEDIA}/new-72-wide.png`,
          }),
        ).resolves.toStrictEqual({ outcome: 'duplicate' });
        expect(typed(await h.stored())).toStrictEqual(typed(before));
      });

      it('saves a name another category holds in another case: the store holds names unique as written', async () => {
        await h.store(category(72), twinOf(74), category(74), category(75));
        const answer = await port.saveLegacyCategory(categoryKey(74), {
          name: 'SYNTHETIC CATEGORY 72',
          image: `${MEDIA}/74.png`,
          banner: `${MEDIA}/74-wide.png`,
        });
        expect(answer).toMatchObject({ outcome: 'saved' });
        const written = await storedCategory(74);
        expect(written?.name).toBe('SYNTHETIC CATEGORY 72');
        // The legacy save never writes the normalized name.
        expect(written?.name_normalized).toBe('synthetic category 74');
      });
    });

    // =======================================================================
    // activeCategoryInRun
    // =======================================================================
    describe('activeCategoryInRun', () => {
      it('answers the active category of the id, every field as stored, past an active twin stored first', async () => {
        const target = category(81, { image: 7 });
        await h.store(twinOf(81), target, category(82));
        const answer = await run((tx) =>
          port.activeCategoryInRun(categoryKey(81), tx),
        );
        expect(typed(answer)).toStrictEqual(expectedTyped(target));
        expectPlainRow(answer);
      });

      it.each([
        ['retired', { lifecycle_status: 'retired' }],
        ['purging', { lifecycle_status: 'purging' }],
        ['stored with no lifecycle', { lifecycle_status: undefined }],
      ])(
        'answers null for a category of the id that is %s, past an active twin stored first',
        async (_case, overrides) => {
          const target = category(83, overrides);
          if (target.lifecycle_status === undefined) {
            delete target.lifecycle_status;
          }
          await h.store(twinOf(83), target, category(84));
          await expect(
            run((tx) => port.activeCategoryInRun(categoryKey(83), tx)),
          ).resolves.toBeNull();
        },
      );

      it('answers null for an id no category has, between stored ids and below them', async () => {
        await h.store(category(86), category(88));
        await expect(
          run((tx) => port.activeCategoryInRun(categoryKey(87), tx)),
        ).resolves.toBeNull();
        await expect(
          run((tx) => port.activeCategoryInRun(categoryKey(80), tx)),
        ).resolves.toBeNull();
      });

      it('takes the id in either case', async () => {
        const target = category(89);
        await h.store(twinOf(89), target, category(90));
        expect(
          typed(
            await run((tx) =>
              port.activeCategoryInRun(categoryKey(89).toUpperCase(), tx),
            ),
          ),
        ).toStrictEqual(expectedTyped(target));
      });

      it("answers the category as the run sees it: the run's own save, which a read outside the run does not see", async () => {
        await h.store(twinOf(90), category(90), category(91));
        let inside: unknown;
        let outside: unknown;
        await run(async (tx) => {
          await port.saveCategoryAtRevision(
            categoryKey(90),
            1,
            imageSet(90),
            tx,
          );
          inside = await port.activeCategoryInRun(categoryKey(90), tx);
          outside = await port.storedCategory(categoryKey(90));
        });
        expect((inside as Row).revision).toBe(2);
        expect((inside as Row).image).toBe(`${MEDIA}/fresh-90.png`);
        expect((outside as Row).revision).toBe(1);
        expect((outside as Row).image).toBe(`${MEDIA}/90.png`);
      });
    });

    // =======================================================================
    // saveCategoryAtRevision
    // =======================================================================
    describe('saveCategoryAtRevision', () => {
      it('sets the fields, raises the revision by one, stamps updatedAt, changes no other field and no other category (the twin at the same revision included), and answers the row as written as stored', async () => {
        const twin = twinOf(101);
        const above = category(102);
        await h.store(twin, category(101, { banner: 7 }), above);
        const answer = await run((tx) =>
          port.saveCategoryAtRevision(categoryKey(101), 1, imageSet(101), tx),
        );
        const written = await storedCategory(101);
        expect(typed(stamped(written))).toStrictEqual(
          expectedTyped(
            unstamped({
              ...category(101, { banner: 7 }),
              ...imageSet(101),
              revision: 2,
            }),
          ),
        );
        expectPlainRow(answer);
        expect(typed(answer)).toStrictEqual(expectedTyped(written));
        expect((answer as Row).banner).toBe(7);
        expect(typed(await storedCategory(100))).toStrictEqual(
          expectedTyped(twin),
        );
        expect(typed(await storedCategory(102))).toStrictEqual(
          expectedTyped(above),
        );
      });

      it('sets a name and a normalized name with the images', async () => {
        await h.store(twinOf(103), category(103), category(104));
        await run((tx) =>
          port.saveCategoryAtRevision(
            categoryKey(103),
            1,
            {
              name: 'Synthetic Renamed 103',
              name_normalized: 'synthetic renamed 103',
              ...imageSet(103),
            },
            tx,
          ),
        );
        const written = await storedCategory(103);
        expect(written?.name).toBe('Synthetic Renamed 103');
        expect(written?.name_normalized).toBe('synthetic renamed 103');
        expect(written?.revision).toBe(2);
      });

      it.each<[string, Row, unknown]>([
        ['at another revision', { revision: 2 }, 1],
        ['retired', { lifecycle_status: 'retired' }, 1],
        ['purging', { lifecycle_status: 'purging' }, 1],
        ['stored with no lifecycle', { lifecycle_status: undefined }, 1],
        // The revision as the active read answered it: the text as stored.
        ['storing its revision as text', { revision: '1' }, '1'],
      ])(
        'answers null, and writes nothing, for a category of the id %s, past an active twin at the same revision stored first',
        async (_case, overrides, revision) => {
          const target = category(105, overrides);
          if (target.lifecycle_status === undefined) {
            delete target.lifecycle_status;
          }
          await h.store(twinOf(105), target, category(106));
          const before = await h.stored();
          await expect(
            run((tx) =>
              port.saveCategoryAtRevision(
                categoryKey(105),
                revision,
                imageSet(105),
                tx,
              ),
            ),
          ).resolves.toBeNull();
          expect(typed(await h.stored())).toStrictEqual(typed(before));
        },
      );

      it('given no revision (the active read found none stored), matches only a category that stores none: null for one at revision 1, and a save that stores revision 1 for one with none', async () => {
        const unrevised = category(97);
        const unrevisedTwin = twinOf(97);
        delete unrevised.revision;
        delete unrevisedTwin.revision;
        await h.store(
          twinOf(95),
          category(95),
          unrevisedTwin,
          unrevised,
          category(98),
        );
        const atOne = await run((tx) =>
          port.saveCategoryAtRevision(
            categoryKey(95),
            undefined,
            imageSet(95),
            tx,
          ),
        );
        expect(atOne).toBeNull();
        expect(typed(await storedCategory(95))).toStrictEqual(
          expectedTyped(category(95)),
        );
        const saved = await run((tx) =>
          port.saveCategoryAtRevision(
            categoryKey(97),
            undefined,
            imageSet(97),
            tx,
          ),
        );
        expect((saved as Row).revision).toBe(1);
        expect((await storedCategory(97))?.image).toBe(`${MEDIA}/fresh-97.png`);
        expect(typed(await storedCategory(96))).toStrictEqual(
          expectedTyped(unrevisedTwin),
        );
      });

      it('answers null, and writes nothing, for an id no category has, between stored ids and below them', async () => {
        await h.store(category(108), category(110));
        const before = await h.stored();
        for (const missing of [109, 100]) {
          await expect(
            run((tx) =>
              port.saveCategoryAtRevision(
                categoryKey(missing),
                1,
                imageSet(missing),
                tx,
              ),
            ),
          ).resolves.toBeNull();
        }
        expect(typed(await h.stored())).toStrictEqual(typed(before));
      });

      it('takes the id in either case', async () => {
        await h.store(twinOf(111), category(111), category(112));
        await run((tx) =>
          port.saveCategoryAtRevision(
            categoryKey(111).toUpperCase(),
            1,
            imageSet(111),
            tx,
          ),
        );
        expect((await storedCategory(111))?.revision).toBe(2);
      });

      it('with a token, commits with its run', async () => {
        await h.store(twinOf(112), category(112), category(113));
        await run((tx) =>
          port.saveCategoryAtRevision(categoryKey(112), 1, imageSet(112), tx),
        );
        expect((await storedCategory(112))?.image).toBe(
          `${MEDIA}/fresh-112.png`,
        );
      });

      it('with a token, is gone when its run throws after it', async () => {
        await h.store(twinOf(113), category(113), category(114));
        const before = await h.stored();
        await expect(
          run(async (tx) => {
            await port.saveCategoryAtRevision(
              categoryKey(113),
              1,
              imageSet(113),
              tx,
            );
            throw new RollBack('after the save');
          }),
        ).rejects.toBeInstanceOf(RollBack);
        expect(typed(await h.stored())).toStrictEqual(typed(before));
      });

      it.each<[string, Row]>([
        ['the name', { name: 'Synthetic Category 110' }],
        [
          'the normalized name (the partial index; the name itself is free)',
          {
            name: 'Synthetic Free Name 115',
            name_normalized: 'synthetic category 110',
          },
        ],
      ])(
        'in a run, a duplicate key on %s rejects with DuplicateKeyError, spoils the token and commits nothing',
        async (_index, taken) => {
          await h.store(
            category(110),
            twinOf(115),
            category(115),
            category(116),
          );
          const before = await h.stored();
          const thrown: unknown[] = [];
          await expect(
            run(async (tx) => {
              thrown.push(
                await rejectionOf(
                  port.saveCategoryAtRevision(
                    categoryKey(115),
                    1,
                    { ...taken, ...imageSet(115) },
                    tx,
                  ),
                ),
              );
              thrown.push(
                await rejectionOf(
                  port.activeCategoryInRun(categoryKey(115), tx),
                ),
              );
              throw thrown[0];
            }),
          ).rejects.toBeInstanceOf(DuplicateKeyError);
          expect(thrown[0]).toBeInstanceOf(DuplicateKeyError);
          expect(thrown[1]).toBe(thrown[0]);
          expect(typed(await h.stored())).toStrictEqual(typed(before));
        },
      );

      it('in a run, saves a category that stores no normalized name beside a twin that stores none either: the partial index holds text only', async () => {
        const twin = twinOf(119);
        const target = category(119);
        delete twin.name_normalized;
        delete target.name_normalized;
        await h.store(twin, target, category(120));
        const answer = await run((tx) =>
          port.saveCategoryAtRevision(categoryKey(119), 1, imageSet(119), tx),
        );
        expect((answer as Row).revision).toBe(2);
        expect('name_normalized' in (answer as Row)).toBe(false);
      });
    });

    // =======================================================================
    // A store that is down
    // =======================================================================
    describe('a store that is down', () => {
      it.each(OUTSIDE_A_RUN)(
        "%s rejects with the store's own failure, and does not throw at once",
        async (_method, call) => {
          const broken = h.brokenPort();
          const failure = await rejectionOf(called(() => call(broken)));
          expect(h.isStoreFailure(failure)).toBe(true);
        },
      );

      it.each(IN_A_RUN)(
        "%s rejects in a run with the store's own failure, and does not throw at once",
        async (_method, call) => {
          const broken = h.brokenPort();
          const note = { atOnce: false };
          const failure = await rejectionOf(
            run((tx) => noteThrowAtOnce(note, () => call(broken, tx))),
          );
          expect(note.atOnce).toBe(false);
          expect(h.isStoreFailure(failure)).toBe(true);
        },
      );
    });
  });
}
