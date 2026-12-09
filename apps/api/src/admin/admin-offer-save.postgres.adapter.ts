import { randomBytes } from 'node:crypto';

import {
  asIsoOrNull,
  normalizeObjectIdHex,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { plainRows } from 'src/offer/offer-plain-rows';

import { OFFER_PROGRAMME_AUDIT_FIELDS } from './activity/offer-programme-activity';
import {
  assertValidOfferId,
  buildOfferExtraUpdateExpr,
  hydrateOfferRow,
  mapOfferRowToStored,
  OFFER_BOOL_FIELDS,
  OFFER_DATE_FIELDS,
  OFFER_JSONB_FIELDS,
  OFFER_NUMERIC_FIELDS,
  OFFER_SELECT_SQL,
  OFFER_STRING_FIELDS,
  pickOfferFields,
  postgresTokenDuplicate,
  postgresTokenExecutor,
  type OfferSqlRow,
} from './admin-offer-postgres.helpers';
import {
  AdminOfferSavePort,
  type OfferTermsVersionRecord,
  type PartnerCurrencyAccept,
  type ProgrammeEdit,
  type ProgrammeRow,
} from './admin-offer-save.port';
import { partnerCurrencyNotHeld } from './offer-partner-currency-accept';

const OFFERS_TABLE = 'offers';
const TERMS_TABLE = 'brand_terms_versions';

const SOURCE_FIELDS = ['source'] as const;
const CAPS_FIELDS = [
  'currency',
  'cap_currency',
  'max_cap',
  'upsize_max_cap',
] as const;
const UPSIZE_CAP_FIELDS = ['upsize_max_cap', 'currency'] as const;
const HISTORY_FIELDS = [
  'brand_id',
  'offer_name',
  'offer_name_display',
  'currency',
  'countries',
  'countries_iso',
  ...OFFER_PROGRAMME_AUDIT_FIELDS,
] as const;
const SHOP_NOW_FIELDS = [
  'source',
  'offer_id',
  'merchant_id',
  'tracking_link',
  'merchant_domains',
] as const;
const GO_LIVE_FIELDS = [
  'status',
  'disabled',
  'extra_store',
  'partner_availability',
  'cashback_allowed',
  'countries',
  'countries_iso',
  'commission_store',
  'product_type',
  'source',
  'tracking_link',
] as const;
const MEMBER_RATES_FIELDS = [
  'source',
  'offer_id',
  'commission_store',
  'commissions',
  'product_type',
  'upsize_special_commission',
  'upsize_product_types',
] as const;
const CATEGORIES_FIELDS = ['categories'] as const;

function idHexOf(value: unknown): string {
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: () => string }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString().toLowerCase();
  }
  return normalizeObjectIdHex(String(value));
}

function dbColForField(field: string): string {
  if (field === 'createdAt') return 'created_at';
  if (field === 'updatedAt') return 'updated_at';
  return field;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminOfferSavePort}
 * backed by `offers` (`0033` + `0043`) and `brand_terms_versions` (`0040`).
 */
export class PostgresAdminOfferSaveAdapter extends AdminOfferSavePort {
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly termsTable: PgRawSql;

  constructor(
    connection: PgPoolConnection,
    schema?: string,
    private readonly options: { readonly withTerms?: boolean } = {},
  ) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.offersTable = pgTable(OFFERS_TABLE, schema);
    this.termsTable = pgTable(TERMS_TABLE, schema);
  }

  private execFor(tx?: TransactionToken | null): PgQueryExecutor {
    return tx ? postgresTokenExecutor(tx) : this.db;
  }

  private async readStoredOffer(
    offerId: string,
    tx?: TransactionToken | null,
  ): Promise<Record<string, unknown> | null> {
    const exec = this.execFor(tx);
    const id = assertValidOfferId(offerId);
    const row = await exec.queryOne<OfferSqlRow>(
      pgSql`SELECT ${OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE id = ${id}
            LIMIT 1`,
    );
    return row ? mapOfferRowToStored(row) : null;
  }

  async programmeForMarkets(id: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(id);
    return stored ? (stored as ProgrammeRow) : null;
  }

  async programmeSource(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, SOURCE_FIELDS) as ProgrammeRow)
      : null;
  }

  async programmeCaps(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, CAPS_FIELDS) as ProgrammeRow)
      : null;
  }

  async programmeUpsizeCap(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, UPSIZE_CAP_FIELDS) as ProgrammeRow)
      : null;
  }

  async programmeToAccept(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored ? (stored as ProgrammeRow) : null;
  }

  async programmeHistoryFields(
    offerId: string,
    tx?: TransactionToken,
  ): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId, tx);
    return stored
      ? (pickOfferFields(stored, HISTORY_FIELDS) as ProgrammeRow)
      : null;
  }

  async programmeShopNowFields(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, SHOP_NOW_FIELDS) as ProgrammeRow)
      : null;
  }

  async programmeGoLiveFields(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, GO_LIVE_FIELDS) as ProgrammeRow)
      : null;
  }

  async programmeMemberRates(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, MEMBER_RATES_FIELDS) as ProgrammeRow)
      : null;
  }

  async programmeToEdit(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (hydrateOfferRow(stored, { minimize: false }) as ProgrammeRow)
      : null;
  }

  async programmeInRun(
    offerId: string,
    tx: TransactionToken,
  ): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId, tx);
    return stored ? (stored as ProgrammeRow) : null;
  }

  async programmeCategories(
    offerId: string,
    tx: TransactionToken,
  ): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId, tx);
    return stored
      ? (pickOfferFields(stored, CATEGORIES_FIELDS) as ProgrammeRow)
      : null;
  }

  async committedProgramme(offerId: string): Promise<ProgrammeRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (hydrateOfferRow(stored, { minimize: true }) as ProgrammeRow)
      : null;
  }

  async editProgramme(
    offerId: string,
    edit: ProgrammeEdit,
    tx: TransactionToken | null,
  ): Promise<ProgrammeRow | null> {
    const exec = this.execFor(tx);
    const id = assertValidOfferId(offerId);
    const nowIso = new Date().toISOString();

    const sets: PgSqlFragment[] = [pgSql`updated_at = ${nowIso}::timestamptz`];
    const nullAdded: string[] = [];
    const nullRemoved: string[] = [];
    const rawRemoveKeys: string[] = [];
    let clearSourceNull = false;
    let setSourceNull = false;
    const extraPatches: Array<[string, unknown]> = [];

    for (const [key, value] of Object.entries(edit.set)) {
      if (value === undefined) continue;
      if (key === '_id') continue;

      if (key === 'source') {
        if (value === null) {
          sets.push(pgSql`source = NULL`);
          nullAdded.push('source');
          setSourceNull = true;
        } else {
          sets.push(pgSql`source = ${String(value)}`);
          nullRemoved.push('source');
          clearSourceNull = true;
        }
        rawRemoveKeys.push('source');
        continue;
      }

      if (key === 'disabled') {
        if (value === null) {
          sets.push(pgSql`disabled = NULL, disabled_text = NULL`);
          nullAdded.push('disabled');
        } else if (typeof value === 'boolean') {
          sets.push(pgSql`disabled = ${value}, disabled_text = NULL`);
          nullRemoved.push('disabled');
        } else {
          sets.push(pgSql`disabled = NULL, disabled_text = ${String(value)}`);
          nullRemoved.push('disabled');
        }
        rawRemoveKeys.push('disabled');
        continue;
      }

      if (key === 'brand_id') {
        if (value === null) {
          sets.push(pgSql`brand_id = NULL`);
          nullAdded.push('brand_id');
        } else {
          sets.push(pgSql`brand_id = ${idHexOf(value)}`);
          nullRemoved.push('brand_id');
        }
        rawRemoveKeys.push('brand_id');
        continue;
      }

      if (key === 'merchant_domains') {
        if (value === null) {
          sets.push(pgSql`merchant_domains = NULL`);
          nullAdded.push('merchant_domains');
        } else {
          const domains = (value as unknown[]).map(String);
          sets.push(pgSql`merchant_domains = ${domains}::text[]`);
          nullRemoved.push('merchant_domains');
        }
        rawRemoveKeys.push('merchant_domains');
        continue;
      }

      if (OFFER_NUMERIC_FIELDS.has(key)) {
        const col = pgRaw(dbColForField(key));
        if (value === null) {
          sets.push(pgSql`${col} = NULL`);
          nullAdded.push(key);
        } else {
          sets.push(pgSql`${col} = ${String(Number(value))}`);
          nullRemoved.push(key);
        }
        rawRemoveKeys.push(key);
      } else if (OFFER_BOOL_FIELDS.has(key)) {
        const col = pgRaw(dbColForField(key));
        if (value === null) {
          sets.push(pgSql`${col} = NULL`);
          nullAdded.push(key);
        } else {
          sets.push(pgSql`${col} = ${Boolean(value)}`);
          nullRemoved.push(key);
        }
        rawRemoveKeys.push(key);
      } else if (OFFER_DATE_FIELDS.has(key)) {
        const col = pgRaw(dbColForField(key));
        if (value === null) {
          sets.push(pgSql`${col} = NULL`);
          nullAdded.push(key);
        } else {
          sets.push(pgSql`${col} = ${asIsoOrNull(value)}::timestamptz`);
          nullRemoved.push(key);
        }
        rawRemoveKeys.push(key);
      } else if (OFFER_JSONB_FIELDS.has(key)) {
        const col = pgRaw(dbColForField(key));
        if (value === null) {
          sets.push(pgSql`${col} = NULL`);
          nullAdded.push(key);
        } else {
          const serialized = JSON.stringify(plainRows([value])[0]);
          sets.push(pgSql`${col} = ${serialized}::jsonb`);
          nullRemoved.push(key);
        }
        rawRemoveKeys.push(key);
      } else if (OFFER_STRING_FIELDS.has(key)) {
        const col = pgRaw(dbColForField(key));
        if (value === null) {
          sets.push(pgSql`${col} = NULL`);
          nullAdded.push(key);
        } else {
          sets.push(pgSql`${col} = ${String(value)}`);
          nullRemoved.push(key);
        }
        rawRemoveKeys.push(key);
      } else {
        extraPatches.push([key, plainRows([value])[0]]);
      }
    }

    if (edit.unsetPolicyCategory === true) {
      sets.push(pgSql`policy_category_id = NULL`);
      nullRemoved.push('policy_category_id');
      rawRemoveKeys.push('policy_category_id');
    }

    let extraExpr = buildOfferExtraUpdateExpr({
      nullAdded,
      nullRemoved,
      clearSourceNull,
      setSourceNull,
      rawRemoveKeys,
    });
    if (extraPatches.length > 0) {
      const patchJson = JSON.stringify(Object.fromEntries(extraPatches));
      extraExpr = pgSql`NULLIF(COALESCE(${extraExpr}, '{}'::jsonb) || ${patchJson}::jsonb, '{}'::jsonb)`;
    }
    sets.push(pgSql`extra = ${extraExpr}`);

    try {
      const updated = await exec.queryOne<OfferSqlRow>(
        pgSql`UPDATE ${this.offersTable}
              SET ${pgJoin(sets, ', ')}
              WHERE id = ${id}
              RETURNING ${OFFER_SELECT_SQL}`,
      );
      if (!updated) return null;
      return hydrateOfferRow(mapOfferRowToStored(updated), {
        minimize: true,
      }) as ProgrammeRow;
    } catch (error) {
      if (tx && isPgUniqueViolation(error)) {
        throw postgresTokenDuplicate(tx, error);
      }
      throw error;
    }
  }

  async acceptPartnerCurrency(
    accept: PartnerCurrencyAccept,
    tx: TransactionToken | null,
  ): Promise<ProgrammeRow> {
    const exec = this.execFor(tx);
    const id = assertValidOfferId(accept.programId);
    const nowIso = new Date().toISOString();

    const currencyWhere =
      accept.storedCurrency === undefined || accept.storedCurrency === null
        ? pgSql`currency IS NULL AND COALESCE((extra->'_pg_raw_overrides') ? 'currency', false) = false`
        : pgSql`currency = ${String(accept.storedCurrency)}`;

    const maxCapWhere =
      accept.storedCaps.max_cap === undefined ||
      accept.storedCaps.max_cap === null
        ? pgSql`max_cap IS NULL AND COALESCE((extra->'_pg_raw_overrides') ? 'max_cap', false) = false`
        : pgSql`max_cap = ${String(accept.storedCaps.max_cap)}::numeric`;

    const upsizeCapWhere =
      accept.storedCaps.upsize_max_cap === undefined ||
      accept.storedCaps.upsize_max_cap === null
        ? pgSql`upsize_max_cap IS NULL AND COALESCE((extra->'_pg_raw_overrides') ? 'upsize_max_cap', false) = false`
        : pgSql`upsize_max_cap = ${String(accept.storedCaps.upsize_max_cap)}::numeric`;

    const sets: PgSqlFragment[] = [
      pgSql`currency = ${accept.write.currency}`,
      pgSql`cap_currency = ${accept.write.cap_currency}`,
      pgSql`partner_currency_held = NULL`,
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    const nullAdded: string[] = [];
    const nullRemoved: string[] = [
      'currency',
      'cap_currency',
      'partner_currency_held',
    ];
    const rawRemoveKeys = ['currency', 'cap_currency', 'partner_currency_held'];

    if (accept.write.max_cap !== undefined) {
      if (accept.write.max_cap === null) {
        sets.push(pgSql`max_cap = NULL`);
        nullAdded.push('max_cap');
      } else {
        sets.push(pgSql`max_cap = ${String(accept.write.max_cap)}`);
        nullRemoved.push('max_cap');
      }
      rawRemoveKeys.push('max_cap');
    }

    if (accept.write.upsize_max_cap !== undefined) {
      if (accept.write.upsize_max_cap === null) {
        sets.push(pgSql`upsize_max_cap = NULL`);
        nullAdded.push('upsize_max_cap');
      } else {
        sets.push(
          pgSql`upsize_max_cap = ${String(accept.write.upsize_max_cap)}`,
        );
        nullRemoved.push('upsize_max_cap');
      }
      rawRemoveKeys.push('upsize_max_cap');
    }

    const extraExpr = buildOfferExtraUpdateExpr({
      nullAdded,
      nullRemoved,
      rawRemoveKeys,
    });
    sets.push(pgSql`extra = ${extraExpr}`);

    try {
      const updated = await exec.queryOne<OfferSqlRow>(
        pgSql`UPDATE ${this.offersTable}
              SET ${pgJoin(sets, ', ')}
              WHERE id = ${id}
                AND ${currencyWhere}
                AND ${maxCapWhere}
                AND ${upsizeCapWhere}
                AND (partner_currency_held->>'currency') = ${accept.held.currency}
                AND (partner_currency_held->>'kept') = ${accept.held.kept}
              RETURNING ${OFFER_SELECT_SQL}`,
      );
      if (!updated) throw partnerCurrencyNotHeld();
      return mapOfferRowToStored(updated) as ProgrammeRow;
    } catch (error) {
      if (tx && isPgUniqueViolation(error)) {
        throw postgresTokenDuplicate(tx, error);
      }
      throw error;
    }
  }

  async addOfferTermsVersion(
    record: OfferTermsVersionRecord,
    tx: TransactionToken | null,
  ): Promise<void> {
    const exec = this.execFor(tx);
    if (this.options.withTerms === false) return;

    const id =
      record._id !== undefined
        ? idHexOf(record._id)
        : randomBytes(12).toString('hex');
    const nowIso = new Date().toISOString();

    const eff = record.effective_from;
    let effIso: string | null = null;
    let effKind: string | null = null;
    let effRaw: string | null = null;
    if (Object.prototype.hasOwnProperty.call(record, 'effective_from')) {
      if (eff instanceof Date) {
        effKind = 'date';
        effIso = eff.toISOString();
      } else if (typeof eff === 'string') {
        effKind = 'string';
        effRaw = JSON.stringify(eff);
      } else if (typeof eff === 'number') {
        effKind = 'number';
        effRaw = JSON.stringify(eff);
      } else if (eff === null) {
        effKind = 'null';
      }
    }

    let offerIdNum: string | null = null;
    let offerIdText: string | null = null;
    let offerIdKind: string | null = null;
    if (Object.prototype.hasOwnProperty.call(record, 'offer_id')) {
      if (typeof record.offer_id === 'number') {
        offerIdKind = 'number';
        offerIdNum = String(record.offer_id);
      } else if (typeof record.offer_id === 'string') {
        offerIdKind = 'string';
        offerIdText = record.offer_id;
      } else if (record.offer_id === null) {
        offerIdKind = 'null';
      }
    }

    const nullFields: string[] = [];
    for (const field of [
      'scope',
      'offer_source',
      'offer_ref',
      'before',
      'after',
      'actor_label',
      'actor_role',
      'fee_rate_id',
    ]) {
      if (
        Object.prototype.hasOwnProperty.call(record, field) &&
        record[field] === null
      ) {
        nullFields.push(field);
      }
    }
    const extra: Record<string, unknown> = {};
    if (nullFields.length > 0) extra._pg_null_fields = nullFields;

    try {
      await exec.execute(
        pgSql`INSERT INTO ${this.termsTable} (
                id, scope, effective_from, effective_from_kind, effective_from_raw,
                before, after, actor_id, actor_id_is_null, actor_label, actor_role,
                fee_rate_id, offer_ref, offer_source, offer_id, offer_id_kind,
                offer_id_text, recorded_at, version, extra
              ) VALUES (
                ${id},
                ${typeof record.scope === 'string' ? record.scope : null},
                ${effIso}::timestamptz,
                ${effKind},
                ${effRaw}::jsonb,
                ${
                  record.before !== undefined && record.before !== null
                    ? JSON.stringify(plainRows([record.before])[0])
                    : null
                }::jsonb,
                ${
                  record.after !== undefined && record.after !== null
                    ? JSON.stringify(plainRows([record.after])[0])
                    : null
                }::jsonb,
                ${typeof record.actor_id === 'string' ? record.actor_id : null},
                ${record.actor_id === null ? true : null},
                ${
                  record.actor_label !== undefined &&
                  record.actor_label !== null
                    ? JSON.stringify(record.actor_label)
                    : null
                }::jsonb,
                ${
                  record.actor_role !== undefined && record.actor_role !== null
                    ? JSON.stringify(record.actor_role)
                    : null
                }::jsonb,
                ${
                  record.fee_rate_id !== undefined &&
                  record.fee_rate_id !== null
                    ? idHexOf(record.fee_rate_id)
                    : null
                },
                ${
                  record.offer_ref !== undefined && record.offer_ref !== null
                    ? idHexOf(record.offer_ref)
                    : null
                },
                ${
                  typeof record.offer_source === 'string'
                    ? record.offer_source
                    : null
                },
                ${offerIdNum},
                ${offerIdKind},
                ${offerIdText},
                ${nowIso}::timestamptz,
                ${0},
                ${
                  Object.keys(extra).length > 0 ? JSON.stringify(extra) : null
                }::jsonb
              )`,
      );
    } catch (error) {
      if (tx && isPgUniqueViolation(error)) {
        throw postgresTokenDuplicate(tx, error);
      }
      throw error;
    }
  }
}
