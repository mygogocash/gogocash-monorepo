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

import {
  SearchRulesPort,
  type OfferMarketsRow,
  type OfferNamesAndMarketsRow,
  type OfferNamesRow,
  type RuleOfferIdRow,
  type SearchRuleFields,
  type SearchRuleRow,
} from './search-rules.port';

const HEX_24 = /^[0-9a-f]{24}$/i;
const VALID_TREATMENTS = new Set(['pinned', 'boost', 'blocked']);

type Row = Record<string, unknown>;

type RuleSqlRow = {
  id: string;
  offer_id: string;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  treatment: string | null;
  treatment_text: string | null;
  keywords: string[] | null;
  keywords_raw: unknown;
  weight: string | null;
  weight_kind: string | null;
  weight_raw: unknown;
  boost_weight: string | null;
  reason: string | null;
  is_active: boolean | null;
  is_active_raw: unknown;
  created_at_iso: string | null;
  updated_at_iso: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type OfferSqlRow = {
  id: string;
  offer_name: string | null;
  offer_name_display: string | null;
  countries: string | null;
  countries_kind: string | null;
  countries_raw: unknown;
  countries_iso: unknown;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function readExtra(extra: unknown): Row {
  return isPlainObject(extra) ? extra : {};
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function encodeWithMarkers(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString().toLowerCase() };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(encodeWithMarkers);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, encodeWithMarkers(v)]),
    );
  }
  return value;
}

function decodeWithMarkers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeWithMarkers);
  if (isPlainObject(value)) {
    if (typeof value.$oid === 'string' && Object.keys(value).length === 1) {
      return new Types.ObjectId(value.$oid);
    }
    if (typeof value.$date === 'string' && Object.keys(value).length === 1) {
      return new Date(value.$date);
    }
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, decodeWithMarkers(v)]),
    );
  }
  return value;
}

const RULE_SELECT = `
  id, offer_id, offer_id_kind, offer_id_raw, treatment, treatment_text, keywords, keywords_raw,
  weight, weight_kind, weight_raw, boost_weight, reason,
  is_active, is_active_raw,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
  stored_null_keys, extra
`;

export function decodeSearchRuleRow(row: RuleSqlRow): SearchRuleRow {
  const extra = readExtra(row.extra);
  const absents = new Set(readStringArray(extra.__absent_keys));
  const nulls = new Set([
    ...(row.stored_null_keys ?? []),
    ...readStringArray(extra.__null_keys),
  ]);
  const rawFields = isPlainObject(extra.__raw_fields) ? extra.__raw_fields : {};

  const out: Row = { _id: row.id.toLowerCase() };

  if (!absents.has('offer_id')) {
    if (nulls.has('offer_id') || row.offer_id_kind === 'null') {
      out.offer_id = null;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, 'offer_id')) {
      out.offer_id = decodeWithMarkers(rawFields.offer_id);
    } else {
      out.offer_id = row.offer_id;
    }
  }

  if (!absents.has('treatment')) {
    if (nulls.has('treatment')) {
      out.treatment = null;
    } else if (row.treatment_text !== null) {
      out.treatment = row.treatment_text;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, 'treatment')) {
      out.treatment = decodeWithMarkers(rawFields.treatment);
    } else if (row.treatment !== null) {
      out.treatment = row.treatment;
    }
  }

  if (!absents.has('keywords')) {
    if (nulls.has('keywords')) {
      out.keywords = null;
    } else if (row.keywords_raw !== null) {
      out.keywords = decodeWithMarkers(row.keywords_raw);
    } else if (row.keywords !== null) {
      out.keywords = row.keywords;
    }
  }

  if (!absents.has('weight')) {
    if (nulls.has('weight') || row.weight_kind === 'null') {
      out.weight = null;
    } else if (row.weight_kind === 'raw' && row.weight_raw !== null) {
      out.weight = decodeWithMarkers(row.weight_raw);
    } else if (row.weight !== null) {
      out.weight = Number(row.weight);
    }
  }

  if (!absents.has('boost_weight')) {
    if (nulls.has('boost_weight')) {
      out.boost_weight = null;
    } else if (
      Object.prototype.hasOwnProperty.call(rawFields, 'boost_weight')
    ) {
      out.boost_weight = decodeWithMarkers(rawFields.boost_weight);
    } else if (row.boost_weight !== null) {
      out.boost_weight = Number(row.boost_weight);
    }
  }

  if (!absents.has('reason')) {
    if (nulls.has('reason')) {
      out.reason = null;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, 'reason')) {
      out.reason = decodeWithMarkers(rawFields.reason);
    } else if (row.reason !== null) {
      out.reason = row.reason;
    }
  }

  if (!absents.has('is_active')) {
    if (nulls.has('is_active')) {
      out.is_active = null;
    } else if (row.is_active_raw !== null) {
      out.is_active = decodeWithMarkers(row.is_active_raw);
    } else if (row.is_active !== null) {
      out.is_active = row.is_active;
    }
  }

  if (!absents.has('createdAt')) {
    if (nulls.has('createdAt')) {
      out.createdAt = null;
    } else if (row.created_at_iso !== null) {
      out.createdAt = new Date(row.created_at_iso);
    }
  }

  if (!absents.has('updatedAt')) {
    if (nulls.has('updatedAt')) {
      out.updatedAt = null;
    } else if (row.updated_at_iso !== null) {
      out.updatedAt = new Date(row.updated_at_iso);
    }
  }

  if (Object.prototype.hasOwnProperty.call(extra, '__v')) {
    out.__v = extra.__v;
  }

  if (isPlainObject(extra.__extra_props)) {
    Object.assign(out, decodeWithMarkers(extra.__extra_props));
  }

  return out as SearchRuleRow;
}

function hydrateDefaults(row: SearchRuleRow): SearchRuleRow {
  const out: Row = { ...row };
  if (!Object.prototype.hasOwnProperty.call(out, 'treatment')) {
    out.treatment = 'boost';
  }
  if (!Object.prototype.hasOwnProperty.call(out, 'keywords')) {
    out.keywords = [];
  }
  if (!Object.prototype.hasOwnProperty.call(out, 'boost_weight')) {
    out.boost_weight = 1;
  }
  if (!Object.prototype.hasOwnProperty.call(out, 'is_active')) {
    out.is_active = true;
  }
  return out as SearchRuleRow;
}

const KNOWN_RULE_FIELDS = new Set([
  'offer_id',
  'treatment',
  'keywords',
  'weight',
  'boost_weight',
  'reason',
  'is_active',
  'createdAt',
  'updatedAt',
]);

export function encodeSearchRuleRow(doc: Row) {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(doc, k);
  const id =
    doc._id instanceof Types.ObjectId
      ? doc._id.toHexString().toLowerCase()
      : String(doc._id).toLowerCase();

  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  const rawFields: Row = {};
  const extraProps: Row = {};

  for (const field of KNOWN_RULE_FIELDS) {
    if (!has(field)) absentKeys.push(field);
    else if (doc[field] === null) nullKeys.push(field);
  }
  for (const [k, v] of Object.entries(doc)) {
    if (k === '_id' || k === '__v' || KNOWN_RULE_FIELDS.has(k)) continue;
    extraProps[k] = encodeWithMarkers(v);
  }

  let offerIdCol = '';
  let offerIdKind: string | null = null;
  let offerIdRaw: unknown = null;
  if (!has('offer_id')) {
    offerIdKind = 'absent';
  } else if (doc.offer_id === null) {
    offerIdKind = 'null';
  } else if (typeof doc.offer_id === 'string') {
    offerIdCol = doc.offer_id;
  } else {
    offerIdKind = 'raw';
    offerIdRaw = encodeWithMarkers(doc.offer_id);
    rawFields.offer_id = offerIdRaw;
  }

  let treatmentCol: string | null = null;
  let treatmentText: string | null = null;
  if (has('treatment') && doc.treatment !== null) {
    if (
      typeof doc.treatment === 'string' &&
      VALID_TREATMENTS.has(doc.treatment)
    ) {
      treatmentCol = doc.treatment;
    } else if (typeof doc.treatment === 'string') {
      treatmentText = doc.treatment;
    } else {
      rawFields.treatment = encodeWithMarkers(doc.treatment);
    }
  }

  let keywordsCol: string[] | null = null;
  let keywordsRaw: unknown = null;
  if (has('keywords') && doc.keywords !== null) {
    if (
      Array.isArray(doc.keywords) &&
      doc.keywords.every((v) => typeof v === 'string')
    ) {
      keywordsCol = doc.keywords as string[];
    } else {
      keywordsRaw = encodeWithMarkers(doc.keywords);
    }
  }

  let weightCol: number | null = null;
  let weightKind: string | null = null;
  let weightRaw: unknown = null;
  if (has('weight')) {
    if (doc.weight === null) {
      weightKind = 'null';
    } else if (
      typeof doc.weight === 'number' &&
      Number.isFinite(doc.weight) &&
      doc.weight >= 0
    ) {
      weightCol = doc.weight;
    } else {
      weightKind = 'raw';
      weightRaw = encodeWithMarkers(doc.weight);
    }
  }

  let boostWeightCol: number | null = null;
  if (has('boost_weight') && doc.boost_weight !== null) {
    if (
      typeof doc.boost_weight === 'number' &&
      Number.isFinite(doc.boost_weight)
    ) {
      boostWeightCol = doc.boost_weight;
    } else {
      rawFields.boost_weight = encodeWithMarkers(doc.boost_weight);
    }
  }

  let reasonCol: string | null = null;
  if (has('reason') && doc.reason !== null) {
    if (typeof doc.reason === 'string') reasonCol = doc.reason;
    else rawFields.reason = encodeWithMarkers(doc.reason);
  }

  let isActiveCol: boolean | null = null;
  let isActiveRaw: unknown = null;
  if (has('is_active') && doc.is_active !== null) {
    if (typeof doc.is_active === 'boolean') isActiveCol = doc.is_active;
    else isActiveRaw = encodeWithMarkers(doc.is_active);
  }

  const createdAtIso =
    has('createdAt') && doc.createdAt instanceof Date
      ? doc.createdAt.toISOString()
      : null;
  const updatedAtIso =
    has('updatedAt') && doc.updatedAt instanceof Date
      ? doc.updatedAt.toISOString()
      : null;

  const extra: Row = {
    __absent_keys: absentKeys,
    ...(has('__v') ? { __v: doc.__v } : {}),
    ...(Object.keys(rawFields).length > 0 ? { __raw_fields: rawFields } : {}),
    ...(Object.keys(extraProps).length > 0
      ? { __extra_props: extraProps }
      : {}),
  };

  return {
    id,
    offerIdCol,
    offerIdKind,
    offerIdRaw,
    treatmentCol,
    treatmentText,
    keywordsCol,
    keywordsRaw,
    weightCol,
    weightKind,
    weightRaw,
    boostWeightCol,
    reasonCol,
    isActiveCol,
    isActiveRaw,
    createdAtIso,
    updatedAtIso,
    nullKeys,
    extra,
  };
}

function decodeOfferProjection(
  row: OfferSqlRow,
  includeNames: boolean,
  includeMarkets: boolean,
): Row {
  const extra = readExtra(row.extra);
  const absents = new Set(readStringArray(extra.__absent_keys));
  const nulls = new Set([
    ...(row.stored_null_keys ?? []),
    ...readStringArray(extra.__null_keys),
  ]);
  const rawFields = isPlainObject(extra.__raw_fields) ? extra.__raw_fields : {};
  const out: Row = { _id: row.id.toLowerCase() };

  if (includeNames) {
    if (!absents.has('offer_name')) {
      if (nulls.has('offer_name')) out.offer_name = null;
      else if (Object.prototype.hasOwnProperty.call(rawFields, 'offer_name')) {
        out.offer_name = decodeWithMarkers(rawFields.offer_name);
      } else if (row.offer_name !== null) {
        out.offer_name = row.offer_name;
      }
    }
    if (!absents.has('offer_name_display')) {
      if (nulls.has('offer_name_display')) out.offer_name_display = null;
      else if (
        Object.prototype.hasOwnProperty.call(rawFields, 'offer_name_display')
      ) {
        out.offer_name_display = decodeWithMarkers(
          rawFields.offer_name_display,
        );
      } else if (row.offer_name_display !== null) {
        out.offer_name_display = row.offer_name_display;
      }
    }
  }

  if (includeMarkets) {
    if (!absents.has('countries_iso')) {
      if (nulls.has('countries_iso')) out.countries_iso = null;
      else if (row.countries_iso !== null) {
        out.countries_iso = row.countries_iso;
      }
    }
    if (!absents.has('countries')) {
      if (nulls.has('countries') || row.countries_kind === 'null') {
        out.countries = null;
      } else if (row.countries_raw !== null) {
        out.countries = decodeWithMarkers(row.countries_raw);
      } else if (row.countries !== null) {
        out.countries = row.countries;
      }
    }
  }

  return out;
}

/**
 * Direct-`pg` Postgres adapter for {@link SearchRulesPort} (`#6402 Part 25b`),
 * backed by `search_boost_rules` (`0050` + `0055` + `0059`) and `offers`
 * (`0033` + `0055`).
 */
export class PostgresSearchRulesAdapter extends SearchRulesPort {
  private readonly db: PgQueryExecutor;
  private readonly rules: PgRawSql;
  private readonly offers: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.rules = pgTable('search_boost_rules', schema);
    this.offers = pgTable('offers', schema);
  }

  async listRules(): Promise<SearchRuleRow[]> {
    const rows = await this.db.query<RuleSqlRow>(pgSql`
      SELECT ${pgRaw(RULE_SELECT)}
      FROM ${this.rules}
      ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST, id ASC
    `);
    return rows.map(decodeSearchRuleRow);
  }

  async activeRules(): Promise<SearchRuleRow[]> {
    const rows = await this.db.query<RuleSqlRow>(pgSql`
      SELECT ${pgRaw(RULE_SELECT)}
      FROM ${this.rules}
      WHERE is_active IS DISTINCT FROM false
        AND (is_active_raw IS NULL OR is_active_raw <> 'false'::jsonb)
      ORDER BY id ASC
    `);
    return rows.map(decodeSearchRuleRow);
  }

  async listBoostRules(): Promise<SearchRuleRow[]> {
    const rows = await this.db.query<RuleSqlRow>(pgSql`
      SELECT ${pgRaw(RULE_SELECT)}
      FROM ${this.rules}
      WHERE (
        treatment = 'boost'
        OR (
          treatment IS NULL
          AND treatment_text IS NULL
          AND NOT ('treatment' = ANY(COALESCE(stored_null_keys, '{}')))
          AND (extra -> '__raw_fields' IS NULL OR NOT (extra -> '__raw_fields' ? 'treatment'))
        )
      )
      ORDER BY boost_weight DESC NULLS LAST, id ASC
    `);
    return rows.map(decodeSearchRuleRow);
  }

  async rule(id: string): Promise<SearchRuleRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const row = await this.db.queryOne<RuleSqlRow>(pgSql`
      SELECT ${pgRaw(RULE_SELECT)}
      FROM ${this.rules}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeSearchRuleRow(row) : null;
  }

  async ruleOfferId(id: string): Promise<RuleOfferIdRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const row = await this.db.queryOne<{
      id: string;
      offer_id: string;
      offer_id_kind: string | null;
      offer_id_raw: unknown;
      stored_null_keys: string[] | null;
      extra: Record<string, unknown> | null;
    }>(pgSql`
      SELECT id, offer_id, offer_id_kind, offer_id_raw, stored_null_keys, extra
      FROM ${this.rules}
      WHERE id = ${hex}
      LIMIT 1
    `);
    if (!row) return null;
    const extra = readExtra(row.extra);
    const absents = new Set(readStringArray(extra.__absent_keys));
    const nulls = new Set([
      ...(row.stored_null_keys ?? []),
      ...readStringArray(extra.__null_keys),
    ]);
    const out: RuleOfferIdRow = { _id: row.id.toLowerCase() };
    if (!absents.has('offer_id')) {
      if (nulls.has('offer_id') || row.offer_id_kind === 'null') {
        (out as Row).offer_id = null;
      } else if (row.offer_id_kind === 'raw' && row.offer_id_raw !== null) {
        (out as Row).offer_id = decodeWithMarkers(row.offer_id_raw);
      } else {
        out.offer_id = row.offer_id;
      }
    }
    return out;
  }

  async addRule(fields: SearchRuleFields): Promise<SearchRuleRow> {
    if (typeof fields.offer_id !== 'string' || fields.offer_id === '') {
      throw new Error(
        'SearchBoostRule validation failed: offer_id is required.',
      );
    }
    if (
      fields.treatment !== undefined &&
      !VALID_TREATMENTS.has(fields.treatment)
    ) {
      throw new Error(
        `SearchBoostRule validation failed: invalid treatment "${String(fields.treatment)}".`,
      );
    }
    if (typeof fields.weight === 'number' && fields.weight < 0) {
      throw new Error(
        'SearchBoostRule validation failed: weight cannot be negative.',
      );
    }

    const now = new Date();
    const doc: Row = {
      _id: new Types.ObjectId().toHexString().toLowerCase(),
      offer_id: fields.offer_id,
      treatment: fields.treatment === undefined ? 'boost' : fields.treatment,
      keywords: fields.keywords === undefined ? [] : [...fields.keywords],
      ...(fields.weight === undefined ? {} : { weight: fields.weight }),
      boost_weight: fields.boost_weight === undefined ? 1 : fields.boost_weight,
      ...(fields.reason === undefined ? {} : { reason: fields.reason }),
      is_active: fields.is_active === undefined ? true : fields.is_active,
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };

    const e = encodeSearchRuleRow(doc);
    await this.db.execute(pgSql`
      INSERT INTO ${this.rules} (
        id, offer_id, offer_id_kind, offer_id_raw,
        treatment, treatment_text, keywords, keywords_raw,
        weight, weight_kind, weight_raw, boost_weight, reason,
        is_active, is_active_raw, created_at, updated_at,
        stored_null_keys, extra
      ) VALUES (
        ${e.id}, ${e.offerIdCol}, ${e.offerIdKind}, ${e.offerIdRaw === null ? null : JSON.stringify(e.offerIdRaw)}::jsonb,
        ${e.treatmentCol}, ${e.treatmentText}, ${e.keywordsCol}, ${e.keywordsRaw === null ? null : JSON.stringify(e.keywordsRaw)}::jsonb,
        ${e.weightCol}, ${e.weightKind}, ${e.weightRaw === null ? null : JSON.stringify(e.weightRaw)}::jsonb, ${e.boostWeightCol}, ${e.reasonCol},
        ${e.isActiveCol}, ${e.isActiveRaw === null ? null : JSON.stringify(e.isActiveRaw)}::jsonb,
        ${e.createdAtIso}::timestamptz, ${e.updatedAtIso}::timestamptz,
        ${e.nullKeys}, ${JSON.stringify(e.extra)}::jsonb
      )
    `);
    return doc as SearchRuleRow;
  }

  async updateRule(
    id: string,
    fields: SearchRuleFields,
  ): Promise<SearchRuleRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const existing = await this.db.queryOne<RuleSqlRow>(pgSql`
      SELECT ${pgRaw(RULE_SELECT)}
      FROM ${this.rules}
      WHERE id = ${hex}
      LIMIT 1
    `);
    if (!existing) return null;

    const current = decodeSearchRuleRow(existing) as Row;
    const next: Row = { ...current };
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      next[key] = Array.isArray(value) ? [...value] : value;
    }
    next.updatedAt = new Date();

    const e = encodeSearchRuleRow(next);
    const updated = await this.db.queryOne<RuleSqlRow>(pgSql`
      UPDATE ${this.rules}
      SET offer_id = ${e.offerIdCol},
          offer_id_kind = ${e.offerIdKind},
          offer_id_raw = ${e.offerIdRaw === null ? null : JSON.stringify(e.offerIdRaw)}::jsonb,
          treatment = ${e.treatmentCol},
          treatment_text = ${e.treatmentText},
          keywords = ${e.keywordsCol},
          keywords_raw = ${e.keywordsRaw === null ? null : JSON.stringify(e.keywordsRaw)}::jsonb,
          weight = ${e.weightCol},
          weight_kind = ${e.weightKind},
          weight_raw = ${e.weightRaw === null ? null : JSON.stringify(e.weightRaw)}::jsonb,
          boost_weight = ${e.boostWeightCol},
          reason = ${e.reasonCol},
          is_active = ${e.isActiveCol},
          is_active_raw = ${e.isActiveRaw === null ? null : JSON.stringify(e.isActiveRaw)}::jsonb,
          created_at = ${e.createdAtIso}::timestamptz,
          updated_at = ${e.updatedAtIso}::timestamptz,
          stored_null_keys = ${e.nullKeys},
          extra = ${JSON.stringify(e.extra)}::jsonb
      WHERE id = ${hex}
      RETURNING ${pgRaw(RULE_SELECT)}
    `);
    if (!updated) return null;
    return hydrateDefaults(decodeSearchRuleRow(updated));
  }

  async deleteRule(id: string): Promise<void> {
    if (!HEX_24.test(id)) return;
    const hex = id.toLowerCase();
    await this.db.execute(pgSql`DELETE FROM ${this.rules} WHERE id = ${hex}`);
  }

  async offerMarkets(id: string): Promise<OfferMarketsRow | null> {
    if (!HEX_24.test(id)) return null;
    const hex = id.toLowerCase();
    const row = await this.db.queryOne<OfferSqlRow>(pgSql`
      SELECT id, offer_name, offer_name_display, countries, countries_kind, countries_raw, countries_iso, stored_null_keys, extra
      FROM ${this.offers}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row
      ? (decodeOfferProjection(row, false, true) as OfferMarketsRow)
      : null;
  }

  private async readOfferBatch(
    ids: readonly string[],
    includeNames: boolean,
    includeMarkets: boolean,
  ): Promise<Row[]> {
    const validIds = Array.from(
      new Set(
        ids.filter((id) => HEX_24.test(id)).map((id) => id.toLowerCase()),
      ),
    );
    if (validIds.length === 0) return [];
    const rows = await this.db.query<OfferSqlRow>(pgSql`
      SELECT id, offer_name, offer_name_display, countries, countries_kind, countries_raw, countries_iso, stored_null_keys, extra
      FROM ${this.offers}
      WHERE id = ANY(${validIds}::text[])
    `);
    return rows.map((row) =>
      decodeOfferProjection(row, includeNames, includeMarkets),
    );
  }

  async offersWithNamesAndMarkets(
    ids: readonly string[],
  ): Promise<OfferNamesAndMarketsRow[]> {
    return (await this.readOfferBatch(
      ids,
      true,
      true,
    )) as OfferNamesAndMarketsRow[];
  }

  async offerNames(ids: readonly string[]): Promise<OfferNamesRow[]> {
    return (await this.readOfferBatch(ids, true, false)) as OfferNamesRow[];
  }

  async offerMarketsOf(ids: readonly string[]): Promise<OfferMarketsRow[]> {
    return (await this.readOfferBatch(ids, false, true)) as OfferMarketsRow[];
  }
}
