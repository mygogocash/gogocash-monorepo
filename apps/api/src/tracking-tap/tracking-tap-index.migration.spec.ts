import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_LEGACY_TTL_INDEX,
  TRACKING_TAP_RETENTION_SECONDS,
  TRACKING_TAP_TTL_INDEX,
  TrackingTapSchema,
} from './schemas/tracking-tap.schema';
import {
  TRACKING_TAP_REQUIRED_INDEXES,
  buildLegacyRetentionStampPipeline,
  legacyRetentionStampFilter,
  migrateTrackingTapIndexes,
  trackingTapIndexMatches,
  type TrackingTapIndexInfo,
} from './tracking-tap-index.migration';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-10-21T00:00:00.000Z');

type FakeRow = Record<string, unknown>;

/**
 * An in-memory collection that behaves like the driver for these calls. Rows
 * answer the two count filters the migration sends and take its stamp.
 */
function fakeDatabase(
  initial: TrackingTapIndexInfo[] | 'missing' = 'missing',
  rows: FakeRow[] = [],
) {
  let indexes: TrackingTapIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const unstamped = (row: FakeRow) =>
    row.expires_at === undefined &&
    row.retention_orders === undefined &&
    row.retention_hold === undefined;
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: Record<string, unknown>) => {
      indexes = [...(indexes ?? [{ name: '_id_', key: { _id: 1 } }])];
      indexes.push({ key, ...options } as TrackingTapIndexInfo);
      return Promise.resolve(options.name);
    },
  );
  const dropIndex = jest.fn((name: string) => {
    indexes = (indexes ?? []).filter((index) => index.name !== name);
    return Promise.resolve({ ok: 1 });
  });
  const countDocuments = jest.fn((filter: Record<string, unknown>) => {
    const before = (filter.occurred_at as { $lt?: Date } | undefined)?.$lt;
    return Promise.resolve(
      rows.filter(
        (row) =>
          unstamped(row) &&
          (!before || (row.occurred_at as Date).getTime() < before.getTime()),
      ).length,
    );
  });
  const updateMany = jest.fn(() => {
    let modifiedCount = 0;
    for (const row of rows) {
      if (!unstamped(row)) continue;
      row.expires_at = new Date(
        (row.occurred_at as Date).getTime() + 90 * DAY_MS,
      );
      modifiedCount += 1;
    }
    return Promise.resolve({ modifiedCount });
  });
  const collection = jest.fn(() => ({
    createIndex,
    dropIndex,
    countDocuments,
    updateMany,
    indexes: () =>
      indexes === null
        ? Promise.reject(
            Object.assign(new Error('ns does not exist'), {
              code: 26,
              codeName: 'NamespaceNotFound',
            }),
          )
        : Promise.resolve(indexes),
  }));
  return {
    database: { collection },
    collection,
    createIndex,
    dropIndex,
    updateMany,
  };
}

const LEGACY_TTL: TrackingTapIndexInfo = {
  name: TRACKING_TAP_LEGACY_TTL_INDEX,
  key: { occurred_at: 1 },
  expireAfterSeconds: TRACKING_TAP_RETENTION_SECONDS,
};

const asInfo = (
  required: (typeof TRACKING_TAP_REQUIRED_INDEXES)[number],
): TrackingTapIndexInfo => ({
  name: required.name,
  key: { ...required.key },
  ...(required.expireAfterSeconds !== undefined
    ? { expireAfterSeconds: required.expireAfterSeconds }
    : {}),
  ...(required.partialFilterExpression
    ? { partialFilterExpression: { ...required.partialFilterExpression } }
    : {}),
});

describe('tracking_taps index contract (#2873)', () => {
  it('matches every index the schema declares, name for name', () => {
    const declared = TrackingTapSchema.indexes().map(([key, options]) => ({
      name: options?.name,
      key,
      ...(options?.expireAfterSeconds !== undefined
        ? { expireAfterSeconds: options.expireAfterSeconds }
        : {}),
      ...(options?.partialFilterExpression
        ? { partialFilterExpression: options.partialFilterExpression }
        : {}),
    }));
    expect(declared).toEqual(TRACKING_TAP_REQUIRED_INDEXES);
  });

  it('keys the TTL on expires_at, so a row with no deadline is never deleted (#3109)', () => {
    const ttl = TRACKING_TAP_REQUIRED_INDEXES.find(
      ({ name }) => name === TRACKING_TAP_TTL_INDEX,
    );
    expect(ttl).toEqual({
      name: 'tracking_tap_retention_expires_at_v1',
      key: { expires_at: 1 },
      expireAfterSeconds: 0,
      partialFilterExpression: { expires_at: { $exists: true } },
    });
    expect(
      TRACKING_TAP_REQUIRED_INDEXES.some(
        ({ name }) => name === TRACKING_TAP_LEGACY_TTL_INDEX,
      ),
    ).toBe(false);
  });

  it('stamps only rows no order has touched, 90 days after the tap, never from now', () => {
    expect(legacyRetentionStampFilter()).toEqual({
      expires_at: { $exists: false },
      retention_orders: { $exists: false },
      retention_hold: { $exists: false },
    });
    expect(buildLegacyRetentionStampPipeline()).toEqual([
      {
        $set: {
          expires_at: {
            $add: [
              { $ifNull: ['$occurred_at', '$$NOW'] },
              TRACKING_TAP_RETENTION_SECONDS * 1000,
            ],
          },
        },
      },
    ]);
  });

  it('does not accept a TTL index with another expiry or no expiry', () => {
    const ttl = TRACKING_TAP_REQUIRED_INDEXES[0];
    expect(trackingTapIndexMatches(asInfo(ttl), ttl)).toBe(true);
    expect(
      trackingTapIndexMatches(
        { ...asInfo(ttl), expireAfterSeconds: 365 * 24 * 60 * 60 },
        ttl,
      ),
    ).toBe(false);
    const { expireAfterSeconds: _dropped, ...noTtl } = asInfo(ttl);
    expect(trackingTapIndexMatches(noTtl, ttl)).toBe(false);
  });

  it('does not accept the member index without its partial filter', () => {
    const member = TRACKING_TAP_REQUIRED_INDEXES[2];
    expect(trackingTapIndexMatches(asInfo(member), member)).toBe(true);
    const { partialFilterExpression: _dropped, ...full } = asInfo(member);
    expect(trackingTapIndexMatches(full, member)).toBe(false);
  });
});

describe('migrateTrackingTapIndexes (#2873)', () => {
  it('dry-run on a missing collection reports every index missing and writes nothing', async () => {
    const { database, collection, createIndex } = fakeDatabase();

    const report = await migrateTrackingTapIndexes(database, { apply: false });

    expect(collection).toHaveBeenCalledWith(TRACKING_TAP_COLLECTION);
    expect(report.ready).toBe(false);
    expect(report.indexes.map(({ name, action }) => [name, action])).toEqual(
      TRACKING_TAP_REQUIRED_INDEXES.map(({ name }) => [name, 'missing']),
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('apply creates each index with its exact options and reads it back', async () => {
    const { database, createIndex } = fakeDatabase();

    const report = await migrateTrackingTapIndexes(database, { apply: true });

    expect(report.ready).toBe(true);
    expect(report.indexes.every(({ action }) => action === 'created')).toBe(
      true,
    );
    expect(createIndex.mock.calls).toEqual([
      [
        { expires_at: 1 },
        {
          name: TRACKING_TAP_TTL_INDEX,
          expireAfterSeconds: 0,
          partialFilterExpression: { expires_at: { $exists: true } },
        },
      ],
      [{ result: 1, occurred_at: 1 }, { name: 'tracking_tap_result_time_v1' }],
      [
        { user_id: 1, offer_id: 1, occurred_at: -1 },
        {
          name: 'tracking_tap_member_offer_time_v1',
          partialFilterExpression: { user_id: { $exists: true } },
        },
      ],
    ]);
  });

  it('is idempotent: a second run finds every index ready and writes nothing', async () => {
    const { database, createIndex } = fakeDatabase([
      { name: '_id_', key: { _id: 1 } },
      ...TRACKING_TAP_REQUIRED_INDEXES.map(asInfo),
    ]);

    const report = await migrateTrackingTapIndexes(database, { apply: true });

    expect(report.ready).toBe(true);
    expect(report.indexes.every(({ action }) => action === 'ready')).toBe(true);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('reports a same-name index with other options as a conflict and never replaces it', async () => {
    const { database, createIndex } = fakeDatabase([
      {
        name: TRACKING_TAP_TTL_INDEX,
        key: { expires_at: 1 },
        expireAfterSeconds: 30,
      },
    ]);

    const report = await migrateTrackingTapIndexes(database, { apply: true });

    expect(report.ready).toBe(false);
    expect(report.indexes[0]).toMatchObject({
      name: TRACKING_TAP_TTL_INDEX,
      action: 'conflict',
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalledWith(
      { expires_at: 1 },
      expect.anything(),
    );
  });

  it('propagates an unexpected read error instead of reporting ready', async () => {
    const database = {
      collection: () => ({
        createIndex: jest.fn(),
        dropIndex: jest.fn(),
        countDocuments: jest.fn(),
        updateMany: jest.fn(),
        indexes: () => Promise.reject(new Error('not authorized')),
      }),
    };

    await expect(
      migrateTrackingTapIndexes(database, { apply: true }),
    ).rejects.toThrow('not authorized');
  });
});

describe('migrateTrackingTapIndexes status-based retention (#3109)', () => {
  const oldTap = (daysAgo: number): FakeRow => ({
    occurred_at: new Date(NOW.getTime() - daysAgo * DAY_MS),
  });

  it('dry-run reports the rows to stamp, how many the stamp deletes, and the old TTL, writing nothing', async () => {
    const { database, createIndex, dropIndex, updateMany } = fakeDatabase(
      [{ name: '_id_', key: { _id: 1 } }, LEGACY_TTL],
      [oldTap(10), oldTap(120), { ...oldTap(5), retention_orders: [] }],
    );

    const report = await migrateTrackingTapIndexes(database, {
      apply: false,
      now: NOW,
    });

    expect(report.ready).toBe(false);
    expect(report.legacyRetention).toEqual({
      unstampedRows: 2,
      deletedOnStamp: 1,
      stampedRows: 0,
      legacyTtlIndex: 'present',
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(dropIndex).not.toHaveBeenCalled();
  });

  it('apply creates the new TTL first, then stamps the old rows, then drops the old TTL', async () => {
    const rows = [oldTap(10), { ...oldTap(5), retention_orders: [{}] }];
    const { database, createIndex, dropIndex, updateMany } = fakeDatabase(
      [{ name: '_id_', key: { _id: 1 } }, LEGACY_TTL],
      rows,
    );

    const report = await migrateTrackingTapIndexes(database, {
      apply: true,
      now: NOW,
    });

    expect(report.ready).toBe(true);
    expect(report.legacyRetention).toMatchObject({
      unstampedRows: 1,
      stampedRows: 1,
      legacyTtlIndex: 'dropped',
      ready: true,
    });
    expect(updateMany).toHaveBeenCalledWith(
      legacyRetentionStampFilter(),
      buildLegacyRetentionStampPipeline(),
    );
    expect(dropIndex).toHaveBeenCalledTimes(1);
    expect(dropIndex).toHaveBeenCalledWith(TRACKING_TAP_LEGACY_TTL_INDEX);
    const order = [
      createIndex.mock.invocationCallOrder[0],
      updateMany.mock.invocationCallOrder[0],
      dropIndex.mock.invocationCallOrder[0],
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // A row linked to an order keeps no deadline: the stamp never touched it.
    expect(rows[0].expires_at).toEqual(
      new Date(NOW.getTime() - 10 * DAY_MS + 90 * DAY_MS),
    );
    expect(rows[1].expires_at).toBeUndefined();
  });

  it('never stamps or drops while the new TTL is not ready (a conflict)', async () => {
    const { database, dropIndex, updateMany } = fakeDatabase(
      [
        LEGACY_TTL,
        {
          name: TRACKING_TAP_TTL_INDEX,
          key: { expires_at: 1 },
          expireAfterSeconds: 60,
        },
      ],
      [oldTap(10)],
    );

    const report = await migrateTrackingTapIndexes(database, {
      apply: true,
      now: NOW,
    });

    expect(report.ready).toBe(false);
    expect(report.legacyRetention.legacyTtlIndex).toBe('present');
    expect(updateMany).not.toHaveBeenCalled();
    expect(dropIndex).not.toHaveBeenCalled();
  });

  it('is idempotent once converted, and drops nothing on a database that never had the old TTL', async () => {
    const { database, dropIndex, updateMany } = fakeDatabase([
      { name: '_id_', key: { _id: 1 } },
      ...TRACKING_TAP_REQUIRED_INDEXES.map(asInfo),
    ]);

    const report = await migrateTrackingTapIndexes(database, {
      apply: true,
      now: NOW,
    });

    expect(report.ready).toBe(true);
    expect(report.legacyRetention).toEqual({
      unstampedRows: 0,
      deletedOnStamp: 0,
      stampedRows: 0,
      legacyTtlIndex: 'absent',
      ready: true,
    });
    expect(updateMany).not.toHaveBeenCalled();
    expect(dropIndex).not.toHaveBeenCalled();
  });
});

describe('tracking_taps index rollout wiring (#2873)', () => {
  it('keeps the schema inert and exposes a dry-run-default CLI', () => {
    // An API deploy must never build these indexes; the migration owns them.
    expect(TrackingTapSchema.get('autoIndex')).toBe(false);

    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command = packageJson.scripts['migrate:tracking-tap-indexes'];
    expect(command).toContain('scripts/migrate-tracking-tap-indexes.ts');
    expect(command).not.toContain('--apply');

    const script = resolve(
      __dirname,
      '../../scripts/migrate-tracking-tap-indexes.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
  });
});
