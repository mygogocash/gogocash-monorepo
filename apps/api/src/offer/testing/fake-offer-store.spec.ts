import { Types } from 'mongoose';

import {
  brokenOfferStore,
  fakeOfferStore,
  type FakeOfferStore,
} from './fake-offer-store';

/**
 * The in-memory offer store, tested on its own (#6463 Part 12). The contract
 * fake specs prove the read adapters over it, so a fake that stopped doing one
 * of the things below would still pass them. StrykerJS on `fake-offer-store.ts`
 * (18 Nov 2026) found each gap as mutants no test failed:
 *
 * - the unique keys: nothing inserted a repeated key, or a store with no key;
 * - the document a read answers when it never called `lean()` (browse mode),
 *   and the plain row it answers when it did;
 * - `limit(0)` reading every row, as the server does;
 * - the broken store: the contracts only expect "some error", so a TypeError
 *   from a chain method it lacks passed as "the store is down";
 * - the projection guard: nothing sent a dotted or a negated field name.
 */
type Row = Record<string, unknown>;

/** The chain every query of the fake answers; `skip` and `limit` are browse mode's. */
type Query = PromiseLike<unknown> & {
  select(fields: string): Query;
  sort(order: Record<string, 1 | -1>): Query;
  maxTimeMS(ms: number): Query;
  lean(): Query;
  skip(count: number): Query;
  limit(count: number): Query;
  exec(): Promise<unknown>;
};

/** What an adapter holds in place of a Mongoose model. */
type Model = {
  find(filter: Row): Query;
  findOne(filter: Row): Query;
  findById(id: unknown): Query;
  countDocuments(filter: Row): Query;
};

type HydratedRow = { toObject(): Row };

const modelOf = (store: FakeOfferStore): Model => store.model as Model;

const oid = (n: number) => new Types.ObjectId(n.toString(16).padStart(24, '0'));

const shop = (n: number, over: Row = {}): Row => ({
  _id: oid(n),
  source: 'involve',
  offer_id: n,
  offer_name: `Shop ${n}`,
  ...over,
});

const offerIdsOf = (rows: unknown): unknown[] =>
  (rows as Row[]).map((row) => row.offer_id);

/** A Mongoose document stand-in: it has toObject() and is not a plain object. */
const isDocument = (value: unknown): boolean =>
  typeof (value as { toObject?: unknown }).toObject === 'function' &&
  Object.getPrototypeOf(value) !== Object.prototype;

/** A lean row: a plain object with no toObject(). */
const isPlainRow = (value: unknown): boolean =>
  Object.getPrototypeOf(value) === Object.prototype &&
  !('toObject' in (value as object));

describe('the unique keys of the fake offer store', () => {
  const store = fakeOfferStore({ uniqueKeys: [['source', 'offer_id']] });
  beforeEach(() => store.clear());

  it('refuses a second row with the same { source, offer_id }, says which key repeated, and stores nothing for it', () => {
    store.insert([shop(1)]);

    expect(() => store.insert([shop(1, { offer_name: 'Again' })])).toThrow(
      new Error('E11000 duplicate source, offer_id'),
    );
    expect(store.rows()).toEqual([shop(1)]);
  });

  it('refuses a repeat inside one insert, and keeps the rows stored before it', () => {
    expect(() => store.insert([shop(1), shop(2), shop(1)])).toThrow(
      new Error('E11000 duplicate source, offer_id'),
    );
    expect(offerIdsOf(store.rows())).toEqual([1, 2]);
  });

  it('accepts rows that differ in either field of the key: another source, another offer_id', () => {
    store.insert([shop(1), shop(2), shop(1, { source: 'accesstrade' })]);

    expect(store.rows().map((row) => [row.source, row.offer_id])).toEqual([
      ['involve', 1],
      ['involve', 2],
      ['accesstrade', 1],
    ]);
  });

  it('checks each key of the list on its own, and names the one that repeated', () => {
    const named = fakeOfferStore({ uniqueKeys: [['name'], ['code']] });
    named.insert([{ name: 'Food', code: 'F' }]);

    expect(() => named.insert([{ name: 'Food', code: 'X' }])).toThrow(
      new Error('E11000 duplicate name'),
    );
    expect(() => named.insert([{ name: 'Fish', code: 'F' }])).toThrow(
      new Error('E11000 duplicate code'),
    );
    expect(named.rows()).toEqual([{ name: 'Food', code: 'F' }]);
  });

  it('keeps no unique key unless one is given: the same row twice is two rows', () => {
    const open = fakeOfferStore();

    open.insert([shop(1)]);
    open.insert([shop(1)]);

    expect(open.rows()).toEqual([shop(1), shop(1)]);
  });
});

describe('the rows the fake offer store keeps', () => {
  it('starts empty, and answers copies: changing an answered row changes no stored row', () => {
    const store = fakeOfferStore();
    expect(store.rows()).toEqual([]);

    store.insert([shop(1)]);
    const answered = store.rows();
    answered[0].offer_name = 'Changed';

    expect(store.rows()).toEqual([shop(1)]);
  });
});

describe('what a read answers in browse mode', () => {
  let store: FakeOfferStore;
  let model: Model;
  // A fresh row each time: the store keeps what it is given, nested parts too.
  const firstRow = () =>
    shop(1, { product_type: [{ name: 'All', owner: oid(9) }] });

  // The store is built here, not when the suite is declared: a store that
  // cannot be built then fails each test by name, not the whole file at once.
  beforeEach(() => {
    store = fakeOfferStore({ browse: true });
    model = modelOf(store);
    store.insert([firstRow(), shop(2)]);
  });

  it('answers documents to a find that never called lean(), awaited or through exec(), each with toObject() answering the stored row', async () => {
    const awaited = (await model.find({})) as HydratedRow[];
    const executed = (await model.find({}).exec()) as HydratedRow[];

    expect(awaited.map(isDocument)).toEqual([true, true]);
    expect(executed.map(isDocument)).toEqual([true, true]);
    expect(awaited.map((document) => document.toObject())).toEqual([
      firstRow(),
      shop(2),
    ]);
  });

  it('answers plain rows to a find that called lean(), and records the flag', async () => {
    const rows = (await model.find({}).select('offer_id').lean()) as unknown[];

    expect(rows.map(isPlainRow)).toEqual([true, true]);
    expect(rows).toEqual([
      { _id: oid(1), offer_id: 1 },
      { _id: oid(2), offer_id: 2 },
    ]);
    expect(store.calls).toEqual([
      { method: 'find', filter: {}, select: 'offer_id', lean: true },
    ]);
  });

  it('answers a document to findOne and findById that never called lean(), a plain row once they did, and null for no row', async () => {
    const found = [
      await model.findOne({ offer_id: 1 }),
      await model.findById(oid(2)),
    ];
    const lean = [
      await model.findOne({ offer_id: 1 }).lean(),
      await model.findById(oid(2)).lean(),
    ];

    expect(found.map(isDocument)).toEqual([true, true]);
    expect(lean.map(isPlainRow)).toEqual([true, true]);
    expect((found[0] as HydratedRow).toObject()).toEqual(firstRow());
    expect(lean).toEqual([firstRow(), shop(2)]);
    expect(await model.findOne({ offer_id: 99 })).toBeNull();
    expect(await model.findById(oid(99)).lean()).toBeNull();
  });

  it('shows a document the fields select named and the _id, and nothing else', async () => {
    const [document] = (await model
      .find({})
      .select('offer_name')) as HydratedRow[];

    expect(isDocument(document)).toBe(true);
    expect(document.toObject()).toEqual({ _id: oid(1), offer_name: 'Shop 1' });
  });

  it('hands out a copy: changing what toObject() answered changes no stored row, nested parts and ObjectIds included', async () => {
    const [document] = (await model.find({})) as HydratedRow[];
    const copy = document.toObject() as {
      _id: Types.ObjectId;
      product_type: { name: string; owner: Types.ObjectId }[];
    };

    expect(copy._id).toBeInstanceOf(Types.ObjectId);
    copy.product_type[0].name = 'Changed';
    copy.product_type[0].owner = oid(8);
    copy.product_type.push({ name: 'Extra', owner: oid(7) });

    const [again] = (await model.find({})) as HydratedRow[];
    expect(again.toObject()).toEqual(firstRow());
  });

  it('counts with a number, never a document', async () => {
    expect(await model.countDocuments({})).toBe(2);
  });
});

describe('what a read answers when browse is off', () => {
  it('answers plain rows to a find that never called lean(), as the other ports read them', async () => {
    const store = fakeOfferStore();
    store.insert([shop(1)]);

    const rows = (await modelOf(store).find({})) as unknown[];

    expect(rows.map(isPlainRow)).toEqual([true]);
    expect(rows).toEqual([shop(1)]);
  });
});

describe('the methods the fake offer store has', () => {
  it('has no skip, limit, findOne or findById unless browse is on: an adapter that sends one fails on a missing method', () => {
    const model = modelOf(fakeOfferStore()) as Partial<Model>;
    const query = model.find?.({}) as Partial<Query>;

    expect(query.skip).toBeUndefined();
    expect(query.limit).toBeUndefined();
    expect(model.findOne).toBeUndefined();
    expect(model.findById).toBeUndefined();
  });

  it('has skip, limit, findOne and findById in browse mode', () => {
    const model = modelOf(fakeOfferStore({ browse: true }));
    const query = model.find({});

    expect(typeof query.skip).toBe('function');
    expect(typeof query.limit).toBe('function');
    expect(typeof model.findOne).toBe('function');
    expect(typeof model.findById).toBe('function');
  });
});

describe('skip and limit in browse mode', () => {
  let model: Model;
  beforeEach(() => {
    const store = fakeOfferStore({ browse: true });
    model = modelOf(store);
    store.insert([1, 2, 3, 4, 5].map((n) => shop(n)));
  });
  const read = async (query: Query) => offerIdsOf(await query.lean());

  it('reads every row for limit(0), as the server does, and for no limit at all', async () => {
    expect(await read(model.find({}).limit(0))).toEqual([1, 2, 3, 4, 5]);
    expect(await read(model.find({}))).toEqual([1, 2, 3, 4, 5]);
    expect(await read(model.find({}).skip(2).limit(0))).toEqual([3, 4, 5]);
  });

  it('reads the first rows a positive limit allows, after the skip', async () => {
    expect(await read(model.find({}).limit(2))).toEqual([1, 2]);
    expect(await read(model.find({}).skip(1).limit(2))).toEqual([2, 3]);
    expect(await read(model.find({}).skip(4).limit(3))).toEqual([5]);
  });
});

describe('the sort a findOne is given in browse mode (#6463 Part 18)', () => {
  const dated = (n: number, day: number | null): Row =>
    shop(n, day === null ? {} : { start: new Date(Date.UTC(2026, 10, day)) });
  const first = async (query: Query) =>
    ((await query.lean()) as Row | null)?.offer_id;

  it('answers the first row of the sort, not the first row stored', async () => {
    const store = fakeOfferStore({ browse: true });
    store.insert([dated(1, 3), dated(2, 9), dated(3, 5)]);
    const model = modelOf(store);

    expect(await first(model.findOne({}).sort({ start: -1 }))).toBe(2);
    expect(await first(model.findOne({}).sort({ start: 1 }))).toBe(1);
    expect(await first(model.findOne({}))).toBe(1);
  });

  it('puts a missing value first ascending and last descending, and breaks a tie by the next key, else keeps the stored order', async () => {
    const store = fakeOfferStore({ browse: true });
    store.insert([dated(5, null), dated(4, 7), dated(6, 7)]);
    const model = modelOf(store);

    expect(await first(model.findOne({}).sort({ start: 1 }))).toBe(5);
    expect(await first(model.findOne({}).sort({ start: -1, _id: -1 }))).toBe(6);
    expect(await first(model.findOne({}).sort({ start: -1 }))).toBe(4);
  });
});

describe('the broken offer store', () => {
  const STORE_DOWN = 'Error: database unavailable';
  const model = brokenOfferStore() as Model;

  /**
   * How a read ends: "answered", or the error as `Name: message`. A method the
   * broken store lacks ends as `TypeError: ... is not a function`, never as
   * the store's own error, so the contracts' "some error" cannot hide it.
   */
  const endOf = (read: () => PromiseLike<unknown>): Promise<string> =>
    Promise.resolve()
      .then(read)
      .then(
        () => 'answered',
        (error: unknown) =>
          error instanceof Error
            ? `${error.name}: ${error.message}`
            : String(error),
      );

  it.each([
    ['find', () => model.find({})],
    ['findOne', () => model.findOne({})],
    ['findById', () => model.findById('64c000000000000000000001')],
    ['countDocuments', () => model.countDocuments({})],
  ] as [string, () => Query][])(
    'fails %s with the store error, never an answer',
    async (_name, read) => {
      expect(await endOf(read)).toBe(STORE_DOWN);
    },
  );

  it.each([
    ['select', (query: Query) => query.select('offer_name')],
    ['sort', (query: Query) => query.sort({ offer_name: 1 })],
    ['maxTimeMS', (query: Query) => query.maxTimeMS(5_000)],
    ['lean', (query: Query) => query.lean()],
    ['skip', (query: Query) => query.skip(1)],
    ['limit', (query: Query) => query.limit(1)],
    ['exec', (query: Query) => query.exec()],
  ] as [string, (query: Query) => PromiseLike<unknown>][])(
    'chains %s and still fails with the store error, not a missing method',
    async (_name, step) => {
      expect(await endOf(() => step(model.find({})))).toBe(STORE_DOWN);
    },
  );

  it('chains every method in one query and still fails with the store error', async () => {
    const chained = () =>
      model
        .find({})
        .select('offer_name')
        .sort({ offer_name: 1 })
        .maxTimeMS(5_000)
        .lean()
        .skip(1)
        .limit(1);

    expect(await endOf(chained)).toBe(STORE_DOWN);
    expect(await endOf(() => chained().exec())).toBe(STORE_DOWN);
  });

  it('answers nothing else: four reads, and on a query six chain methods, exec and then; any other call is a missing method', () => {
    expect(Object.keys(model).sort()).toEqual([
      'countDocuments',
      'find',
      'findById',
      'findOne',
    ]);
    expect(Object.keys(model.find({})).sort()).toEqual([
      'exec',
      'lean',
      'limit',
      'maxTimeMS',
      'select',
      'skip',
      'sort',
      'then',
    ]);
  });

  it('fails when the read is awaited, not when it is built', () => {
    expect(() => model.find({}).select('offer_name').lean()).not.toThrow();
  });
});

describe('the projection a select() asks the fake offer store for', () => {
  const store = fakeOfferStore();
  const select = (fields: string) => modelOf(store).find({}).select(fields);
  beforeEach(() => {
    store.clear();
    store.insert([
      shop(1, {
        categories: 'Fashion',
        offer_display_tags: { brand_category_enabled: true },
      }),
    ]);
  });

  it('keeps the whole fields it names and the _id, and drops every other field', async () => {
    expect(await select('offer_name categories')).toEqual([
      { _id: oid(1), offer_name: 'Shop 1', categories: 'Fashion' },
    ]);
  });

  it('accepts a name with a hyphen inside or at its end: only a leading hyphen negates', async () => {
    expect(await select('offer_name a-b c-')).toEqual([
      { _id: oid(1), offer_name: 'Shop 1' },
    ]);
  });

  it('refuses a dotted field name, and names it', async () => {
    await expect(
      Promise.resolve(
        select('offer_name offer_display_tags.brand_category_enabled'),
      ),
    ).rejects.toThrow(
      new Error(
        'fake store reads whole-field inclusions, got offer_display_tags.brand_category_enabled',
      ),
    );
  });

  it('refuses a negated field name, and names it', async () => {
    await expect(Promise.resolve(select('-offer_name'))).rejects.toThrow(
      new Error('fake store reads whole-field inclusions, got -offer_name'),
    );
    await expect(
      Promise.resolve(select('offer_name -categories')),
    ).rejects.toThrow(
      new Error('fake store reads whole-field inclusions, got -categories'),
    );
  });
});
