import {
  USER_IDENTITY_UNIQUE_INDEX,
  UserIdentitySchema,
} from './schemas/user-identity.schema';
import {
  findUserIdentityConflicts,
  migrateUserIdentityIndex,
  formatUserIdentityConflicts,
} from './user-identity-index.migration';

type IndexRow = {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

const ENFORCING_INDEX: IndexRow = {
  name: USER_IDENTITY_UNIQUE_INDEX.name,
  key: { provider: 1, external_user_id: 1 },
  unique: true,
  partialFilterExpression: { released: false },
};

describe('user_identities identity index migration', () => {
  function fixture(options?: {
    indexes?: IndexRow[];
    conflicts?: Array<{
      _id: { provider: string; external_user_id: string };
      identityIds: unknown[];
      userIds: unknown[];
    }>;
  }) {
    const rows = options?.indexes ?? [{ name: '_id_', key: { _id: 1 } }];
    const createIndex = jest.fn(
      async (
        key: Record<string, number>,
        indexOptions: Omit<IndexRow, 'key'>,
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

  it('schema disables autoIndex so the migration owns creation exclusively', () => {
    expect(UserIdentitySchema.get('autoIndex')).toBe(false);
  });

  it('dry-runs by default without creating or mutating data', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateUserIdentityIndex(database as never, {
      apply: false,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report).toMatchObject({
      applied: false,
      ready: false,
      conflicts: [],
      index: {
        collection: 'user_identities',
        name: 'uniq_user_identity',
        action: 'missing',
      },
    });
  });

  it('creates and verifies the active-only unique compound index when clean', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateUserIdentityIndex(database as never, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledWith(
      { provider: 1, external_user_id: 1 },
      {
        name: 'uniq_user_identity',
        unique: true,
        partialFilterExpression: { released: false },
      },
    );
    expect(report.index.action).toBe('created');
    expect(report.ready).toBe(true);
  });

  it('audits duplicate ACTIVE pairs (released:false) grouped by provider+external', async () => {
    const { database, aggregate } = fixture({
      conflicts: [
        {
          _id: { provider: 'minipay', external_user_id: '0xabc' },
          identityIds: ['id-b', 'id-a'],
          userIds: ['user-2', 'user-1'],
        },
      ],
    });

    const conflicts = await findUserIdentityConflicts(database as never);

    expect(aggregate.mock.calls[0][0]).toEqual([
      { $match: USER_IDENTITY_UNIQUE_INDEX.partialFilterExpression },
      {
        $group: {
          _id: {
            provider: '$provider',
            external_user_id: '$external_user_id',
          },
          identityIds: { $addToSet: '$_id' },
          userIds: { $addToSet: '$user_id' },
        },
      },
      { $match: { 'identityIds.1': { $exists: true } } },
      { $sort: { '_id.provider': 1, '_id.external_user_id': 1 } },
    ]);
    expect(conflicts).toEqual([
      {
        provider: 'minipay',
        externalUserId: '0xabc',
        identityIds: ['id-a', 'id-b'],
        userIds: ['user-1', 'user-2'],
      },
    ]);
  });

  it('refuses to create the unique index while duplicates remain (never auto-remediates)', async () => {
    const { database, createIndex } = fixture({
      conflicts: [
        {
          _id: { provider: 'minipay', external_user_id: '0xabc' },
          identityIds: ['id-a', 'id-b'],
          userIds: ['user-1', 'user-2'],
        },
      ],
    });

    await expect(
      migrateUserIdentityIndex(database as never, { apply: true }),
    ).rejects.toThrow(/manual review/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('blocks apply and reports conflicts without throwing when apply: false', async () => {
    const { database } = fixture({
      conflicts: [
        {
          _id: { provider: 'line', external_user_id: 'U-line-1' },
          identityIds: ['id-a', 'id-b'],
          userIds: ['user-a', 'user-b'],
        },
      ],
    });

    const report = await migrateUserIdentityIndex(database as never, {
      apply: false,
    });
    expect(report.ready).toBe(false);
    expect(report.index.action).toBe('blocked');
    expect(report.conflicts).toHaveLength(1);
  });

  it('is idempotent when the enforcing index already exists (equivalent options)', async () => {
    const { database, createIndex } = fixture({
      indexes: [{ ...ENFORCING_INDEX, name: 'legacy_equivalent_name' }],
    });

    const report = await migrateUserIdentityIndex(database as never, {
      apply: true,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.index.action).toBe('ready');
    expect(report.ready).toBe(true);
  });

  it('fails closed on a same-name index with weaker options', async () => {
    const { database, createIndex } = fixture({
      indexes: [{ ...ENFORCING_INDEX, unique: undefined }],
    });

    await expect(
      migrateUserIdentityIndex(database as never, { apply: true }),
    ).rejects.toThrow(/different options/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('formats conflicts for operator logs without truncating identity ids', () => {
    const formatted = formatUserIdentityConflicts([
      {
        provider: 'minipay',
        externalUserId: '0xabc',
        identityIds: ['id-a', 'id-b'],
        userIds: ['user-1', 'user-2'],
      },
    ]);
    expect(formatted).toContain('provider=minipay');
    expect(formatted).toContain('external=0xabc');
    expect(formatted).toContain('users=user-1, user-2');
  });
});
