import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresInvolveStorageIndexAdapter } from './involve-storage-index.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-storage-index postgres spec] skipped: ${skipReason}`);
}

describePostgres(
  'PostgresInvolveStorageIndexAdapter on real PostgreSQL 19 (#6440)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(2);
    });

    afterAll(async () => {
      await pool?.end();
      await pg?.stop();
    });

    it('verifies real 0027 affiliate_destination_identity_unique_v1, detects dropped/drifted indexes, and detects duplicate hashed identities', async () => {
      const schema = await pg.createSchema('involvestorageidx');
      await applyAllMigrations(pool, schema);

      const adapter = new PostgresInvolveStorageIndexAdapter(pool, schema);

      await expect(adapter.hasDestinationIdentityIndex()).resolves.toBe(true);
      await expect(adapter.ensureDestinationIdentityIndex()).resolves.toBe(
        'ready',
      );

      // Non-unique/extra-predicate replacement must fail closed.
      await pool.query(
        `DROP INDEX "${schema}".affiliate_destination_identity_unique_v1`,
      );
      await expect(adapter.hasDestinationIdentityIndex()).resolves.toBe(false);
      await expect(adapter.ensureDestinationIdentityIndex()).rejects.toThrow(
        'affiliate_destination_identity_unique_v1',
      );

      await pool.query(
        `CREATE UNIQUE INDEX affiliate_destination_identity_unique_v1
         ON "${schema}".deeplinks (source, user_id, offer_id, merchant_id, destination_hash)
         NULLS NOT DISTINCT
         WHERE destination_hash IS NOT NULL AND source IS NOT NULL AND offer_id > 0`,
      );
      await expect(adapter.hasDestinationIdentityIndex()).resolves.toBe(false);

      // Drop drifted index and insert duplicate hashed identities -> returns 'duplicates'.
      await pool.query(
        `DROP INDEX "${schema}".affiliate_destination_identity_unique_v1`,
      );
      await pool.query(
        `INSERT INTO "${schema}".deeplinks (
          id, source, source_kind, user_id, user_id_kind, offer_id, offer_id_kind,
          merchant_id, destination_hash, destination_hash_kind
        ) VALUES
          ('65a000000000000000000001', 'involve', 'string', '65a0000000000000000000aa', 'objectid', 501, 'number', 42, 'hash_dup_1', 'string'),
          ('65a000000000000000000002', 'involve', 'string', '65a0000000000000000000aa', 'objectid', 501, 'number', 42, 'hash_dup_1', 'string')`,
      );
      await expect(adapter.ensureDestinationIdentityIndex()).resolves.toBe(
        'duplicates',
      );
    });
  },
);
