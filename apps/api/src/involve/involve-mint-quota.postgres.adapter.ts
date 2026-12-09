import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

import {
  InvolveMintQuotaPort,
  type InvolveMintQuotaBrandCountRow,
  type InvolveMintQuotaWindowRow,
} from './involve-mint-quota.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

function toMemberObjectId(id: string): Types.ObjectId {
  return OBJECT_ID_HEX.test(id)
    ? new Types.ObjectId(id.toLowerCase())
    : (id as unknown as Types.ObjectId);
}

/**
 * `InvolveMintQuotaPort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * backed by `deeplinks` (`0027_deeplinks.sql`).
 */
export class PostgresInvolveMintQuotaAdapter extends InvolveMintQuotaPort {
  private readonly db: PgQueryExecutor;
  private readonly deeplinksTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.db = toPgExecutor(connection);
  }

  async listWindowMints(since: Date): Promise<InvolveMintQuotaWindowRow[]> {
    const sinceIso = since.toISOString();
    const rows = await this.db.query<{ user_id: string | null }>(pgSql`
      SELECT user_id
      FROM ${this.deeplinksTable}
      WHERE (source_kind IS DISTINCT FROM 'string' OR source IS DISTINCT FROM ${XTRA_CLICK_SOURCE})
        AND created_at >= ${sinceIso}::timestamptz
    `);
    return rows.map((row) => ({
      user_id:
        row.user_id !== null && OBJECT_ID_HEX.test(row.user_id)
          ? new Types.ObjectId(row.user_id)
          : row.user_id,
    }));
  }

  async aggregateBrandCountsPerMember(): Promise<
    InvolveMintQuotaBrandCountRow[]
  > {
    const rows = await this.db.query<{ user_id: string; n: number }>(pgSql`
      SELECT user_id, COUNT(DISTINCT merchant_id)::int AS n
      FROM ${this.deeplinksTable}
      WHERE (source_kind IS DISTINCT FROM 'string' OR source IS DISTINCT FROM ${XTRA_CLICK_SOURCE})
        AND user_id IS NOT NULL
      GROUP BY user_id
    `);
    return rows.map((row) => ({
      _id: toMemberObjectId(row.user_id),
      n: Number(row.n),
    }));
  }

  async distinctMerchantsForMember(userId: string): Promise<unknown[]> {
    if (!OBJECT_ID_HEX.test(userId)) {
      throw new Error(`Invalid userId for involve mint quota: ${userId}`);
    }
    const uid = userId.toLowerCase();
    const rows = await this.db.query<{ merchant_id: string }>(pgSql`
      SELECT DISTINCT ${pgRaw('merchant_id::text AS merchant_id')}
      FROM ${this.deeplinksTable}
      WHERE user_id = ${uid}
        AND user_id_kind = 'objectid'
        AND (source_kind IS DISTINCT FROM 'string' OR source IS DISTINCT FROM ${XTRA_CLICK_SOURCE})
        AND merchant_id IS NOT NULL
    `);
    return rows.map((row) => Number(row.merchant_id));
  }
}
