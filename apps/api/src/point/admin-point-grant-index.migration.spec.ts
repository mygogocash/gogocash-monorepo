import {
  migrateAdminPointGrantIndexes,
  resolveAdminPointGrantIndexRun,
  type AdminPointGrantIndexDatabase,
  type AdminPointGrantIndexInfo,
} from './admin-point-grant-index.migration';
import {
  ADMIN_POINT_GRANT_COLLECTION,
  ADMIN_POINT_GRANT_INDEXES,
} from './schemas/admin-point-grant.schema';

/**
 * #4970 S1: the dry-run and apply index script's planner, on an in-memory
 * collection. Dry-run reads and writes nothing; apply creates only what is
 * missing, never drops or rewrites an index, and a second apply is a no-op.
 * The same planner runs on a real local Mongo in the `.mongo.spec.ts` beside
 * this file.
 */

const NAMES = ADMIN_POINT_GRANT_INDEXES.map((index) => index.name);

function infoOf(
  index: (typeof ADMIN_POINT_GRANT_INDEXES)[number],
): AdminPointGrantIndexInfo {
  return {
    name: index.name,
    key: index.key,
    ...(index.unique ? { unique: true } : {}),
    ...(index.partialFilterExpression
      ? { partialFilterExpression: index.partialFilterExpression }
      : {}),
  };
}

function fakeDatabase(
  existing: AdminPointGrantIndexInfo[] | 'no-collection',
  failure?: unknown,
) {
  const stored: AdminPointGrantIndexInfo[] =
    existing === 'no-collection' ? [] : [...existing];
  const createIndex = jest.fn(
    async (
      key: Record<string, 1 | -1>,
      options: {
        name: string;
        unique?: true;
        partialFilterExpression?: Record<string, unknown>;
      },
    ) => {
      stored.push({
        name: options.name,
        key,
        ...(options.unique ? { unique: true } : {}),
        ...(options.partialFilterExpression
          ? { partialFilterExpression: options.partialFilterExpression }
          : {}),
      });
      return options.name;
    },
  );
  const indexes = jest.fn(async () => {
    if (failure) throw failure;
    if (existing === 'no-collection' && stored.length === 0) {
      throw Object.assign(new Error('ns does not exist'), {
        code: 26,
        codeName: 'NamespaceNotFound',
      });
    }
    return [{ name: '_id_', key: { _id: 1 } }, ...stored];
  });
  const collection = jest.fn((name: string) => {
    if (name !== ADMIN_POINT_GRANT_COLLECTION) {
      throw new Error(`unexpected collection ${name}`);
    }
    return { indexes, createIndex };
  });
  const database: AdminPointGrantIndexDatabase = { collection };
  return { database, createIndex, indexes, stored };
}

describe('migrateAdminPointGrantIndexes', () => {
  it('names the collection and one row per contract index, in order', async () => {
    const { database } = fakeDatabase('no-collection');
    const report = await migrateAdminPointGrantIndexes(database, {
      apply: false,
    });
    expect(report.collection).toBe('admin_point_grants');
    expect(report.indexes.map((row) => row.name)).toEqual(NAMES);
    expect(report.indexes).toHaveLength(5);
  });

  describe('dry-run', () => {
    it('on a missing collection lists the five indexes it would create and writes nothing', async () => {
      const { database, createIndex, stored } = fakeDatabase('no-collection');
      const report = await migrateAdminPointGrantIndexes(database, {
        apply: false,
      });
      expect(report.indexes.map((row) => row.action)).toEqual([
        'missing',
        'missing',
        'missing',
        'missing',
        'missing',
      ]);
      expect(report.indexes.every((row) => row.ready === false)).toBe(true);
      expect(report.ready).toBe(false);
      expect(createIndex).not.toHaveBeenCalled();
      expect(stored).toEqual([]);
    });

    it('reports ready and writes nothing when every index exists', async () => {
      const { database, createIndex } = fakeDatabase(
        ADMIN_POINT_GRANT_INDEXES.map(infoOf),
      );
      const report = await migrateAdminPointGrantIndexes(database, {
        apply: false,
      });
      expect(report.indexes.map((row) => row.action)).toEqual(
        NAMES.map(() => 'ready'),
      );
      expect(report.ready).toBe(true);
      expect(createIndex).not.toHaveBeenCalled();
    });

    it('lists only the missing ones when some exist', async () => {
      const { database, createIndex } = fakeDatabase(
        ADMIN_POINT_GRANT_INDEXES.slice(0, 2).map(infoOf),
      );
      const report = await migrateAdminPointGrantIndexes(database, {
        apply: false,
      });
      expect(report.indexes.map((row) => row.action)).toEqual([
        'ready',
        'ready',
        'missing',
        'missing',
        'missing',
      ]);
      expect(report.ready).toBe(false);
      expect(createIndex).not.toHaveBeenCalled();
    });
  });

  describe('apply', () => {
    it('creates the five indexes with the contract names, keys and options', async () => {
      const { database, createIndex } = fakeDatabase('no-collection');
      const report = await migrateAdminPointGrantIndexes(database, {
        apply: true,
      });
      expect(report.indexes.map((row) => row.action)).toEqual(
        NAMES.map(() => 'created'),
      );
      expect(report.ready).toBe(true);
      expect(createIndex.mock.calls).toEqual([
        [
          { idempotency_key: 1 },
          { name: 'uniq_admin_point_grant_command_key', unique: true },
        ],
        [
          { ledger_point_id: 1 },
          {
            name: 'uniq_admin_point_grant_ledger',
            unique: true,
            partialFilterExpression: { status: 'given' },
          },
        ],
        [
          { status: 1, give_at: 1, _id: 1 },
          {
            name: 'admin_point_grant_due',
            partialFilterExpression: { status: 'scheduled' },
          },
        ],
        [{ created_at: -1, _id: -1 }, { name: 'admin_point_grant_list' }],
        [
          { created_at: 1, _id: 1 },
          {
            name: 'admin_point_grant_expiry',
            partialFilterExpression: { status: 'waiting_approval' },
          },
        ],
      ]);
    });

    it('a second apply is a no-op', async () => {
      const { database, createIndex, stored } = fakeDatabase('no-collection');
      await migrateAdminPointGrantIndexes(database, { apply: true });
      expect(createIndex).toHaveBeenCalledTimes(5);
      const second = await migrateAdminPointGrantIndexes(database, {
        apply: true,
      });
      expect(createIndex).toHaveBeenCalledTimes(5);
      expect(stored).toHaveLength(5);
      expect(second.indexes.map((row) => row.action)).toEqual(
        NAMES.map(() => 'ready'),
      );
      expect(second.ready).toBe(true);
    });

    it('creates only the missing indexes', async () => {
      const { database, createIndex } = fakeDatabase(
        ADMIN_POINT_GRANT_INDEXES.filter(
          (index) => index.name !== 'admin_point_grant_list',
        ).map(infoOf),
      );
      const report = await migrateAdminPointGrantIndexes(database, {
        apply: true,
      });
      expect(createIndex).toHaveBeenCalledTimes(1);
      expect(createIndex.mock.calls[0][1].name).toBe('admin_point_grant_list');
      expect(report.indexes.map((row) => row.action)).toEqual([
        'ready',
        'ready',
        'ready',
        'created',
        'ready',
      ]);
    });
  });

  describe('a conflicting index', () => {
    const wrongOptions: Array<
      [string, (info: AdminPointGrantIndexInfo) => void]
    > = [
      [
        'a key in another order',
        (info) => {
          info.key = { _id: 1, status: 1, give_at: 1 };
        },
      ],
      [
        'no unique flag',
        (info) => {
          delete info.unique;
        },
      ],
      [
        'no partial filter',
        (info) => {
          delete info.partialFilterExpression;
        },
      ],
      [
        'another partial filter',
        (info) => {
          info.partialFilterExpression = { status: 'cancelled' };
        },
      ],
    ];

    it.each([
      ['uniq_admin_point_grant_command_key', 'no unique flag'],
      ['uniq_admin_point_grant_ledger', 'no partial filter'],
      ['uniq_admin_point_grant_ledger', 'no unique flag'],
      ['admin_point_grant_due', 'another partial filter'],
      ['admin_point_grant_due', 'a key in another order'],
      ['admin_point_grant_expiry', 'no partial filter'],
    ])('%s with %s is a conflict, left as it is', async (name, variant) => {
      const wrong = ADMIN_POINT_GRANT_INDEXES.map((index) => {
        const info = structuredClone(infoOf(index));
        if (index.name === name) {
          wrongOptions.find(([label]) => label === variant)![1](info);
        }
        return info;
      });
      for (const apply of [false, true]) {
        const { database, createIndex } = fakeDatabase(wrong);
        const report = await migrateAdminPointGrantIndexes(database, {
          apply,
        });
        const row = report.indexes.find((r) => r.name === name)!;
        expect(row).toEqual({ name, action: 'conflict', ready: false });
        expect(report.ready).toBe(false);
        expect(createIndex).not.toHaveBeenCalled();
      }
    });

    it('the same key under another name is a conflict, not a second index', async () => {
      const target = ADMIN_POINT_GRANT_INDEXES[3];
      const { database, createIndex } = fakeDatabase([
        { name: 'created_at_-1__id_-1', key: target.key },
      ]);
      const report = await migrateAdminPointGrantIndexes(database, {
        apply: true,
      });
      expect(report.indexes.find((r) => r.name === target.name)?.action).toBe(
        'conflict',
      );
      expect(report.ready).toBe(false);
      expect(
        createIndex.mock.calls.map(([, options]) => options.name),
      ).not.toContain(target.name);
    });

    it('still creates the other missing indexes around a conflict', async () => {
      const { database, createIndex } = fakeDatabase([
        { name: 'admin_point_grant_list', key: { created_at: 1 } },
      ]);
      const report = await migrateAdminPointGrantIndexes(database, {
        apply: true,
      });
      expect(report.indexes.map((row) => row.action)).toEqual([
        'created',
        'created',
        'created',
        'conflict',
        'created',
      ]);
      expect(createIndex).toHaveBeenCalledTimes(4);
    });
  });

  it('rethrows a read error that is not a missing collection', async () => {
    const { database, createIndex } = fakeDatabase(
      [],
      Object.assign(new Error('not authorized'), { code: 13 }),
    );
    await expect(
      migrateAdminPointGrantIndexes(database, { apply: true }),
    ).rejects.toThrow('not authorized');
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('rethrows a read failure that carries no error object', async () => {
    const database: AdminPointGrantIndexDatabase = {
      collection: () => ({
        indexes: () => Promise.reject(null),
        createIndex: jest.fn(),
      }),
    };
    await expect(
      migrateAdminPointGrantIndexes(database, { apply: false }),
    ).rejects.toBeNull();
  });

  it('treats error code 26 alone as a missing collection', async () => {
    const { database } = fakeDatabase(
      [],
      Object.assign(new Error('gone'), { code: 26 }),
    );
    const report = await migrateAdminPointGrantIndexes(database, {
      apply: false,
    });
    expect(report.indexes.map((row) => row.action)).toEqual(
      NAMES.map(() => 'missing'),
    );
  });

  it('treats NamespaceNotFound by name as a missing collection too', async () => {
    const { database } = fakeDatabase(
      [],
      Object.assign(new Error('gone'), { codeName: 'NamespaceNotFound' }),
    );
    const report = await migrateAdminPointGrantIndexes(database, {
      apply: false,
    });
    expect(report.indexes.map((row) => row.action)).toEqual(
      NAMES.map(() => 'missing'),
    );
  });

  it('stops at an index build that fails and reports nothing as ready', async () => {
    const { database, createIndex } = fakeDatabase('no-collection');
    createIndex.mockRejectedValueOnce(new Error('build failed'));
    await expect(
      migrateAdminPointGrantIndexes(database, { apply: true }),
    ).rejects.toThrow('build failed');
    expect(createIndex).toHaveBeenCalledTimes(1);
  });
});

describe('resolveAdminPointGrantIndexRun', () => {
  const URI = 'mongodb://127.0.0.1:27017/grants_test';

  it('is a dry run with no flag and with --dry-run', () => {
    expect(resolveAdminPointGrantIndexRun([], URI)).toEqual({
      apply: false,
      expectedTarget: '127.0.0.1:27017/grants_test',
    });
    expect(resolveAdminPointGrantIndexRun(['--dry-run'], URI).apply).toBe(
      false,
    );
  });

  it('applies only with --apply and the confirmed target', () => {
    expect(
      resolveAdminPointGrantIndexRun(
        ['--apply', '--confirm-target=127.0.0.1:27017/grants_test'],
        URI,
      ),
    ).toEqual({
      apply: true,
      expectedTarget: '127.0.0.1:27017/grants_test',
    });
  });

  it('refuses --apply without the confirmed target or with another one', () => {
    expect(() => resolveAdminPointGrantIndexRun(['--apply'], URI)).toThrow(
      /--confirm-target=127\.0\.0\.1:27017\/grants_test/,
    );
    expect(() =>
      resolveAdminPointGrantIndexRun(
        ['--apply', '--confirm-target=127.0.0.1:27017/other'],
        URI,
      ),
    ).toThrow(/--confirm-target=127\.0\.0\.1:27017\/grants_test/);
  });

  it('refuses --apply on a URI with no database name', () => {
    expect(() =>
      resolveAdminPointGrantIndexRun(
        ['--apply', '--confirm-target=127.0.0.1:27017/test'],
        'mongodb://127.0.0.1:27017',
      ),
    ).toThrow(/explicit database name/);
  });

  it('refuses --apply together with --dry-run', () => {
    expect(() =>
      resolveAdminPointGrantIndexRun(
        [
          '--apply',
          '--dry-run',
          '--confirm-target=127.0.0.1:27017/grants_test',
        ],
        URI,
      ),
    ).toThrow(/either --dry-run or --apply/);
  });

  it('refuses text before the scheme and reads a padded URI', () => {
    expect(() =>
      resolveAdminPointGrantIndexRun([], 'see mongodb://host/db'),
    ).toThrow('MONGO_URI is not a valid MongoDB URI.');
    expect(
      resolveAdminPointGrantIndexRun([], '  mongodb://Host/grants  ')
        .expectedTarget,
    ).toBe('host/grants');
    expect(
      resolveAdminPointGrantIndexRun([], 'mongodb://host/%20grants%20')
        .expectedTarget,
    ).toBe('host/grants');
  });

  it('needs a MongoDB URI and never echoes credentials', () => {
    expect(() => resolveAdminPointGrantIndexRun([], undefined)).toThrow(
      'MONGO_URI is required.',
    );
    expect(() => resolveAdminPointGrantIndexRun([], 'http://x/y')).toThrow(
      'MONGO_URI is not a valid MongoDB URI.',
    );
    const target = resolveAdminPointGrantIndexRun(
      [],
      'mongodb://user:s3cret@Localhost:27017/Grants?replicaSet=rs0',
    ).expectedTarget;
    expect(target).toBe('localhost:27017/Grants');
    expect(target).not.toContain('s3cret');
  });

  it('reports the default database as test on a dry run with none named', () => {
    expect(
      resolveAdminPointGrantIndexRun([], 'mongodb://127.0.0.1:27017')
        .expectedTarget,
    ).toBe('127.0.0.1:27017/test');
  });
});
