import { Types } from 'mongoose';

import { MongoSearchTermsAdapter } from './search-terms.mongo.adapter';

/**
 * #6402 Part 25a: what `MongoSearchTermsAdapter` sends, call by call, against
 * main's `SearchService` (`search.service.ts` before the move, lines 489-808):
 * the model method, every argument, the options object exactly, the wire key
 * order (as JSON text), and what is chained (`sort`, `lean`, `exec`). These
 * are the adapter's own pins; the shared contract checks answers only, so a
 * Stage 2 adapter's spec pins its own options. The model stand-ins record
 * their chain; a write answers a plain promise, as the recorded race step's
 * spy does, so anything chained on it fails here.
 */
type Chain = Array<[string, unknown[]]>;

function query(value: unknown) {
  const chain: Chain = [];
  const q = {
    chain,
    sort: (...args: unknown[]) => (chain.push(['sort', args]), q),
    lean: (...args: unknown[]) => (chain.push(['lean', args]), q),
    exec: (...args: unknown[]) => (
      chain.push(['exec', args]),
      Promise.resolve(value)
    ),
    then: (
      onFulfilled: (v: unknown) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => Promise.resolve(value).then(onFulfilled, onRejected),
  };
  return q;
}

/** A hydrated document: its own state keys, a `_id` and a `toObject`. */
function document(fields: Record<string, unknown>) {
  return {
    $__: {},
    _doc: fields,
    get _id() {
      return fields._id;
    },
    toObject: () => ({ ...fields }),
  };
}

const ID = '6425c3000000000000000001';
const OID = new Types.ObjectId(ID);
const OTHER_ID = '6425c3000000000000000002';

function models() {
  const featured = {
    find: jest.fn(),
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findByIdAndDelete: jest.fn(),
    create: jest.fn(),
    bulkWrite: jest.fn(),
  };
  const blacklist = { ...featured };
  for (const key of Object.keys(blacklist) as Array<keyof typeof blacklist>) {
    blacklist[key] = jest.fn();
  }
  const adapter = new MongoSearchTermsAdapter(
    featured as never,
    blacklist as never,
  );
  return { featured, blacklist, adapter };
}

describe('MongoSearchTermsAdapter: the calls it sends (#6402 Part 25a)', () => {
  describe.each([
    ['featured terms', 'featured', 'listFeaturedTerms', { sort_order: 1 }],
    ['blacklist', 'blacklist', 'listBlacklist', { createdAt: -1 }],
  ] as const)('the %s list', (_label, which, method, sort) => {
    it(`sends find() with no argument, then sort(${JSON.stringify(sort)}) and lean(), and awaits it`, async () => {
      const m = models();
      const q = query([{ _id: OID, term: 'synthetic' }]);
      m[which].find.mockReturnValue(q);

      await m.adapter[method]();

      expect(m[which].find.mock.calls).toEqual([[]]);
      expect(q.chain).toEqual([
        ['sort', [sort]],
        ['lean', []],
      ]);
      expect(JSON.stringify(q.chain[0][1][0])).toBe(JSON.stringify(sort));
    });

    it('answers each row with every field as stored and its id as text, in its place', async () => {
      const m = models();
      const stored = {
        _id: OID,
        term: 'synthetic',
        note: null,
        at: new Date(0),
      };
      m[which].find.mockReturnValue(
        query([stored, { term: 'no id', _id: new Types.ObjectId(OTHER_ID) }]),
      );

      const rows = await m.adapter[method]();

      expect(rows).toEqual([
        { _id: ID, term: 'synthetic', note: null, at: new Date(0) },
        { term: 'no id', _id: OTHER_ID },
      ]);
      expect(rows.map((row) => Object.keys(row))).toEqual([
        ['_id', 'term', 'note', 'at'],
        ['term', '_id'],
      ]);
    });

    it('rejects with the error of a query that cannot even be built', async () => {
      const m = models();
      const failure = new Error('cannot build');
      m[which].find.mockImplementation(() => {
        throw failure;
      });

      const answer = m.adapter[method]();

      await expect(answer).rejects.toBe(failure);
    });
  });

  describe.each([
    ['featured term', 'featured', 'featuredTerm'],
    ['blacklist entry', 'blacklist', 'blacklistEntry'],
  ] as const)('the %s read by id', (_label, which, method) => {
    it('sends findById(the ObjectId of the id) then lean() and exec()', async () => {
      const m = models();
      const q = query(null);
      m[which].findById.mockReturnValue(q);

      await expect(m.adapter[method](ID)).resolves.toBeNull();

      expect(m[which].findById.mock.calls).toEqual([[OID]]);
      expect(m[which].findById.mock.calls[0][0]).toBeInstanceOf(Types.ObjectId);
      expect(q.chain).toEqual([
        ['lean', []],
        ['exec', []],
      ]);
    });

    it('answers the row as stored with its id as text', async () => {
      const m = models();
      m[which].findById.mockReturnValue(query({ term: 'synthetic', _id: OID }));

      const row = await m.adapter[method](ID);

      expect(row).toEqual({ term: 'synthetic', _id: ID });
      expect(Object.keys(row!)).toEqual(['term', '_id']);
    });

    it('rejects with the error of a query that cannot even be built', async () => {
      const m = models();
      const failure = new Error('cannot build');
      m[which].findById.mockImplementation(() => {
        throw failure;
      });

      await expect(m.adapter[method](ID)).rejects.toBe(failure);
    });
  });

  describe.each([
    [
      'featured term',
      'featured',
      'addFeaturedTerm',
      { term: 'synthetic', sort_order: 2 },
    ],
    [
      'blacklist entry',
      'blacklist',
      'addBlacklistEntry',
      { term: 'synthetic', reason: 'r' },
    ],
  ] as const)('adding a %s', (_label, which, method, fields) => {
    it('sends create(the given object itself) and answers toObject() with the id as text in its place', async () => {
      const m = models();
      m[which].create.mockResolvedValue(
        document({
          term: 'synthetic',
          _id: OID,
          createdAt: new Date(0),
          __v: 0,
        }),
      );

      const row = await m.adapter[method](fields as never);

      expect(m[which].create.mock.calls).toHaveLength(1);
      expect(m[which].create.mock.calls[0]).toHaveLength(1);
      expect(m[which].create.mock.calls[0][0]).toBe(fields);
      expect(row).toEqual({
        term: 'synthetic',
        _id: ID,
        createdAt: new Date(0),
        __v: 0,
      });
      expect(Object.keys(row)).toEqual(['term', '_id', 'createdAt', '__v']);
    });
  });

  describe('updating a featured term', () => {
    it("sends findByIdAndUpdate(the ObjectId, { $set: the caller's own object }, { returnDocument: 'after' }) and chains nothing", async () => {
      const m = models();
      const fields = { term: 'synthetic', is_active: false };
      m.featured.findByIdAndUpdate.mockReturnValue(
        Promise.resolve(document({ _id: OID, term: 'synthetic' })),
      );

      const row = await m.adapter.updateFeaturedTerm(ID, fields);

      const [call] = m.featured.findByIdAndUpdate.mock.calls;
      expect(call).toHaveLength(3);
      expect(call[0]).toEqual(OID);
      expect(call[0]).toBeInstanceOf(Types.ObjectId);
      expect(Object.keys(call[1])).toEqual(['$set']);
      expect(call[1].$set).toBe(fields);
      expect(call[2]).toStrictEqual({ returnDocument: 'after' });
      expect(row).toEqual({ _id: ID, term: 'synthetic' });
    });

    it('answers null when no term has the id', async () => {
      const m = models();
      m.featured.findByIdAndUpdate.mockReturnValue(Promise.resolve(null));

      await expect(m.adapter.updateFeaturedTerm(ID, {})).resolves.toBeNull();
    });
  });

  describe.each([
    ['featured term', 'featured', 'deleteFeaturedTerm'],
    ['blacklist entry', 'blacklist', 'deleteBlacklistEntry'],
  ] as const)('deleting a %s', (_label, which, method) => {
    it('sends findByIdAndDelete(the ObjectId) alone, chains nothing, and waits for it', async () => {
      const m = models();
      let settled = false;
      m[which].findByIdAndDelete.mockReturnValue(
        new Promise((resolve) =>
          setImmediate(() => ((settled = true), resolve(null))),
        ),
      );

      await expect(m.adapter[method](ID)).resolves.toBeUndefined();

      expect(m[which].findByIdAndDelete.mock.calls).toEqual([[OID]]);
      expect(m[which].findByIdAndDelete.mock.calls[0][0]).toBeInstanceOf(
        Types.ObjectId,
      );
      expect(settled).toBe(true);
    });
  });

  describe('reordering the featured terms', () => {
    it('sends one bulkWrite of an updateOne per id, in order, setting its position, with no options', async () => {
      const m = models();
      m.featured.bulkWrite.mockResolvedValue({});

      await m.adapter.reorderFeaturedTerms([OTHER_ID, ID, OTHER_ID]);

      expect(m.featured.bulkWrite.mock.calls).toHaveLength(1);
      expect(m.featured.bulkWrite.mock.calls[0]).toHaveLength(1);
      const [ops] = m.featured.bulkWrite.mock.calls[0];
      expect(JSON.stringify(ops)).toBe(
        JSON.stringify([
          {
            updateOne: {
              filter: { _id: OTHER_ID },
              update: { $set: { sort_order: 0 } },
            },
          },
          {
            updateOne: {
              filter: { _id: ID },
              update: { $set: { sort_order: 1 } },
            },
          },
          {
            updateOne: {
              filter: { _id: OTHER_ID },
              update: { $set: { sort_order: 2 } },
            },
          },
        ]),
      );
      for (const op of ops) {
        expect(op.updateOne.filter._id).toBeInstanceOf(Types.ObjectId);
      }
    });

    it('still sends bulkWrite([]) for an empty list, as the service did', async () => {
      const m = models();
      m.featured.bulkWrite.mockResolvedValue({});

      await m.adapter.reorderFeaturedTerms([]);

      expect(m.featured.bulkWrite.mock.calls).toEqual([[[]]]);
    });
  });

  describe('importing blacklist words', () => {
    it('sends one bulkWrite of an upsert per word, in order, with $setOnInsert of the word then the reason, and no options', async () => {
      const m = models();
      m.blacklist.bulkWrite.mockResolvedValue({
        upsertedCount: 0,
        modifiedCount: 0,
      });

      await m.adapter.importBlacklist(
        ['synthetic a', 'synthetic b'],
        'bulk import',
      );

      expect(m.blacklist.bulkWrite.mock.calls).toHaveLength(1);
      expect(m.blacklist.bulkWrite.mock.calls[0]).toHaveLength(1);
      expect(JSON.stringify(m.blacklist.bulkWrite.mock.calls[0][0])).toBe(
        JSON.stringify([
          {
            updateOne: {
              filter: { term: 'synthetic a' },
              update: {
                $setOnInsert: { term: 'synthetic a', reason: 'bulk import' },
              },
              upsert: true,
            },
          },
          {
            updateOne: {
              filter: { term: 'synthetic b' },
              update: {
                $setOnInsert: { term: 'synthetic b', reason: 'bulk import' },
              },
              upsert: true,
            },
          },
        ]),
      );
    });

    it('answers the upserted count as inserted and the modified count as touched', async () => {
      const m = models();
      m.blacklist.bulkWrite.mockResolvedValue({
        upsertedCount: 2,
        modifiedCount: 5,
        matchedCount: 9,
        insertedCount: 7,
      });

      await expect(
        m.adapter.importBlacklist(['synthetic'], 'bulk import'),
      ).resolves.toStrictEqual({ inserted: 2, touched: 5 });
    });

    it('still sends bulkWrite([]) for an empty list, as the service did', async () => {
      const m = models();
      m.blacklist.bulkWrite.mockResolvedValue({
        upsertedCount: 0,
        modifiedCount: 0,
      });

      await m.adapter.importBlacklist([], 'bulk import');

      expect(m.blacklist.bulkWrite.mock.calls).toEqual([[[]]]);
    });
  });

  describe.each([
    [
      'addFeaturedTerm',
      'featured',
      'create',
      (a: MongoSearchTermsAdapter) => a.addFeaturedTerm({ term: 't' }),
    ],
    [
      'updateFeaturedTerm',
      'featured',
      'findByIdAndUpdate',
      (a: MongoSearchTermsAdapter) => a.updateFeaturedTerm(ID, {}),
    ],
    [
      'deleteFeaturedTerm',
      'featured',
      'findByIdAndDelete',
      (a: MongoSearchTermsAdapter) => a.deleteFeaturedTerm(ID),
    ],
    [
      'reorderFeaturedTerms',
      'featured',
      'bulkWrite',
      (a: MongoSearchTermsAdapter) => a.reorderFeaturedTerms([ID]),
    ],
    [
      'addBlacklistEntry',
      'blacklist',
      'create',
      (a: MongoSearchTermsAdapter) => a.addBlacklistEntry({ term: 't' }),
    ],
    [
      'deleteBlacklistEntry',
      'blacklist',
      'findByIdAndDelete',
      (a: MongoSearchTermsAdapter) => a.deleteBlacklistEntry(ID),
    ],
    [
      'importBlacklist',
      'blacklist',
      'bulkWrite',
      (a: MongoSearchTermsAdapter) => a.importBlacklist(['t'], 'bulk import'),
    ],
  ] as const)('%s', (_name, which, modelMethod, call) => {
    it('lets the store error reach its caller as the model threw it', async () => {
      const m = models();
      const failure = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });
      // Lazy, as a Mongoose query is: the rejection exists only once the
      // answer is awaited, so a mutant that chains a call it lacks fails by
      // name instead of leaving a rejection unhandled.
      (m[which][modelMethod] as jest.Mock).mockReturnValue({
        then: (
          onFulfilled: (value: unknown) => unknown,
          onRejected: (reason: unknown) => unknown,
        ) => Promise.reject(failure).then(onFulfilled, onRejected),
      });

      await expect(call(m.adapter)).rejects.toBe(failure);
    });
  });
});
