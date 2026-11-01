import {
  MIXED_OBJECT_ID_PATHS,
  type MixedObjectIdPath,
} from './mixed-object-id-paths';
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
  /** The result of each count, keyed `collection.path.type`; type is a $type alias or `other`. */
  counts: Record<string, number | Error>;
};

const BOTH: FakeState = {
  names: ['memberships', 'withdraws'],
  totals: { memberships: 7, withdraws: 43 },
  counts: {
    'memberships.tier_id.string': 0,
    'memberships.tier_id.objectId': 7,
    'memberships.tier_id.other': 0,
    'withdraws.user_id.string': 3,
    'withdraws.user_id.objectId': 40,
    'withdraws.user_id.other': 0,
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

/**
 * A fake database. It records every countDocuments call as [filter, options],
 * and every method it is asked for in `touched`.
 */
function fakeDb(state: FakeState): {
  db: MixedIdCountDb;
  calls: Array<[Record<string, unknown>, { maxTimeMS: number }]>;
  touched: string[];
} {
  const calls: Array<[Record<string, unknown>, { maxTimeMS: number }]> = [];
  const touched: string[] = [];
  const db = readOnly(['listCollections', 'collection'], {
    listCollections: () => {
      touched.push('listCollections');
      return { toArray: async () => state.names.map((name) => ({ name })) };
    },
    collection: (name: string) => {
      touched.push('collection');
      return readOnly(['estimatedDocumentCount', 'countDocuments'], {
        estimatedDocumentCount: async () => {
          touched.push('estimatedDocumentCount');
          return state.totals[name];
        },
        countDocuments: async (
          filter: Record<string, unknown>,
          options: { maxTimeMS: number },
        ) => {
          touched.push('countDocuments');
          calls.push([filter, options]);
          // An `other` filter on a scalar path is an `$or`; its first branch names the same path.
          const branch =
            (filter.$or as Array<Record<string, unknown>> | undefined)?.[0] ??
            filter;
          const field = Object.keys(branch)[0] ?? '';
          const spec = branch[field] as { $type?: string };
          const outcome =
            state.counts[`${name}.${field}.${spec.$type ?? 'other'}`];
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      });
    },
  });
  return { db: db as unknown as MixedIdCountDb, calls, touched };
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
        maxTimeMS: 1234,
      });

      expect(calls).toEqual([
        [{ tier_id: { $type: 'string' } }, { maxTimeMS: 1234 }],
        [{ tier_id: { $type: 'objectId' } }, { maxTimeMS: 1234 }],
        [
          {
            $or: [
              {
                tier_id: {
                  $exists: true,
                  $not: { $type: ['string', 'objectId', 'null'] },
                },
              },
              { tier_id: { $type: 'array' } },
            ],
          },
          { maxTimeMS: 1234 },
        ],
        [{ user_id: { $type: 'string' } }, { maxTimeMS: 1234 }],
        [{ user_id: { $type: 'objectId' } }, { maxTimeMS: 1234 }],
        [
          {
            $or: [
              {
                user_id: {
                  $exists: true,
                  $not: { $type: ['string', 'objectId', 'null'] },
                },
              },
              { user_id: { $type: 'array' } },
            ],
          },
          { maxTimeMS: 1234 },
        ],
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
              other: 0,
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
              other: 0,
            },
          ],
        },
      ]);
      expect(report.pathsWithStrings).toBe(1);
      expect(report.pathsWithOther).toBe(0);
    });
  });

  describe('given a value that is neither a string, an ObjectId nor null', () => {
    it('then it is counted as other, with its own filter', async () => {
      const { db, calls } = fakeDb({
        ...BOTH,
        counts: { ...BOTH.counts, 'withdraws.user_id.other': 2 },
      });

      const report = await countMixedObjectIdStrings(db, ROWS, {
        maxTimeMS: 60000,
      });

      expect(report.pathsWithOther).toBe(1);
      expect(calls).toContainEqual([
        {
          $or: [
            {
              user_id: {
                $exists: true,
                $not: { $type: ['string', 'objectId', 'null'] },
              },
            },
            { user_id: { $type: 'array' } },
          ],
        },
        { maxTimeMS: 60000 },
      ]);
      expect(
        report.collections.find((entry) => entry.collection === 'withdraws'),
      ).toEqual({
        collection: 'withdraws',
        found: true,
        total: 43,
        paths: [
          {
            path: 'user_id',
            declaredAt: 'Withdraw.user_id',
            string: 3,
            objectId: 40,
            other: 2,
          },
        ],
      });
    });
  });

  describe('given a scalar path', () => {
    it('then other also counts a stored array, through a $type array branch', async () => {
      const { db, calls } = fakeDb(BOTH);

      await countMixedObjectIdStrings(db, [WITHDRAW_USER], {
        maxTimeMS: 60000,
      });

      expect(calls).toContainEqual([
        { $or: [expect.anything(), { user_id: { $type: 'array' } }] },
        { maxTimeMS: 60000 },
      ]);
    });
  });

  describe('given an array path', () => {
    const ARRAY_ROW: MixedObjectIdPath = {
      ...WITHDRAW_USER,
      declaredAt: 'Withdraw.user_ids',
      path: 'user_ids',
      array: true,
    };
    const ARRAY_STATE: FakeState = {
      names: ['withdraws'],
      totals: { withdraws: 43 },
      counts: {
        'withdraws.user_ids.string': 3,
        'withdraws.user_ids.objectId': 40,
        'withdraws.user_ids.other': 0,
      },
    };

    it('then other is $elemMatch on each element, or a stored value that is neither an array, a string, an ObjectId nor null', async () => {
      const { db, calls } = fakeDb(ARRAY_STATE);

      await countMixedObjectIdStrings(db, [ARRAY_ROW], { maxTimeMS: 60000 });

      expect(calls).toContainEqual([
        {
          $or: [
            {
              user_ids: {
                $elemMatch: { $not: { $type: ['string', 'objectId', 'null'] } },
              },
            },
            {
              user_ids: {
                $exists: true,
                $not: { $type: ['array', 'string', 'objectId', 'null'] },
              },
              $nor: [{ user_ids: { $size: 0 } }],
            },
          ],
        },
        { maxTimeMS: 60000 },
      ]);
    });

    it('then a stored number such as 42 is counted as other, through a branch that excludes arrays', async () => {
      const { db, calls } = fakeDb(ARRAY_STATE);

      await countMixedObjectIdStrings(db, [ARRAY_ROW], { maxTimeMS: 60000 });

      expect(calls).toContainEqual([
        {
          $or: [
            expect.anything(),
            expect.objectContaining({
              user_ids: {
                $exists: true,
                $not: { $type: ['array', 'string', 'objectId', 'null'] },
              },
            }),
          ],
        },
        { maxTimeMS: 60000 },
      ]);
    });

    it('then an empty array is never other, by $size as well as by $type array, so the count does not rest on how a server types []', async () => {
      const { db, calls } = fakeDb(ARRAY_STATE);

      await countMixedObjectIdStrings(db, [ARRAY_ROW], { maxTimeMS: 60000 });

      expect(calls).toContainEqual([
        {
          $or: [
            expect.anything(),
            expect.objectContaining({ $nor: [{ user_ids: { $size: 0 } }] }),
          ],
        },
        { maxTimeMS: 60000 },
      ]);
    });
  });

  describe('given a path through an array of sub-documents', () => {
    const RECIPIENT_ROW: MixedObjectIdPath = {
      file: 'tasks/schemas/legacy-reward-manifest.schema.ts',
      declaredAt: 'LegacyRewardManifestRecipientRecord.user_id',
      schema: 'LegacyRewardManifestSchema',
      path: 'recipients.user_id',
      collection: 'legacyrewardmanifests',
      subdocumentArray: 'recipients',
    };
    const RECIPIENT_STATE: FakeState = {
      names: ['legacyrewardmanifests'],
      totals: { legacyrewardmanifests: 9 },
      counts: {
        'legacyrewardmanifests.recipients.user_id.string': 1,
        'legacyrewardmanifests.recipients.user_id.objectId': 8,
        'legacyrewardmanifests.recipients.user_id.other': 2,
      },
    };

    it('then string and ObjectId stay dotted-path counts, and other adds $elemMatch on each sub-document, so one non-id beside an id is counted', async () => {
      const { db, calls } = fakeDb(RECIPIENT_STATE);

      const report = await countMixedObjectIdStrings(db, [RECIPIENT_ROW], {
        maxTimeMS: 60000,
      });

      expect(calls).toEqual([
        [{ 'recipients.user_id': { $type: 'string' } }, { maxTimeMS: 60000 }],
        [{ 'recipients.user_id': { $type: 'objectId' } }, { maxTimeMS: 60000 }],
        [
          {
            $or: [
              {
                'recipients.user_id': {
                  $exists: true,
                  $not: { $type: ['string', 'objectId', 'null'] },
                },
              },
              { 'recipients.user_id': { $type: 'array' } },
              {
                recipients: {
                  $elemMatch: {
                    user_id: {
                      $exists: true,
                      $not: { $type: ['string', 'objectId', 'null'] },
                    },
                  },
                },
              },
            ],
          },
          { maxTimeMS: 60000 },
        ],
      ]);
      expect(report.collections).toEqual([
        {
          collection: 'legacyrewardmanifests',
          found: true,
          total: 9,
          paths: [
            {
              path: 'recipients.user_id',
              declaredAt: 'LegacyRewardManifestRecipientRecord.user_id',
              string: 1,
              objectId: 8,
              other: 2,
            },
          ],
        },
      ]);
      expect(report.pathsWithOther).toBe(1);
    });

    it.each([
      ['memberships', 'provider_entitlement_periods', 'tier_id'],
      ['legacyrewardmanifests', 'recipients', 'user_id'],
    ])(
      'then the listed %s row through %s counts each sub-document',
      async (collection, parent, leaf) => {
        const { db, calls } = fakeDb({
          names: [collection],
          totals: { [collection]: 1 },
          counts: {},
        });

        await countMixedObjectIdStrings(db, MIXED_OBJECT_ID_PATHS, {
          maxTimeMS: 60000,
          collection,
        });

        expect(calls).toContainEqual([
          {
            $or: expect.arrayContaining([
              {
                [parent]: {
                  $elemMatch: {
                    [leaf]: {
                      $exists: true,
                      $not: { $type: ['string', 'objectId', 'null'] },
                    },
                  },
                },
              },
            ]),
          },
          { maxTimeMS: 60000 },
        ]);
      },
    );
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
              other: 0,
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
              other: 0,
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

  describe('given a --collection that no row lists', () => {
    it('then it rejects with the message, with no database call', async () => {
      const { db, touched } = fakeDb(BOTH);

      await expect(
        countMixedObjectIdStrings(db, ROWS, {
          maxTimeMS: 60000,
          collection: 'membership',
        }),
      ).rejects.toThrow(
        new Error('--collection=membership is not a listed collection.'),
      );
      expect(touched).toEqual([]);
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
