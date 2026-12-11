import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  UserIdentityPort,
  type UserIdentityInsert,
  type UserIdentityListRow,
  type UserIdentityOwner,
  type UserIdentityRelease,
} from './user-identity.port';

function normalizeUserIdForQuery(
  userId: Types.ObjectId | string,
): string | null {
  if (userId instanceof Types.ObjectId) {
    return userId.toHexString().toLowerCase();
  }
  if (typeof userId === 'string' && /^[0-9a-f]{24}$/i.test(userId)) {
    return userId.toLowerCase();
  }
  return null;
}

/**
 * `UserIdentityPort` on PostgreSQL (`user_identities`, migration `0045`).
 */
@Injectable()
export class PostgresUserIdentityAdapter extends UserIdentityPort {
  private readonly executor: PgQueryExecutor;
  private readonly identitiesTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.executor = toPgExecutor(connection);
    this.identitiesTable = pgTable('user_identities', schema);
  }

  async findActive(
    provider: string,
    externalUserId: string,
  ): Promise<UserIdentityOwner | null> {
    const rows = await this.executor.query<{ user_id: string }>(
      pgSql`
        SELECT user_id
        FROM ${this.identitiesTable}
        WHERE provider = ${provider}
          AND external_user_id = ${externalUserId}
          AND released = false
        LIMIT 1
      `,
    );
    const row = rows[0];
    if (!row) return null;
    return { user_id: new Types.ObjectId(row.user_id) };
  }

  async insertActive(
    row: UserIdentityInsert,
  ): Promise<UserIdentityOwner | 'duplicate'> {
    const id = new Types.ObjectId().toHexString();
    const userIdHex = row.user_id.toHexString().toLowerCase();
    const nowIso = new Date().toISOString();
    const linkedAtIso = row.linked_at.toISOString();
    const verifiedBy = row.verified_by ? row.verified_by : null;
    const metadataJson = row.metadata ? JSON.stringify(row.metadata) : null;

    try {
      const inserted = await this.executor.query<{ user_id: string }>(
        pgSql`
          INSERT INTO ${this.identitiesTable} (
            id,
            user_id,
            provider,
            external_user_id,
            released,
            verified_by,
            metadata,
            linked_at,
            created_at,
            updated_at
          ) VALUES (
            ${id},
            ${userIdHex},
            ${row.provider},
            ${row.external_user_id},
            false,
            ${verifiedBy},
            ${metadataJson}::jsonb,
            ${linkedAtIso}::timestamptz,
            ${nowIso}::timestamptz,
            ${nowIso}::timestamptz
          )
          RETURNING user_id
        `,
      );
      return { user_id: new Types.ObjectId(inserted[0].user_id) };
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async releaseActive(input: UserIdentityRelease): Promise<void> {
    const userIdHex = input.user_id.toHexString().toLowerCase();
    const releasedAtIso = input.released_at.toISOString();
    const nowIso = new Date().toISOString();

    await this.executor.query(
      pgSql`
        UPDATE ${this.identitiesTable}
        SET released = true,
            released_at = ${releasedAtIso}::timestamptz,
            updated_at = ${nowIso}::timestamptz
        WHERE user_id = ${userIdHex}
          AND provider = ${input.provider}
          AND external_user_id = ${input.external_user_id}
          AND released = false
      `,
    );
  }

  async listForUser(
    userId: Types.ObjectId | string,
    includeReleased: boolean,
  ): Promise<UserIdentityListRow[]> {
    const userIdHex = normalizeUserIdForQuery(userId);
    if (!userIdHex) return [];

    const rows = await this.executor.query<{
      provider: string;
      external_user_id: string;
    }>(
      includeReleased
        ? pgSql`
            SELECT provider, external_user_id
            FROM ${this.identitiesTable}
            WHERE user_id = ${userIdHex}
            ORDER BY provider COLLATE "C" ASC, external_user_id COLLATE "C" ASC
          `
        : pgSql`
            SELECT provider, external_user_id
            FROM ${this.identitiesTable}
            WHERE user_id = ${userIdHex}
              AND released = false
            ORDER BY provider COLLATE "C" ASC, external_user_id COLLATE "C" ASC
          `,
    );

    return rows.map((r) => ({
      provider: r.provider,
      external_user_id: r.external_user_id,
    }));
  }

  async purgeForUser(userId: Types.ObjectId): Promise<number> {
    const userIdHex = userId.toHexString().toLowerCase();
    const deleted = await this.executor.query<{ id: string }>(
      pgSql`
        DELETE FROM ${this.identitiesTable}
        WHERE user_id = ${userIdHex}
        RETURNING id
      `,
    );
    return deleted.length;
  }
}
