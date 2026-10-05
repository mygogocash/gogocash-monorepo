import mongoose from 'mongoose';

import {
  type ReadOnlyCollection,
  ReadOnlySourceError,
  readOnlySource,
} from './read-only-source';

/** Every write-capable member of a driver Collection or Db we know of. */
const WRITE_MEMBERS = [
  'insert',
  'insertOne',
  'insertMany',
  'update',
  'updateOne',
  'updateMany',
  'delete',
  'deleteOne',
  'deleteMany',
  'remove',
  'replaceOne',
  'bulkWrite',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'findAndModify',
  'drop',
  'dropDatabase',
  'dropCollection',
  'dropIndex',
  'dropIndexes',
  'createIndex',
  'createIndexes',
  'createCollection',
  'rename',
  'initializeOrderedBulkOp',
  'initializeUnorderedBulkOp',
  'command',
  'runCommand',
  'collection',
  'db',
  'client',
] as const;

type Recorded = { method: string; args: unknown[] };

/** A fake driver Db whose collections carry every write method as a spy. */
function fakeDb(rows: Record<string, unknown>[] = []) {
  const calls: Recorded[] = [];
  const writes: Record<string, jest.Mock> = {};
  const cursor = (method: string, args: unknown[]) => {
    calls.push({ method, args });
    return {
      client: { db: () => ({}) },
      toArray: async () => rows,
    };
  };
  const handle: Record<string, unknown> = {
    find: (...args: unknown[]) => cursor('find', args),
    aggregate: (...args: unknown[]) => cursor('aggregate', args),
    countDocuments: async (...args: unknown[]) => {
      calls.push({ method: 'countDocuments', args });
      return rows.length;
    },
  };
  for (const name of WRITE_MEMBERS) {
    writes[name] = jest.fn();
    if (!(name in handle)) handle[name] = writes[name];
  }
  const collectionNames: string[] = [];
  const db = {
    collection: (name: string) => {
      collectionNames.push(name);
      return handle;
    },
    dropDatabase: jest.fn(),
  } as unknown as mongoose.mongo.Db;
  return { db, calls, writes, collectionNames };
}

function thrown(run: () => unknown): ReadOnlySourceError {
  try {
    run();
  } catch (error) {
    return error as ReadOnlySourceError;
  }
  throw new Error('expected a synchronous throw');
}

async function rejected(
  promise: Promise<unknown>,
): Promise<ReadOnlySourceError> {
  try {
    await promise;
  } catch (error) {
    return error as ReadOnlySourceError;
  }
  throw new Error('expected a rejection');
}

describe('readOnlySource (#3011)', () => {
  let collection: ReadOnlyCollection;
  let fake: ReturnType<typeof fakeDb>;

  beforeEach(() => {
    fake = fakeDb([{ _id: 1 }]);
    collection = readOnlySource(fake.db, { maxTimeMS: 5_000 }).collection(
      'withdraws',
    );
  });

  describe('surface', () => {
    it('exposes only collection() on the source and find/countDocuments/aggregate on a collection', () => {
      const source = readOnlySource(fake.db, { maxTimeMS: 5_000 });
      expect(Object.keys(source)).toEqual(['collection']);
      expect(Object.keys(collection).sort()).toEqual([
        'aggregate',
        'countDocuments',
        'find',
      ]);
    });

    it.each(WRITE_MEMBERS)('has no %s member, own or inherited', (name) => {
      const source = readOnlySource(fake.db, { maxTimeMS: 5_000 });
      if (name !== 'collection') {
        expect(name in source).toBe(false);
      }
      expect(name in collection).toBe(false);
    });

    it('is frozen, so a write member cannot be bolted on later', () => {
      const source = readOnlySource(fake.db, { maxTimeMS: 5_000 });
      expect(Object.isFrozen(source)).toBe(true);
      expect(Object.isFrozen(collection)).toBe(true);
    });

    it('returns plain arrays, never a cursor that reaches the client', async () => {
      const rows = await collection.find({}, { projection: { _id: 1 } });
      expect(Array.isArray(rows)).toBe(true);
      expect('client' in (rows as object)).toBe(false);
      const agg = await collection.aggregate([{ $match: {} }]);
      expect(Array.isArray(agg)).toBe(true);
    });

    it('refuses an unusable maxTimeMS', () => {
      for (const maxTimeMS of [0, -1, 1.5, Number.NaN]) {
        expect(thrown(() => readOnlySource(fake.db, { maxTimeMS })).code).toBe(
          'READ_ONLY_CONFIG',
        );
      }
    });
  });

  describe('aggregate', () => {
    it.each([
      ['$out at the top level', [{ $match: {} }, { $out: 'copy' }]],
      ['$merge at the top level', [{ $merge: { into: 'copy' } }]],
      [
        '$out inside $lookup',
        [
          {
            $lookup: {
              from: 'users',
              pipeline: [{ $out: 'copy' }],
              as: 'u',
            },
          },
        ],
      ],
      [
        '$merge inside $facet',
        [{ $facet: { a: [{ $match: {} }], b: [{ $merge: 'copy' }] } }],
      ],
      [
        '$out inside $unionWith',
        [{ $unionWith: { coll: 'points', pipeline: [{ $out: 'copy' }] } }],
      ],
      ['$out spelled as a Map stage', [new Map([['$out', 'copy']])]],
      [
        'a stage hidden behind toBSON()',
        [{ toBSON: () => ({ $out: 'copy' }) }],
      ],
      [
        '$merge three levels down',
        [
          {
            $facet: {
              a: [
                {
                  $lookup: {
                    from: 'users',
                    pipeline: [
                      {
                        $unionWith: {
                          coll: 'x',
                          pipeline: [{ $merge: { into: 'y' } }],
                        },
                      },
                    ],
                    as: 'u',
                  },
                },
              ],
            },
          },
        ],
      ],
    ])('rejects %s before sending anything', async (_label, pipeline) => {
      const error = await rejected(
        collection.aggregate(pipeline as Record<string, unknown>[]),
      );
      expect(error).toBeInstanceOf(ReadOnlySourceError);
      expect(error.code).toBe('READ_ONLY_PIPELINE');
      expect(fake.calls).toEqual([]);
    });

    it('sends a read-only pipeline on a secondary with a time limit', async () => {
      const pipeline = [
        { $match: { status: 'pending' } },
        {
          $lookup: {
            from: 'users',
            localField: 'user_id',
            foreignField: '_id',
            pipeline: [{ $project: { _id: 1 } }],
            as: 'owner',
          },
        },
      ];
      await collection.aggregate(pipeline);
      expect(fake.calls).toHaveLength(1);
      const [sent, options] = fake.calls[0].args as [
        unknown,
        Record<string, unknown>,
      ];
      expect(fake.calls[0].method).toBe('aggregate');
      expect(sent).toEqual(pipeline);
      expect(options).toMatchObject({
        readPreference: 'secondaryPreferred',
        maxTimeMS: 5_000,
      });
    });

    it('rejects a pipeline that is not an array', async () => {
      const error = await rejected(collection.aggregate({} as never));
      expect(error.code).toBe('READ_ONLY_PIPELINE');
    });
  });

  describe('find', () => {
    it('sends a projected find with sort, limit, secondary reads and a time limit', async () => {
      await collection.find(
        { status: 'pending' },
        { projection: { user_id: 1 }, sort: { _id: 1 }, limit: 10 },
      );
      expect(fake.calls[0].method).toBe('find');
      const [filter, options] = fake.calls[0].args as [
        unknown,
        Record<string, unknown>,
      ];
      expect(filter).toEqual({ status: 'pending' });
      expect(options).toMatchObject({
        projection: { user_id: 1 },
        sort: { _id: 1 },
        limit: 10,
        readPreference: 'secondaryPreferred',
        maxTimeMS: 5_000,
      });
      expect(options.raw).toBeUndefined();
    });

    it('returns raw BSON as fresh Uint8Array copies', async () => {
      const driverBytes = mongoose.mongo.BSON.serialize({ a: 1 });
      fake = fakeDb([driverBytes as unknown as Record<string, unknown>]);
      collection = readOnlySource(fake.db, { maxTimeMS: 5_000 }).collection(
        'points',
      );
      const rows = await collection.find(
        { user_id: 1 },
        { raw: true, sort: { _id: 1 } },
      );
      const [, options] = fake.calls[0].args as [
        unknown,
        Record<string, unknown>,
      ];
      expect(options).toMatchObject({ raw: true, sort: { _id: 1 } });
      expect(options.projection).toBeUndefined();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toBeInstanceOf(Uint8Array);
      expect(Buffer.compare(rows[0], driverBytes)).toBe(0);
      driverBytes.fill(0);
      expect(Buffer.compare(rows[0], driverBytes)).not.toBe(0);
    });

    it.each([
      ['neither projection nor raw', {}],
      ['both projection and raw', { projection: { _id: 1 }, raw: true }],
      ['a zero limit', { projection: { _id: 1 }, limit: 0 }],
      ['a fractional limit', { projection: { _id: 1 }, limit: 1.5 }],
    ])('refuses %s', async (_label, options) => {
      const error = await rejected(collection.find({}, options as never));
      expect(error.code).toBe('READ_ONLY_FIND_OPTIONS');
      expect(fake.calls).toEqual([]);
    });
  });

  it('counts on a secondary with a time limit', async () => {
    await expect(collection.countDocuments({ a: 1 })).resolves.toBe(1);
    expect(fake.calls[0]).toEqual({
      method: 'countDocuments',
      args: [
        { a: 1 },
        expect.objectContaining({
          readPreference: 'secondaryPreferred',
          maxTimeMS: 5_000,
        }),
      ],
    });
  });

  it('never calls a write member of the driver collection', async () => {
    await collection.find({}, { projection: { _id: 1 } });
    await collection.find({}, { raw: true });
    await collection.countDocuments({});
    await collection.aggregate([{ $match: {} }]);
    for (const spy of Object.values(fake.writes)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  describe('snapshot session (#3011, the every-user parity run)', () => {
    const snapshotSession = () =>
      ({ snapshotEnabled: true }) as unknown as mongoose.mongo.ClientSession;

    it('sends every read in the given snapshot session', async () => {
      const session = snapshotSession();
      const pinned = readOnlySource(fake.db, {
        maxTimeMS: 5_000,
        session,
      }).collection('points');

      await pinned.find({}, { projection: { _id: 1 } });
      await pinned.find({}, { raw: true });
      await pinned.countDocuments({});
      await pinned.aggregate([{ $match: {} }]);

      expect(fake.calls.map((call) => call.method)).toEqual([
        'find',
        'find',
        'countDocuments',
        'aggregate',
      ]);
      for (const call of fake.calls) {
        expect(call.args[1]).toMatchObject({
          session,
          readPreference: 'secondaryPreferred',
          maxTimeMS: 5_000,
        });
      }
    });

    it('sends no session when none is given', async () => {
      await collection.find({}, { raw: true });
      await collection.countDocuments({});
      for (const call of fake.calls) {
        expect('session' in (call.args[1] as object)).toBe(false);
      }
    });

    it('refuses a session that is not a snapshot session, before any read', () => {
      for (const session of [
        {},
        { snapshotEnabled: false },
        { snapshotEnabled: 'true' },
        null,
      ]) {
        const error = thrown(() =>
          readOnlySource(fake.db, {
            maxTimeMS: 5_000,
            session: session as unknown as mongoose.mongo.ClientSession,
          }),
        );
        expect(error).toBeInstanceOf(ReadOnlySourceError);
        expect(error.code).toBe('READ_ONLY_CONFIG');
      }
      expect(fake.calls).toEqual([]);
    });
  });
});
