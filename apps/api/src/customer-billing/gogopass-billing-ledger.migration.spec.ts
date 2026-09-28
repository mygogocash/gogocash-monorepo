import { Types } from 'mongoose';
import {
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
} from './gogopass-billing-ledger.contract';
import { migrateGoGoPassBillingLedger } from './gogopass-billing-ledger.migration';
import { GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION } from './gogopass-trial-benefit.policy';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

function redemption(overrides: Record<string, unknown> = {}): Row {
  return {
    _id: new Types.ObjectId(),
    base_fee: 30,
    discount_amount: 20,
    final_fee: 10,
    ...overrides,
  };
}

const MINOR_FIELDS = ['base_fee_minor', 'discount_minor', 'final_fee_minor'];

function missingMinor(row: Row): boolean {
  return MINOR_FIELDS.some((field) => row[field] === undefined);
}

const ALL_INDEXES = [
  ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  ...GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
];

function fixture(rows: Row[] = [], options: { dropWrites?: boolean } = {}) {
  const indexes = new Map<string, Array<Record<string, unknown>>>();
  const redemptions = [...rows].sort((a, b) =>
    a._id.toHexString().localeCompare(b._id.toHexString()),
  );
  const createIndex = jest.fn(
    async (
      collection: string,
      key: Record<string, number>,
      options: Record<string, unknown>,
    ) => {
      const current = indexes.get(collection) ?? [
        { key: { _id: 1 }, name: '_id_' },
      ];
      current.push({ key, ...options });
      indexes.set(collection, current);
      return options.name;
    },
  );
  const bulkWrite = jest.fn(
    async (operations: Array<{ updateOne: Record<string, any> }>) => {
      let modifiedCount = 0;
      if (options.dropWrites) return { modifiedCount };
      for (const { updateOne } of operations) {
        const row = redemptions.find((candidate) =>
          candidate._id.equals(updateOne.filter._id),
        );
        if (!row || !missingMinor(row)) continue;
        Object.assign(row, updateOne.update.$set);
        modifiedCount += 1;
      }
      return { modifiedCount };
    },
  );
  const find = jest.fn(
    (
      filter: { _id?: { $gt: Types.ObjectId } },
      options: { limit: number },
    ) => ({
      toArray: jest.fn(async () =>
        redemptions
          .filter(missingMinor)
          .filter(
            (row) =>
              !filter._id ||
              row._id.toHexString() > filter._id.$gt.toHexString(),
          )
          .slice(0, options.limit)
          .map((row) => ({ ...row })),
      ),
    }),
  );
  const countDocuments = jest.fn(
    async () => redemptions.filter(missingMinor).length,
  );
  const database = {
    collection: jest.fn((collection: string) => ({
      aggregate: jest.fn(() => ({ toArray: jest.fn().mockResolvedValue([]) })),
      bulkWrite,
      countDocuments,
      createIndex: jest.fn(
        (key: Record<string, number>, options: Record<string, unknown>) =>
          createIndex(collection, key, options),
      ),
      find,
      indexes: jest.fn(
        async () =>
          indexes.get(collection) ?? [{ key: { _id: 1 }, name: '_id_' }],
      ),
      updateMany: jest.fn(),
    })),
  };
  return { bulkWrite, createIndex, database, find, redemptions };
}

describe('GoGoPass billing ledger expand migration', () => {
  it('dry-runs: reports missing ledger indexes and pending satang rows without writing', async () => {
    const { bulkWrite, createIndex, database } = fixture([
      redemption(),
      redemption({ base_fee: 25.5, discount_amount: 20, final_fee: 5.5 }),
    ]);

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: false,
    });

    expect(createIndex).not.toHaveBeenCalled();
    expect(bulkWrite).not.toHaveBeenCalled();
    expect(report.ready).toBe(false);
    expect(report.indexes).toHaveLength(ALL_INDEXES.length);
    expect(report.indexes.every((row) => row.action === 'missing')).toBe(true);
    expect(report.satang).toEqual({
      action: 'pending',
      conflicts: 0,
      convertible: 2,
      invalid: 0,
      needsReview: 0,
      pending: 2,
      ready: false,
      updated: 0,
    });
  });

  it('applies: creates the exact ledger indexes and backfills satang from the float fields', async () => {
    const rows = [
      redemption(),
      redemption({ base_fee: 25.5, discount_amount: 20, final_fee: 5.5 }),
    ];
    const { createIndex, database, redemptions } = fixture(rows);

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: true,
    });

    for (const required of GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES) {
      expect(createIndex).toHaveBeenCalledWith(
        required.collection,
        required.key,
        expect.objectContaining({
          name: required.name,
          ...(required.unique ? { unique: true } : {}),
        }),
      );
    }
    expect(redemptions.map((row) => MINOR_FIELDS.map((f) => row[f]))).toEqual(
      expect.arrayContaining([
        [3_000, 2_000, 1_000],
        [2_550, 2_000, 550],
      ]),
    );
    expect(report.satang).toMatchObject({
      action: 'backfilled',
      pending: 2,
      ready: true,
      updated: 2,
    });
    expect(report.ready).toBe(true);
  });

  it('creates the reconciliation and console support indexes the same way', async () => {
    const { createIndex, database } = fixture([]);

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledWith(
      'memberships',
      { provider_app_user_id: 1 },
      { name: 'gogopass_membership_provider_app_user' },
    );
    expect(createIndex).toHaveBeenCalledWith(
      'revenuecat_webhook_inbox',
      { status: 1, updatedAt: -1 },
      { name: 'gogopass_webhook_inbox_status_updated' },
    );
    expect(createIndex).toHaveBeenCalledWith(
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
      { withdraw_id: 1 },
      { name: 'gogopass_trial_waiver_claims_withdraw' },
    );
    expect(report.indexes.map((row) => row.name)).toEqual(
      ALL_INDEXES.map((index) => index.name),
    );
    expect(report.ready).toBe(true);
  });

  it('declares the trial-claim withdrawal index as read-path support, never a ledger write prerequisite', () => {
    // The payout-correction re-check and the waiver release look trial
    // claims up by withdrawal; without the index they scan every claim.
    expect(GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES).toContainEqual({
      collection: GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
      key: { withdraw_id: 1 },
      name: 'gogopass_trial_waiver_claims_withdraw',
    });
    // The ledger writer's readiness (and its schema) cover the ledger only.
    expect(
      GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map((index) => index.collection),
    ).not.toContain(GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION);
  });

  it('never guesses, and quarantines what it cannot convert without blocking readiness', async () => {
    const bad = redemption({
      base_fee: 12.345,
      discount_amount: 12.345,
      final_fee: 0,
    });
    const mismatched = redemption({
      base_fee: 30,
      discount_amount: 20,
      final_fee: 9,
    });
    const { database, redemptions } = fixture([bad, mismatched, redemption()]);

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: true,
    });

    expect(report.satang).toMatchObject({
      action: 'backfilled',
      convertible: 1,
      invalid: 2,
      needsReview: 2,
      ready: true,
      updated: 1,
    });
    // Indexes created and every convertible row migrated: the run is done,
    // and the two quarantined rows are reported for review, not a failure.
    expect(report.ready).toBe(true);
    const stored = redemptions.find((row) => row._id.equals(bad._id))!;
    expect(stored).not.toHaveProperty('base_fee_minor');
  });

  it('dry-runs as ready when only quarantined rows are left', async () => {
    const { bulkWrite, database } = fixture([
      redemption({ base_fee: 12.345, discount_amount: 12.345, final_fee: 0 }),
    ]);
    await migrateGoGoPassBillingLedger(database as never, { apply: true });

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: false,
    });

    expect(bulkWrite).not.toHaveBeenCalled();
    expect(report.satang).toEqual({
      action: 'ready',
      conflicts: 0,
      convertible: 0,
      invalid: 1,
      needsReview: 1,
      pending: 1,
      ready: true,
      updated: 0,
    });
    expect(report.ready).toBe(true);
  });

  it('stays blocked when a convertible row is still missing satang after apply', async () => {
    const { database } = fixture([redemption()], { dropWrites: true });

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: true,
    });

    expect(report.satang).toMatchObject({
      action: 'blocked',
      convertible: 1,
      needsReview: 0,
      ready: false,
      updated: 0,
    });
    expect(report.ready).toBe(false);
  });

  it('reports but does not overwrite a partial row whose satang disagrees with its floats', async () => {
    const partial = redemption({ base_fee_minor: 3_100 });
    const { bulkWrite, database } = fixture([partial]);

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: true,
    });

    expect(bulkWrite).not.toHaveBeenCalled();
    expect(report.satang).toMatchObject({
      action: 'ready',
      conflicts: 1,
      needsReview: 1,
      ready: true,
    });
  });

  it('pages through more rows than one batch without revisiting a skipped row', async () => {
    const rows = Array.from({ length: 1_203 }, () => redemption());
    rows.push(redemption({ base_fee: Number.NaN }));
    const { database, find } = fixture(rows);

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: true,
    });

    expect(report.satang).toMatchObject({
      convertible: 1_203,
      invalid: 1,
      needsReview: 1,
      ready: true,
      updated: 1_203,
    });
    // Three pages to convert, one page to verify what is left.
    expect(find.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it('is ready with nothing to do once everything exists', async () => {
    const { database } = fixture([]);
    await migrateGoGoPassBillingLedger(database as never, { apply: true });

    const report = await migrateGoGoPassBillingLedger(database as never, {
      apply: false,
    });

    expect(report.ready).toBe(true);
    expect(report.indexes.every((row) => row.action === 'ready')).toBe(true);
    expect(report.satang).toMatchObject({ action: 'ready', pending: 0 });
  });
});
