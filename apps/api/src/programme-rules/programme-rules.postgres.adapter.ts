import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  isHqCountrySet,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { ACTIVE_OFFER_SQL } from 'src/golink/golink.postgres.adapter';

import {
  ProgrammeRulesPort,
  type ProgrammeRulesWrite,
} from './programme-rules.port';
import {
  PROGRAMME_RULES_REPORT_MAX_OFFERS,
  type ProgrammeRulesOfferRow,
  type ProgrammeRulesRow,
} from './programme-rules.report';
import type { ProgrammeRulesKind } from './schemas/programme-rules-record.schema';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

export type ProgrammeRulesPostgresTableSchemas = {
  rulesSchema?: string;
  offersSchema?: string;
};

type ProgrammeRuleSqlRow = {
  id: string;
  source: string;
  programme_id: string;
  kind: string;
  sequence: number;
  allowed_methods: string[];
  prohibited_methods: string[];
  status: string;
  recorded_at: Date;
  programme_name: string | null;
  terms_hash: string | null;
  terms_text: string | null;
  parse_status: string | null;
  offer_ref: string | null;
  source_url: string | null;
  checked_on: Date | null;
  note: string | null;
  recorded_by_id: string | null;
  recorded_by_label: string | null;
  against_terms_hash: string | null;
  contradicts_partner_terms: boolean | null;
};

type OfferReportSqlRow = {
  id: string;
  source: string | null;
  offer_id: string | null;
  offer_name: string | null;
  offer_name_display: string | null;
  partner_display_name: string | null;
  partner_description: string | null;
  description: string | null;
  countries: string | null;
  countries_iso: unknown;
  cashback_allowed: boolean | null;
};

const RULE_COLS = pgRaw(
  `id, source, programme_id, kind, sequence, allowed_methods,
   prohibited_methods, status, recorded_at, programme_name, terms_hash,
   terms_text, parse_status, offer_ref, source_url, checked_on, note,
   recorded_by_id, recorded_by_label, against_terms_hash,
   contradicts_partner_terms`,
);

const OFFER_REPORT_COLS = pgRaw(
  `id, source, offer_id, offer_name, offer_name_display,
   partner_display_name, partner_description, description, countries,
   countries_iso, cashback_allowed`,
);

function mapRuleRow(row: ProgrammeRuleSqlRow): ProgrammeRulesRow {
  const out: ProgrammeRulesRow & Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    source: row.source,
    programme_id: row.programme_id,
    kind: row.kind,
    sequence: row.sequence,
    allowed_methods: [...row.allowed_methods],
    prohibited_methods: [...row.prohibited_methods],
    cashback: row.status,
    recorded_at: row.recorded_at,
  };
  if (row.programme_name !== null) out.programme_name = row.programme_name;
  if (row.terms_hash !== null) out.terms_hash = row.terms_hash;
  if (row.terms_text !== null) out.terms_text = row.terms_text;
  if (row.parse_status !== null) out.parse_status = row.parse_status;
  if (row.offer_ref !== null) out.offer_ref = new Types.ObjectId(row.offer_ref);
  if (row.source_url !== null) out.source_url = row.source_url;
  if (row.checked_on !== null) out.checked_on = row.checked_on;
  if (row.note !== null) out.note = row.note;
  if (row.recorded_by_id !== null) out.recorded_by_id = row.recorded_by_id;
  if (row.recorded_by_label !== null) {
    out.recorded_by_label = row.recorded_by_label;
  }
  if (row.against_terms_hash !== null) {
    out.against_terms_hash = row.against_terms_hash;
  }
  if (row.contradicts_partner_terms !== null) {
    out.contradicts_partner_terms = row.contradicts_partner_terms;
  }
  return out;
}

function mapOfferReportRow(row: OfferReportSqlRow): ProgrammeRulesOfferRow {
  const out: ProgrammeRulesOfferRow & Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.source !== null) out.source = row.source;
  if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
  if (row.offer_name !== null) out.offer_name = row.offer_name;
  if (row.offer_name_display !== null) {
    out.offer_name_display = row.offer_name_display;
  }
  if (row.partner_display_name !== null) {
    out.partner_display_name = row.partner_display_name;
  }
  if (row.partner_description !== null) {
    out.partner_description = row.partner_description;
  }
  if (row.description !== null) out.description = row.description;
  if (row.countries !== null) out.countries = row.countries;
  if (row.countries_iso !== null) out.countries_iso = row.countries_iso;
  out.cashback_allowed = row.cashback_allowed;
  return out;
}

function countrySetSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const tokens = [...new Set([...countrySet, 'INTERNATIONAL', 'GLOBAL'])];
  return pgSql`(is_global IS TRUE OR jsonb_exists_any(countries_iso, ${tokens}::text[]))`;
}

/**
 * `ProgrammeRulesPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `programme_rules` (`0044_terms_and_config_tables.sql`) and `offers`
 * (`0033_offers.sql`).
 */
@Injectable()
export class PostgresProgrammeRulesAdapter extends ProgrammeRulesPort {
  private readonly db: PgQueryExecutor;
  private readonly rulesTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(
    connection: PgConnection,
    schema?: string,
    tables?: ProgrammeRulesPostgresTableSchemas,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.rulesTable = pgTable('programme_rules', tables?.rulesSchema ?? schema);
    this.offersTable = pgTable('offers', tables?.offersSchema ?? schema);
  }

  async latest(
    source: string,
    programmeId: string,
    kind: ProgrammeRulesKind,
  ): Promise<ProgrammeRulesRow | null> {
    const row = await this.db.queryOne<ProgrammeRuleSqlRow>(
      pgSql`SELECT ${RULE_COLS}
            FROM ${this.rulesTable}
            WHERE source = ${source}
              AND programme_id = ${programmeId}
              AND kind = ${kind}
            ORDER BY sequence DESC, recorded_at DESC, id COLLATE "C" DESC
            LIMIT 1`,
    );
    return row ? mapRuleRow(row) : null;
  }

  async findByProgrammes(
    source: string,
    kind: ProgrammeRulesKind,
    programmeIds: readonly string[],
  ): Promise<ProgrammeRulesRow[]> {
    if (programmeIds.length === 0) return [];
    const rows = await this.db.query<ProgrammeRuleSqlRow>(
      pgSql`SELECT ${RULE_COLS}
            FROM ${this.rulesTable}
            WHERE source = ${source}
              AND kind = ${kind}
              AND programme_id = ANY(${[...programmeIds]}::text[])
            ORDER BY programme_id COLLATE "C" ASC, sequence DESC`,
    );
    return rows.map(mapRuleRow);
  }

  async append(record: ProgrammeRulesWrite): Promise<boolean> {
    let offerRefHex: string | null = null;
    if (typeof record.offer_ref === 'string' && record.offer_ref.length > 0) {
      if (!OBJECT_ID_HEX.test(record.offer_ref)) {
        throw new Error(`Invalid offer_ref: ${record.offer_ref}`);
      }
      offerRefHex = record.offer_ref.toLowerCase();
    }
    const id = new Types.ObjectId().toHexString();
    const inserted = await this.db.queryOne<{ id: string }>(
      pgSql`INSERT INTO ${this.rulesTable} (
              id, source, programme_id, kind, sequence, allowed_methods,
              prohibited_methods, status, recorded_at, programme_name,
              terms_hash, terms_text, parse_status, offer_ref, source_url,
              checked_on, note, recorded_by_id, recorded_by_label,
              against_terms_hash, contradicts_partner_terms
            ) VALUES (
              ${id}, ${record.source}, ${record.programme_id}, ${record.kind},
              ${record.sequence}, ${[...record.allowed_methods]}::text[],
              ${[...record.prohibited_methods]}::text[], ${record.cashback},
              ${record.recorded_at.toISOString()}::timestamptz,
              ${record.programme_name ?? null}, ${record.terms_hash ?? null},
              ${record.terms_text ?? null}, ${record.parse_status ?? null},
              ${offerRefHex}, ${record.source_url ?? null},
              ${record.checked_on ? record.checked_on.toISOString() : null}::timestamptz,
              ${record.note ?? null}, ${record.recorded_by_id ?? null},
              ${record.recorded_by_label ?? null},
              ${record.against_terms_hash ?? null},
              ${record.contradicts_partner_terms ?? false}
            )
            ON CONFLICT (source, programme_id, kind, sequence) DO NOTHING
            RETURNING id`,
    );
    return inserted !== null;
  }

  async history(
    source: string,
    programmeId: string,
    limit: number,
  ): Promise<ProgrammeRulesRow[]> {
    const rows = await this.db.query<ProgrammeRuleSqlRow>(
      pgSql`SELECT ${RULE_COLS}
            FROM ${this.rulesTable}
            WHERE source = ${source}
              AND programme_id = ${programmeId}
            ORDER BY recorded_at DESC, sequence DESC
            LIMIT ${limit}`,
    );
    return rows.map(mapRuleRow);
  }

  async findLiveForReport(
    countrySet: AdminCountrySet,
  ): Promise<ProgrammeRulesOfferRow[]> {
    const clauses = [pgSql`${ACTIVE_OFFER_SQL}`, countrySetSql(countrySet)];
    const rows = await this.db.query<OfferReportSqlRow>(
      pgSql`SELECT ${OFFER_REPORT_COLS}
            FROM ${this.offersTable}
            WHERE ${pgJoin(clauses, ' AND ')}
            ORDER BY id COLLATE "C" ASC
            LIMIT ${PROGRAMME_RULES_REPORT_MAX_OFFERS + 1}`,
    );
    return rows.map(mapOfferReportRow);
  }

  async findOfferById(id: string): Promise<ProgrammeRulesOfferRow | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const row = await this.db.queryOne<OfferReportSqlRow>(
      pgSql`SELECT ${OFFER_REPORT_COLS}
            FROM ${this.offersTable}
            WHERE id = ${id.toLowerCase()}
            LIMIT 1`,
    );
    return row ? mapOfferReportRow(row) : null;
  }
}
