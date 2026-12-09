import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import {
  AdminSessionPort,
  type AdminChainAdoption,
  type AdminChainRotation,
  type AdminChainStart,
  type AdminChainTombstone,
  type AdminRefreshChainRow,
  type AdminSessionAdminRow,
  type AdminSessionVersionWrite,
} from './admin-session.port';
import type { AdminSessionChannel } from './admin-session.service';

type UserAdminRow = {
  id: string;
  email: string | null;
  username: string | null;
  role: string | null;
  role_stored_null: boolean | null;
  session_version: string | number | null;
  session_version_stored_null: boolean | null;
};

type RefreshChainDbRow = {
  admin_id: string;
  chain_id: string;
  session_channel: AdminSessionChannel;
  current_jti: string;
  revoked_at: string | null;
  expires_at: string | null;
};

function mapChainRow(row: RefreshChainDbRow): AdminRefreshChainRow {
  const expiresAt = fromUtcIso(row.expires_at);
  if (!expiresAt) {
    throw new Error('admin_refresh_chains.expires_at missing');
  }
  return {
    admin_id: row.admin_id,
    chain_id: row.chain_id,
    session_channel: row.session_channel,
    current_jti: row.current_jti,
    revoked_at: fromUtcIso(row.revoked_at) ?? null,
    expires_at: expiresAt,
  };
}

/**
 * Direct-`pg` Postgres implementation of {@link AdminSessionPort} backed by
 * `user_admins` (`0019_user_admins.sql` + `0043`) and `admin_refresh_chains`
 * (`0053_admin_session_invite_credit_merge_sub_shoplink_tables.sql`).
 */
export class PostgresAdminSessionAdapter extends AdminSessionPort {
  private readonly userAdminsTable;
  private readonly chainsTable;
  private readonly exec: PgQueryExecutor;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.userAdminsTable = pgTable('user_admins', schema);
    this.chainsTable = pgTable('admin_refresh_chains', schema);
    this.exec = toPgExecutor(connection);
  }

  async findAdminById(adminId: string): Promise<AdminSessionAdminRow | null> {
    const id = requireObjectIdHex(adminId, 'adminId');
    const row = await this.exec.queryOne<UserAdminRow>(pgSql`
      SELECT id, email, username, role, role_stored_null, session_version, session_version_stored_null
      FROM ${this.userAdminsTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    if (!row) return null;

    const result: Record<string, unknown> = { _id: row.id };
    if (row.email !== null) result.email = row.email;
    if (row.username !== null) result.username = row.username;
    if (row.role !== null) {
      result.role = row.role;
    } else if (row.role_stored_null === true) {
      result.role = null;
    }
    if (row.session_version !== null) {
      result.session_version = Number(row.session_version);
    } else if (row.session_version_stored_null === true) {
      result.session_version = null;
    }
    return result as AdminSessionAdminRow;
  }

  async bumpSessionVersion(
    adminId: string,
    presentedVersion: number,
  ): Promise<AdminSessionVersionWrite> {
    const id = requireObjectIdHex(adminId, 'adminId');
    if (
      typeof presentedVersion !== 'number' ||
      !Number.isInteger(presentedVersion) ||
      presentedVersion < 0
    ) {
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    }
    const now = toIsoParam(new Date());
    const versionWhere =
      presentedVersion === 0
        ? pgSql`(session_version = 0 OR (session_version IS NULL AND session_version_stored_null IS DISTINCT FROM true))`
        : pgSql`session_version = ${presentedVersion}::bigint`;
    const modifiedCount = await this.exec.execute(pgSql`
      UPDATE ${this.userAdminsTable}
      SET session_version = COALESCE(session_version, 0) + 1,
          session_version_stored_null = NULL,
          updated_at = ${now}::timestamptz
      WHERE id = ${id}
        AND ${versionWhere}
    `);
    return {
      acknowledged: true,
      matchedCount: modifiedCount,
      modifiedCount,
    };
  }

  async startChain(chain: AdminChainStart): Promise<void> {
    const adminId = requireObjectIdHex(chain.adminId, 'adminId');
    const id = newObjectIdHex();
    const now = toIsoParam(new Date());
    await this.exec.execute(pgSql`
      INSERT INTO ${this.chainsTable} (
        id, admin_id, chain_id, session_channel, current_jti, revoked_at, expires_at, created_at, updated_at
      )
      VALUES (
        ${id},
        ${adminId},
        ${chain.chainId},
        ${chain.channel},
        ${chain.currentJti},
        NULL,
        ${toIsoParam(chain.expiresAt)}::timestamptz,
        ${now}::timestamptz,
        ${now}::timestamptz
      )
    `);
  }

  async adoptChain(chain: AdminChainStart): Promise<AdminChainAdoption> {
    const adminId = requireObjectIdHex(chain.adminId, 'adminId');
    const id = newObjectIdHex();
    const now = toIsoParam(new Date());
    const inserted = await this.exec.queryOne<{ id: string }>(pgSql`
      INSERT INTO ${this.chainsTable} (
        id, admin_id, chain_id, session_channel, current_jti, revoked_at, expires_at, created_at, updated_at
      )
      VALUES (
        ${id},
        ${adminId},
        ${chain.chainId},
        ${chain.channel},
        ${chain.currentJti},
        NULL,
        ${toIsoParam(chain.expiresAt)}::timestamptz,
        ${now}::timestamptz,
        ${now}::timestamptz
      )
      ON CONFLICT (chain_id) DO NOTHING
      RETURNING id
    `);
    return inserted ? 'adopted' : 'already_exists';
  }

  async rotateChain(
    rotation: AdminChainRotation,
  ): Promise<AdminRefreshChainRow | null> {
    const adminId = requireObjectIdHex(rotation.adminId, 'adminId');
    const now = toIsoParam(new Date());
    const previous = await this.exec.queryOne<RefreshChainDbRow>(pgSql`
      WITH target AS (
        SELECT id, admin_id, chain_id, session_channel, current_jti, revoked_at, expires_at
        FROM ${this.chainsTable}
        WHERE chain_id = ${rotation.chainId}
          AND admin_id = ${adminId}
          AND session_channel = ${rotation.channel}
          AND revoked_at IS NULL
        FOR UPDATE
      ),
      updated AS (
        UPDATE ${this.chainsTable} AS ${pgRaw('c')}
        SET current_jti = CASE
              WHEN target.current_jti = ${rotation.presentedJti}
                THEN ${rotation.nextJti}
              ELSE ${pgRaw('c.current_jti')}
            END,
            expires_at = CASE
              WHEN target.current_jti = ${rotation.presentedJti}
                THEN ${toIsoParam(rotation.nextExpiresAt)}::timestamptz
              ELSE ${pgRaw('c.expires_at')}
            END,
            revoked_at = CASE
              WHEN target.current_jti = ${rotation.presentedJti}
                THEN ${pgRaw('c.revoked_at')}
              ELSE ${toIsoParam(rotation.revokedAt)}::timestamptz
            END,
            updated_at = ${now}::timestamptz
        FROM target
        WHERE ${pgRaw('c.id')} = target.id
      )
      SELECT
        admin_id,
        chain_id,
        session_channel,
        current_jti,
        ${utcCol('revoked_at')},
        ${utcCol('expires_at')}
      FROM target
    `);
    return previous ? mapChainRow(previous) : null;
  }

  async revokeChain(tombstone: AdminChainTombstone): Promise<void> {
    const adminId = requireObjectIdHex(tombstone.adminId, 'adminId');
    const id = newObjectIdHex();
    const now = toIsoParam(new Date());
    const revokedAt = toIsoParam(tombstone.revokedAt);
    const expiresAt = toIsoParam(tombstone.expiresAt);
    const updated = await this.exec.queryOne<{ id: string }>(pgSql`
      INSERT INTO ${this.chainsTable} (
        id, admin_id, chain_id, session_channel, current_jti, revoked_at, expires_at, created_at, updated_at
      )
      VALUES (
        ${id},
        ${adminId},
        ${tombstone.chainId},
        ${tombstone.channel},
        ${tombstone.presentedJti},
        ${revokedAt}::timestamptz,
        ${expiresAt}::timestamptz,
        ${now}::timestamptz,
        ${now}::timestamptz
      )
      ON CONFLICT (chain_id) DO UPDATE
        SET revoked_at = EXCLUDED.revoked_at,
            updated_at = EXCLUDED.updated_at
      WHERE ${this.chainsTable}.admin_id = EXCLUDED.admin_id
        AND ${this.chainsTable}.session_channel = EXCLUDED.session_channel
      RETURNING id
    `);
    if (!updated) {
      throw new Error(
        `Admin refresh chain ${tombstone.chainId} belongs to another admin or channel`,
      );
    }
  }
}
