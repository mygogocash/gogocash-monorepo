import {
  PUSH_DEVICE_TOKEN_INDEX,
  migratePushDeviceTokenIndex,
  type PushDeviceIndexDatabase,
} from './push-device-index.migration';

type Row = { _id: string; token?: unknown };

/**
 * Fake of just the collection surface the migration touches. The index catalog
 * and the documents are independent, so a test can present duplicates WITHOUT
 * the index — which is exactly the state the audit exists to refuse.
 */
function createDatabase(args: {
  rows?: Row[];
  indexes?: Record<string, unknown>[];
  createIndexError?: Error;
  createIndexSucceedsAnyway?: boolean;
}) {
  const indexes = [...(args.indexes ?? [])];
  const createIndex = jest.fn(
    async (key: Record<string, number>, options: Record<string, unknown>) => {
      if (args.createIndexError) {
        if (args.createIndexSucceedsAnyway) {
          indexes.push({ key, ...options });
        }
        throw args.createIndexError;
      }
      indexes.push({ key, ...options });
      return String(options.name);
    },
  );

  const collection = {
    indexes: jest.fn(async () => indexes),
    createIndex,
    aggregate: () => ({
      toArray: async () => {
        const byToken = new Map<string, string[]>();
        for (const row of args.rows ?? []) {
          if (typeof row.token !== 'string' || row.token === '') continue;
          byToken.set(row.token, [...(byToken.get(row.token) ?? []), row._id]);
        }
        return [...byToken.entries()]
          .filter(([, ids]) => ids.length > 1)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([token, deviceIds]) => ({ _id: { token }, deviceIds }));
      },
    }),
  };

  return {
    createIndex,
    collection,
    database: {
      collection: jest.fn(() => collection),
    } as unknown as PushDeviceIndexDatabase,
  };
}

const readyIndex = {
  name: PUSH_DEVICE_TOKEN_INDEX.name,
  key: PUSH_DEVICE_TOKEN_INDEX.key,
  unique: true,
  partialFilterExpression: PUSH_DEVICE_TOKEN_INDEX.partialFilterExpression,
};

describe('migratePushDeviceTokenIndex', () => {
  it('given the index is absent > then a dry run reports missing and creates nothing', async () => {
    const { database, createIndex } = createDatabase({});

    await expect(
      migratePushDeviceTokenIndex(database, { apply: false }),
    ).resolves.toMatchObject({
      applied: false,
      ready: false,
      conflicts: [],
      index: {
        collection: 'pushdevices',
        name: 'uniq_push_device_token',
        action: 'missing',
      },
    });
    // autoIndex is off precisely so nothing builds an index without --apply.
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('given --apply on a clean collection > then it creates the exact unique contract', async () => {
    const { database, createIndex } = createDatabase({});

    await expect(
      migratePushDeviceTokenIndex(database, { apply: true }),
    ).resolves.toMatchObject({
      applied: true,
      ready: true,
      index: { action: 'created' },
    });
    expect(createIndex).toHaveBeenCalledWith(
      { token: 1 },
      {
        name: 'uniq_push_device_token',
        unique: true,
        partialFilterExpression: { token: { $type: 'string', $gt: '' } },
      },
    );
  });

  it('given the index already enforces the contract > then it is idempotent', async () => {
    const { database, createIndex } = createDatabase({ indexes: [readyIndex] });

    await expect(
      migratePushDeviceTokenIndex(database, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('given duplicate tokens > then a dry run is blocked and the token is never printed', async () => {
    const { database } = createDatabase({
      rows: [
        { _id: 'device-1', token: 'ExponentPushToken[shared-token-value]' },
        { _id: 'device-2', token: 'ExponentPushToken[shared-token-value]' },
        { _id: 'device-3', token: 'ExponentPushToken[unique-token-value]' },
      ],
    });

    const report = await migratePushDeviceTokenIndex(database, {
      apply: false,
    });

    expect(report.index.action).toBe('blocked');
    expect(report.ready).toBe(false);
    expect(report.conflicts).toHaveLength(1);
    // A push token is a bearer credential for one handset; it must never reach
    // an operator log or a CI artefact in full.
    expect(report.conflicts[0].maskedToken).not.toContain('shared-token');
    // Only the last six characters survive, and the length is preserved so an
    // operator can still tell two conflicts apart.
    expect(report.conflicts[0].maskedToken).toMatch(/^\*+value\]$/);
    expect(report.conflicts[0].maskedToken).toHaveLength(
      'ExponentPushToken[shared-token-value]'.length,
    );
    expect(report.conflicts[0].deviceIds).toEqual(['device-1', 'device-2']);
  });

  it('given duplicate tokens and --apply > then it throws instead of picking a winner', async () => {
    const { database, createIndex } = createDatabase({
      rows: [
        { _id: 'device-1', token: 'ExponentPushToken[shared]' },
        { _id: 'device-2', token: 'ExponentPushToken[shared]' },
      ],
    });

    // Choosing which row owns a device decides who receives that device's
    // notifications — an operator decision, never a migration's.
    await expect(
      migratePushDeviceTokenIndex(database, { apply: true }),
    ).rejects.toThrow(/duplicate push device token/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('given the name taken by a different index > then it refuses rather than silently coexisting', async () => {
    const { database, createIndex } = createDatabase({
      indexes: [
        {
          name: PUSH_DEVICE_TOKEN_INDEX.name,
          key: { token: 1 },
          unique: false,
        },
      ],
    });

    await expect(
      migratePushDeviceTokenIndex(database, { apply: false }),
    ).resolves.toMatchObject({ ready: false, index: { action: 'conflict' } });
    await expect(
      migratePushDeviceTokenIndex(database, { apply: true }),
    ).rejects.toThrow(/already exists/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('given a concurrent identical runner won the race > then the verified catalog is accepted', async () => {
    const { database } = createDatabase({
      createIndexError: Object.assign(
        new Error('IndexBuildAlreadyInProgress'),
        { code: 68 },
      ),
      createIndexSucceedsAnyway: true,
    });

    await expect(
      migratePushDeviceTokenIndex(database, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
  });

  it('given creation failed and nothing was verified > then the original error surfaces', async () => {
    const { database } = createDatabase({
      createIndexError: new Error('not authorized to create index'),
    });

    await expect(
      migratePushDeviceTokenIndex(database, { apply: true }),
    ).rejects.toThrow(/not authorized/i);
  });

  it('given the collection does not exist yet > then a missing namespace is not an error', async () => {
    const { database, collection } = createDatabase({});
    collection.indexes.mockRejectedValueOnce(
      Object.assign(new Error('ns does not exist'), { code: 26 }),
    );

    await expect(
      migratePushDeviceTokenIndex(database, { apply: false }),
    ).resolves.toMatchObject({ index: { action: 'missing' } });
  });
});
