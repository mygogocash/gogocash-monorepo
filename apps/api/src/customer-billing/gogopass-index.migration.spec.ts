import {
  GOGOPASS_REQUIRED_INDEXES,
  type GoGoPassRequiredIndex,
} from './gogopass-index.contract';
import {
  migrateGoGoPassBillingLedgerIndexes,
  migrateGoGoPassIndexes,
} from './gogopass-index.migration';

type IndexRow = {
  key: Record<string, number>;
  name: string;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

function fixture() {
  const indexes = new Map<string, IndexRow[]>();
  const duplicateGroups = new Map<string, number>();
  const legacyWebhookIdentityRows = { count: 0 };
  const updateMany = jest.fn(async (collection: string) => {
    const modifiedCount =
      collection === 'revenuecat_webhook_inbox'
        ? legacyWebhookIdentityRows.count
        : 0;
    legacyWebhookIdentityRows.count = 0;
    return { modifiedCount };
  });
  const createIndex = jest.fn(
    async (
      collection: string,
      key: Record<string, number>,
      options: Omit<IndexRow, 'key'>,
    ) => {
      const rows = indexes.get(collection) ?? [
        { key: { _id: 1 }, name: '_id_' },
      ];
      rows.push({ key, ...options });
      indexes.set(collection, rows);
      return options.name;
    },
  );
  const database = {
    collection: jest.fn((collection: string) => ({
      aggregate: jest.fn((pipeline: Array<Record<string, unknown>>) => {
        const group = pipeline.find((stage) => '$group' in stage) as
          { $group?: { _id?: Record<string, string> } } | undefined;
        const fields = Object.values(group?.$group?._id ?? {})
          .map((value) => value.replace(/^\$/, ''))
          .join(',');
        const count = duplicateGroups.get(`${collection}:${fields}`) ?? 0;
        return { toArray: jest.fn().mockResolvedValue(count ? [{}] : []) };
      }),
      createIndex: jest.fn(
        (key: Record<string, number>, options: Omit<IndexRow, 'key'>) =>
          createIndex(collection, key, options),
      ),
      countDocuments: jest.fn(async () =>
        collection === 'revenuecat_webhook_inbox'
          ? legacyWebhookIdentityRows.count
          : 0,
      ),
      indexes: jest.fn(
        async () =>
          indexes.get(collection) ?? [{ key: { _id: 1 }, name: '_id_' }],
      ),
      updateMany: jest.fn(() => updateMany(collection)),
    })),
  };
  return {
    createIndex,
    database,
    duplicateGroups,
    indexes,
    legacyWebhookIdentityRows,
    updateMany,
  };
}

function duplicateKey(requirement: GoGoPassRequiredIndex): string {
  return `${requirement.collection}:${Object.keys(requirement.key).join(',')}`;
}

describe('GoGoPass index migration', () => {
  it('dry-runs every missing index without writing', async () => {
    const { createIndex, database } = fixture();

    const report = await migrateGoGoPassIndexes(database as never, {
      apply: false,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.ready).toBe(false);
    expect(report.indexes).toHaveLength(GOGOPASS_REQUIRED_INDEXES.length);
    expect(report.indexes.every((row) => row.action === 'missing')).toBe(true);
  });

  it('refuses apply when a unique key has duplicate groups', async () => {
    const { createIndex, database, duplicateGroups } = fixture();
    const requirement = GOGOPASS_REQUIRED_INDEXES.find(
      (row) => row.name === 'uniq_gogopass_monthly_benefit_slot',
    )!;
    duplicateGroups.set(duplicateKey(requirement), 1);

    const report = await migrateGoGoPassIndexes(database as never, {
      apply: true,
    });

    expect(report.ready).toBe(false);
    expect(
      report.indexes.find((row) => row.name === requirement.name),
    ).toMatchObject({ action: 'duplicates', duplicateGroups: 1 });
    expect(createIndex).not.toHaveBeenCalledWith(
      requirement.collection,
      requirement.key,
      expect.objectContaining({ name: requirement.name }),
    );
  });

  it('creates exact missing definitions after duplicate audit passes', async () => {
    const { createIndex, database } = fixture();

    const report = await migrateGoGoPassIndexes(database as never, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledTimes(GOGOPASS_REQUIRED_INDEXES.length);
    expect(report.ready).toBe(true);
    expect(report.indexes.every((row) => row.action === 'created')).toBe(true);
  });

  it('dry-runs and applies removal of legacy raw webhook customer aliases', async () => {
    const { database, legacyWebhookIdentityRows, updateMany } = fixture();
    legacyWebhookIdentityRows.count = 2;

    const dryRun = await migrateGoGoPassIndexes(database as never, {
      apply: false,
    });

    expect(dryRun.privacy).toEqual({
      action: 'pending',
      legacyRows: 2,
      ready: false,
    });
    expect(updateMany).not.toHaveBeenCalled();

    const applied = await migrateGoGoPassIndexes(database as never, {
      apply: true,
    });

    expect(updateMany).toHaveBeenCalledWith('revenuecat_webhook_inbox');
    expect(applied.privacy).toEqual({
      action: 'scrubbed',
      legacyRows: 2,
      ready: true,
    });
    expect(applied.ready).toBe(true);
  });

  it('recognizes the exact legacy membership unique index without replacing it', async () => {
    const { createIndex, database, indexes } = fixture();
    indexes.set('memberships', [
      { key: { _id: 1 }, name: '_id_' },
      { key: { user_id: 1 }, name: 'user_id_1', unique: true },
    ]);

    const report = await migrateGoGoPassIndexes(database as never, {
      apply: false,
    });

    expect(
      report.indexes.find(({ name }) => name === 'uniq_membership_user_id'),
    ).toMatchObject({ action: 'ready', ready: true });
    expect(createIndex).not.toHaveBeenCalledWith(
      'memberships',
      { user_id: 1 },
      expect.anything(),
    );
  });

  it('reports a same-name option conflict and never replaces it automatically', async () => {
    const { createIndex, database, indexes } = fixture();
    indexes.set('revenuecat_webhook_inbox', [
      { key: { _id: 1 }, name: '_id_' },
      {
        key: { event_id: 1 },
        name: 'uniq_revenuecat_webhook_event_id',
      },
    ]);

    const report = await migrateGoGoPassIndexes(database as never, {
      apply: true,
    });

    expect(
      report.indexes.find(
        (row) => row.name === 'uniq_revenuecat_webhook_event_id',
      ),
    ).toMatchObject({ action: 'conflict', ready: false });
    expect(createIndex).not.toHaveBeenCalledWith(
      'revenuecat_webhook_inbox',
      { event_id: 1 },
      expect.objectContaining({ name: 'uniq_revenuecat_webhook_event_id' }),
    );
  });
});

function ledgerFixture(existing?: Array<Record<string, unknown>>) {
  const createIndex = jest.fn(
    async (
      collection: string,
      key: Record<string, number>,
      options: Record<string, unknown>,
    ) => options.name,
  );
  const database = {
    collection: jest.fn((collection: string) => ({
      aggregate: jest.fn(() => ({ toArray: jest.fn().mockResolvedValue([]) })),
      createIndex: jest.fn(
        (key: Record<string, number>, options: Record<string, unknown>) =>
          createIndex(collection, key, options),
      ),
      countDocuments: jest.fn().mockResolvedValue(0),
      indexes: existing
        ? jest.fn().mockResolvedValue(existing)
        : jest.fn().mockRejectedValue({ code: 26 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    })),
  };
  return { createIndex, database };
}

describe('GoGoPass billing ledger indexes (#4069)', () => {
  it('dry-runs the four ledger indexes as missing without writing', async () => {
    const { createIndex, database } = ledgerFixture();

    const report = await migrateGoGoPassBillingLedgerIndexes(
      database as never,
      { apply: false },
    );

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.ready).toBe(false);
    expect(report.indexes).toHaveLength(4);
    expect(
      report.indexes.every(
        (row) => row.action === 'missing' && row.ready === false,
      ),
    ).toBe(true);
  });

  it('applies the exact ledger definitions once the duplicate audit passes', async () => {
    const { createIndex, database } = ledgerFixture();

    const report = await migrateGoGoPassBillingLedgerIndexes(
      database as never,
      { apply: true },
    );

    expect(createIndex).toHaveBeenCalledTimes(4);
    expect(createIndex).toHaveBeenNthCalledWith(
      1,
      'gogopass_billing_events',
      { event_id: 1 },
      { name: 'uniq_gogopass_billing_event_id', unique: true },
    );
    expect(createIndex).toHaveBeenNthCalledWith(
      2,
      'gogopass_billing_events',
      { store: 1, store_transaction_id: 1, event_type: 1 },
      {
        name: 'uniq_gogopass_billing_store_transaction_event',
        unique: true,
        partialFilterExpression: {
          event_type: {
            $in: ['initial', 'renewal', 'refund', 'refund_reversed'],
          },
        },
      },
    );
    expect(createIndex).toHaveBeenNthCalledWith(
      3,
      'gogopass_billing_events',
      { user_id: 1, event_type: 1, observed_at: 1 },
      {
        name: 'gogopass_billing_user_events',
        partialFilterExpression: { user_id: { $type: 'objectId' } },
      },
    );
    expect(createIndex).toHaveBeenNthCalledWith(
      4,
      'gogopass_billing_events',
      { app_user_id: 1 },
      {
        name: 'gogopass_billing_app_user',
        partialFilterExpression: { app_user_id: { $type: 'string' } },
      },
    );
    expect(report.indexes.every((row) => row.action === 'created')).toBe(true);
    expect(report.ready).toBe(true);
  });

  it.each<[string, Record<string, unknown> | undefined]>([
    ['has no money filter', undefined],
    ['has a different filter', { event_type: { $in: ['renewal'] } }],
  ])(
    'treats a same-name store transaction index that %s as a conflict, not ready',
    async (_label, partialFilterExpression) => {
      const { createIndex, database } = ledgerFixture([
        { key: { _id: 1 }, name: '_id_' },
        {
          key: { store: 1, store_transaction_id: 1, event_type: 1 },
          name: 'uniq_gogopass_billing_store_transaction_event',
          unique: true,
          ...(partialFilterExpression ? { partialFilterExpression } : {}),
        },
      ]);

      const report = await migrateGoGoPassBillingLedgerIndexes(
        database as never,
        { apply: true },
      );

      expect(
        report.indexes.find(
          (row) => row.name === 'uniq_gogopass_billing_store_transaction_event',
        ),
      ).toMatchObject({ action: 'conflict', ready: false });
      expect(createIndex).not.toHaveBeenCalledWith(
        'gogopass_billing_events',
        { store: 1, store_transaction_id: 1, event_type: 1 },
        expect.anything(),
      );
      expect(report.ready).toBe(false);
    },
  );

  it('accepts an existing store transaction index with the exact money filter as ready', async () => {
    const { createIndex, database } = ledgerFixture([
      { key: { _id: 1 }, name: '_id_' },
      {
        key: { store: 1, store_transaction_id: 1, event_type: 1 },
        name: 'uniq_gogopass_billing_store_transaction_event',
        unique: true,
        partialFilterExpression: {
          event_type: {
            $in: ['initial', 'renewal', 'refund', 'refund_reversed'],
          },
        },
      },
    ]);

    const report = await migrateGoGoPassBillingLedgerIndexes(
      database as never,
      { apply: true },
    );

    expect(
      report.indexes.find(
        (row) => row.name === 'uniq_gogopass_billing_store_transaction_event',
      ),
    ).toMatchObject({ action: 'ready', ready: true });
    expect(createIndex).not.toHaveBeenCalledWith(
      'gogopass_billing_events',
      { store: 1, store_transaction_id: 1, event_type: 1 },
      expect.anything(),
    );
  });
});
