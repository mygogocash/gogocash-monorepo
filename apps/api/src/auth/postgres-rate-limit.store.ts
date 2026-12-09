import type { Pool } from 'pg';

import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import { pgSql, pgTable, type PgRawSql } from 'src/data-access/postgres/pg-sql';

import {
  RATE_LIMIT_MAX_TRACKED_WINDOW_MS,
  type RateLimitConsumeResult,
  type RateLimitHitStore,
} from './rate-limit.store';

const RATE_LIMIT_HITS_TABLE = 'rate_limit_hits';

/**
 * #2068 / #6440 — shared sliding-window rate-limit store for `DATA_STORE=postgres`.
 *
 * Uses `INSERT ... ON CONFLICT DO NOTHING` followed by `SELECT ... FOR UPDATE`
 * inside a short transaction so concurrent API replicas serialize on the key
 * row without last-write-wins lost increments, failing closed on DB errors.
 */
export class PostgresRateLimitHitStore implements RateLimitHitStore {
  private readonly table: PgRawSql;

  constructor(
    private readonly pool: Pool,
    schema = 'public',
  ) {
    assertSchemaName(schema);
    this.table = pgTable(RATE_LIMIT_HITS_TABLE, schema);
  }

  async tryConsume(
    key: string,
    now: number,
    windowMs: number,
    max: number,
  ): Promise<RateLimitConsumeResult> {
    const cutoff = now - windowMs;
    const expiresAt = new Date(now + RATE_LIMIT_MAX_TRACKED_WINDOW_MS);
    const client = await this.pool.connect();

    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await client.query('BEGIN');
        try {
          const insertSql = pgSql`
            INSERT INTO ${this.table} (id, hits, expires_at)
            VALUES (${key}, ARRAY[]::bigint[], ${expiresAt})
            ON CONFLICT (id) DO NOTHING
          `.compile();
          await client.query(insertSql.text, insertSql.values);

          const selectSql = pgSql`
            SELECT hits FROM ${this.table} WHERE id = ${key} FOR UPDATE
          `.compile();
          const { rows } = await client.query<{ hits: Array<string | number> }>(
            selectSql.text,
            selectSql.values,
          );
          if (rows.length === 0) {
            await client.query('ROLLBACK');
            continue;
          }

          const recent = (rows[0]?.hits ?? [])
            .map((hit) => Number(hit))
            .filter((ts) => Number.isFinite(ts) && ts > cutoff);

          if (recent.length >= max) {
            await client.query('COMMIT');
            return { allowed: false, recent };
          }

          const next = [...recent, now];
          const updateSql = pgSql`
            UPDATE ${this.table}
            SET hits = ${next.map(Number)}::bigint[], expires_at = ${expiresAt}
            WHERE id = ${key}
          `.compile();
          await client.query(updateSql.text, updateSql.values);
          await client.query('COMMIT');
          return { allowed: true, recent: next };
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw error;
        }
      }
      throw new Error(
        'PostgresRateLimitHitStore could not lock rate-limit bucket',
      );
    } finally {
      client.release();
    }
  }
}
