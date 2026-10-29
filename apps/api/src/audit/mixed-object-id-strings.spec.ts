import type { MixedObjectIdPath } from './mixed-object-id-paths';
import {
  countMixedObjectIdStrings,
  parseMixedIdCountArgs,
  type MixedIdCountDb,
} from './mixed-object-id-strings';

const MEMBERSHIP_TIER: MixedObjectIdPath = {
  file: 'admin/membership/schemas/membership.schema.ts',
  declaredAt: 'Membership.tier_id',
  schema: 'MembershipSchema',
  path: 'tier_id',
  collection: 'memberships',
};

const WITHDRAW_USER: MixedObjectIdPath = {
  file: 'withdraw/schemas/withdraw.schema.ts',
  declaredAt: 'Withdraw.user_id',
  schema: 'WithdrawSchema',
  path: 'user_id',
  collection: 'withdraws',
};

const ROWS: MixedObjectIdPath[] = [MEMBERSHIP_TIER, WITHDRAW_USER];

type FakeState = {
  /** Collections the database has. */
  names: string[];
  /** The estimated document count of each collection. */
  totals: Record<string, number>;
  /** The result of each count, keyed `collection.path.$type`. */
  counts: Record<string, number | Error>;
};

const BOTH: FakeState = {
  names: ['memberships', 'withdraws'],
  totals: { memberships: 7, withdraws: 43 },
  counts: {
    'memberships.tier_id.string': 0,
    'memberships.tier_id.objectId': 7,
    'withdraws.user_id.string': 3,
    'withdraws.user_id.objectId': 40,
  },
};

const TIME_LIMIT = Object.assign(new Error('time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

/** A Proxy that answers only the named methods. Any other string property throws. */
function readOnly<T extends object>(allowed: readonly string[], methods: T): T {
  return new Proxy(methods, {
    get(target, prop) {
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      if (allowed.includes(prop)) return Reflect.get(target, prop);
      throw new Error(`not a read: ${String(prop)}`);
    },
  });
}

/** A fake database that records every countDocuments call as [filter, options]. */
function fakeDb(state: FakeState): {
  db: MixedIdCountDb;
  calls: Array<[Record<string, unknown>, { maxTimeMS: number }]>;
} {
  const calls: Array<[Record<string, unknown>, { maxTimeMS: number }]> = [];
  const db = readOnly(['listCollections', 'collection'], {
    listCollections: () => ({
      toArray: async () => state.names.map((name) => ({ name })),
    }),
    collection: (name: string) =>
      readOnly(['estimatedDocumentCount', 'countDocuments'], {
        estimatedDocumentCount: async () => state.totals[name],
        countDocuments: async (
          filter: Record<string, unknown>,
          options: { maxTimeMS: number },
        ) => {
          calls.push([filter, options]);
          const field = Object.keys(filter)[0] ?? '';
          const type = (filter[field] as { $type: string }).$type;
          const outcome = state.counts[`${name}.${field}.${type}`];
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      }),
  });
  return { db: db as unknown as MixedIdCountDb, calls };
}

describe('#2867 mixed id string counts', () => {
  describe('given a listed collection that does not exist', () => {
    it('then it is reported as not found, with no counts', async () => {
      const { db, calls } = fakeDb({ ...BOTH, names: ['withdraws'] });

      const report = await countMixedObjectIdStrings(db, ROWS, {
        maxTimeMS: 60000,
      });

      expect(
        report.collections.find((entry) => entry.collection === 'memberships'),
      ).toEqual({ collection: 'memberships', found: false });
      expect(report.missingCollections).toBe(1);
      expect(calls.some(([filter]) => 'tier_id' in filter)).toBe(false);
    });
  });

  describe('given both collections', () => {
    it('then it counts strings and ObjectIds per path with $type filters and the time limit', async () => {
      const { db, calls } = fakeDb(BOTH);

      const report = await countMixedObjectIdStrings(db, ROWS, {
        maxTimeMS: 60000,
      });

      expect(calls).toEqual([
        [{ tier_id: { $type: 'string' } }, { maxTimeMS: 60000 }],
        [{ tier_id: { $type: 'objectId' } }, { maxTimeMS: 60000 }],
        [{ user_id: { $type: 'string' } }, { maxTimeMS: 60000 }],
        [{ user_id: { $type: 'objectId' } }, { maxTimeMS: 60000 }],
      ]);
      expect(report.collections).toEqual([
        {
          collection: 'memberships',
          found: true,
          total: 7,
          paths: [
            {
              path: 'tier_id',
              declaredAt: 'Membership.tier_id',
              string: 0,
              objectId: 7,
            },
          ],
        },
        {
          collection: 'withdraws',
          found: true,
          total: 43,
          paths: [
            {
              path: 'user_id',
              declaredAt: 'Withdraw.user_id',
              string: 3,
              objectId: 40,
            },
          ],
        },
      ]);
      expect(report.pathsWithStrings).toBe(1);
    });
  });

  describe('given a count that hits its time limit', () => {
    it('then that count is reported as timeout and the run goes on', async () => {
      const { db } = fakeDb({
        ...BOTH,
        counts: { ...BOTH.counts, 'memberships.tier_id.string': TIME_LIMIT },
      });

      const report = await countMixedObjectIdStrings(db, ROWS, {
        maxTimeMS: 60000,
      });

      expect(report.collections).toEqual([
        {
          collection: 'memberships',
          found: true,
          total: 7,
          paths: [
            {
              path: 'tier_id',
              declaredAt: 'Membership.tier_id',
              string: 'timeout',
              objectId: 7,
            },
          ],
        },
        {
          collection: 'withdraws',
          found: true,
          total: 43,
          paths: [
            {
              path: 'user_id',
              declaredAt: 'Withdraw.user_id',
              string: 3,
              objectId: 40,
            },
          ],
        },
      ]);
      expect(report.timeouts).toBe(1);
    });
  });

  describe('given any other error', () => {
    it('then the run stops', async () => {
      const { db } = fakeDb({
        ...BOTH,
        counts: {
          ...BOTH.counts,
          'memberships.tier_id.string': new Error('network'),
        },
      });

      await expect(
        countMixedObjectIdStrings(db, ROWS, { maxTimeMS: 60000 }),
      ).rejects.toThrow('network');
    });
  });

  describe('given --collection', () => {
    it('then only that collection is read', async () => {
      const { db, calls } = fakeDb(BOTH);

      const report = await countMixedObjectIdStrings(db, ROWS, {
        maxTimeMS: 60000,
        collection: 'withdraws',
      });

      expect(calls.some(([filter]) => 'tier_id' in filter)).toBe(false);
      expect(report.collections.map((entry) => entry.collection)).toEqual([
        'withdraws',
      ]);
    });
  });

  describe('given it only reads', () => {
    it('then it touches no other method', async () => {
      const { db } = fakeDb(BOTH);

      await expect(
        countMixedObjectIdStrings(db, ROWS, { maxTimeMS: 60000 }),
      ).resolves.toBeDefined();
    });
  });

  describe('parseMixedIdCountArgs', () => {
    it('then reads the confirm target and defaults the time limit', () => {
      expect(
        parseMixedIdCountArgs(['--confirm-target=h1,h2/gogocash']),
      ).toEqual({ confirmTarget: 'h1,h2/gogocash', maxTimeMS: 60000 });
    });

    it('then reads the collection and the time limit', () => {
      expect(
        parseMixedIdCountArgs([
          '--confirm-target=x/y',
          '--collection=memberships',
          '--max-time-ms=600000',
        ]),
      ).toEqual({
        confirmTarget: 'x/y',
        collection: 'memberships',
        maxTimeMS: 600000,
      });
    });

    it('then refuses --apply and --dry-run, because it never writes', () => {
      expect(() => parseMixedIdCountArgs(['--apply'])).toThrow(/never writes/);
      expect(() => parseMixedIdCountArgs(['--dry-run'])).toThrow(
        /never writes/,
      );
    });

    it('then refuses a time limit that is out of range or not a whole number', () => {
      expect(() => parseMixedIdCountArgs(['--max-time-ms=10'])).toThrow(
        /max-time-ms/,
      );
      expect(() => parseMixedIdCountArgs(['--max-time-ms=abc'])).toThrow(
        /max-time-ms/,
      );
    });

    it('then refuses an empty collection name', () => {
      expect(() => parseMixedIdCountArgs(['--collection='])).toThrow(
        /collection/,
      );
    });
  });
});
