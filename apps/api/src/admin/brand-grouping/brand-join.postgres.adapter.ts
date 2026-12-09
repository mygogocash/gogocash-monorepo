import type { AdminV2BrandMatchPartner } from '@gogocash/contracts';

import {
  pgJoin,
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
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import {
  BrandJoinPort,
  type BrandRow,
  type JoinActorRow,
  type JoinRow,
  type NewJoin,
  type ProgramAsRead,
  type ProgramRow,
  type ProgramStatus,
} from './brand-join.port';
import type { BrandJoinProgramBefore } from './brand-join.schema';

type PgJoinRow = {
  id: string;
  request_id: string;
  payload_hash: string;
  partner: AdminV2BrandMatchPartner;
  campaign_id: string;
  program_id: string;
  brand_id: string;
  brand_name: string;
  countries: string[];
  program_before: BrandJoinProgramBefore;
  status: JoinRow['status'];
  joined_by: JoinActorRow;
  joined_at: string;
  undone_by: JoinActorRow | null;
  undone_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

const JOIN_COLUMNS = pgSql`
  id,
  request_id,
  payload_hash,
  partner,
  campaign_id,
  program_id,
  brand_id,
  brand_name,
  countries,
  program_before,
  status,
  joined_by,
  ${utcCol('joined_at')},
  undone_by,
  ${utcCol('undone_at')},
  ${utcCol('created_at')},
  ${utcCol('updated_at')}
`;

function decodeJoinRow(row: PgJoinRow): JoinRow {
  const out: Record<string, unknown> = {
    _id: row.id,
    request_id: row.request_id,
    payload_hash: row.payload_hash,
    partner: row.partner,
    campaign_id: row.campaign_id,
    program_id: row.program_id,
    brand_id: row.brand_id,
    brand_name: row.brand_name,
    countries: [...row.countries],
    program_before: row.program_before,
    status: row.status,
    joined_by: row.joined_by,
    joined_at: fromUtcIso(row.joined_at)!,
  };
  if (row.undone_by !== null) out.undone_by = row.undone_by;
  const undoneAt = fromUtcIso(row.undone_at);
  if (undoneAt !== undefined) out.undone_at = undoneAt;
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out as JoinRow;
}

function decodeOfferProjection(row: Record<string, unknown>): ProgramRow {
  const out: Record<string, unknown> = { _id: row.id };
  for (const [col, val] of Object.entries(row)) {
    if (col === 'id' || val === null || val === undefined) continue;
    if (col === 'offer_id') {
      out[col] = Number(val);
    } else {
      out[col] = val;
    }
  }
  return out as ProgramRow;
}

function decodeBrandRow(row: Record<string, unknown>): BrandRow {
  const out: Record<string, unknown> = { _id: row.id };
  for (const [col, val] of Object.entries(row)) {
    if (col === 'id' || val === null || val === undefined) continue;
    out[col] = val;
  }
  return out as BrandRow;
}

function statusClauses(status: ProgramStatus): PgSqlFragment[] {
  const clauses: PgSqlFragment[] = [];
  if (status.status === null || status.status === undefined) {
    clauses.push(pgSql`status IS NULL`);
  } else {
    clauses.push(pgSql`status = ${String(status.status)}`);
  }

  if (status.disabled === null || status.disabled === undefined) {
    clauses.push(pgSql`disabled IS NULL`);
  } else {
    clauses.push(pgSql`disabled = ${Boolean(status.disabled)}`);
  }
  return clauses;
}

function asReadClauses(asRead: ProgramAsRead): PgSqlFragment[] {
  const clauses = statusClauses(asRead);

  if (asRead.countries_iso === null || asRead.countries_iso === undefined) {
    clauses.push(pgSql`countries_iso IS NULL`);
  } else {
    clauses.push(
      pgSql`countries_iso = ${JSON.stringify(asRead.countries_iso)}::jsonb`,
    );
  }

  if (asRead.countries === null || asRead.countries === undefined) {
    clauses.push(pgSql`countries IS NULL`);
  } else {
    clauses.push(pgSql`countries = ${String(asRead.countries)}`);
  }

  if (asRead.is_global === null || asRead.is_global === undefined) {
    clauses.push(pgSql`is_global IS NULL`);
  } else {
    clauses.push(pgSql`is_global = ${Boolean(asRead.is_global)}`);
  }

  return clauses;
}

/**
 * `BrandJoinPort` on PostgreSQL (`brand_joins` migration `0052`,
 * `brands` + `brand_routes` migration `0032`, `offers` `0033`).
 */
export class PostgresBrandJoinAdapter extends BrandJoinPort {
  private readonly connection: PgConnection;
  private readonly executor: PgQueryExecutor;
  private readonly offersTable: ReturnType<typeof pgTable>;
  private readonly brandsTable: ReturnType<typeof pgTable>;
  private readonly joinsTable: ReturnType<typeof pgTable>;
  private readonly routesTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.connection = connection;
    this.executor = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.brandsTable = pgTable('brands', schema);
    this.joinsTable = pgTable('brand_joins', schema);
    this.routesTable = pgTable('brand_routes', schema);
  }

  // ---------------------------------------------------------------------
  // Reads outside a transaction
  // ---------------------------------------------------------------------

  async joinByRequest(requestId: string): Promise<JoinRow | null> {
    const row = await this.executor.queryOne<PgJoinRow>(pgSql`
      SELECT ${JOIN_COLUMNS}
      FROM ${this.joinsTable}
      WHERE request_id = ${requestId}
      LIMIT 1
    `);
    return row ? decodeJoinRow(row) : null;
  }

  async joinById(joinId: string): Promise<JoinRow | null> {
    const hex = requireObjectIdHex(joinId, 'BrandJoin._id');
    const row = await this.executor.queryOne<PgJoinRow>(pgSql`
      SELECT ${JOIN_COLUMNS}
      FROM ${this.joinsTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeJoinRow(row) : null;
  }

  async campaignRows(
    partner: AdminV2BrandMatchPartner,
    campaignId: number,
  ): Promise<ProgramRow[]> {
    const sourceFrag =
      partner === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${partner}`;
    const rows = await this.executor.query<Record<string, unknown>>(pgSql`
      SELECT
        id,
        source,
        offer_id,
        offer_name,
        offer_name_display,
        brand_id,
        countries,
        countries_iso,
        is_global,
        status,
        disabled
      FROM ${this.offersTable}
      WHERE ${sourceFrag}
        AND offer_id = ${String(campaignId)}::bigint
      LIMIT 2
    `);
    return rows
      .map(decodeOfferProjection)
      .sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
  }

  async brandById(brandId: string): Promise<BrandRow | null> {
    const hex = requireObjectIdHex(brandId, 'Brand._id');
    const row = await this.executor.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id,
        brand_name,
        is_global,
        default_country,
        disabled,
        switched_off
      FROM ${this.brandsTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeBrandRow(row) : null;
  }

  async programsOfBrand(brandId: string): Promise<ProgramRow[]> {
    const hex = requireObjectIdHex(brandId, 'Brand._id');
    const rows = await this.executor.query<Record<string, unknown>>(pgSql`
      SELECT id, countries, countries_iso
      FROM ${this.offersTable}
      WHERE brand_id = ${hex}
    `);
    return rows.map(decodeOfferProjection);
  }

  async programById(programId: string): Promise<ProgramRow | null> {
    const hex = requireObjectIdHex(programId, 'Offer._id');
    const row = await this.executor.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id,
        brand_id,
        status,
        disabled,
        countries,
        countries_iso,
        is_global
      FROM ${this.offersTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeOfferProjection(row) : null;
  }

  // ---------------------------------------------------------------------
  // Reads inside the write unit
  // ---------------------------------------------------------------------

  async countRoutesToProgram(
    brandId: string,
    programId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    const exec = resolvePgExecutor(this.connection, tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const pHex = requireObjectIdHex(programId, 'Offer._id');
    const row = await exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.routesTable}
      WHERE brand_id = ${bHex}
        AND integration_id = ${pHex}
    `);
    return row?.count ?? 0;
  }

  async programState(
    programId: string,
    tx: TransactionToken | null,
  ): Promise<ProgramRow | null> {
    const exec = resolvePgExecutor(this.connection, tx);
    const hex = requireObjectIdHex(programId, 'Offer._id');
    const row = await exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT id, brand_id, status, disabled
      FROM ${this.offersTable}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeOfferProjection(row) : null;
  }

  // ---------------------------------------------------------------------
  // Writes inside the write unit
  // ---------------------------------------------------------------------

  async claimProgram(
    programId: string,
    brandId: string,
    asRead: ProgramAsRead,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = resolvePgExecutor(this.connection, tx);
    const pHex = requireObjectIdHex(programId, 'Offer._id');
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const predicates = [
      pgSql`id = ${pHex}`,
      pgSql`brand_id IS NULL`,
      ...asReadClauses(asRead),
    ];
    const affected = await exec.execute(pgSql`
      UPDATE ${this.offersTable}
      SET brand_id = ${bHex},
          updated_at = ${nowIso}::timestamptz
      WHERE ${pgJoin(predicates, ' AND ')}
    `);
    return affected === 1;
  }

  async holdCampaignRow(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = resolvePgExecutor(this.connection, tx);
    const oHex = requireObjectIdHex(offerId, 'Offer._id');
    const nowIso = toIsoParam(new Date())!;
    const affected = await exec.execute(pgSql`
      UPDATE ${this.offersTable}
      SET updated_at = ${nowIso}::timestamptz
      WHERE id = ${oHex}
        AND brand_id IS NULL
    `);
    return affected === 1;
  }

  async touchLiveBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = resolvePgExecutor(this.connection, tx);
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const affected = await exec.execute(pgSql`
      UPDATE ${this.brandsTable}
      SET updated_at = ${nowIso}::timestamptz
      WHERE id = ${bHex}
        AND (disabled IS NULL OR disabled <> true)
    `);
    return affected === 1;
  }

  async createJoin(
    record: NewJoin,
    tx: TransactionToken | null,
  ): Promise<string> {
    const exec = resolvePgExecutor(this.connection, tx);
    const id = newObjectIdHex();
    const pHex = requireObjectIdHex(record.program_id, 'Offer._id');
    const bHex = requireObjectIdHex(record.brand_id, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.joinsTable} (
          id, request_id, payload_hash, partner, campaign_id,
          program_id, brand_id, brand_name, countries, program_before,
          status, joined_by, joined_at, created_at, updated_at
        ) VALUES (
          ${id},
          ${record.request_id},
          ${record.payload_hash},
          ${record.partner},
          ${record.campaign_id},
          ${pHex},
          ${bHex},
          ${record.brand_name},
          ${[...record.countries]}::text[],
          ${JSON.stringify(record.program_before)}::jsonb,
          ${record.status},
          ${JSON.stringify(record.joined_by)}::jsonb,
          ${toIsoParam(record.joined_at)}::timestamptz,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return id;
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async releaseProgram(
    programId: string,
    brandId: string,
    asRead: ProgramAsRead,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const exec = resolvePgExecutor(this.connection, tx);
    const pHex = requireObjectIdHex(programId, 'Offer._id');
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const predicates = [
      pgSql`id = ${pHex}`,
      pgSql`brand_id = ${bHex}`,
      ...asReadClauses(asRead),
    ];
    const affected = await exec.execute(pgSql`
      UPDATE ${this.offersTable}
      SET brand_id = NULL,
          updated_at = ${nowIso}::timestamptz
      WHERE ${pgJoin(predicates, ' AND ')}
    `);
    return affected === 1;
  }

  async markJoinUndone(
    joinId: string,
    by: JoinActorRow,
    at: Date,
    tx: TransactionToken | null,
  ): Promise<JoinRow | null> {
    const exec = resolvePgExecutor(this.connection, tx);
    const jHex = requireObjectIdHex(joinId, 'BrandJoin._id');
    const nowIso = toIsoParam(new Date())!;
    const row = await exec.queryOne<PgJoinRow>(pgSql`
      UPDATE ${this.joinsTable}
      SET
        status = 'undone',
        undone_by = ${JSON.stringify({ id: by.id, label: by.label })}::jsonb,
        undone_at = ${toIsoParam(at)}::timestamptz,
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${jHex}
        AND status = 'joined'
      RETURNING ${JOIN_COLUMNS}
    `);
    return row ? decodeJoinRow(row) : null;
  }

  // ---------------------------------------------------------------------
  // Put-backs after a legacy failure
  // ---------------------------------------------------------------------

  async unclaimProgram(
    programId: string,
    brandId: string,
    status: ProgramStatus,
  ): Promise<boolean> {
    const pHex = requireObjectIdHex(programId, 'Offer._id');
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const predicates = [
      pgSql`id = ${pHex}`,
      pgSql`brand_id = ${bHex}`,
      ...statusClauses(status),
    ];
    const affected = await this.executor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET brand_id = NULL,
          updated_at = ${nowIso}::timestamptz
      WHERE ${pgJoin(predicates, ' AND ')}
    `);
    return affected === 1;
  }

  async discardJoin(joinId: string): Promise<void> {
    const jHex = requireObjectIdHex(joinId, 'BrandJoin._id');
    await this.executor.execute(pgSql`
      DELETE FROM ${this.joinsTable}
      WHERE id = ${jHex}
    `);
  }

  async reclaimProgram(
    programId: string,
    brandId: string,
    status: ProgramStatus,
  ): Promise<boolean> {
    const pHex = requireObjectIdHex(programId, 'Offer._id');
    const bHex = requireObjectIdHex(brandId, 'Brand._id');
    const nowIso = toIsoParam(new Date())!;
    const predicates = [
      pgSql`id = ${pHex}`,
      pgSql`brand_id IS NULL`,
      ...statusClauses(status),
    ];
    const affected = await this.executor.execute(pgSql`
      UPDATE ${this.offersTable}
      SET brand_id = ${bHex},
          updated_at = ${nowIso}::timestamptz
      WHERE ${pgJoin(predicates, ' AND ')}
    `);
    return affected === 1;
  }

  async reopenJoin(joinId: string): Promise<void> {
    const jHex = requireObjectIdHex(joinId, 'BrandJoin._id');
    const nowIso = toIsoParam(new Date())!;
    await this.executor.execute(pgSql`
      UPDATE ${this.joinsTable}
      SET
        status = 'joined',
        undone_by = NULL,
        undone_at = NULL,
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${jHex}
    `);
  }
}
