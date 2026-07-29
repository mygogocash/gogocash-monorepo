import {
  PARTNER_INDEX_DEFINITIONS,
  migratePartnerIndexes,
} from './partner-index.migration';

describe('partner index migration', () => {
  function fixture() {
    const indexes = new Map<
      string,
      Array<{
        name: string;
        key: object;
        unique?: boolean;
        sparse?: boolean;
        hidden?: boolean;
      }>
    >();
    const createIndex = jest.fn(
      async (
        collection: string,
        key: Record<string, number>,
        options: { name: string; unique?: true },
      ) => {
        const rows = indexes.get(collection) ?? [
          { name: '_id_', key: { _id: 1 } },
        ];
        rows.push({
          name: options.name,
          key,
          ...(options.unique ? { unique: true } : {}),
        });
        indexes.set(collection, rows);
        return options.name;
      },
    );
    const database = {
      collection: jest.fn((collection: string) => ({
        indexes: jest.fn(
          async () =>
            indexes.get(collection) ?? [{ name: '_id_', key: { _id: 1 } }],
        ),
        createIndex: jest.fn(
          (
            key: Record<string, number>,
            options: { name: string; unique?: true },
          ) => createIndex(collection, key, options),
        ),
      })),
    };
    return { database, createIndex, indexes };
  }

  it('partner indexes > given empty collections > then dry-run reports every definition missing', async () => {
    const { database, createIndex } = fixture();

    const report = await migratePartnerIndexes(database as never, {
      apply: false,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.ready).toBe(false);
    expect(report.indexes).toHaveLength(PARTNER_INDEX_DEFINITIONS.length);
    expect(report.indexes.every((row) => row.action === 'missing')).toBe(true);
  });

  it('partner indexes > given apply on empty collections > then creates money-path unique pins', async () => {
    const { database, createIndex } = fixture();

    const report = await migratePartnerIndexes(database as never, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledTimes(PARTNER_INDEX_DEFINITIONS.length);
    expect(createIndex).toHaveBeenCalledWith(
      'partner_chain_claims',
      { chain_id: 1, tx_hash: 1, log_index: 1 },
      { name: 'uniq_partner_chain_claim', unique: true },
    );
    expect(createIndex).toHaveBeenCalledWith(
      'partner_event_receipts',
      { partner_key: 1, event_id: 1 },
      { name: 'uniq_partner_event', unique: true },
    );
    expect(createIndex).toHaveBeenCalledWith(
      'partner_credentials',
      { credential_id: 1 },
      { name: 'uniq_partner_credential_id', unique: true },
    );
    expect(createIndex).toHaveBeenCalledWith(
      'partner_apps',
      { partner_key: 1 },
      { name: 'uniq_partner_app_key', unique: true },
    );
    expect(report.ready).toBe(true);
    expect(report.indexes.every((row) => row.action === 'created')).toBe(true);
  });

  it('partner indexes > given indexes already present > then reports ready without rewriting', async () => {
    const { database, createIndex, indexes } = fixture();
    for (const definition of PARTNER_INDEX_DEFINITIONS) {
      const rows = indexes.get(definition.collection) ?? [
        { name: '_id_', key: { _id: 1 } },
      ];
      rows.push({
        name: definition.name,
        key: { ...definition.key },
        ...('unique' in definition && definition.unique
          ? { unique: true }
          : {}),
      });
      indexes.set(definition.collection, rows);
    }

    const report = await migratePartnerIndexes(database as never, {
      apply: true,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(report.ready).toBe(true);
    expect(report.indexes.every((row) => row.action === 'ready')).toBe(true);
  });

  it('partner indexes > given same name with wrong key > then reports conflict and does not create', async () => {
    const { database, createIndex, indexes } = fixture();
    indexes.set('partner_chain_claims', [
      { name: '_id_', key: { _id: 1 } },
      {
        name: 'uniq_partner_chain_claim',
        key: { tx_hash: 1 },
        unique: true,
      },
    ]);

    const report = await migratePartnerIndexes(database as never, {
      apply: true,
    });

    const claim = report.indexes.find(
      (row) => row.name === 'uniq_partner_chain_claim',
    );
    expect(claim).toEqual({
      collection: 'partner_chain_claims',
      name: 'uniq_partner_chain_claim',
      ready: false,
      action: 'conflict',
    });
    expect(createIndex).not.toHaveBeenCalledWith(
      'partner_chain_claims',
      expect.anything(),
      expect.objectContaining({ name: 'uniq_partner_chain_claim' }),
    );
  });

  it('partner indexes > given non-unique definition > then never creates with unique:true', async () => {
    const { database, createIndex } = fixture();

    await migratePartnerIndexes(database as never, { apply: true });

    expect(createIndex).toHaveBeenCalledWith(
      'partner_event_receipts',
      { identity_provider: 1, external_user_id: 1, outcome: 1 },
      { name: 'partner_event_identity_scan' },
    );
    expect(createIndex).not.toHaveBeenCalledWith(
      'partner_event_receipts',
      { identity_provider: 1, external_user_id: 1, outcome: 1 },
      expect.objectContaining({ unique: true }),
    );
  });
});
