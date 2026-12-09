import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  TelegramAuthReplayPort,
  type TelegramAuthReplayRedeem,
  type TelegramAuthReplayRedemption,
} from './telegram-auth-replay.port';

const TABLE_NAME = 'telegram_auth_replays';

/**
 * `TelegramAuthReplayPort` on PostgreSQL (`telegram_auth_replays`, migration
 * `0049_auth_partner_and_pdpa_tables.sql`). Single atomic `INSERT ... ON
 * CONFLICT (signature_digest) DO NOTHING RETURNING id`, also treating any
 * `23505` unique violation as `'replayed'`.
 */
@Injectable()
export class PostgresTelegramAuthReplayAdapter extends TelegramAuthReplayPort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly table;

  constructor(pool: Pool, schema?: string) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.table = pgTable(TABLE_NAME, schema);
  }

  async redeemOnce(
    redemption: TelegramAuthReplayRedeem,
  ): Promise<TelegramAuthReplayRedemption> {
    try {
      const inserted = await this.poolExecutor.queryOne<{ id: string }>(pgSql`
        INSERT INTO ${this.table} (
          id, signature_digest, expires_at, created_at, updated_at
        ) VALUES (
          ${new Types.ObjectId().toHexString()},
          ${redemption.digest},
          ${redemption.expiresAt.toISOString()}::timestamptz,
          now(),
          now()
        )
        ON CONFLICT (signature_digest) DO NOTHING
        RETURNING id
      `);
      return inserted ? 'first' : 'replayed';
    } catch (error: unknown) {
      if (isPgUniqueViolation(error)) {
        return 'replayed';
      }
      throw error;
    }
  }
}
