import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  toIsoParam,
  utcCol,
} from './admin-b2-pg.helpers';
import {
  AdminInvitePort,
  type AdminInviteAdminRow,
  type AdminInviteCreated,
  type AdminInviteLeaseHeld,
  type AdminInviteLeaseRequest,
  type AdminInviteStateRow,
  type AdminInviteTokenRow,
  type AdminPasswordWrite,
  type AdminResetTokenRow,
  type NewInviteToken,
  type NewInvitedAdmin,
  type NewResetToken,
} from './admin-invite.port';
import type { AdminGeoScope } from './scope/admin-geo-scope';

type InviteStateDbRow = {
  email: string;
  active_token_hash: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
};

type LiveInviteTokenDbRow = {
  id: string;
  email: string;
  role: string | null;
  scope: unknown;
};

type ResetTokenDbRow = {
  id: string;
  email: string;
  admin_id: string | null;
  session_version: number | null;
  used_at: string | null;
};

function mapStateRow(row: InviteStateDbRow): AdminInviteStateRow {
  return {
    email: row.email,
    activeTokenHash: row.active_token_hash ?? null,
    leaseOwner: row.lease_owner ?? null,
    leaseExpiresAt: fromUtcIso(row.lease_expires_at) ?? null,
  };
}

function txExecutor(connection: PgConnection, tx: TransactionToken) {
  if (!tx) {
    throw new Error('TransactionToken is required');
  }
  return resolvePgExecutor(connection, tx);
}

/**
 * Direct-`pg` Postgres implementation of {@link AdminInvitePort} backed by
 * `user_admins` (`0019` + `0043`), `admin_tokens`, and `admin_invite_states`
 * (`0053_admin_session_invite_credit_merge_sub_shoplink_tables.sql`).
 */
export class PostgresAdminInviteAdapter extends AdminInvitePort {
  private readonly userAdminsTable;
  private readonly tokensTable;
  private readonly statesTable;
  private readonly connection: PgConnection;
  private readonly exec: PgQueryExecutor;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.userAdminsTable = pgTable('user_admins', schema);
    this.tokensTable = pgTable('admin_tokens', schema);
    this.statesTable = pgTable('admin_invite_states', schema);
    this.exec = toPgExecutor(connection);
  }

  async findAdminByEmail(email: string): Promise<AdminInviteAdminRow | null> {
    const row = await this.exec.queryOne<{
      id: string;
      session_version: string | number | null;
    }>(pgSql`
      SELECT id, session_version
      FROM ${this.userAdminsTable}
      WHERE lower(email) = lower(${email})
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: row.id,
      session_version:
        row.session_version === null ? 0 : Number(row.session_version),
    };
  }

  async createAdmin(admin: NewInvitedAdmin): Promise<AdminInviteCreated> {
    const id = newObjectIdHex();
    const now = toIsoParam(new Date());
    const roleStoredNull = admin.role === null ? true : null;
    const roleValue = admin.role === undefined ? 'viewer' : admin.role;
    const scope: AdminGeoScope = admin.scope;
    const regionIds = scope.kind === 'region' ? (scope.regionIds ?? []) : null;
    const countryCodes =
      scope.kind === 'country' ? (scope.countryCodes ?? []) : null;

    await this.exec.execute(pgSql`
      INSERT INTO ${this.userAdminsTable} (
        id, username, email, password, role, role_stored_null,
        session_version, session_version_stored_null,
        scope_kind, scope_region_ids, scope_country_codes,
        created_at, updated_at
      )
      VALUES (
        ${id},
        ${admin.username},
        ${admin.email},
        ${admin.password},
        ${roleValue},
        ${roleStoredNull},
        0,
        NULL,
        ${scope.kind},
        ${regionIds}::text[],
        ${countryCodes}::text[],
        ${now}::timestamptz,
        ${now}::timestamptz
      )
    `);
    return { _id: id };
  }

  async resetAdminPassword(
    write: Readonly<{
      adminId: string;
      sessionVersion: number;
      passwordHash: string;
    }>,
    tx: TransactionToken,
  ): Promise<AdminPasswordWrite> {
    const exec = txExecutor(this.connection, tx);
    const adminId = requireObjectIdHex(write.adminId, 'adminId');
    if (
      typeof write.sessionVersion !== 'number' ||
      !Number.isInteger(write.sessionVersion) ||
      write.sessionVersion < 0
    ) {
      return { matchedCount: 0 };
    }
    const now = toIsoParam(new Date());
    const versionWhere =
      write.sessionVersion === 0
        ? pgSql`(session_version = 0 OR (session_version IS NULL AND session_version_stored_null IS DISTINCT FROM true))`
        : pgSql`session_version = ${write.sessionVersion}::bigint`;

    const matchedCount = await exec.execute(pgSql`
      UPDATE ${this.userAdminsTable}
      SET password = ${write.passwordHash},
          session_version = COALESCE(session_version, 0) + 1,
          session_version_stored_null = NULL,
          updated_at = ${now}::timestamptz
      WHERE id = ${adminId}
        AND ${versionWhere}
    `);
    return { matchedCount };
  }

  async acquireInviteLease(
    request: AdminInviteLeaseRequest,
  ): Promise<AdminInviteStateRow | AdminInviteLeaseHeld | null> {
    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date());
    const nowCheckIso = toIsoParam(request.now);
    const leaseExpiresIso = toIsoParam(request.leaseExpiresAt);

    const row = await this.exec.queryOne<InviteStateDbRow>(pgSql`
      INSERT INTO ${this.statesTable} (
        id, email, active_token_hash, lease_owner, lease_expires_at, created_at, updated_at
      )
      VALUES (
        ${id},
        ${request.email},
        NULL,
        ${request.leaseOwner},
        ${leaseExpiresIso}::timestamptz,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (email) DO UPDATE
        SET lease_owner = EXCLUDED.lease_owner,
            lease_expires_at = EXCLUDED.lease_expires_at,
            updated_at = EXCLUDED.updated_at
      WHERE ${this.statesTable}.lease_owner IS NULL
         OR ${this.statesTable}.lease_expires_at IS NULL
         OR ${this.statesTable}.lease_expires_at <= ${nowCheckIso}::timestamptz
      RETURNING
        email,
        active_token_hash,
        lease_owner,
        ${utcCol('lease_expires_at')}
    `);
    if (!row) return 'held';
    return mapStateRow(row);
  }

  async releaseInviteLease(email: string, leaseOwner: string): Promise<void> {
    const nowIso = toIsoParam(new Date());
    await this.exec.execute(pgSql`
      UPDATE ${this.statesTable}
      SET lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = ${nowIso}::timestamptz
      WHERE email = ${email}
        AND lease_owner = ${leaseOwner}
    `);
  }

  async promoteInviteToken(
    promotion: Readonly<{
      email: string;
      leaseOwner: string;
      tokenHash: string;
    }>,
  ): Promise<AdminInviteStateRow | null> {
    const nowIso = toIsoParam(new Date());
    const row = await this.exec.queryOne<InviteStateDbRow>(pgSql`
      UPDATE ${this.statesTable}
      SET active_token_hash = ${promotion.tokenHash},
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = ${nowIso}::timestamptz
      WHERE email = ${promotion.email}
        AND lease_owner = ${promotion.leaseOwner}
      RETURNING
        email,
        active_token_hash,
        lease_owner,
        ${utcCol('lease_expires_at')}
    `);
    return row ? mapStateRow(row) : null;
  }

  async findInviteState(email: string): Promise<AdminInviteStateRow | null> {
    const row = await this.exec.queryOne<InviteStateDbRow>(pgSql`
      SELECT
        email,
        active_token_hash,
        lease_owner,
        ${utcCol('lease_expires_at')}
      FROM ${this.statesTable}
      WHERE email = ${email}
      LIMIT 1
    `);
    return row ? mapStateRow(row) : null;
  }

  async createInviteToken(token: NewInviteToken): Promise<AdminInviteCreated> {
    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date());
    await this.exec.execute(pgSql`
      INSERT INTO ${this.tokensTable} (
        id, email, token_hash, purpose, role, scope, expires_at, used_at, created_at, updated_at
      )
      VALUES (
        ${id},
        ${token.email},
        ${token.tokenHash},
        'invite',
        ${token.role},
        ${JSON.stringify(token.scope)}::jsonb,
        ${toIsoParam(token.expiresAt)}::timestamptz,
        NULL,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
    `);
    return { _id: id };
  }

  async deleteTokenById(id: string): Promise<void> {
    const normalizedId = requireObjectIdHex(id, 'tokenId');
    await this.exec.execute(pgSql`
      DELETE FROM ${this.tokensTable}
      WHERE id = ${normalizedId}
    `);
  }

  async retireInviteTokens(
    retire: Readonly<{ email: string; tokenHash: string }>,
  ): Promise<void> {
    await this.exec.execute(pgSql`
      DELETE FROM ${this.tokensTable}
      WHERE purpose = 'invite'
        AND lower(email) = lower(${retire.email})
        AND token_hash = ${retire.tokenHash}
    `);
  }

  async findLiveInviteToken(
    lookup: Readonly<{ tokenHash: string; now: Date }>,
  ): Promise<AdminInviteTokenRow | null> {
    const row = await this.exec.queryOne<LiveInviteTokenDbRow>(pgSql`
      SELECT id, email, role, scope
      FROM ${this.tokensTable}
      WHERE token_hash = ${lookup.tokenHash}
        AND purpose = 'invite'
        AND used_at IS NULL
        AND expires_at > ${toIsoParam(lookup.now)}::timestamptz
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: row.id,
      email: row.email,
      role: row.role === null ? undefined : row.role,
      scope: row.scope === null ? undefined : row.scope,
    };
  }

  async markTokenUsed(
    used: Readonly<{ id: string; usedAt: Date }>,
  ): Promise<void> {
    const id = requireObjectIdHex(used.id, 'tokenId');
    const nowIso = toIsoParam(new Date());
    await this.exec.execute(pgSql`
      UPDATE ${this.tokensTable}
      SET used_at = ${toIsoParam(used.usedAt)}::timestamptz,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
    `);
  }

  async clearResetTokens(
    clear: Readonly<{ adminId: string; email: string }>,
  ): Promise<void> {
    const adminId = requireObjectIdHex(clear.adminId, 'adminId');
    await this.exec.execute(pgSql`
      DELETE FROM ${this.tokensTable}
      WHERE purpose = 'reset'
        AND (admin_id = ${adminId} OR email = ${clear.email})
    `);
  }

  async createResetToken(token: NewResetToken): Promise<AdminInviteCreated> {
    const id = newObjectIdHex();
    const adminId = requireObjectIdHex(token.adminId, 'adminId');
    const nowIso = toIsoParam(new Date());
    await this.exec.execute(pgSql`
      INSERT INTO ${this.tokensTable} (
        id, email, token_hash, purpose, admin_id, session_version, role, expires_at, used_at, created_at, updated_at
      )
      VALUES (
        ${id},
        ${token.email},
        ${token.tokenHash},
        'reset',
        ${adminId},
        ${token.sessionVersion},
        NULL,
        ${toIsoParam(token.expiresAt)}::timestamptz,
        NULL,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
    `);
    return { _id: id };
  }

  async consumeResetToken(
    consume: Readonly<{
      tokenHash: string;
      email: string;
      notExpiredAt: Date;
      usedAt: Date;
    }>,
    tx: TransactionToken,
  ): Promise<AdminResetTokenRow | null> {
    const exec = txExecutor(this.connection, tx);
    const nowIso = toIsoParam(new Date());
    const usedAtIso = toIsoParam(consume.usedAt);
    const notExpiredIso = toIsoParam(consume.notExpiredAt);

    const row = await exec.queryOne<ResetTokenDbRow>(pgSql`
      UPDATE ${this.tokensTable}
      SET used_at = ${usedAtIso}::timestamptz,
          updated_at = ${nowIso}::timestamptz
      WHERE ${pgRaw('id')} = (
        SELECT ${pgRaw('id')}
        FROM ${this.tokensTable}
        WHERE token_hash = ${consume.tokenHash}
          AND purpose = 'reset'
          AND email = ${consume.email}
          AND used_at IS NULL
          AND expires_at > ${notExpiredIso}::timestamptz
        LIMIT 1
        FOR UPDATE
      )
      RETURNING
        id,
        email,
        admin_id,
        session_version,
        ${utcCol('used_at')}
    `);
    if (!row) return null;
    return {
      _id: row.id,
      email: row.email,
      adminId: row.admin_id ?? undefined,
      sessionVersion:
        row.session_version === null ? undefined : Number(row.session_version),
      usedAt: fromUtcIso(row.used_at) ?? null,
    };
  }
}
