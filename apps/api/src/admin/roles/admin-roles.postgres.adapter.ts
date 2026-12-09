import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  fromUtcIso,
  newObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import {
  AdminRolesPort,
  type AdminBuiltInRoleSeed,
  type AdminCustomRolePatch,
  type AdminNewCustomRole,
  type AdminRoleHolderCount,
  type AdminRoleLabelRow,
  type AdminRoleRow,
} from './admin-roles.port';

type PgRoleRow = {
  id: string;
  role_id: string;
  label: string;
  description: string;
  system: boolean;
  permissions: string[];
  created_at: string | null;
  updated_at: string | null;
};

type DecodedAdminRoleRow = AdminRoleRow & {
  _id: string;
  createdAt?: Date;
  updatedAt?: Date;
};

function decodeRoleRow(row: PgRoleRow): DecodedAdminRoleRow {
  const out: DecodedAdminRoleRow = {
    _id: row.id,
    roleId: row.role_id,
    label: row.label,
    description: row.description,
    system: row.system,
    permissions: [...row.permissions],
  };
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

const ROLE_COLUMNS = pgSql`
  id,
  role_id,
  label,
  description,
  system,
  permissions,
  ${utcCol('created_at')},
  ${utcCol('updated_at')}
`;

/**
 * `AdminRolesPort` on PostgreSQL (`admin_roles` migration `0052` +
 * `user_admins` migration `0019`).
 */
export class PostgresAdminRolesAdapter extends AdminRolesPort {
  private readonly connection: PgConnection;
  private readonly executor: PgQueryExecutor;
  private readonly rolesTable: ReturnType<typeof pgTable>;
  private readonly userAdminsTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.connection = connection;
    this.executor = toPgExecutor(connection);
    this.rolesTable = pgTable('admin_roles', schema);
    this.userAdminsTable = pgTable('user_admins', schema);
  }

  async upsertBuiltInRole(role: AdminBuiltInRoleSeed): Promise<void> {
    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date())!;
    const permissions = [...role.permissions];
    await this.executor.execute(pgSql`
      INSERT INTO ${this.rolesTable} (
        id, role_id, label, description, system, permissions, created_at, updated_at
      ) VALUES (
        ${id},
        ${role.roleId},
        ${role.label},
        ${role.description},
        true,
        ${permissions}::text[],
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (role_id) DO UPDATE SET
        label = EXCLUDED.label,
        description = EXCLUDED.description,
        system = true,
        permissions = EXCLUDED.permissions,
        updated_at = EXCLUDED.updated_at
    `);
  }

  async listRoles(): Promise<AdminRoleRow[]> {
    const rows = await this.executor.query<PgRoleRow>(pgSql`
      SELECT ${ROLE_COLUMNS}
      FROM ${this.rolesTable}
      ORDER BY role_id ASC
    `);
    return rows.map(decodeRoleRow);
  }

  async findCustomRole(roleId: string): Promise<AdminRoleRow | null> {
    const row = await this.executor.queryOne<PgRoleRow>(pgSql`
      SELECT ${ROLE_COLUMNS}
      FROM ${this.rolesTable}
      WHERE role_id = ${roleId}
        AND system = false
      LIMIT 1
    `);
    return row ? decodeRoleRow(row) : null;
  }

  async customRoleExists(roleId: string): Promise<boolean> {
    const row = await this.executor.queryOne<{ exists: number }>(pgSql`
      SELECT 1 AS exists
      FROM ${this.rolesTable}
      WHERE role_id = ${roleId}
        AND system = false
      LIMIT 1
    `);
    return row !== null;
  }

  async findRole(roleId: string): Promise<AdminRoleRow | null> {
    const row = await this.executor.queryOne<PgRoleRow>(pgSql`
      SELECT ${ROLE_COLUMNS}
      FROM ${this.rolesTable}
      WHERE role_id = ${roleId}
      LIMIT 1
    `);
    return row ? decodeRoleRow(row) : null;
  }

  async listRoleLabels(): Promise<AdminRoleLabelRow[]> {
    const rows = await this.executor.query<{
      id: string;
      role_id: string;
      label: string;
    }>(pgSql`
      SELECT id, role_id, label
      FROM ${this.rolesTable}
    `);
    return rows.map((row) => ({
      _id: row.id,
      roleId: row.role_id,
      label: row.label,
    })) as AdminRoleLabelRow[];
  }

  async roleIdTaken(roleId: string): Promise<boolean> {
    const row = await this.executor.queryOne<{ exists: number }>(pgSql`
      SELECT 1 AS exists
      FROM ${this.rolesTable}
      WHERE role_id = ${roleId}
      LIMIT 1
    `);
    return row !== null;
  }

  async insertCustomRole(
    role: AdminNewCustomRole,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = resolvePgExecutor(this.connection, tx);
    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date())!;
    const permissions = [...role.permissions];
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.rolesTable} (
          id, role_id, label, description, system, permissions, created_at, updated_at
        ) VALUES (
          ${id},
          ${role.roleId},
          ${role.label},
          ${role.description},
          false,
          ${permissions}::text[],
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async updateCustomRole(
    roleId: string,
    patch: AdminCustomRolePatch,
    tx: TransactionToken,
  ): Promise<AdminRoleRow | null> {
    const exec = resolvePgExecutor(this.connection, tx);
    const nowIso = toIsoParam(new Date())!;

    const labelFrag: PgSqlFragment =
      patch.label !== undefined ? pgSql`${patch.label}` : pgSql`label`;
    const descFrag: PgSqlFragment =
      patch.description !== undefined
        ? pgSql`${patch.description}`
        : pgSql`description`;
    const permsFrag: PgSqlFragment =
      patch.permissions !== undefined
        ? pgSql`${[...patch.permissions]}::text[]`
        : pgSql`permissions`;

    const row = await exec.queryOne<PgRoleRow>(pgSql`
      UPDATE ${this.rolesTable}
      SET
        label = ${labelFrag},
        description = ${descFrag},
        permissions = ${permsFrag},
        updated_at = ${nowIso}::timestamptz
      WHERE role_id = ${roleId}
        AND system = false
      RETURNING ${ROLE_COLUMNS}
    `);
    return row ? decodeRoleRow(row) : null;
  }

  async deleteCustomRole(
    roleId: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = resolvePgExecutor(this.connection, tx);
    const affected = await exec.execute(pgSql`
      DELETE FROM ${this.rolesTable}
      WHERE role_id = ${roleId}
        AND system = false
    `);
    return affected === 1;
  }

  async countHoldersByRole(): Promise<AdminRoleHolderCount[]> {
    const rows = await this.executor.query<{
      role: string | null;
      count: number;
    }>(pgSql`
      SELECT role, COUNT(*)::int AS count
      FROM ${this.userAdminsTable}
      GROUP BY role
    `);
    return rows.map((row) => ({ _id: row.role, count: row.count }));
  }
}
