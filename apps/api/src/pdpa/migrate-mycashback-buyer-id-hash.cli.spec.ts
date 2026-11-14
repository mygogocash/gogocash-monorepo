import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type mongoose from 'mongoose';
import { Types } from 'mongoose';
import { UnsafeStateError } from '../../scripts/minimise-usermycashbacks';
import { conversionLifecyclePayloadHash } from '../quest-task-engine/conversion-lifecycle.service';
import {
  HASH_USAGE,
  buildHashPorts,
  mongoHashReads,
  mongoHashWrites,
  parseHashOptions,
  runHashMigrationCli,
} from '../../scripts/migrate-mycashback-buyer-id-hash';
import {
  HASHED_BUYER_ID_REGEX,
  HASH_KEY_ENV,
  LOOK_ALIKE_BUYER_ID_REGEX,
  OTHER_PREFIX_BUYER_ID_REGEX,
  PLAIN_BUYER_ID_REGEX,
  TMN_PREFIXED_BUYER_ID_REGEX,
  hashBuyerId,
  keyCheckValue,
} from '../../scripts/mycashback-buyer-id-hash';

/**
 * #2229 decision 1: the queries behind the migration, and its command line. CI
 * sets no Mongo, so the first half pins the SHAPE of every query and write; what
 * Mongo makes of them (a transaction that rolls back, the unique index, a
 * newline at the end of an id, the real reward reader) is proved on a real
 * server in migrate-mycashback-buyer-id-hash.mongo.spec.ts.
 */

type Call = { collection: string; op: string; args: unknown[] };

function recordingDb(
  seed: {
    hello?: Record<string, unknown>;
    /** The index list of usermycashbacks. */
    indexes?: unknown[];
    /** The index list of conversions. */
    conversionIndexes?: unknown[];
    find?: Record<string, unknown[]>;
    distinct?: Record<string, unknown[]>;
    counts?: number[];
    aggregate?: unknown[];
    updateOne?: { modifiedCount: number };
    updateMany?: { modifiedCount: number };
    bulk?: { matchedCount: number; modifiedCount: number };
    failUpdateMany?: boolean;
    /** The server fails the very first command, after the connection was opened. */
    failCommand?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const events: string[] = [];
  const counts = [...(seed.counts ?? [])];
  const session = {
    withTransaction: async (fn: () => Promise<void>, options: unknown) => {
      events.push('begin');
      calls.push({
        collection: '(session)',
        op: 'withTransaction',
        args: [options],
      });
      await fn();
      events.push('commit');
    },
    endSession: async () => {
      events.push('end');
    },
  };
  const db = {
    command: async (...args: unknown[]) => {
      calls.push({ collection: '(db)', op: 'command', args });
      if (seed.failCommand) {
        throw Object.assign(new Error('lost the server at tmn.0812345001'), {
          name: 'MongoNetworkError',
        });
      }
      return seed.hello ?? { setName: 'rs0' };
    },
    client: {
      startSession: () => {
        events.push('start');
        return session;
      },
    },
    collection: (collection: string) => {
      const record = (op: string, args: unknown[]) =>
        calls.push({ collection, op, args });
      return {
        find: (...args: unknown[]) => {
          record('find', args);
          return { toArray: async () => seed.find?.[collection] ?? [] };
        },
        distinct: async (...args: unknown[]) => {
          record('distinct', args);
          return seed.distinct?.[collection] ?? [];
        },
        countDocuments: async (...args: unknown[]) => {
          record('countDocuments', args);
          return counts.length > 0 ? (counts.shift() as number) : 0;
        },
        aggregate: (...args: unknown[]) => {
          record('aggregate', args);
          return { toArray: async () => seed.aggregate ?? [] };
        },
        indexes: async () => {
          record('indexes', []);
          if (collection === 'conversions') {
            return (
              seed.conversionIndexes ?? [
                { name: '_id_', key: { _id: 1 } },
                {
                  name: 'aff_sub1_1_conversion_status_1',
                  key: { aff_sub1: 1, conversion_status: 1 },
                },
              ]
            );
          }
          return (
            seed.indexes ?? [
              { name: '_id_', key: { _id: 1 } },
              { name: 'buyerId_1', key: { buyerId: 1 }, unique: true },
            ]
          );
        },
        updateOne: async (...args: unknown[]) => {
          record('updateOne', args);
          return { modifiedCount: seed.updateOne?.modifiedCount ?? 1 };
        },
        updateMany: async (...args: unknown[]) => {
          record('updateMany', args);
          if (seed.failUpdateMany) throw new Error('boom');
          return { modifiedCount: seed.updateMany?.modifiedCount ?? 2 };
        },
        bulkWrite: async (...args: unknown[]) => {
          record('bulkWrite', args);
          return seed.bulk ?? { matchedCount: 0, modifiedCount: 0 };
        },
      };
    },
  } as unknown as mongoose.mongo.Db;
  return { db, calls, events, session };
}

const HEX1 = '65a1b2c3d4e5f60718293a4b';
const PLAIN = { $regex: PLAIN_BUYER_ID_REGEX };
const HASHED = { $regex: HASHED_BUYER_ID_REGEX };
const PHONE_SHAPE = { $regex: LOOK_ALIKE_BUYER_ID_REGEX, $options: 'i' };
const TMN_PREFIXED = { $regex: TMN_PREFIXED_BUYER_ID_REGEX, $options: 'i' };

describe('migrate-mycashback-buyer-id-hash: the Mongo reads', () => {
  it('given the preflight > then it asks the server who it is and reads the index lists of usermycashbacks and conversions, nothing else', async () => {
    const { db, calls } = recordingDb();
    expect(await mongoHashReads(db).preflight()).toEqual({
      replica_set: true,
      buyer_id_unique_index: true,
      conversions_aff_sub1_index: true,
    });
    expect(calls).toEqual([
      { collection: '(db)', op: 'command', args: [{ hello: 1 }] },
      { collection: 'usermycashbacks', op: 'indexes', args: [] },
      { collection: 'conversions', op: 'indexes', args: [] },
    ]);
  });

  it.each([
    ['a standalone server', { hello: {} }, { replica_set: false }],
    ['an empty set name', { hello: { setName: '' } }, { replica_set: false }],
    [
      'an index that is not unique',
      { indexes: [{ key: { buyerId: 1 } }] },
      { buyer_id_unique_index: false },
    ],
    [
      'a partial unique index',
      {
        indexes: [
          {
            key: { buyerId: 1 },
            unique: true,
            partialFilterExpression: { buyerId: { $exists: true } },
          },
        ],
      },
      { buyer_id_unique_index: false },
    ],
    [
      'a unique index on more than buyerId',
      { indexes: [{ key: { buyerId: 1, publisherId: 1 }, unique: true }] },
      { buyer_id_unique_index: false },
    ],
    ['no indexes', { indexes: [] }, { buyer_id_unique_index: false }],
    [
      'no index on conversions but _id',
      { conversionIndexes: [{ key: { _id: 1 } }] },
      { conversions_aff_sub1_index: false },
    ],
    [
      'an index on conversions where aff_sub1 is not the first key',
      {
        conversionIndexes: [
          { key: { _id: 1 } },
          { key: { conversion_status: 1, aff_sub1: 1 } },
        ],
      },
      { conversions_aff_sub1_index: false },
    ],
    [
      'a partial index on aff_sub1: a query without its filter cannot use it',
      {
        conversionIndexes: [
          {
            key: { aff_sub1: 1 },
            partialFilterExpression: { conversion_status: 'approved' },
          },
        ],
      },
      { conversions_aff_sub1_index: false },
    ],
    [
      'an index on aff_sub1 alone',
      { conversionIndexes: [{ key: { aff_sub1: 1 } }] },
      { conversions_aff_sub1_index: true },
    ],
    [
      'the compound (aff_sub1, conversion_status) index the wallet reads use',
      {
        conversionIndexes: [{ key: { aff_sub1: 1, conversion_status: 1 } }],
      },
      { conversions_aff_sub1_index: true },
    ],
    // The planner cannot use a hidden index or one with another collation, so a
    // seek by it scans the collection (privacy review of #6303, N2).
    [
      'a hidden index on aff_sub1',
      {
        conversionIndexes: [
          { key: { aff_sub1: 1, conversion_status: 1 }, hidden: true },
        ],
      },
      { conversions_aff_sub1_index: false },
    ],
    [
      'an index on aff_sub1 with a case-insensitive collation',
      {
        conversionIndexes: [
          {
            key: { aff_sub1: 1 },
            collation: { locale: 'th', strength: 2 },
          },
        ],
      },
      { conversions_aff_sub1_index: false },
    ],
    [
      'an index on aff_sub1 with the simple collation named in full, not hidden',
      {
        conversionIndexes: [
          {
            key: { aff_sub1: 1 },
            hidden: false,
            collation: { locale: 'simple' },
          },
        ],
      },
      { conversions_aff_sub1_index: true },
    ],
    [
      'a hidden unique index on buyerId',
      { indexes: [{ key: { buyerId: 1 }, unique: true, hidden: true }] },
      { buyer_id_unique_index: false },
    ],
    [
      'a unique index on buyerId with a case-insensitive collation',
      {
        indexes: [
          {
            key: { buyerId: 1 },
            unique: true,
            collation: { locale: 'th', strength: 2 },
          },
        ],
      },
      { buyer_id_unique_index: false },
    ],
    [
      'a unique index on buyerId with the simple collation named in full, not hidden',
      {
        indexes: [
          {
            key: { buyerId: 1 },
            unique: true,
            hidden: false,
            collation: { locale: 'simple' },
          },
        ],
      },
      { buyer_id_unique_index: true },
    ],
  ])('given %s > then the preflight says so', async (_name, seed, expected) => {
    const { db } = recordingDb(seed);
    expect(await mongoHashReads(db).preflight()).toMatchObject(expected);
  });

  it('given a first page > then it reads only _id and buyerId of plain ids, sorted by _id, under a limit and a time cap', async () => {
    const { db, calls } = recordingDb({
      find: {
        usermycashbacks: [
          { _id: new Types.ObjectId(HEX1), buyerId: 'tmn.0812345001' },
        ],
      },
    });
    const page = await mongoHashReads(db, 1234).plainRowBatch(null, 500);
    expect(calls).toEqual([
      {
        collection: 'usermycashbacks',
        op: 'find',
        args: [
          { buyerId: PLAIN },
          {
            projection: { _id: 1, buyerId: 1 },
            sort: { _id: 1 },
            limit: 500,
            maxTimeMS: 1234,
          },
        ],
      },
    ]);
    expect(page).toEqual([{ id: HEX1, buyerId: 'tmn.0812345001' }]);
  });

  it('given a later page > then it continues strictly after the last _id', async () => {
    const { db, calls } = recordingDb();
    await mongoHashReads(db).plainRowBatch(HEX1, 10);
    const [filter] = calls[0].args as [Record<string, unknown>];
    expect(filter).toEqual({
      _id: { $gt: new Types.ObjectId(HEX1) },
      buyerId: PLAIN,
    });
  });

  it.each([
    ['hex text', HEX1],
    ['a number', 7],
    ['null', null],
  ])(
    'given a row whose _id is %s > then the read refuses',
    async (_name, id) => {
      const { db } = recordingDb({
        find: { usermycashbacks: [{ _id: id, buyerId: 'tmn.0812345001' }] },
      });
      await expect(mongoHashReads(db).plainRowBatch(null, 10)).rejects.toThrow(
        UnsafeStateError,
      );
    },
  );

  describe('the buyers that have conversions', () => {
    const IDS = [
      '65a1b2c3d4e5f60718293a4b',
      '65a1b2c3d4e5f60718293a4c',
      '65a1b2c3d4e5f60718293a4d',
      '65a1b2c3d4e5f60718293a4e',
      '65a1b2c3d4e5f60718293a4f',
      '65a1b2c3d4e5f60718293a50',
      '65a1b2c3d4e5f60718293a51',
    ];
    const [A, B, C, D, E, F, G] = IDS.map((id) => new Types.ObjectId(id));
    const byPlain = <T extends { plain: string }>(items: T[]) =>
      [...items].sort((x, y) => (x.plain < y.plain ? -1 : 1));

    it('given the plain ids in conversions > then it reads the distinct plain aff_sub1 values and, in one projection-only find, the conversions that hold a plain id in raw, and keeps only text', async () => {
      const { db, calls } = recordingDb({
        distinct: {
          conversions: ['tmn.0812345001', 7, null, 'tmn.0812345002'],
        },
        find: {
          conversions: [
            // Both keys, and a buyer that no conversion carries up top.
            {
              _id: A,
              raw: { aff_sub1: 'tmn.0812345001', aff_sub: 'tmn.0812345009' },
            },
            { _id: B, raw: { aff_sub: 'tmn.0812345001' } },
            // Not this buyer's copy: a member, and a padded look-alike.
            {
              _id: C,
              raw: {
                aff_sub1: 'user_id:65a1b2c3d4e5f60718293a4b',
                aff_sub: ' tmn.0812345001',
              },
            },
            // Raw is not an object, is missing, or holds a number.
            { _id: D, raw: ['x'] },
            { _id: E },
            { _id: F, raw: { aff_sub1: 77 } },
            // The same id under both keys is one conversion, listed once.
            {
              _id: G,
              raw: { aff_sub1: 'tmn.0812345001', aff_sub: 'tmn.0812345001' },
            },
          ],
        },
      });
      const targets = await mongoHashReads(db, 1234).plainConversionTargets();
      expect(byPlain(targets)).toEqual([
        { plain: 'tmn.0812345001', rawCopyIds: [IDS[0], IDS[1], IDS[6]] },
        { plain: 'tmn.0812345002', rawCopyIds: [] },
        { plain: 'tmn.0812345009', rawCopyIds: [IDS[0]] },
      ]);
      expect(calls).toEqual([
        {
          collection: 'conversions',
          op: 'distinct',
          args: ['aff_sub1', { aff_sub1: PLAIN }, { maxTimeMS: 1234 }],
        },
        {
          collection: 'conversions',
          op: 'find',
          args: [
            { $or: [{ 'raw.aff_sub1': PLAIN }, { 'raw.aff_sub': PLAIN }] },
            {
              projection: { _id: 1, 'raw.aff_sub1': 1, 'raw.aff_sub': 1 },
              maxTimeMS: 1234,
            },
          ],
        },
      ]);
    });

    it.each([
      ['hex text', IDS[0]],
      ['a number', 7],
      ['null', null],
    ])(
      'given a conversion with a raw copy whose _id is %s > then the read refuses',
      async (_name, id) => {
        const { db } = recordingDb({
          find: {
            conversions: [{ _id: id, raw: { aff_sub1: 'tmn.0812345001' } }],
          },
        });
        await expect(
          mongoHashReads(db).plainConversionTargets(),
        ).rejects.toThrow(UnsafeStateError);
      },
    );
  });

  it('given the join > then the ids are the plain and the hashed ones in conversions, and the rows are counted a thousand ids at a time', async () => {
    const ids = Array.from({ length: 2500 }, (_, n) => `tmn.${n}`);
    const { db, calls } = recordingDb({
      distinct: { conversions: ids },
      counts: [1000, 900, 400],
    });
    const join = await mongoHashReads(db, 99).joinCounts();
    expect(join).toEqual({ values: 2500, matched: 2300 });
    expect(calls[0]).toEqual({
      collection: 'conversions',
      op: 'distinct',
      args: [
        'aff_sub1',
        { $or: [{ aff_sub1: PLAIN }, { aff_sub1: HASHED }] },
        { maxTimeMS: 99 },
      ],
    });
    const counts = calls.slice(1);
    expect(counts.map((call) => `${call.collection}.${call.op}`)).toEqual([
      'usermycashbacks.countDocuments',
      'usermycashbacks.countDocuments',
      'usermycashbacks.countDocuments',
    ]);
    expect(
      counts.map(
        (call) =>
          (call.args[0] as { buyerId: { $in: string[] } }).buyerId.$in.length,
      ),
    ).toEqual([1000, 1000, 500]);
    expect(counts[0].args[1]).toEqual({ maxTimeMS: 99 });
  });

  it('given the census > then every count is one query, in this order, the other spellings are the phone-shaped ones that are neither plain nor hashed, and tmn_other is what begins like a phone id and is none of those', async () => {
    const since = new Date('2026-10-16T00:00:00.000Z');
    const { db, calls } = recordingDb({
      // rows: scanned, plain, hashed, other prefix, phone-shaped, tmn-prefixed;
      // conversions: plain, hashed, phone-shaped, tmn-prefixed, recent,
      // raw.aff_sub1, raw.aff_sub, plain rows with a stored lifecycle hash; the
      // parked notices' payload.aff_sub1 last
      counts: [100, 60, 30, 4, 93, 95, 50, 5, 57, 60, 7, 3, 1, 4, 9],
      distinct: { conversions: ['tmn.1', 'tmn.2'] },
      aggregate: [{ _id: null, newest: new Date('2026-11-01T10:00:00.000Z') }],
    });
    const census = await mongoHashReads(db, 777).census(since);
    expect(census).toEqual({
      usermycashbacks: {
        scanned: 100,
        plain: 60,
        hashed: 30,
        other_prefix: 4,
        look_alike: 3,
        tmn_other: 2,
        other: 1,
      },
      conversions: {
        plain_rows: 50,
        plain_values: 2,
        hashed_rows: 5,
        look_alike_rows: 2,
        tmn_other_rows: 3,
        plain_rows_recent: 7,
        raw_aff_sub1_plain_rows: 3,
        raw_aff_sub_plain_rows: 1,
        plain_rows_with_lifecycle_hash: 4,
        newest_plain_activity: '2026-11-01',
      },
      quest_conversion_quarantine: { payload_aff_sub1_plain_rows: 9 },
    });
    const t = { maxTimeMS: 777 };
    expect(calls).toEqual([
      { collection: 'usermycashbacks', op: 'countDocuments', args: [{}, t] },
      {
        collection: 'usermycashbacks',
        op: 'countDocuments',
        args: [{ buyerId: PLAIN }, t],
      },
      {
        collection: 'usermycashbacks',
        op: 'countDocuments',
        args: [{ buyerId: HASHED }, t],
      },
      {
        collection: 'usermycashbacks',
        op: 'countDocuments',
        args: [{ buyerId: { $regex: OTHER_PREFIX_BUYER_ID_REGEX } }, t],
      },
      {
        collection: 'usermycashbacks',
        op: 'countDocuments',
        args: [{ buyerId: PHONE_SHAPE }, t],
      },
      {
        collection: 'usermycashbacks',
        op: 'countDocuments',
        args: [{ buyerId: TMN_PREFIXED }, t],
      },
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [{ aff_sub1: PLAIN }, t],
      },
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [{ aff_sub1: HASHED }, t],
      },
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [{ aff_sub1: PHONE_SHAPE }, t],
      },
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [{ aff_sub1: TMN_PREFIXED }, t],
      },
      {
        collection: 'conversions',
        op: 'distinct',
        args: ['aff_sub1', { aff_sub1: PLAIN }, t],
      },
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [
          {
            aff_sub1: PLAIN,
            $or: [
              { createdAt: { $gte: since } },
              { updatedAt: { $gte: since } },
              { datetime_conversion: { $gte: since } },
            ],
          },
          t,
        ],
      },
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [{ 'raw.aff_sub1': PLAIN }, t],
      },
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [{ 'raw.aff_sub': PLAIN }, t],
      },
      // The task-v2 lifecycle hash covers the owner, so these are recomputed.
      {
        collection: 'conversions',
        op: 'countDocuments',
        args: [
          { aff_sub1: PLAIN, lifecycle_payload_hash: { $type: 'string' } },
          t,
        ],
      },
      {
        collection: 'conversions',
        op: 'aggregate',
        args: [
          [
            { $match: { aff_sub1: PLAIN } },
            {
              $group: {
                _id: null,
                newest: {
                  $max: {
                    $max: ['$createdAt', '$updatedAt', '$datetime_conversion'],
                  },
                },
              },
            },
          ],
          t,
        ],
      },
      // Parked partner notices keep the whole incoming conversion as `payload`.
      // Counted and never written: the payload is immutable evidence.
      {
        collection: 'quest_conversion_quarantine',
        op: 'countDocuments',
        args: [{ 'payload.aff_sub1': PLAIN }, t],
      },
    ]);
  });

  it('given no plain conversion at all > then there is no newest date', async () => {
    const { db } = recordingDb({ aggregate: [] });
    const census = await mongoHashReads(db).census(new Date());
    expect(census.conversions.newest_plain_activity).toBeNull();
  });
});

describe('migrate-mycashback-buyer-id-hash: the Mongo writes', () => {
  const PLAIN_ID = 'tmn.0812345001';
  const HASHED_ID = `tmn.${'3'.repeat(32)}`;

  it('given a buyer > then the row and its conversions are written in ONE transaction, snapshot read, majority write, and the session is ended', async () => {
    const { db, calls, events, session } = recordingDb({
      updateOne: { modifiedCount: 1 },
      updateMany: { modifiedCount: 3 },
    });
    const result = await mongoHashWrites(db, 5000).hashBuyer(
      PLAIN_ID,
      HASHED_ID,
      [],
    );
    expect(result).toEqual({
      rows: 1,
      conversions: 3,
      raw_copies: 0,
      lifecycle_hashes: 0,
      lifecycle_hashes_left: 0,
    });
    expect(events).toEqual(['start', 'begin', 'commit', 'end']);
    expect(calls.map((call) => `${call.collection}.${call.op}`)).toEqual([
      '(session).withTransaction',
      'usermycashbacks.updateOne',
      'conversions.find',
      'conversions.updateMany',
    ]);
    expect(calls[0].args).toEqual([
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        maxCommitTimeMS: 5000,
      },
    ]);
    // Each write names the plain value it replaces, sets that one field and
    // nothing else (no timestamp), and runs inside the transaction's session.
    expect(calls[1].args).toEqual([
      { buyerId: PLAIN_ID },
      { $set: { buyerId: HASHED_ID } },
      { session },
    ]);
    // The stored lifecycle hashes are read BEFORE the id changes, in the same
    // session, by the `aff_sub1` index.
    expect(calls[2].args).toEqual([
      { aff_sub1: PLAIN_ID, lifecycle_payload_hash: { $type: 'string' } },
      { session },
    ]);
    expect(calls[3].args).toEqual([
      { aff_sub1: PLAIN_ID },
      { $set: { aff_sub1: HASHED_ID } },
      { session },
    ]);
    expect((calls[1].args[2] as { session: unknown }).session).toBe(session);
    expect((calls[2].args[1] as { session: unknown }).session).toBe(session);
  });

  it('given a buyer whose id also sits in raw > then the same transaction rewrites each raw key by _id, each write naming the plain id it replaces, and no write goes outside the session', async () => {
    const { db, calls, events, session } = recordingDb({
      updateOne: { modifiedCount: 1 },
      updateMany: { modifiedCount: 3 },
    });
    const ids = [HEX1, '65a1b2c3d4e5f60718293a4c'];
    const result = await mongoHashWrites(db, 5000).hashBuyer(
      PLAIN_ID,
      HASHED_ID,
      ids,
    );
    // The fake answers 3 for every updateMany: the top-level one, then two raw keys.
    expect(result).toEqual({
      rows: 1,
      conversions: 3,
      raw_copies: 6,
      lifecycle_hashes: 0,
      lifecycle_hashes_left: 0,
    });
    expect(events).toEqual(['start', 'begin', 'commit', 'end']);
    expect(calls.map((call) => `${call.collection}.${call.op}`)).toEqual([
      '(session).withTransaction',
      'usermycashbacks.updateOne',
      'conversions.find',
      'conversions.updateMany',
      'conversions.updateMany',
      'conversions.updateMany',
    ]);
    const objectIds = ids.map((id) => new Types.ObjectId(id));
    expect(calls[3].args).toEqual([
      { aff_sub1: PLAIN_ID },
      { $set: { aff_sub1: HASHED_ID } },
      { session },
    ]);
    // By _id, so no write scans the collection for a raw copy: an update that
    // names `raw.aff_sub1` alone has no index to seek by.
    expect(calls[4].args).toEqual([
      { _id: { $in: objectIds }, 'raw.aff_sub1': PLAIN_ID },
      { $set: { 'raw.aff_sub1': HASHED_ID } },
      { session },
    ]);
    expect(calls[5].args).toEqual([
      { _id: { $in: objectIds }, 'raw.aff_sub': PLAIN_ID },
      { $set: { 'raw.aff_sub': HASHED_ID } },
      { session },
    ]);
    for (const call of calls.slice(1)) {
      // A find takes its options second, a write third.
      const options = call.op === 'find' ? call.args[1] : call.args[2];
      expect((options as { session: unknown }).session).toBe(session);
    }
  });

  it('given no raw copy > then no raw write is made at all', async () => {
    const { db, calls } = recordingDb();
    await mongoHashWrites(db).hashBuyer(PLAIN_ID, HASHED_ID, []);
    expect(
      calls.filter((call) => call.op === 'updateMany').map((c) => c.args[0]),
    ).toEqual([{ aff_sub1: PLAIN_ID }]);
  });

  describe('the lifecycle hash stored on a conversion', () => {
    const ORDER_ID = new Types.ObjectId('65a1b2c3d4e5f60718293a50');
    // A conversion as the task-v2 lifecycle stores it: its hash covers the owner,
    // which is `aff_sub1` while no `user_id` is set.
    const stored = (extra: Record<string, unknown> = {}) => {
      const doc: Record<string, unknown> = {
        _id: ORDER_ID,
        conversion_id: 940001,
        source: 'involve',
        offer_id: 11,
        merchant_id: 22,
        aff_sub1: PLAIN_ID,
        conversion_status: 'pending',
        currency: 'THB',
        datetime_conversion: new Date('2026-08-01T03:00:00Z'),
        sale_amount: 1000,
        payout: 50,
        ...extra,
      };
      const hash = conversionLifecyclePayloadHash(doc);
      return {
        ...doc,
        lifecycle_payload_hash: hash,
        lifecycle_ordering_key: `2026-08-01T03:00:00.000Z:${hash}`,
        ...extra,
      };
    };
    const recomputedHash = (doc: Record<string, unknown>) =>
      conversionLifecyclePayloadHash({ ...doc, aff_sub1: HASHED_ID });
    const names = (calls: Array<{ collection: string; op: string }>) =>
      calls.map((call) => `${call.collection}.${call.op}`);

    it('given a stored hash that reproduces from the row > then it is recomputed with the hashed id, with a compare-and-set on the old hash, by _id, before the id changes and in the same session, and the ordering key follows it', async () => {
      const doc = stored();
      const { db, calls, session } = recordingDb({
        find: { conversions: [doc] },
      });
      const result = await mongoHashWrites(db).hashBuyer(
        PLAIN_ID,
        HASHED_ID,
        [],
      );
      expect(result).toMatchObject({
        lifecycle_hashes: 1,
        lifecycle_hashes_left: 0,
      });
      expect(names(calls)).toEqual([
        '(session).withTransaction',
        'usermycashbacks.updateOne',
        'conversions.find',
        'conversions.updateOne',
        'conversions.updateMany',
      ]);
      const next = recomputedHash(doc);
      expect(next).not.toBe(doc.lifecycle_payload_hash);
      expect(calls[3].args).toEqual([
        { _id: ORDER_ID, lifecycle_payload_hash: doc.lifecycle_payload_hash },
        {
          $set: {
            lifecycle_payload_hash: next,
            lifecycle_ordering_key: `2026-08-01T03:00:00.000Z:${next}`,
          },
        },
        { session },
      ]);
    });

    it('given a stored hash that does not reproduce > then it is counted as left and nothing is written to the row', async () => {
      const doc = {
        ...stored(),
        lifecycle_payload_hash: 'a-hash-the-row-does-not-give',
      };
      const { db, calls } = recordingDb({ find: { conversions: [doc] } });
      const result = await mongoHashWrites(db).hashBuyer(
        PLAIN_ID,
        HASHED_ID,
        [],
      );
      expect(result).toMatchObject({
        lifecycle_hashes: 0,
        lifecycle_hashes_left: 1,
      });
      expect(names(calls)).not.toContain('conversions.updateOne');
    });

    it('given a conversion whose owner is a member > then its hash does not change with aff_sub1, so nothing is written and it is not counted either way', async () => {
      const doc = stored({ user_id: new Types.ObjectId(HEX1) });
      expect(recomputedHash(doc)).toBe(conversionLifecyclePayloadHash(doc));
      const { db, calls } = recordingDb({ find: { conversions: [doc] } });
      const result = await mongoHashWrites(db).hashBuyer(
        PLAIN_ID,
        HASHED_ID,
        [],
      );
      expect(result).toMatchObject({
        lifecycle_hashes: 0,
        lifecycle_hashes_left: 0,
      });
      expect(names(calls)).not.toContain('conversions.updateOne');
    });

    it('given an ordering key that does not end with the stored hash > then only the hash is written, and the key is left as it was', async () => {
      const doc = stored({
        lifecycle_ordering_key: 'written-by-something-else',
      });
      const { db, calls } = recordingDb({ find: { conversions: [doc] } });
      await mongoHashWrites(db).hashBuyer(PLAIN_ID, HASHED_ID, []);
      const write = calls.find(
        (call) => call.op === 'updateOne' && call.collection === 'conversions',
      );
      expect(write?.args[1]).toEqual({
        $set: { lifecycle_payload_hash: recomputedHash(doc) },
      });
    });

    it('given the compare-and-set matches nothing > then the row is counted as left, not as recomputed', async () => {
      const doc = stored();
      // The fake answers every updateOne alike: 0 modified for the hash write.
      const { db } = recordingDb({
        find: { conversions: [doc] },
        updateOne: { modifiedCount: 0 },
      });
      const result = await mongoHashWrites(db).hashBuyer(
        PLAIN_ID,
        HASHED_ID,
        [],
      );
      expect(result).toMatchObject({
        rows: 0,
        lifecycle_hashes: 0,
        lifecycle_hashes_left: 1,
      });
    });
  });

  it('given a write that fails inside the transaction > then nothing is committed, the session is still ended, and the error goes up', async () => {
    const { db, events } = recordingDb({ failUpdateMany: true });
    await expect(
      mongoHashWrites(db).hashBuyer(PLAIN_ID, HASHED_ID, [HEX1]),
    ).rejects.toThrow('boom');
    expect(events).toEqual(['start', 'begin', 'end']);
  });

  it('given a batch of rows > then it is one unordered bulk write, each row matched by _id AND the plain id it was read with', async () => {
    const { db, calls } = recordingDb({
      bulk: { matchedCount: 2, modifiedCount: 2 },
    });
    const result = await mongoHashWrites(db).hashRows([
      { id: HEX1, plain: PLAIN_ID, hashed: HASHED_ID },
      {
        id: '65a1b2c3d4e5f60718293a4c',
        plain: 'tmn.0812345002',
        hashed: `tmn.${'4'.repeat(32)}`,
      },
    ]);
    expect(result).toEqual({ matched: 2, modified: 2 });
    expect(calls).toEqual([
      {
        collection: 'usermycashbacks',
        op: 'bulkWrite',
        args: [
          [
            {
              updateOne: {
                filter: { _id: new Types.ObjectId(HEX1), buyerId: PLAIN_ID },
                update: { $set: { buyerId: HASHED_ID } },
              },
            },
            {
              updateOne: {
                filter: {
                  _id: new Types.ObjectId('65a1b2c3d4e5f60718293a4c'),
                  buyerId: 'tmn.0812345002',
                },
                update: { $set: { buyerId: `tmn.${'4'.repeat(32)}` } },
              },
            },
          ],
          { ordered: false },
        ],
      },
    ]);
  });

  it('given a dry run > then there is no write port to call; given an apply there is one, and the reads carry the scan time limit', async () => {
    const dry = buildHashPorts(recordingDb().db, parseHashOptions([]));
    expect(dry.writes).toBeNull();
    const apply = buildHashPorts(
      recordingDb().db,
      parseHashOptions(['--apply', '--scan-timeout-sec=90']),
    );
    expect(apply.writes).not.toBeNull();
    const { db, calls } = recordingDb();
    await buildHashPorts(
      db,
      parseHashOptions(['--scan-timeout-sec=90']),
    ).reads.plainConversionTargets();
    expect(calls[0].args[2]).toEqual({ maxTimeMS: 90_000 });
  });
});

describe('migrate-mycashback-buyer-id-hash: the command line', () => {
  const URI =
    'mongodb://app:s3cr3t%2Fpw@mongodb.railway.internal:27017/gogocash';
  const LABEL = 'mongodb.railway.internal:27017/gogocash';
  const BACKUP = 'snapshot-2026-11-16T0300Z';
  // A TEST key, made at run time and never written in this file: a key that the
  // parser accepts, committed here, would be a key anyone with the repository can
  // use (privacy review of #6303, N1). Its check value is read from `keyCheckValue`,
  // which the helper spec pins to Python's `hmac` over keys the parser refuses.
  const KEY = randomBytes(32).toString('hex');
  const KEY_CHECK = keyCheckValue(Buffer.from(KEY, 'hex'));
  const OTHER_KEY_CHECK = keyCheckValue(randomBytes(32));
  const ENV = { MONGO_URI: URI, RAILWAY_ENVIRONMENT_NAME: 'production' };
  const APPLY = [
    '--apply',
    `--confirm-target=${LABEL}`,
    '--confirm-environment=production',
    `--confirm-backup=${BACKUP}`,
    `--confirm-key-check=${KEY_CHECK}`,
  ];

  function cli(
    argv: string[],
    options: {
      env?: Record<string, string | undefined>;
      seed?: Parameters<typeof recordingDb>[0];
      connectError?: Error;
    } = {},
  ) {
    const { db, calls } = recordingDb(options.seed);
    const out: string[] = [];
    const err: string[] = [];
    const stats = { connects: 0, closes: 0 };
    const code = () =>
      runHashMigrationCli(argv, options.env ?? ENV, {
        connect: async () => {
          stats.connects += 1;
          if (options.connectError) throw options.connectError;
          return {
            db,
            close: async () => {
              stats.closes += 1;
            },
          };
        },
        out: (line) => out.push(line),
        err: (line) => err.push(line),
      });
    const writes = () =>
      calls.filter((call) =>
        ['updateOne', 'updateMany', 'bulkWrite'].includes(call.op),
      );
    return { code, out, err, calls, stats, writes };
  }

  it('given --help > then it prints the usage and never connects', async () => {
    const run = cli(['--help']);
    expect(await run.code()).toBe(0);
    expect(run.stats.connects).toBe(0);
    const usage = run.out.join('\n');
    expect(usage).toBe(HASH_USAGE);
    for (const word of [
      '--apply',
      '--dry-run',
      '--quiet-days',
      '--confirm-target',
      '--confirm-environment',
      '--confirm-backup',
      '--confirm-key-check',
      '--max-batches',
      HASH_KEY_ENV,
      'dry run',
      // Where the key is kept: the runbook forbids a Railway variable, which is
      // what most readers call the secret store.
      'password manager',
      'MONGODB_LOG_',
    ]) {
      expect(usage).toContain(word);
    }
    expect(usage).not.toContain('secret store');
    // A --max-batches stop exits 0, so the exit codes must not call it a failure:
    // only a run that a failure stopped part way is exit 3.
    expect(usage).not.toContain('or a run that stopped part way');
    expect(usage).toContain('a --max-batches stop too');
    expect(usage).toContain('a run that a failure');
  });

  it.each([
    [['--no-such-flag=1']],
    [['--quiet-days=999']],
    [['--apply', '--apply=1']],
  ])('given %j > then it exits 2 and never connects', async (argv) => {
    const run = cli(argv);
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    expect(run.err.length).toBeGreaterThan(0);
  });

  it('given no MONGO_URI > then it exits 2 and never connects', async () => {
    const run = cli([], { env: { RAILWAY_ENVIRONMENT_NAME: 'production' } });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
  });

  it('given a dry run > then it needs no key, connects, writes nothing, prints counts as JSON and exits 0', async () => {
    const run = cli([]);
    expect(await run.code()).toBe(0);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    expect(run.writes()).toEqual([]);
    const report = JSON.parse(
      run.out.find((line) => line.startsWith('{')) ?? '{}',
    );
    expect(report).toMatchObject({ mode: 'dry-run', ok: true, complete: true });
    expect(run.out.join('\n')).toContain(`target ${LABEL}`);
  });

  it('given a dry run on a server that is not a replica set > then the report is not ok and it exits 3', async () => {
    const run = cli([], { seed: { hello: {} } });
    expect(await run.code()).toBe(3);
    expect(run.err.join('\n')).toMatch(/replica set/);
  });

  it('given conversions has no index that starts with aff_sub1 > then a dry run is not ok, it exits 3, and it names the existing migration that creates one', async () => {
    const run = cli([], {
      seed: { conversionIndexes: [{ name: '_id_', key: { _id: 1 } }] },
    });
    expect(await run.code()).toBe(3);
    const text = run.err.join('\n');
    expect(text).toMatch(/aff_sub1/);
    expect(text).toContain('migrate:conversion-aff-sub1-status-index');
  });

  // The driver reads these eight from the environment and, when one asks for
  // it, writes every command it sends, with its filter, to a log. The per-buyer
  // update and the join count carry plain ids, a dry run's join count included.
  const DRIVER_LOG_VARIABLES = [
    'MONGODB_LOG_COMMAND',
    'MONGODB_LOG_TOPOLOGY',
    'MONGODB_LOG_SERVER_SELECTION',
    'MONGODB_LOG_CONNECTION',
    'MONGODB_LOG_CLIENT',
    'MONGODB_LOG_ALL',
    'MONGODB_LOG_MAX_DOCUMENT_LENGTH',
    'MONGODB_LOG_PATH',
  ];

  it.each(DRIVER_LOG_VARIABLES)(
    'given %s in the environment > then a dry run and an apply both exit 2 before they connect, name the variable and never its value',
    async (name) => {
      for (const argv of [[], APPLY]) {
        const run = cli(argv, {
          env: { ...ENV, [HASH_KEY_ENV]: KEY, [name]: 'not-for-the-log-7' },
        });
        expect(await run.code()).toBe(2);
        expect(run.stats.connects).toBe(0);
        const text = [...run.out, ...run.err].join('\n');
        expect(text).toContain(name);
        expect(text).not.toContain('not-for-the-log-7');
      }
    },
  );

  it('given a MONGODB_LOG_ variable that is set but empty > then it is still refused: set is set', async () => {
    const run = cli([], { env: { ...ENV, MONGODB_LOG_ALL: '' } });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
  });

  it('given several of them > then each is named once, in order', async () => {
    const run = cli([], {
      env: { ...ENV, MONGODB_LOG_PATH: 'stderr', MONGODB_LOG_COMMAND: 'debug' },
    });
    expect(await run.code()).toBe(2);
    const text = run.err.join('\n');
    expect(text.split('MONGODB_LOG_COMMAND').length - 1).toBe(1);
    expect(text.split('MONGODB_LOG_PATH').length - 1).toBe(1);
    expect(text.indexOf('MONGODB_LOG_COMMAND')).toBeLessThan(
      text.indexOf('MONGODB_LOG_PATH'),
    );
  });

  it.each([
    'MONGODB_LOGGER',
    'MONGODB_LOG',
    'MY_MONGODB_LOG_ALL',
    'MONGODB_URI',
  ])(
    'given %s, which the driver does not read as a log setting > then the run goes on',
    async (name) => {
      const run = cli([], { env: { ...ENV, [name]: 'x' } });
      expect(await run.code()).toBe(0);
      expect(run.stats.connects).toBe(1);
    },
  );

  it.each([
    [['--apply']],
    [['--apply', `--confirm-target=${LABEL}`]],
    [
      [
        '--apply',
        `--confirm-target=${LABEL}`,
        '--confirm-environment=production',
      ],
    ],
    [
      [
        '--apply',
        '--confirm-target=wrong.host:27017/gogocash',
        '--confirm-environment=production',
        `--confirm-backup=${BACKUP}`,
      ],
    ],
    [
      [
        '--apply',
        `--confirm-target=${LABEL}`,
        '--confirm-environment=preview',
        `--confirm-backup=${BACKUP}`,
      ],
    ],
  ])(
    'given an apply with a missing or wrong confirmation, even with a good key > then it exits 2 before it connects',
    async (argv) => {
      const run = cli(argv, { env: { ...ENV, [HASH_KEY_ENV]: KEY } });
      expect(await run.code()).toBe(2);
      expect(run.stats.connects).toBe(0);
    },
  );

  it('given the confirmations but no --apply > then it is a dry run: nothing is written', async () => {
    const run = cli(
      [
        `--confirm-target=${LABEL}`,
        '--confirm-environment=production',
        `--confirm-backup=${BACKUP}`,
      ],
      { env: { ...ENV, [HASH_KEY_ENV]: KEY } },
    );
    expect(await run.code()).toBe(0);
    expect(run.writes()).toEqual([]);
    expect(run.out.join('\n')).toContain('DRY RUN');
  });

  it('given an apply with the confirmations and no key > then it exits 2 before it connects, and says which variable', async () => {
    const run = cli(APPLY);
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    expect(run.err.join('\n')).toContain(HASH_KEY_ENV);
  });

  it.each([
    ['text', 'not-a-hex-key-at-all'],
    ['too short', 'ab12'.repeat(8)],
    ['one repeated digit', 'a'.repeat(64)],
    // The key this repository's spec used before the parser refused repeats.
    [
      'a block repeated, as an older spec key did',
      '0123456789abcdef'.repeat(4),
    ],
  ])(
    'given an apply with a key that is %s > then it exits 2 before it connects and never repeats the key',
    async (_name, key) => {
      const run = cli(APPLY, { env: { ...ENV, [HASH_KEY_ENV]: key } });
      expect(await run.code()).toBe(2);
      expect(run.stats.connects).toBe(0);
      expect([...run.out, ...run.err].join('\n')).not.toContain(key);
    },
  );

  // Valid to every shape rule, and the key this spec used before it was made at run
  // time. It stays in the branch history, so the command line refuses it even when
  // it is given the right check value: only the key itself can be what refuses it.
  it('given an apply with a key an earlier version of this spec committed, and its own check value > then it exits 2 before it connects, says the key is a committed one, and never repeats it', async () => {
    const published =
      '00112233445566778899aabbccddeeff' + 'ffeeddccbbaa99887766554433221100';
    const argv = [
      ...APPLY.filter((arg) => !arg.startsWith('--confirm-key-check')),
      '--confirm-key-check=08493309',
    ];
    const run = cli(argv, { env: { ...ENV, [HASH_KEY_ENV]: published } });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    const text = [...run.out, ...run.err].join('\n');
    expect(text).toMatch(/committed/);
    expect(text).not.toContain(published);
    expect(text).not.toContain('08493309');
  });

  // A key pasted into --confirm-backup (after the hidden prompt it is still on the
  // clipboard) would be printed in the mode line and sit in the process arguments.
  // A value shaped like a key is refused before anything else, and never printed
  // (privacy review of #6303, N5).
  describe('a --confirm-backup that is shaped like a key', () => {
    const withBackup = (value: string) => [
      ...APPLY.filter((arg) => !arg.startsWith('--confirm-backup')),
      `--confirm-backup=${value}`,
    ];

    it.each([
      ['a key in lower case', randomBytes(32).toString('hex')],
      ['a key in upper case', randomBytes(32).toString('hex').toUpperCase()],
      ['a longer key', randomBytes(64).toString('hex')],
      [
        'a key inside a longer reference',
        `snapshot-${randomBytes(32).toString('hex')}-1`,
      ],
    ])(
      'given %s > then it exits 2 before it connects, says why without the value, and never prints it',
      async (_name, value) => {
        const run = cli(withBackup(value), {
          env: { ...ENV, [HASH_KEY_ENV]: KEY },
        });
        expect(await run.code()).toBe(2);
        expect(run.stats.connects).toBe(0);
        const text = [...run.out, ...run.err].join('\n');
        expect(text).toMatch(/--confirm-backup/);
        expect(text).toMatch(/key/);
        // Not the value, and not a piece of it: any 8 digits of it.
        for (let i = 0; i + 8 <= value.length; i += 1) {
          expect(text).not.toContain(value.slice(i, i + 8));
        }
      },
    );

    it('given the key that is in the environment, pasted as the backup reference > then it is refused and never printed', async () => {
      const run = cli(withBackup(KEY), {
        env: { ...ENV, [HASH_KEY_ENV]: KEY },
      });
      expect(await run.code()).toBe(2);
      expect(run.stats.connects).toBe(0);
      expect([...run.out, ...run.err].join('\n')).not.toContain(
        KEY.slice(0, 8),
      );
    });

    it('given a dry run with such a value > then it is refused too: the flag is parsed before the mode', async () => {
      const value = randomBytes(32).toString('hex');
      const run = cli(['--confirm-backup=' + value], { env: ENV });
      expect(await run.code()).toBe(2);
      expect(run.stats.connects).toBe(0);
      expect([...run.out, ...run.err].join('\n')).not.toContain(
        value.slice(0, 8),
      );
    });

    it.each([
      ['63 hex digits', 'a1'.repeat(31) + 'b'],
      ['a 40-digit commit id', 'c0ffee'.repeat(6) + 'abcd'],
      ['a 32-digit id', 'd4'.repeat(16)],
      ['a plain reference', BACKUP],
    ])(
      'given %s > then it is a backup reference like any other, and the apply runs',
      async (_name, value) => {
        const run = cli(withBackup(value), {
          env: { ...ENV, [HASH_KEY_ENV]: KEY },
        });
        expect(await run.code()).toBe(0);
        expect(run.stats.connects).toBe(1);
      },
    );

    it('given parseHashOptions on such a value > then it throws a usage error that does not carry it', () => {
      const value = randomBytes(32).toString('hex');
      let message = '';
      try {
        parseHashOptions(['--confirm-backup=' + value]);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain(value.slice(0, 8));
    });
  });

  const WITHOUT_KEY_CHECK = APPLY.filter(
    (arg) => !arg.startsWith('--confirm-key-check'),
  );

  it('given an apply with a good key and no --confirm-key-check > then it exits 2 before it connects, asks for the flag, and does not print the value it is waiting for', async () => {
    const run = cli(WITHOUT_KEY_CHECK, {
      env: { ...ENV, [HASH_KEY_ENV]: KEY },
    });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    const text = [...run.out, ...run.err].join('\n');
    expect(text).toContain('--confirm-key-check');
    // Printing it here would let a wrong key be confirmed by pasting what this says.
    expect(text).not.toContain(KEY_CHECK);
    expect(text).not.toContain(KEY);
  });

  it("given an apply whose --confirm-key-check is another key's value > then it exits 2 before it connects, says they do not match, and prints neither value", async () => {
    const argv = [
      ...WITHOUT_KEY_CHECK,
      `--confirm-key-check=${OTHER_KEY_CHECK}`,
    ];
    const run = cli(argv, { env: { ...ENV, [HASH_KEY_ENV]: KEY } });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    const text = [...run.out, ...run.err].join('\n');
    expect(text).toMatch(/does not match/);
    expect(text).not.toContain(KEY_CHECK);
    expect(text).not.toContain(OTHER_KEY_CHECK);
    expect(run.writes()).toEqual([]);
  });

  it('given an apply whose --confirm-key-check matches the key > then it connects, prints the check value before the report, and the report names it', async () => {
    const run = cli(APPLY, { env: { ...ENV, [HASH_KEY_ENV]: KEY } });
    expect(await run.code()).toBe(0);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    const lines = run.out;
    const printed = lines.findIndex((line) =>
      line.includes(`key check value ${KEY_CHECK}`),
    );
    const report = lines.findIndex((line) => line.startsWith('{'));
    expect(printed).toBeGreaterThanOrEqual(0);
    expect(printed).toBeLessThan(report);
    expect(JSON.parse(lines[report]).key_check).toBe(KEY_CHECK);
  });

  it('given a dry run that is given the key > then it prints the check value, writes nothing, and the report names it: this is how the value is learned before an apply', async () => {
    const run = cli([], { env: { ...ENV, [HASH_KEY_ENV]: KEY } });
    expect(await run.code()).toBe(0);
    expect(run.writes()).toEqual([]);
    expect(run.out.join('\n')).toContain(`key check value ${KEY_CHECK}`);
    const report = JSON.parse(
      run.out.find((line) => line.startsWith('{')) ?? '{}',
    );
    expect(report).toMatchObject({ mode: 'dry-run', key_check: KEY_CHECK });
    expect([...run.out, ...run.err].join('\n')).not.toContain(KEY);
  });

  it('given a dry run with no key > then it prints no check value and the report has none', async () => {
    const run = cli([]);
    expect(await run.code()).toBe(0);
    expect(run.out.join('\n')).not.toContain('key check value');
    const report = JSON.parse(
      run.out.find((line) => line.startsWith('{')) ?? '{}',
    );
    expect(report.key_check).toBeNull();
  });

  it('given a dry run with a key that is not valid > then it exits 2 before it connects and never repeats the key: a key that is given must be a good one', async () => {
    const run = cli([], {
      env: { ...ENV, [HASH_KEY_ENV]: 'a-key-that-is-not-hex-42' },
    });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    expect([...run.out, ...run.err].join('\n')).not.toContain('not-hex-42');
  });

  it('given a dry run with the key and a --confirm-key-check that does not match > then it exits 2 before it connects: the same flags can be tried as a dry run first', async () => {
    const run = cli([`--confirm-key-check=${OTHER_KEY_CHECK}`], {
      env: { ...ENV, [HASH_KEY_ENV]: KEY },
    });
    expect(await run.code()).toBe(2);
    expect(run.stats.connects).toBe(0);
    const matching = cli([`--confirm-key-check=${KEY_CHECK}`], {
      env: { ...ENV, [HASH_KEY_ENV]: KEY },
    });
    expect(await matching.code()).toBe(0);
  });

  it('given an apply with everything > then it connects, runs and exits 0 on an empty target', async () => {
    const run = cli(APPLY, { env: { ...ENV, [HASH_KEY_ENV]: KEY } });
    expect(await run.code()).toBe(0);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    expect(run.out.join('\n')).toContain('APPLY');
    expect(run.out.join('\n')).toContain(`backup reference ${BACKUP}`);
  });

  it('given a connection that fails > then it exits 1, closes nothing it did not open, and prints the error name and not its message', async () => {
    const error = new Error('connect failed for tmn.0812345001 at 10.0.0.1');
    error.name = 'MongoServerSelectionError';
    const run = cli([], { connectError: error });
    expect(await run.code()).toBe(1);
    const text = [...run.out, ...run.err].join('\n');
    expect(text).toContain('MongoServerSelectionError');
    expect(text).not.toContain('0812345001');
    expect(text).not.toContain('10.0.0.1');
    // It tried to connect once and had nothing to close.
    expect(run.stats).toEqual({ connects: 1, closes: 0 });
  });

  it('given a failure after the connection was opened > then the connection is closed exactly once, and only the error name is printed', async () => {
    const run = cli([], { seed: { failCommand: true } });
    expect(await run.code()).toBe(1);
    expect(run.stats).toEqual({ connects: 1, closes: 1 });
    const text = [...run.out, ...run.err].join('\n');
    expect(text).toContain('MongoNetworkError');
    expect(text).not.toContain('0812345001');
  });

  it('given any run > then no line holds the key, the password or the URI', async () => {
    for (const run of [
      cli([], { env: { ...ENV, [HASH_KEY_ENV]: KEY } }),
      cli(APPLY, { env: { ...ENV, [HASH_KEY_ENV]: KEY } }),
      cli(['--apply'], { env: { ...ENV, [HASH_KEY_ENV]: KEY } }),
    ]) {
      await run.code();
      const text = [...run.out, ...run.err].join('\n');
      expect(text).not.toContain(KEY);
      expect(text).not.toContain('s3cr3t');
      expect(text).not.toContain('mongodb://');
    }
  });

  it('given --max-batches that stops the run early > then it exits 0, says in the report that it is incomplete, and stops after the first group of buyers', async () => {
    // The runbook and the usage text said an early stop exits 3. It does not: a
    // stop the operator asked for is ok, and `complete: false` says it is not done.
    const run = cli([...APPLY, '--batch-size=1', '--max-batches=1'], {
      env: { ...ENV, [HASH_KEY_ENV]: KEY },
      seed: {
        distinct: { conversions: ['tmn.0812345001', 'tmn.0812345002'] },
      },
    });
    expect(await run.code()).toBe(0);
    const report = JSON.parse(
      run.out.find((line) => line.startsWith('{')) ?? '{}',
    );
    expect(report).toMatchObject({ complete: false, ok: true, steps: 1 });
    // One buyer was done whole, the second was not reached, and no rows batch ran.
    expect(run.writes().map((call) => call.op)).toEqual([
      'updateOne',
      'updateMany',
    ]);
  });

  describe('an apply that really runs a phase', () => {
    // The run on an empty target writes no log line of either phase. These seed a
    // buyer, a row, or both. The rows line is written only at step 1 and every
    // 20th, so with a buyers phase before it the line never runs: it is checked on
    // a target that has rows only.
    const key = Buffer.from(KEY, 'hex');
    const buyer = 'tmn.0812345001';
    const row = 'tmn.0812345002';
    const seedOf = (withBuyer: boolean, withRow: boolean) => ({
      distinct: { conversions: withBuyer ? [buyer] : [] },
      find: {
        usermycashbacks: withRow
          ? [{ _id: new Types.ObjectId(HEX1), buyerId: row }]
          : [],
        conversions: [],
      },
      bulk: { matchedCount: 1, modifiedCount: 1 },
    });
    const noSecrets = (text: string) => {
      for (const secret of [
        KEY,
        KEY.slice(0, 16),
        buyer,
        row,
        hashBuyerId(key, buyer),
        hashBuyerId(key, row),
        '0812345',
        's3cr3t',
        'mongodb://',
      ]) {
        expect(text).not.toContain(secret);
      }
    };
    const applyWith = (withBuyer: boolean, withRow: boolean) =>
      cli(APPLY, {
        env: { ...ENV, [HASH_KEY_ENV]: KEY },
        seed: seedOf(withBuyer, withRow),
      });

    it('given a row and no buyer > then the rows phase is step 1, its log line is written with a count, and no line holds a secret', async () => {
      const run = applyWith(false, true);
      expect(await run.code()).toBe(0);
      expect(run.writes().map((call) => call.op)).toEqual(['bulkWrite']);
      const lines = run.out.filter((line) => !line.startsWith('{'));
      expect(lines.filter((line) => line.includes(' rows: '))).toEqual([
        '[migrate-mycashback-buyer-id-hash] rows: 1 rewritten so far',
      ]);
      noSecrets([...run.out, ...run.err].join('\n'));
    });

    it('given a buyer and no row > then the buyers log line is written with counts, and no line holds a secret', async () => {
      const run = applyWith(true, false);
      expect(await run.code()).toBe(0);
      expect(run.writes().map((call) => call.op)).toEqual([
        'updateOne',
        'updateMany',
      ]);
      const lines = run.out.filter((line) => !line.startsWith('{'));
      expect(
        lines.filter((line) => line.includes('buyers with conversions')),
      ).toEqual([
        '[migrate-mycashback-buyer-id-hash] buyers with conversions: 1 of 1 done',
      ]);
      noSecrets([...run.out, ...run.err].join('\n'));
    });

    it('given a buyer and a row > then both phases write, in that order, and no line holds a secret', async () => {
      const run = applyWith(true, true);
      expect(await run.code()).toBe(0);
      expect(run.writes().map((call) => call.op)).toEqual([
        'updateOne',
        'updateMany',
        'bulkWrite',
      ]);
      noSecrets([...run.out, ...run.err].join('\n'));
    });
  });
});

describe('migrate-mycashback-buyer-id-hash: the environment file', () => {
  // The Minimise script, which this one imports for its parser, used to load a
  // `.env` from the working directory when it was imported. An operator who
  // skipped the hidden prompt, in a directory whose `.env` held the key or
  // MONGO_URI (a dev or stale one), would have had it taken silently. The key is
  // never to come from a file, so loading this script reads no `.env`. The child
  // process below gets one through DOTENV_CONFIG_PATH, which `dotenv/config`
  // honours, and prints only whether each name is set, never a value.
  const apiRoot = path.resolve(__dirname, '../..');
  const NAMES = [HASH_KEY_ENV, 'MONGO_URI'];

  function child(code: string, envFile: string, extra: string[] = []) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DOTENV_CONFIG_PATH: envFile,
    };
    for (const name of NAMES) delete env[name];
    return spawnSync(
      process.execPath,
      ['-r', './scripts/register-swc-runtime.cjs', ...extra, '-e', code],
      { cwd: apiRoot, env, encoding: 'utf8' },
    );
  }

  const withEnvFile = (body: string, run: (file: string) => void) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hash-dotenv-'));
    try {
      const file = path.join(dir, 'a.env');
      writeFileSync(file, body);
      run(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('given a .env that defines the key and MONGO_URI > then loading the script sets neither, and the control shows the same file does load when dotenv is asked to', () => {
    withEnvFile(
      `${HASH_KEY_ENV}=a-test-value-never-used\nMONGO_URI=mongodb://example.invalid/x\n`,
      (file) => {
        const code = `
          const names = ${JSON.stringify(NAMES)};
          require('./scripts/migrate-mycashback-buyer-id-hash.ts');
          const afterImport = names.map((name) => name in process.env);
          require('dotenv/config');
          const afterDotenv = names.map((name) => name in process.env);
          console.log(JSON.stringify({ afterImport, afterDotenv }));
        `;
        const result = child(code, file);
        expect(result.stderr).not.toMatch(/Error/);
        const line = result.stdout.trim().split('\n').pop() ?? '';
        expect(JSON.parse(line)).toEqual({
          afterImport: [false, false],
          // The control: the file was readable, and dotenv would have loaded it.
          afterDotenv: [true, true],
        });
      },
    );
  });

  it('given the Minimise script run on its own > then it still loads a .env, as it always did', () => {
    withEnvFile('MONGO_URI=not-a-mongodb-uri\n', (file) => {
      const result = spawnSync(
        process.execPath,
        [
          '-r',
          './scripts/register-swc-runtime.cjs',
          'scripts/minimise-usermycashbacks.ts',
        ],
        {
          cwd: apiRoot,
          env: (() => {
            const env: NodeJS.ProcessEnv = {
              ...process.env,
              DOTENV_CONFIG_PATH: file,
            };
            delete env.MONGO_URI;
            return env;
          })(),
          encoding: 'utf8',
        },
      );
      // "is not set" would mean the file was not read; this message is about the
      // value the file supplied, and it never connects (nothing is a URI here).
      expect(result.stderr).toContain('this script can describe safely');
      expect(result.stderr).not.toContain('is not set');
      expect(result.status).toBe(2);
    });
  });
});
