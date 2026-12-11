import { randomBytes, randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { Lease, LeaseLostError, LeasePort } from '../lease.port';
import type { TransactionToken } from '../transaction.port';
import { assertSchemaName } from './apply-migration';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
  type PgRawSql,
} from './pg-sql';
import { postgresClientOf } from './transaction.postgres.adapter';

const LEASE_TABLE = 'quest_provisional_score_leases';
const UNIQUE_LEASE_INDEX = 'uniq_quest_provisional_score_lease';
const DEFAULT_SCHEMA = 'public';

function newObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

function boundedTimeoutMs(maxTimeMS: number): number {
  const n = Math.floor(maxTimeMS);
  if (!Number.isFinite(n) || n < 1) return 1_000;
  return Math.min(n, 60_000);
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link LeasePort} backed by
 * `quest_provisional_score_leases` (`0018_quest_provisional_score.sql`).
 */
export class PostgresLeaseAdapter extends LeasePort {
  private readonly db: PgPoolExecutor;
  private readonly schemaName: string;
  private readonly tableName: string;
  private readonly table: PgRawSql;
  private verifiedReady = false;

  constructor(
    private readonly pool: Pool,
    schema = DEFAULT_SCHEMA,
    tableName = LEASE_TABLE,
  ) {
    super();
    assertSchemaName(schema);
    assertSchemaName(tableName);
    this.schemaName = schema;
    this.tableName = tableName;
    this.table = pgTable(tableName, schema);
    this.db = toPgPoolExecutor(pool);
  }

  async acquire(key: string, ttlMs: number): Promise<Lease | null> {
    const ownerToken = randomUUID();
    const id = newObjectIdHex();
    const row = await this.db.queryOne<{ owner_token: string }>(
      pgSql`INSERT INTO ${this.table} (
         id,
         lease_key,
         owner_token,
         expires_at,
         expires_at_stored,
         last_completed_at_stored,
         created_at,
         updated_at
       ) VALUES (
         ${id},
         ${key},
         ${ownerToken},
         clock_timestamp() + (${ttlMs}::double precision * interval '1 millisecond'),
         true,
         false,
         clock_timestamp(),
         clock_timestamp()
       )
       ON CONFLICT (lease_key) DO UPDATE SET
         owner_token = EXCLUDED.owner_token,
         expires_at = clock_timestamp() + (${ttlMs}::double precision * interval '1 millisecond'),
         expires_at_stored = true,
         updated_at = clock_timestamp()
       WHERE ${this.table}.expires_at IS NULL
          OR ${this.table}.expires_at <= clock_timestamp()
       RETURNING owner_token`,
    );
    if (row?.owner_token !== ownerToken) {
      return null;
    }
    return new Lease(key, ownerToken, ttlMs);
  }

  async renew(lease: Lease, ttlMs: number): Promise<boolean> {
    const count = await this.db.execute(
      pgSql`UPDATE ${this.table}
       SET expires_at = clock_timestamp() + (${ttlMs}::double precision * interval '1 millisecond'),
           expires_at_stored = true,
           updated_at = clock_timestamp()
       WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}`,
    );
    if (count !== 1) return false;
    lease.ttlMs = ttlMs;
    return true;
  }

  async release(lease: Lease): Promise<boolean> {
    const count = await this.db.execute(
      pgSql`UPDATE ${this.table}
       SET expires_at = clock_timestamp(),
           expires_at_stored = true,
           updated_at = clock_timestamp()
       WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}`,
    );
    return count === 1;
  }

  async assertHeld(lease: Lease): Promise<void> {
    const row = await this.db.queryOne(
      pgSql`SELECT 1 AS ok FROM ${this.table}
       WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}
       LIMIT 1`,
    );
    if (row === null) {
      throw new LeaseLostError();
    }
  }

  async assertInRun(lease: Lease, tx: TransactionToken): Promise<void> {
    const client = postgresClientOf(tx);
    const ttlMs = lease.ttlMs;
    if (ttlMs === undefined) {
      throw new LeaseLostError();
    }
    const updated = await client.$executeRaw(
      pgSql`UPDATE ${this.table}
       SET expires_at = clock_timestamp() + (${ttlMs}::double precision * interval '1 millisecond'),
           expires_at_stored = true,
           fenced_writes = COALESCE(fenced_writes, 0) + 1,
           updated_at = clock_timestamp()
       WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}`,
    );
    if (updated !== 1) {
      throw new LeaseLostError();
    }
  }

  async storageReady(options: { maxTimeMS: number }): Promise<boolean> {
    if (this.verifiedReady) return true;
    const timeoutMs = boundedTimeoutMs(options.maxTimeMS);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SET LOCAL statement_timeout = '${timeoutMs}ms'`);
      // Probe readability on `lease_key` so a broken view/relation throws instead of looking unindexed.
      await client.query(`SELECT lease_key FROM ${this.table.sqlText} LIMIT 1`);
      const indexRes = await client.query<{ ready: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM pg_index ix
           JOIN pg_class idx ON idx.oid = ix.indexrelid
           JOIN pg_class tbl ON tbl.oid = ix.indrelid
           JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
           WHERE ns.nspname = $1
             AND tbl.relname = $2
             AND idx.relname = $3
             AND ix.indisunique
             AND ix.indisvalid
             AND ix.indisready
             AND ix.indpred IS NULL
             AND ix.indnkeyatts = 1
             AND (
               SELECT array_agg(a.attname::text ORDER BY k.ord)
               FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = k.attnum
               WHERE k.ord <= ix.indnkeyatts
             ) = ARRAY['lease_key']::text[]
         ) AS ready`,
        [this.schemaName, this.tableName, UNIQUE_LEASE_INDEX],
      );
      await client.query('COMMIT');
      const ready = Boolean(indexRes.rows[0]?.ready);
      if (ready) this.verifiedReady = true;
      return ready;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
