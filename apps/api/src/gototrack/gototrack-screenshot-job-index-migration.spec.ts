import {
  TTL_INDEX_NAME,
  planIndexRepair,
} from '../../scripts/migrate-gototrack-screenshot-job-index';

/**
 * #2215 follow-up. #2234 added the TTL index but could not create it in any
 * database that had already run the old `index: true` schema — `expires_at_1`
 * occupies the same key pattern, MongoDB raises IndexOptionsConflict, and
 * Mongoose's autoIndex logs it and carries on. The deploy looked green while the
 * sweep silently never ran.
 *
 * These cases are the exact index shapes seen in the wild, including the real
 * production listing captured after #2234 shipped.
 */
describe('planIndexRepair', () => {
  const ttl = {
    name: TTL_INDEX_NAME,
    key: { expires_at: 1 },
    expireAfterSeconds: 0,
  };
  const legacy = { name: 'expires_at_1', key: { expires_at: 1 } };
  const compound = {
    name: 'user_id_1_expires_at_1',
    key: { user_id: 1, expires_at: 1 },
  };

  it('given the real production listing after #2234 > then it drops the legacy index', () => {
    const plan = planIndexRepair([
      { name: '_id_', key: { _id: 1 } },
      { name: 'user_id_1', key: { user_id: 1 } },
      legacy,
      { name: 'user_id_1_createdAt_-1', key: { user_id: 1, createdAt: -1 } },
      compound,
    ]);

    expect(plan.ttlPresent).toBe(false);
    expect(plan.drop).toEqual(['expires_at_1']);
  });

  it('given the TTL is already correct > then it is a no-op', () => {
    const plan = planIndexRepair([
      { name: '_id_', key: { _id: 1 } },
      ttl,
      compound,
    ]);

    expect(plan.ttlPresent).toBe(true);
    expect(plan.drop).toEqual([]);
  });

  it('given the compound user_id+expires_at index > then it is never dropped', () => {
    // Different key pattern, so it does not conflict and still serves the
    // per-user lookup in getScreenshotJob.
    const plan = planIndexRepair([legacy, compound]);

    expect(plan.drop).not.toContain('user_id_1_expires_at_1');
  });

  it('given the right name but no expireAfterSeconds > then it is rebuilt, not trusted', () => {
    const plan = planIndexRepair([
      { name: TTL_INDEX_NAME, key: { expires_at: 1 } },
    ]);

    expect(plan.ttlPresent).toBe(false);
    expect(plan.drop).toEqual([TTL_INDEX_NAME]);
  });

  it('given a fresh database where autoIndex already built the TTL alone > then nothing is dropped', () => {
    const plan = planIndexRepair([{ name: '_id_', key: { _id: 1 } }, ttl]);

    expect(plan).toEqual({ drop: [], ttlPresent: true });
  });
});
