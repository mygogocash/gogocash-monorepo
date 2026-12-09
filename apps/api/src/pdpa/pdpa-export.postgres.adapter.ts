import { randomBytes } from 'node:crypto';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  PdpaExportPort,
  type CountedExportRequest,
  type ExportRequestInsert,
  type ExportSlotClaim,
} from './pdpa-export.port';

const DATA_EXPORT_CLAIMS_TABLE = pgTable('data_export_claims');
const DATA_EXPORT_REQUESTS_TABLE = pgTable('data_export_requests');

const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

function normalizeObjectId(id: string, label: string): string {
  if (!OBJECT_ID_HEX_REGEX.test(id)) {
    throw new Error(`${label} must be a 24-character hex id.`);
  }
  return id.toLowerCase();
}

/**
 * `PdpaExportPort` on PostgreSQL (`data_export_claims` 0045,
 * `data_export_requests` 0049).
 */
export class PostgresPdpaExportAdapter extends PdpaExportPort {
  private readonly pg: PgQueryExecutor;

  constructor(pool: PgConnection) {
    super();
    this.pg = toPgExecutor(pool);
  }

  async claimSlot(input: ExportSlotClaim): Promise<'claimed' | 'held'> {
    const memberId = normalizeObjectId(input.memberId, 'memberId');
    const claimed = await this.pg.queryOne<{ id: string }>(
      pgSql`
        INSERT INTO ${DATA_EXPORT_CLAIMS_TABLE} (
          id,
          claimed_at,
          token
        ) VALUES (
          ${memberId},
          ${input.now},
          ${input.token}
        )
        ON CONFLICT (id) DO UPDATE
          SET claimed_at = EXCLUDED.claimed_at,
              token = EXCLUDED.token
          WHERE ${DATA_EXPORT_CLAIMS_TABLE}.claimed_at < ${input.staleBefore}
        RETURNING id
      `,
    );
    return claimed ? 'claimed' : 'held';
  }

  async releaseSlot(memberId: string, token: string): Promise<void> {
    const normalizedMemberId = normalizeObjectId(memberId, 'memberId');
    await this.pg.execute(
      pgSql`
        DELETE FROM ${DATA_EXPORT_CLAIMS_TABLE}
        WHERE id = ${normalizedMemberId}
          AND token = ${token}
      `,
    );
  }

  async insertRequest(row: ExportRequestInsert): Promise<{ id: string }> {
    const id = newHexId();
    const userId = normalizeObjectId(row.userId, 'userId');
    const now = new Date();
    const delivery = row.status === 'sent' ? row.delivery : null;
    const mayHaveBeenDelivered =
      row.status === 'failed' ? row.mayHaveBeenDelivered : null;

    const inserted = await this.pg.queryOne<{ id: string }>(
      pgSql`
        INSERT INTO ${DATA_EXPORT_REQUESTS_TABLE} (
          id,
          user_id,
          requested_at,
          delivery,
          status,
          size_bytes,
          may_have_been_delivered,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${userId},
          ${row.requestedAt},
          ${delivery},
          ${row.status},
          ${row.sizeBytes},
          ${mayHaveBeenDelivered},
          ${now},
          ${now}
        )
        RETURNING id
      `,
    );
    if (!inserted) {
      throw new Error('Failed to insert data export request.');
    }
    return { id: inserted.id };
  }

  async findLatestCounted(
    userId: string,
    since: Date,
  ): Promise<CountedExportRequest | null> {
    const normalizedUserId = normalizeObjectId(userId, 'userId');
    const recent = await this.pg.queryOne<{
      status: string;
      may_have_been_delivered: boolean | null;
    }>(
      pgSql`
        SELECT status, may_have_been_delivered
        FROM ${DATA_EXPORT_REQUESTS_TABLE}
        WHERE user_id = ${normalizedUserId}
          AND requested_at >= ${since}
          AND (status = 'sent' OR may_have_been_delivered = true)
        ORDER BY requested_at DESC, id DESC
        LIMIT 1
      `,
    );
    if (!recent) {
      return null;
    }
    const answer: CountedExportRequest = { status: String(recent.status) };
    if (typeof recent.may_have_been_delivered === 'boolean') {
      answer.mayHaveBeenDelivered = recent.may_have_been_delivered;
    }
    return answer;
  }
}
