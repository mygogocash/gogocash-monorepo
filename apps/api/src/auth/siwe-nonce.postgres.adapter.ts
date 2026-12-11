import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  SiweNoncePort,
  type SiweProofNonceIssue,
  type SiweProofNonceSpend,
  type SiweSignInNonceIssue,
  type SiweSignInNonceSpend,
} from './siwe-nonce.port';

const TABLE_NAME = 'siwe_nonces';

/**
 * `SiweNoncePort` on PostgreSQL (`siwe_nonces`, migration
 * `0049_auth_partner_and_pdpa_tables.sql`). Separates sign-in nonces (null
 * `user_id` and `purpose`) from proof nonces (`user_id` + `purpose`), consuming
 * each with an atomic single-statement `DELETE ... RETURNING id`.
 */
@Injectable()
export class PostgresSiweNonceAdapter extends SiweNoncePort {
  private readonly poolExecutor: PgPoolExecutor;
  private readonly table;

  constructor(pool: Pool, schema?: string) {
    super();
    this.poolExecutor = toPgPoolExecutor(pool);
    this.table = pgTable(TABLE_NAME, schema);
  }

  async issueSignIn(issue: SiweSignInNonceIssue): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      INSERT INTO ${this.table} (
        id, nonce, address, created_at, updated_at
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${issue.nonce},
        ${issue.address},
        now(),
        now()
      )
    `);
  }

  async issueProof(issue: SiweProofNonceIssue): Promise<void> {
    await this.poolExecutor.execute(pgSql`
      INSERT INTO ${this.table} (
        id, nonce, address, user_id, purpose, created_at, updated_at
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${issue.nonce},
        ${issue.address},
        ${issue.userId},
        ${issue.purpose},
        now(),
        now()
      )
    `);
  }

  async spendSignIn(spend: SiweSignInNonceSpend): Promise<boolean> {
    const row = await this.poolExecutor.queryOne<{ id: string }>(pgSql`
      DELETE FROM ${this.table}
      WHERE nonce = ${spend.nonce}
        AND address = ${spend.address.toLowerCase()}
        AND created_at >= ${spend.notBefore.toISOString()}::timestamptz
        AND purpose IS NULL
        AND user_id IS NULL
      RETURNING id
    `);
    return row !== null;
  }

  async spendProof(spend: SiweProofNonceSpend): Promise<boolean> {
    const row = await this.poolExecutor.queryOne<{ id: string }>(pgSql`
      DELETE FROM ${this.table}
      WHERE nonce = ${spend.nonce}
        AND address = ${spend.address}
        AND user_id = ${spend.userId}
        AND purpose = ${spend.purpose}
        AND created_at >= ${spend.notBefore.toISOString()}::timestamptz
      RETURNING id
    `);
    return row !== null;
  }
}
