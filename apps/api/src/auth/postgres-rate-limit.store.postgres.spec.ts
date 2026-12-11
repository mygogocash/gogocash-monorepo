import type { Pool } from 'pg';

import { PostgresExpirySweepService } from 'src/data-access/postgres/expiry-sweep/postgres-expiry-sweep.service';
import { PG_EXPIRY_RULES } from 'src/data-access/postgres/expiry-sweep/expiry-sweep.rules';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresRateLimitHitStore } from './postgres-rate-limit.store';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[postgres rate-limit spec] skipped: ${skipReason}`);
}

describePostgres('PostgresRateLimitHitStore on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let store: PostgresRateLimitHitStore;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('ratelimit');
    pool = server.newPool(10);
    await applyAllMigrations(pool, schema);
    store = new PostgresRateLimitHitStore(pool, schema);
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE "${schema}".rate_limit_hits`);
  });

  it('allows up to max hits inside window, prunes expired hits, and denies over limit', async () => {
    const windowMs = 60_000;
    const base = 1_700_000_000_000;

    const first = await store.tryConsume(
      'ip:1.2.3.4:/auth/login',
      base,
      windowMs,
      2,
    );
    expect(first).toEqual({ allowed: true, recent: [base] });

    const second = await store.tryConsume(
      'ip:1.2.3.4:/auth/login',
      base + 5_000,
      windowMs,
      2,
    );
    expect(second).toEqual({ allowed: true, recent: [base, base + 5_000] });

    const blocked = await store.tryConsume(
      'ip:1.2.3.4:/auth/login',
      base + 10_000,
      windowMs,
      2,
    );
    expect(blocked).toEqual({ allowed: false, recent: [base, base + 5_000] });

    // Once the first hit falls out of window, only base + 5_000 remains and a new hit is allowed.
    const nextWindow = await store.tryConsume(
      'ip:1.2.3.4:/auth/login',
      base + 61_000,
      windowMs,
      2,
    );
    expect(nextWindow).toEqual({
      allowed: true,
      recent: [base + 5_000, base + 61_000],
    });
  });

  it('serializes concurrent replicas so exact max requests succeed without lost increments', async () => {
    const now = 1_700_000_100_000;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        store.tryConsume('shared-burst-key', now + idx, 60_000, 3),
      ),
    );

    const allowed = results.filter((r) => r.allowed);
    const denied = results.filter((r) => !r.allowed);
    expect(allowed).toHaveLength(3);
    expect(denied).toHaveLength(5);

    const { rows } = await pool.query<{ hits: string[] }>(
      `SELECT hits FROM "${schema}".rate_limit_hits WHERE id = $1`,
      ['shared-burst-key'],
    );
    expect(rows[0].hits).toHaveLength(3);
  });

  it('sweeps expired buckets via PostgresExpirySweepService while keeping live buckets', async () => {
    const tExpired = 1_700_000_000_000;
    const tLive = tExpired + 120 * 60_000;

    await store.tryConsume('expired-key', tExpired, 60_000, 5);
    await store.tryConsume('live-key', tLive, 60_000, 5);

    const rule = PG_EXPIRY_RULES.find((r) => r.key === 'rate_limit_hits');
    expect(rule).toBeDefined();

    const sweep = new PostgresExpirySweepService();
    const res = await sweep.sweepRule(
      pool,
      rule!,
      new Date(tExpired + 90 * 60_000),
      { schema },
    );

    expect(res.deleted).toBe(1);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM "${schema}".rate_limit_hits ORDER BY id`,
    );
    expect(rows.map((r) => r.id)).toEqual(['live-key']);
  });
});
