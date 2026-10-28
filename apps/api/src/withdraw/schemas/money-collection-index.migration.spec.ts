import { migrateMoneyCollectionIndexes } from './money-collection-index.migration';
import { WithdrawSchema } from './withdraw.schema';

type IndexRow = {
  v?: number;
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  hidden?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

/**
 * Every index `withdraw.schema.ts` declares, named exactly as Mongo will name
 * it. Written out rather than derived so this list is an independent contract:
 * if a declaration is added without extending the migration's coverage, or the
 * migration silently stops covering one, this fails.
 *
 * `autoIndex: false` on the money collection means these have NO other
 * creation path — that is why coverage has to be asserted, not assumed.
 */
const DECLARED_WITHDRAW_INDEXES = [
  'withdraw_mode_1_status_1',
  'status_1_createdAt_-1',
  'parent_withdraw_id_1_status_1',
  'market_1_status_1_createdAt_-1',
  'chain_record_state_1_chain_record_lease_until_1',
  'user_id_1_method_1_status_1_authorization_expires_at_1',
  'uniq_active_withdraw_authorization_per_user',
  'uniq_withdraw_authorization_request',
  'uniq_withdraw_chain_broadcast_hash',
  'uniq_withdraw_tx_hash_ci',
  'uniq_withdraw_user_idempotency_key',
  'user_id_1_withdraw_mode_1_status_1',
];

function fixture(seed: Record<string, IndexRow[]> = {}) {
  const rows: Record<string, IndexRow[]> = {
    withdraws: [{ name: '_id_', key: { _id: 1 } }, ...(seed.withdraws ?? [])],
    conversions: [
      { name: '_id_', key: { _id: 1 } },
      ...(seed.conversions ?? []),
    ],
  };
  const created: Array<{
    collection: string;
    key: Record<string, number>;
    options: Record<string, unknown>;
  }> = [];

  const database = {
    collection: (name: string) => ({
      indexes: async () => rows[name] ?? [],
      createIndex: async (
        key: Record<string, number>,
        options: { name: string },
      ) => {
        created.push({ collection: name, key, options });
        (rows[name] ??= []).push({ ...options, key } as IndexRow);
        return options.name;
      },
    }),
  };

  return { database, rows, created };
}

/** The declared shape, as `listIndexes` hands it back after a real build. */
function liveWithdrawIndexes(): IndexRow[] {
  return (
    WithdrawSchema.indexes() as Array<
      [Record<string, number>, Record<string, unknown>]
    >
  ).map(([key, options], position) => ({
    key,
    name: (options.name as string) ?? DECLARED_WITHDRAW_INDEXES[position],
    ...(options.unique === true ? { unique: true } : {}),
    ...(options.partialFilterExpression
      ? {
          partialFilterExpression: options.partialFilterExpression as Record<
            string,
            unknown
          >,
        }
      : {}),
    // Mongo echoes a FULL collation document, not the two keys the schema
    // asked for. A byte-compare would call the live index a conflict and
    // block the migration on an index that is already correct.
    ...(options.collation
      ? {
          collation: {
            locale: 'en',
            strength: 2,
            caseLevel: false,
            version: '57.1',
          },
        }
      : {}),
  }));
}

describe('money collection index migration', () => {
  it('dry run > given a virgin database > then reports every declared withdraw index missing and creates nothing', async () => {
    const { database, created } = fixture();

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(created).toEqual([]);
    expect(report.ready).toBe(false);
    expect(
      report.indexes
        .filter((index) => index.collection === 'withdraws')
        .map((index) => index.name)
        .sort(),
    ).toEqual([...DECLARED_WITHDRAW_INDEXES].sort());
    expect(
      report.indexes
        .filter((index) => index.collection === 'withdraws')
        .every((index) => index.action === 'missing'),
    ).toBe(true);
  });

  /**
   * #1919 added `{ market, status, createdAt }` to a schema that auto-indexed,
   * so the money collection would have started building it at the next boot.
   * The declaration is now inert; this migration is the only thing that can
   * create it.
   */
  it('dry run > then owns the #1919 market index on the money collection', async () => {
    const { database } = fixture();

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(report.indexes).toContainEqual({
      collection: 'withdraws',
      name: 'market_1_status_1_createdAt_-1',
      action: 'missing',
    });
  });

  /**
   * The mirror-image defect: `ConversionSchema` has `autoIndex: false`, so the
   * market index #1919 declared there never builds at all. It gets the same
   * answer as the withdraw one — migration-owned — WITHOUT dragging the rest
   * of that schema's inert declarations along. `user_id_1_conversion_status_1`
   * has its own audited rollout (`migrate:conversion-user-status-index`) and
   * the unique provider-identity index needs a duplicate audit this migration
   * deliberately does not perform. The referral bonus payout index (#3484) is
   * the second name it owns, because the referral bonus mint depends on it.
   */
  it('dry run > then covers the conversions market index and the referral bonus payout index and nothing else on that collection', async () => {
    const { database } = fixture();

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(
      report.indexes
        .filter((index) => index.collection === 'conversions')
        .map((index) => index.name)
        .sort(),
    ).toEqual(['market_1_conversion_status_1', 'uniq_referral_bonus_payout']);
  });

  it('apply > then creates the missing indexes with their declared semantics', async () => {
    const { database, created } = fixture();

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: true,
    });

    expect(report.applied).toBe(true);
    expect(report.ready).toBe(true);
    expect(created).toContainEqual({
      collection: 'withdraws',
      key: { market: 1, status: 1, createdAt: -1 },
      options: { name: 'market_1_status_1_createdAt_-1' },
    });
    expect(created).toContainEqual({
      collection: 'conversions',
      key: { market: 1, conversion_status: 1 },
      options: { name: 'market_1_conversion_status_1' },
    });
    // Unique + partial + collation must survive the round trip, or the
    // migration would replace a correctness guard with a plain index.
    expect(created).toContainEqual({
      collection: 'withdraws',
      key: { tx_hash: 1 },
      options: {
        name: 'uniq_withdraw_tx_hash_ci',
        unique: true,
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: {
          tx_hash: { $exists: true, $type: 'string', $gt: '' },
        },
      },
    });
    expect(created).toContainEqual({
      collection: 'withdraws',
      key: { user_id: 1, withdraw_mode: 1, status: 1 },
      options: {
        name: 'user_id_1_withdraw_mode_1_status_1',
        unique: true,
        partialFilterExpression: {
          withdraw_mode: 'manual',
          status: 'pending',
        },
      },
    });
  });

  it('apply > given no referral bonus payout index > then creates it unique and partial on string keys', async () => {
    const { database, created } = fixture();

    await migrateMoneyCollectionIndexes(database as never, { apply: true });

    expect(created).toContainEqual({
      collection: 'conversions',
      key: { referral_bonus_payout_key: 1 },
      options: {
        name: 'uniq_referral_bonus_payout',
        unique: true,
        partialFilterExpression: {
          referral_bonus_payout_key: { $type: 'string' },
        },
      },
    });
  });

  it('dry run > given production already matches the declarations > then ready', async () => {
    const { database, created } = fixture({
      withdraws: liveWithdrawIndexes(),
      conversions: [
        {
          name: 'market_1_conversion_status_1',
          key: { market: 1, conversion_status: 1 },
        },
        {
          name: 'uniq_referral_bonus_payout',
          key: { referral_bonus_payout_key: 1 },
          unique: true,
          partialFilterExpression: {
            referral_bonus_payout_key: { $type: 'string' },
          },
        },
      ],
    });

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(created).toEqual([]);
    expect(report.ready).toBe(true);
    expect(report.indexes.every((index) => index.action === 'ready')).toBe(
      true,
    );
  });

  /**
   * A live index that shares a name but not a definition is a production
   * decision this migration is not authorised to reverse — dropping a UNIQUE
   * index on the money collection to rebuild it is a data-integrity window,
   * not a migration step.
   */
  it('apply > given a same-name index with a weaker definition > then refuses and creates nothing', async () => {
    const { database, created, rows } = fixture({
      withdraws: [
        // The uniqueness guard is missing: not a substitute, not droppable.
        { name: 'uniq_withdraw_tx_hash_ci', key: { tx_hash: 1 } },
      ],
    });

    await expect(
      migrateMoneyCollectionIndexes(database as never, { apply: true }),
    ).rejects.toThrow(/uniq_withdraw_tx_hash_ci/);

    expect(created).toEqual([]);
    expect(rows.withdraws).toEqual([
      { name: '_id_', key: { _id: 1 } },
      { name: 'uniq_withdraw_tx_hash_ci', key: { tx_hash: 1 } },
    ]);
  });

  it('dry run > given a same-name index with a weaker definition > then reports the conflict without throwing', async () => {
    const { database } = fixture({
      withdraws: [{ name: 'uniq_withdraw_tx_hash_ci', key: { tx_hash: 1 } }],
    });

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(report.ready).toBe(false);
    expect(report.indexes).toContainEqual({
      collection: 'withdraws',
      name: 'uniq_withdraw_tx_hash_ci',
      action: 'conflict',
    });
  });

  it('dry run > given a same-name referral bonus index that is not unique > then reports the conflict and creates nothing', async () => {
    const { database, created } = fixture({
      conversions: [
        {
          name: 'uniq_referral_bonus_payout',
          key: { referral_bonus_payout_key: 1 },
        },
      ],
    });

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(report.ready).toBe(false);
    expect(report.indexes).toContainEqual({
      collection: 'conversions',
      name: 'uniq_referral_bonus_payout',
      action: 'conflict',
    });
    expect(created).toEqual([]);
  });

  it('apply > given a same-name referral bonus index that is not unique > then reports the conflict and creates nothing', async () => {
    const { database, created } = fixture({
      conversions: [
        {
          name: 'uniq_referral_bonus_payout',
          key: { referral_bonus_payout_key: 1 },
        },
      ],
    });

    await expect(
      migrateMoneyCollectionIndexes(database as never, { apply: true }),
    ).rejects.toThrow(/conversions\.uniq_referral_bonus_payout/);

    expect(created).toEqual([]);
  });

  it('dry run > given the referral bonus index as MongoDB lists it > then reports it ready', async () => {
    const { database, created } = fixture({
      conversions: [
        {
          v: 2,
          name: 'uniq_referral_bonus_payout',
          key: { referral_bonus_payout_key: 1 },
          unique: true,
          partialFilterExpression: {
            referral_bonus_payout_key: { $type: 'string' },
          },
        },
      ],
    });

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(report.indexes).toContainEqual({
      collection: 'conversions',
      name: 'uniq_referral_bonus_payout',
      action: 'ready',
    });
    expect(created).toEqual([]);
  });

  it('dry run > given the referral bonus index with a different partial filter > then reports the conflict', async () => {
    const { database, created } = fixture({
      conversions: [
        {
          name: 'uniq_referral_bonus_payout',
          key: { referral_bonus_payout_key: 1 },
          unique: true,
          partialFilterExpression: {
            referral_bonus_payout_key: { $exists: true },
          },
        },
      ],
    });

    const report = await migrateMoneyCollectionIndexes(database as never, {
      apply: false,
    });

    expect(report.indexes).toContainEqual({
      collection: 'conversions',
      name: 'uniq_referral_bonus_payout',
      action: 'conflict',
    });
    expect(created).toEqual([]);
  });

  it('apply > given a collection that does not exist yet > then treats it as empty', async () => {
    const database = {
      collection: () => ({
        indexes: async () => {
          throw Object.assign(new Error('ns does not exist'), {
            code: 26,
            codeName: 'NamespaceNotFound',
          });
        },
        createIndex: async (
          _key: Record<string, number>,
          options: { name: string },
        ) => options.name,
      }),
    };

    await expect(
      migrateMoneyCollectionIndexes(database as never, { apply: false }),
    ).resolves.toMatchObject({ ready: false });
  });
});
