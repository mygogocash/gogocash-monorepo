import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_RETENTION_SECONDS,
  TRACKING_TAP_TTL_INDEX,
  TrackingTapSchema,
} from './schemas/tracking-tap.schema';
import {
  TRACKING_TAP_REQUIRED_INDEXES,
  migrateTrackingTapIndexes,
  trackingTapIndexMatches,
  type TrackingTapIndexInfo,
} from './tracking-tap-index.migration';

/** An in-memory collection that behaves like the driver for these calls. */
function fakeDatabase(initial: TrackingTapIndexInfo[] | 'missing' = 'missing') {
  let indexes: TrackingTapIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: Record<string, unknown>) => {
      indexes = [...(indexes ?? [{ name: '_id_', key: { _id: 1 } }])];
      indexes.push({ key, ...options } as TrackingTapIndexInfo);
      return Promise.resolve(options.name);
    },
  );
  const collection = jest.fn(() => ({
    createIndex,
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
  return { database: { collection }, collection, createIndex };
}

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

  it('keeps the 90-day retention on the TTL index', () => {
    const ttl = TRACKING_TAP_REQUIRED_INDEXES.find(
      ({ name }) => name === TRACKING_TAP_TTL_INDEX,
    );
    expect(ttl?.expireAfterSeconds).toBe(TRACKING_TAP_RETENTION_SECONDS);
    expect(TRACKING_TAP_RETENTION_SECONDS).toBe(90 * 24 * 60 * 60);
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
        { occurred_at: 1 },
        {
          name: TRACKING_TAP_TTL_INDEX,
          expireAfterSeconds: TRACKING_TAP_RETENTION_SECONDS,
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
        key: { occurred_at: 1 },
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
      { occurred_at: 1 },
      expect.anything(),
    );
  });

  it('propagates an unexpected read error instead of reporting ready', async () => {
    const database = {
      collection: () => ({
        createIndex: jest.fn(),
        indexes: () => Promise.reject(new Error('not authorized')),
      }),
    };

    await expect(
      migrateTrackingTapIndexes(database, { apply: true }),
    ).rejects.toThrow('not authorized');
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
