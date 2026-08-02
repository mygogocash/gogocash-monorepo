import {
  TELEGRAM_ID_INDEX,
  findTelegramIdConflicts,
  migrateTelegramIdIndex,
} from './telegram-id-index.migration';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type IndexRow = {
  name: string;
  key: object;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

const ENFORCING_INDEX: IndexRow = {
  name: TELEGRAM_ID_INDEX.name,
  key: { id_telegram: 1 },
  unique: true,
  partialFilterExpression: { id_telegram: { $type: 'string', $gt: '' } },
};

describe('telegram id index migration', () => {
  function fixture(options?: {
    indexes?: IndexRow[];
    conflicts?: Array<{ _id: string; userIds: string[] }>;
  }) {
    const rows: IndexRow[] = options?.indexes ?? [
      { name: '_id_', key: { _id: 1 } },
    ];
    const createIndex = jest.fn(
      async (
        key: Record<string, number>,
        indexOptions: {
          name: string;
          unique: true;
          partialFilterExpression: Record<string, unknown>;
        },
      ) => {
        rows.push({ key, ...indexOptions });
        return indexOptions.name;
      },
    );
    const aggregate = jest.fn((_pipeline: Record<string, unknown>[]) => ({
      toArray: async () => options?.conflicts ?? [],
    }));
    const collection = {
      indexes: jest.fn(async () => rows),
      createIndex,
      aggregate,
    };
    const database = { collection: jest.fn(() => collection) };
    return { database, collection, createIndex, aggregate, rows };
  }

  it('creates a unique partial index on the users collection', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateTelegramIdIndex(database as never, {
      apply: true,
    });

    expect(database.collection).toHaveBeenCalledWith('users');
    expect(createIndex).toHaveBeenCalledWith(
      { id_telegram: 1 },
      {
        name: 'uniq_user_id_telegram',
        unique: true,
        partialFilterExpression: { id_telegram: { $type: 'string', $gt: '' } },
      },
    );
    expect(report).toEqual({
      applied: true,
      ready: true,
      conflicts: [],
      index: {
        collection: 'users',
        name: 'uniq_user_id_telegram',
        ready: true,
        action: 'created',
      },
    });
  });

  it('indexes only users that actually carry a Telegram id', async () => {
    // Firebase/LINE/MiniPay accounts leave `id_telegram` absent or set to the
    // empty string. A plain unique index would admit the first of those and
    // reject every one after it, so the partial filter is what makes the index
    // usable at all. `$type` keeps a legacy non-string value — which sorts ABOVE
    // '' in BSON order — from being pulled in by `$gt` alone.
    const { database, createIndex } = fixture();

    await migrateTelegramIdIndex(database as never, { apply: true });

    expect(createIndex.mock.calls[0][1].partialFilterExpression).toEqual({
      id_telegram: { $type: 'string', $gt: '' },
    });
  });

  it('is a read-only readiness check in dry-run mode', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateTelegramIdIndex(database as never, {
      apply: false,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.applied).toBe(false);
    expect(report.ready).toBe(false);
    expect(report.index.action).toBe('missing');
  });

  it('is idempotent on a second apply', async () => {
    const { database, createIndex } = fixture();
    await migrateTelegramIdIndex(database as never, { apply: true });
    createIndex.mockClear();

    const report = await migrateTelegramIdIndex(database as never, {
      apply: true,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.ready).toBe(true);
    expect(report.index.action).toBe('ready');
  });

  it('accepts an equivalent enforcing index under a different name', async () => {
    const { database, createIndex } = fixture({
      indexes: [
        { name: '_id_', key: { _id: 1 } },
        { ...ENFORCING_INDEX, name: 'legacy_telegram_unique' },
      ],
    });

    const report = await migrateTelegramIdIndex(database as never, {
      apply: true,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.index).toMatchObject({ ready: true, action: 'ready' });
  });

  it('does not accept a same-key index that fails to enforce uniqueness', async () => {
    // The whole point of the index is the unique constraint. A non-unique index
    // on the same key, or one filtered differently, still lets two accounts bind
    // the same Telegram identity.
    for (const stale of [
      { ...ENFORCING_INDEX, name: 'not_unique', unique: undefined },
      {
        ...ENFORCING_INDEX,
        name: 'wrong_filter',
        partialFilterExpression: { id_telegram: { $exists: true } },
      },
      {
        ...ENFORCING_INDEX,
        name: 'no_filter',
        partialFilterExpression: undefined,
      },
    ]) {
      const { database } = fixture({
        indexes: [{ name: '_id_', key: { _id: 1 } }, stale],
      });

      const report = await migrateTelegramIdIndex(database as never, {
        apply: false,
      });

      expect(report.index).toMatchObject({ ready: false, action: 'missing' });
    }
  });

  it('reports which users share a Telegram identity instead of failing opaquely', async () => {
    const { database, createIndex } = fixture({
      conflicts: [{ _id: '987654321', userIds: ['user-b', 'user-a'] }],
    });

    const report = await migrateTelegramIdIndex(database as never, {
      apply: false,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.ready).toBe(false);
    expect(report.index.action).toBe('blocked');
    expect(report.conflicts).toEqual([
      { telegramId: '987654321', userIds: ['user-a', 'user-b'] },
    ]);
  });

  it('refuses to apply while a Telegram identity is bound to two users', async () => {
    const { database, createIndex } = fixture({
      conflicts: [{ _id: '987654321', userIds: ['user-a', 'user-b'] }],
    });

    await expect(
      migrateTelegramIdIndex(database as never, { apply: true }),
    ).rejects.toThrow(/bound to more than one user[\s\S]*user-a, user-b/);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('scans only Telegram-bound users for conflicts and needs two distinct holders', async () => {
    const { database, aggregate } = fixture();

    await findTelegramIdConflicts(database as never);

    const pipeline = aggregate.mock.calls[0][0];
    // Same filter as the index, so the scan can never miss a document the index
    // build would then choke on.
    expect(pipeline).toContainEqual({
      $match: { id_telegram: { $type: 'string', $gt: '' } },
    });
    expect(pipeline).toContainEqual({
      $group: { _id: '$id_telegram', userIds: { $addToSet: '$_id' } },
    });
    expect(pipeline).toContainEqual({
      $match: { 'userIds.1': { $exists: true } },
    });
  });

  it('fails closed on a same-name index that does not enforce uniqueness', async () => {
    const { database, createIndex } = fixture({
      indexes: [
        { name: '_id_', key: { _id: 1 } },
        { ...ENFORCING_INDEX, unique: undefined },
      ],
    });

    await expect(
      migrateTelegramIdIndex(database as never, { apply: true }),
    ).rejects.toThrow(/already exists.*different options/is);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('re-reads and verifies the index after creation', async () => {
    const { database, collection } = fixture();
    collection.createIndex.mockImplementation(async () => 'created-but-absent');

    await expect(
      migrateTelegramIdIndex(database as never, { apply: true }),
    ).rejects.toThrow(/could not be verified/i);
  });

  it('rethrows a create failure when no enforcing index turns up', async () => {
    const { database, collection } = fixture();
    collection.createIndex.mockImplementation(async () => {
      throw new Error('index build failed');
    });

    await expect(
      migrateTelegramIdIndex(database as never, { apply: true }),
    ).rejects.toThrow('index build failed');
  });

  it('treats a lost create race as ready when the index is there afterwards', async () => {
    const { database, collection, rows } = fixture();
    collection.createIndex.mockImplementation(async () => {
      rows.push(ENFORCING_INDEX);
      throw Object.assign(new Error('index already exists'), { code: 85 });
    });

    const report = await migrateTelegramIdIndex(database as never, {
      apply: true,
    });

    expect(report.ready).toBe(true);
    expect(report.index.action).toBe('ready');
  });

  it('treats a missing collection as an empty index list', async () => {
    const { database, collection } = fixture();
    collection.indexes.mockImplementation(async () => {
      throw Object.assign(new Error('ns not found'), {
        code: 26,
        codeName: 'NamespaceNotFound',
      });
    });

    const report = await migrateTelegramIdIndex(database as never, {
      apply: false,
    });

    expect(report.index.action).toBe('missing');
  });

  it('has a dry-run-default CLI with an explicit apply flag', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command = packageJson.scripts['migrate:telegram-id-index'];

    expect(command).toContain('scripts/migrate-telegram-id-index.ts');
    expect(command).not.toContain('--apply');
    expect(
      existsSync(
        resolve(__dirname, '../../scripts/migrate-telegram-id-index.ts'),
      ),
    ).toBe(true);
    const source = readFileSync(
      resolve(__dirname, '../../scripts/migrate-telegram-id-index.ts'),
      'utf8',
    );
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
    expect(source).toContain('explicit database name');
  });

  it('is declared on the schema so fresh databases never need the migration', () => {
    const schema = readFileSync(
      resolve(__dirname, 'schemas/user.schema.ts'),
      'utf8',
    );

    expect(schema).toContain(TELEGRAM_ID_INDEX.name);
    expect(schema).toContain("id_telegram: { $type: 'string', $gt: '' }");
  });
});
