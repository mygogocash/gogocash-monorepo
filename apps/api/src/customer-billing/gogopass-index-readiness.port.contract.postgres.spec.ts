import { ServiceUnavailableException } from '@nestjs/common';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { GOGOPASS_REQUIRED_INDEXES } from './gogopass-index.contract';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { PostgresGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.postgres.adapter';

/**
 * PostgreSQL 19 contract spec for `GoGoPassIndexReadinessPort` across all 12
 * required GoGoPass indexes (`0005`, `0007`, `0021`, `0042`, `0050`),
 * broken-view rejection, missing tables/indexes fail-closed 503 behavior, and
 * `America/New_York` TimeZone parity.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[gogopass-index-readiness postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describe('PostgresGoGoPassIndexReadinessAdapter (no server)', () => {
  it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
    const conn = {} as PgConnection;
    expect(
      () => new PostgresGoGoPassIndexReadinessAdapter(conn, 'bad"; DROP'),
    ).toThrow(/schema name/);
  });

  it("answers 'missing' for non-identifier collection names without running raw SQL", async () => {
    const conn = { query: jest.fn() } as unknown as PgConnection;
    const adapter = new PostgresGoGoPassIndexReadinessAdapter(conn);
    await expect(adapter.listIndexes('bad-name; DROP')).resolves.toBe(
      'missing',
    );
    expect(conn.query).not.toHaveBeenCalled();
  });
});

describePostgres(
  'PostgresGoGoPassIndexReadinessAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let emptySchema: string;
    let droppedIndexSchema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('readinessfull');
      emptySchema = await server.createSchema('readinessempty');
      droppedIndexSchema = await server.createSchema('readinessdropped');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool();
      await applyAllMigrations(pool, schema);
      await applyAllMigrations(pool, droppedIndexSchema);
      await pool.query(
        `DROP INDEX "${droppedIndexSchema}".gogopass_monthly_benefit_usage`,
      );
      await pool.query(`
        CREATE VIEW "${brokenSchema}".users AS
        SELECT (1 / 0)::text AS id
        WHERE (1 / 0) = 1
      `);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('matches every index in GOGOPASS_REQUIRED_INDEXES on the migrated schema', async () => {
      const adapter = new PostgresGoGoPassIndexReadinessAdapter(pool, schema);
      const service = new GoGoPassIndexReadinessService(adapter);
      await expect(service.assertReady()).resolves.toBeUndefined();

      for (const required of GOGOPASS_REQUIRED_INDEXES) {
        const listed = await adapter.listIndexes(required.collection);
        expect(Array.isArray(listed)).toBe(true);
      }
    });

    it("answers 'missing' when a table does not exist and fails closed (503) in the readiness service", async () => {
      const adapter = new PostgresGoGoPassIndexReadinessAdapter(
        pool,
        emptySchema,
      );
      await expect(
        adapter.listIndexes('contract_readiness_never_made'),
      ).resolves.toBe('missing');
      await expect(
        new GoGoPassIndexReadinessService(adapter).assertReady(),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('fails closed (503) when the 0050 gogopass_monthly_benefit_usage index is missing', async () => {
      const adapter = new PostgresGoGoPassIndexReadinessAdapter(
        pool,
        droppedIndexSchema,
      );
      await expect(
        new GoGoPassIndexReadinessService(adapter).assertReady(),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it("rejects on a broken view instead of returning 'missing'", async () => {
      const adapter = new PostgresGoGoPassIndexReadinessAdapter(
        pool,
        brokenSchema,
      );
      await expect(adapter.listIndexes('users')).rejects.toBeDefined();
    });

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool();
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        if (database) {
          await server
            .newPool(1)
            .query(`ALTER DATABASE ${database} RESET TimeZone`);
        }
      });

      it(`passes assertReady() under TimeZone ${ZONE}`, async () => {
        const service = new GoGoPassIndexReadinessService(
          new PostgresGoGoPassIndexReadinessAdapter(zonePool, schema),
        );
        await expect(service.assertReady()).resolves.toBeUndefined();
      });
    });
  },
);
