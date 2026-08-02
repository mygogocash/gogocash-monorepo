import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  WITHDRAW_METHOD_IDENTITY_INDEX,
  findWithdrawMethodIdentityConflicts,
  migrateWithdrawMethodIdentityIndex,
} from './withdraw-method-index.migration';
import { WithdrawMethodSchema } from './schemas/withdrawMethod.schema';

type IndexRow = {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

const ENFORCING_INDEX: IndexRow = {
  name: WITHDRAW_METHOD_IDENTITY_INDEX.name,
  key: { user_id: 1, account_no: 1 },
  unique: true,
  partialFilterExpression: {
    user_id: { $type: 'objectId' },
    account_no: { $type: 'string', $gt: '' },
  },
};

describe('withdraw method identity index migration', () => {
  function fixture(options?: {
    indexes?: IndexRow[];
    conflicts?: Array<{
      _id: { user_id: unknown; account_no: string };
      methodIds: unknown[];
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

  it('dry-runs by default without creating or mutating data', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateWithdrawMethodIdentityIndex(database as never, {
      apply: false,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report).toMatchObject({
      applied: false,
      ready: false,
      conflicts: [],
      index: {
        collection: 'withdrawmethods',
        name: 'uniq_withdraw_method_user_account_no',
        action: 'missing',
      },
    });
  });

  it('creates and verifies the per-user account-number unique compound index', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateWithdrawMethodIdentityIndex(database as never, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledWith(
      { user_id: 1, account_no: 1 },
      {
        name: 'uniq_withdraw_method_user_account_no',
        unique: true,
        partialFilterExpression: {
          user_id: { $type: 'objectId' },
          account_no: { $type: 'string', $gt: '' },
        },
      },
    );
    expect(report.index.action).toBe('created');
    expect(report.ready).toBe(true);
  });

  it('audits the exact indexed identity and reports method ids without exposing full account numbers', async () => {
    const { database, aggregate } = fixture({
      conflicts: [
        {
          _id: { user_id: 'user-a', account_no: '0012345678' },
          methodIds: ['method-b', 'method-a'],
        },
      ],
    });

    const conflicts = await findWithdrawMethodIdentityConflicts(
      database as never,
    );

    expect(aggregate.mock.calls[0][0]).toEqual([
      { $match: WITHDRAW_METHOD_IDENTITY_INDEX.partialFilterExpression },
      {
        $group: {
          _id: { user_id: '$user_id', account_no: '$account_no' },
          methodIds: { $addToSet: '$_id' },
        },
      },
      { $match: { 'methodIds.1': { $exists: true } } },
      { $sort: { '_id.user_id': 1, '_id.account_no': 1 } },
    ]);
    expect(conflicts).toEqual([
      {
        userId: 'user-a',
        maskedAccountNo: '******5678',
        methodIds: ['method-a', 'method-b'],
      },
    ]);
    expect(JSON.stringify(conflicts)).not.toContain('0012345678');
  });

  it('blocks apply when existing duplicates need manual review and never auto-remediates', async () => {
    const { database, createIndex } = fixture({
      conflicts: [
        {
          _id: { user_id: 'user-a', account_no: '0012345678' },
          methodIds: ['method-a', 'method-b'],
        },
      ],
    });

    await expect(
      migrateWithdrawMethodIdentityIndex(database as never, { apply: true }),
    ).rejects.toThrow(/manual review[\s\S]*method-a, method-b/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('is idempotent and accepts an equivalent enforcing index', async () => {
    const { database, createIndex } = fixture({
      indexes: [{ ...ENFORCING_INDEX, name: 'legacy_equivalent_name' }],
    });

    const report = await migrateWithdrawMethodIdentityIndex(database as never, {
      apply: true,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.index.action).toBe('ready');
    expect(report.ready).toBe(true);
  });

  it('fails closed on a same-name index with weaker options', async () => {
    const { database, createIndex } = fixture({
      indexes: [
        {
          ...ENFORCING_INDEX,
          unique: undefined,
        },
      ],
    });

    await expect(
      migrateWithdrawMethodIdentityIndex(database as never, { apply: true }),
    ).rejects.toThrow(/different options/i);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('does not accept a sparse variant as the enforcing identity contract', async () => {
    const { database } = fixture({
      indexes: [{ ...ENFORCING_INDEX, name: 'sparse_variant', sparse: true }],
    });

    const report = await migrateWithdrawMethodIdentityIndex(database as never, {
      apply: false,
    });

    expect(report.index.action).toBe('missing');
    expect(report.ready).toBe(false);
  });

  it('re-reads the catalog and fails when creation cannot be verified', async () => {
    const { database, collection } = fixture();
    collection.createIndex.mockImplementation(async () => 'not-persisted');

    await expect(
      migrateWithdrawMethodIdentityIndex(database as never, { apply: true }),
    ).rejects.toThrow(/could not be verified/i);
  });

  it('treats a concurrent equivalent index build as ready', async () => {
    const { database, collection, rows } = fixture();
    collection.createIndex.mockImplementation(async () => {
      rows.push(ENFORCING_INDEX);
      throw Object.assign(new Error('index already exists'), { code: 85 });
    });

    const report = await migrateWithdrawMethodIdentityIndex(database as never, {
      apply: true,
    });

    expect(report.index.action).toBe('ready');
    expect(report.ready).toBe(true);
  });

  it('declares the index on the schema and exposes a guarded dry-run-first CLI', () => {
    const schema = readFileSync(
      resolve(__dirname, 'schemas/withdrawMethod.schema.ts'),
      'utf8',
    );
    expect(schema).toContain(WITHDRAW_METHOD_IDENTITY_INDEX.name);
    expect(WithdrawMethodSchema.get('autoIndex')).toBe(false);

    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command =
      packageJson.scripts['migrate:withdraw-method-identity-index'];
    expect(command).toContain('scripts/migrate-withdraw-method-index.ts');
    expect(command).not.toContain('--apply');

    const scriptPath = resolve(
      __dirname,
      '../../scripts/migrate-withdraw-method-index.ts',
    );
    expect(existsSync(scriptPath)).toBe(true);
    const source = readFileSync(scriptPath, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
    expect(source).toContain(
      "process.argv.includes('--confirm-audit-reviewed')",
    );
    expect(source).toContain('explicit database name');
  });
});
