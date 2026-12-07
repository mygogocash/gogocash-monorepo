import {
  asIsoOrNull,
  normalizeObjectIdHex,
  utcCol,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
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

import {
  assertValidOfferId,
  buildOfferExtraUpdateExpr,
  extraObjectOf,
  hydrateOfferRow,
  mapOfferRowToStored,
  OFFER_SELECT_SQL,
  pickOfferFields,
  reviveNestedDates,
  TIMESTAMP_PATTERN,
  type OfferSqlRow,
} from './admin-offer-postgres.helpers';
import {
  AdminOfferReviewPort,
  type FeeStructureRow,
  type MemberRateOfferRow,
  type OfferApproval,
  type OfferMarketChange,
  type OfferMarketListRow,
  type OfferMarketsRow,
  type OfferRejection,
  type OfferReviewRow,
  type OfferTermsKey,
  type OfferTermsVersionRow,
  type ReviewedOfferRow,
  type TermsHistoryOfferRow,
  type XtraShopRow,
} from './admin-offer-review.port';

const OFFERS_TABLE = 'offers';
const FEE_RATES_TABLE = 'fee_rates';
const INVOLVE_SHOPS_TABLE = 'involve_shops';
const TERMS_TABLE = 'brand_terms_versions';

const MARKET_FIELDS = ['countries_iso', 'countries'] as const;
const MEMBER_RATE_FIELDS = [
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'commission_store',
  'commissions',
  'product_type',
  'upsize_special_commission',
  'upsize_product_types',
  'countries',
  'countries_iso',
] as const;
const TERMS_OFFER_FIELDS = [
  'source',
  'offer_id',
  'countries',
  'countries_iso',
] as const;

type FeeRateSqlRow = {
  id: string;
  system: string | number | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  store: string | number | null;
  store_kind: string | null;
  store_raw: string | null;
  minimum_withdraw: string | number | null;
  minimum_withdraw_kind: string | null;
  minimum_withdraw_raw: string | null;
  minimum_withdraw_thb: string | number | null;
  minimum_withdraw_thb_kind: string | null;
  minimum_withdraw_thb_raw: string | null;
  minimum_withdraw_usd: string | number | null;
  minimum_withdraw_usd_kind: string | null;
  minimum_withdraw_usd_raw: string | null;
  fee_withdraw_thb: string | number | null;
  fee_withdraw_thb_kind: string | null;
  fee_withdraw_thb_raw: string | null;
  fee_withdraw_usd: string | number | null;
  fee_withdraw_usd_kind: string | null;
  fee_withdraw_usd_raw: string | null;
  max_cap: string | number | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
  withdraw_regions: unknown;
  global_max_cap_mode: string | null;
  global_max_cap_percent: string | number | null;
  global_max_cap_percent_kind: string | null;
  global_max_cap_percent_raw: string | null;
  global_max_cap_amount: string | number | null;
  global_max_cap_amount_kind: string | null;
  global_max_cap_amount_raw: string | null;
  global_max_cap_currency: string | null;
  global_withdraw_fee: string | number | null;
  global_withdraw_fee_kind: string | null;
  global_withdraw_fee_raw: string | null;
  global_minimum_withdraw: string | number | null;
  global_minimum_withdraw_kind: string | null;
  global_minimum_withdraw_raw: string | null;
  global_withdraw_currency: string | null;
  withdraw_processing_days_min: number | null;
  withdraw_processing_days_max: number | null;
  referral_bonus_percent: string | number | null;
  referral_bonus_percent_stored: boolean | null;
  referral_bonus_percent_kind: string | null;
  referral_bonus_percent_raw: string | null;
  created_at: string | null;
  updated_at: string | null;
  extra: unknown;
};

type XtraShopSqlRow = {
  id: string;
  shop_id: string | null;
  shop_id_kind: string | null;
  shop_name: string | null;
  cashback_rate: string | number | null;
  cashback_rate_text: string | null;
  cashback_rate_kind: string | null;
  commission_rate_raw: string | null;
};

type TermsVersionSqlRow = {
  id: string;
  scope: string | null;
  effective_from: string | null;
  effective_from_kind: string | null;
  effective_from_raw: unknown;
  before: unknown;
  after: unknown;
  actor_id: string | null;
  actor_id_is_null: boolean | null;
  actor_label: unknown;
  actor_role: unknown;
  fee_rate_id: string | null;
  offer_ref: string | null;
  offer_source: string | null;
  offer_id: string | number | null;
  offer_id_kind: string | null;
  offer_id_text: string | null;
  recorded_at: string | null;
  version: number | null;
  extra: unknown;
};

function decodeFeeNumberField(
  numVal: string | number | null,
  kind: string | null,
  rawVal: string | null,
): number | null | undefined {
  if (kind === 'number' && numVal !== null) return Number(numVal);
  if (kind === 'text' && rawVal !== null) return Number(rawVal);
  if (kind === 'null') return null;
  if (numVal !== null) return Number(numVal);
  return undefined;
}

function hydrateFeeRateRow(row: FeeRateSqlRow): FeeStructureRow {
  const out: Record<string, unknown> = { _id: row.id };
  const numFields: Array<[string, number | null | undefined]> = [
    [
      'system',
      decodeFeeNumberField(row.system, row.system_kind, row.system_raw),
    ],
    ['store', decodeFeeNumberField(row.store, row.store_kind, row.store_raw)],
    [
      'minimum_withdraw',
      decodeFeeNumberField(
        row.minimum_withdraw,
        row.minimum_withdraw_kind,
        row.minimum_withdraw_raw,
      ),
    ],
    [
      'minimum_withdraw_thb',
      decodeFeeNumberField(
        row.minimum_withdraw_thb,
        row.minimum_withdraw_thb_kind,
        row.minimum_withdraw_thb_raw,
      ),
    ],
    [
      'minimum_withdraw_usd',
      decodeFeeNumberField(
        row.minimum_withdraw_usd,
        row.minimum_withdraw_usd_kind,
        row.minimum_withdraw_usd_raw,
      ),
    ],
    [
      'fee_withdraw_thb',
      decodeFeeNumberField(
        row.fee_withdraw_thb,
        row.fee_withdraw_thb_kind,
        row.fee_withdraw_thb_raw,
      ),
    ],
    [
      'fee_withdraw_usd',
      decodeFeeNumberField(
        row.fee_withdraw_usd,
        row.fee_withdraw_usd_kind,
        row.fee_withdraw_usd_raw,
      ),
    ],
    [
      'max_cap',
      decodeFeeNumberField(row.max_cap, row.max_cap_kind, row.max_cap_raw),
    ],
    [
      'global_max_cap_percent',
      decodeFeeNumberField(
        row.global_max_cap_percent,
        row.global_max_cap_percent_kind,
        row.global_max_cap_percent_raw,
      ),
    ],
    [
      'global_max_cap_amount',
      decodeFeeNumberField(
        row.global_max_cap_amount,
        row.global_max_cap_amount_kind,
        row.global_max_cap_amount_raw,
      ),
    ],
    [
      'global_withdraw_fee',
      decodeFeeNumberField(
        row.global_withdraw_fee,
        row.global_withdraw_fee_kind,
        row.global_withdraw_fee_raw,
      ),
    ],
    [
      'global_minimum_withdraw',
      decodeFeeNumberField(
        row.global_minimum_withdraw,
        row.global_minimum_withdraw_kind,
        row.global_minimum_withdraw_raw,
      ),
    ],
    [
      'referral_bonus_percent',
      decodeFeeNumberField(
        row.referral_bonus_percent,
        row.referral_bonus_percent_kind,
        row.referral_bonus_percent_raw,
      ),
    ],
  ];

  for (const [k, v] of numFields) {
    if (v !== undefined) out[k] = v;
  }

  out.withdraw_regions = Array.isArray(row.withdraw_regions)
    ? reviveNestedDates(row.withdraw_regions)
    : [];
  out.global_max_cap_mode = row.global_max_cap_mode ?? 'percent';
  if (out.global_max_cap_percent === undefined) out.global_max_cap_percent = 0;
  if (out.global_max_cap_amount === undefined) out.global_max_cap_amount = 0;
  out.global_max_cap_currency = row.global_max_cap_currency ?? 'THB';
  if (row.global_withdraw_currency !== null) {
    out.global_withdraw_currency = row.global_withdraw_currency;
  }
  out.withdraw_processing_days_min = row.withdraw_processing_days_min ?? 3;
  out.withdraw_processing_days_max = row.withdraw_processing_days_max ?? 5;
  if (out.referral_bonus_percent === undefined) out.referral_bonus_percent = 10;
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);

  const extra = extraObjectOf(row.extra);
  for (const [k, v] of Object.entries(extra)) {
    if (k === '_pg_null_fields') continue;
    out[k] = reviveNestedDates(v);
  }
  return out as FeeStructureRow;
}

function mapTermsRow(row: TermsVersionSqlRow): OfferTermsVersionRow {
  const extra = extraObjectOf(row.extra);
  const nullFieldsRaw = extra._pg_null_fields;
  const nullFields = Array.isArray(nullFieldsRaw)
    ? new Set(nullFieldsRaw.filter((v): v is string => typeof v === 'string'))
    : new Set<string>();

  const out: Record<string, unknown> = { _id: row.id };
  if (row.scope !== null) out.scope = row.scope;
  else if (nullFields.has('scope')) out.scope = null;

  if (row.offer_source !== null) out.offer_source = row.offer_source;
  else if (nullFields.has('offer_source')) out.offer_source = null;

  if (row.offer_id_kind === 'number' && row.offer_id !== null) {
    out.offer_id = Number(row.offer_id);
  } else if (row.offer_id_kind === 'string' && row.offer_id_text !== null) {
    out.offer_id = row.offer_id_text;
  } else if (row.offer_id_kind === 'null') {
    out.offer_id = null;
  }

  if (row.offer_ref !== null) out.offer_ref = row.offer_ref;
  else if (nullFields.has('offer_ref')) out.offer_ref = null;

  if (row.effective_from_kind === 'date' && row.effective_from !== null) {
    out.effective_from = new Date(row.effective_from);
  } else if (row.effective_from_kind === 'string') {
    out.effective_from = String(row.effective_from_raw);
  } else if (row.effective_from_kind === 'number') {
    out.effective_from = Number(row.effective_from_raw);
  } else if (row.effective_from_kind === 'null') {
    out.effective_from = null;
  }

  if (row.before !== null) out.before = reviveNestedDates(row.before);
  else if (nullFields.has('before')) out.before = null;

  if (row.after !== null) out.after = reviveNestedDates(row.after);
  else if (nullFields.has('after')) out.after = null;

  if (row.actor_id_is_null) out.actor_id = null;
  else if (row.actor_id !== null) out.actor_id = row.actor_id;

  if (row.actor_label !== null) {
    out.actor_label = reviveNestedDates(row.actor_label);
  } else if (nullFields.has('actor_label')) {
    out.actor_label = null;
  }

  if (row.actor_role !== null) {
    out.actor_role = reviveNestedDates(row.actor_role);
  } else if (nullFields.has('actor_role')) {
    out.actor_role = null;
  }

  if (row.fee_rate_id !== null) out.fee_rate_id = row.fee_rate_id;
  else if (nullFields.has('fee_rate_id')) out.fee_rate_id = null;

  if (row.recorded_at !== null) {
    out.recorded_at = new Date(row.recorded_at);
  } else if (nullFields.has('recorded_at')) {
    out.recorded_at = null;
  }

  if (row.version !== null) out.__v = row.version;

  for (const [k, v] of Object.entries(extra)) {
    if (k === '_pg_null_fields') continue;
    out[k] = reviveNestedDates(v);
  }
  return out as OfferTermsVersionRow;
}

/**
 * Direct-pg PostgreSQL adapter for {@link AdminOfferReviewPort}
 * backed by `offers`, `fee_rates`, `involve_shops`, and `brand_terms_versions`.
 */
export class PostgresAdminOfferReviewAdapter extends AdminOfferReviewPort {
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly shopsTable: PgRawSql;
  private readonly termsTable: PgRawSql;

  constructor(
    connection: PgPoolConnection,
    schema?: string,
    private readonly options: {
      readonly withXtraShops?: boolean;
      readonly withTerms?: boolean;
    } = {},
  ) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.offersTable = pgTable(OFFERS_TABLE, schema);
    this.feeRatesTable = pgTable(FEE_RATES_TABLE, schema);
    this.shopsTable = pgTable(INVOLVE_SHOPS_TABLE, schema);
    this.termsTable = pgTable(TERMS_TABLE, schema);
  }

  private async readStoredOffer(
    offerId: string,
    exec: PgQueryExecutor = this.db,
  ): Promise<Record<string, unknown> | null> {
    const id = assertValidOfferId(offerId);
    const row = await exec.queryOne<OfferSqlRow>(
      pgSql`SELECT ${OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE id = ${id}
            LIMIT 1`,
    );
    return row ? mapOfferRowToStored(row) : null;
  }

  async offerMarkets(offerId: string): Promise<OfferMarketsRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, MARKET_FIELDS) as OfferMarketsRow)
      : null;
  }

  async changeOfferMarket(
    offerId: string,
    change: OfferMarketChange,
  ): Promise<OfferMarketListRow | null> {
    const id = assertValidOfferId(offerId);
    const nowIso = new Date().toISOString();

    return this.db.runInPoolTransaction(async (tx) => {
      const current = await tx.queryOne<{
        id: string;
        countries_iso: unknown;
        extra: unknown;
      }>(
        pgSql`SELECT id, countries_iso, extra
              FROM ${this.offersTable}
              WHERE id = ${id}
              FOR UPDATE`,
      );
      if (!current) return null;

      const extra = extraObjectOf(current.extra);
      const nullFieldsRaw = extra._pg_null_fields;
      const wasExplicitNull =
        Array.isArray(nullFieldsRaw) && nullFieldsRaw.includes('countries_iso');

      let nextCountriesIso: unknown[] | null = null;
      let storedList = false;

      if (current.countries_iso !== null) {
        if (!Array.isArray(current.countries_iso)) {
          throw new Error(
            'Cannot apply array market update to non-array countries_iso',
          );
        }
        const existing = [...(current.countries_iso as unknown[])];
        storedList = true;
        if (change.op === 'add') {
          nextCountriesIso = existing.includes(change.market)
            ? existing
            : [...existing, change.market];
        } else {
          nextCountriesIso = existing.filter((m) => m !== change.market);
        }
      } else if (wasExplicitNull) {
        if (change.op === 'add') {
          throw new Error(
            'Cannot apply $addToSet on null countries_iso without replacing',
          );
        }
        // Mongo $pull on null fails with write error on null field in Mongoose too.
        throw new Error('Cannot apply $pull on null countries_iso');
      } else if (change.op === 'add') {
        storedList = true;
        nextCountriesIso = [change.market];
      }

      const countriesJson =
        storedList && nextCountriesIso !== null
          ? JSON.stringify(nextCountriesIso)
          : null;
      const extraExpr = buildOfferExtraUpdateExpr({
        nullAdded: [],
        nullRemoved: storedList ? ['countries_iso'] : [],
      });

      const updated = await tx.queryOne<{
        id: string;
        countries_iso: unknown;
      }>(
        pgSql`UPDATE ${this.offersTable}
              SET countries_iso = ${countriesJson}::jsonb,
                  updated_at = ${nowIso}::timestamptz,
                  extra = ${extraExpr}
              WHERE id = ${id}
              RETURNING id, countries_iso`,
      );
      if (!updated) return null;
      return updated.countries_iso !== null
        ? {
            _id: updated.id,
            countries_iso: updated.countries_iso,
          }
        : { _id: updated.id };
    });
  }

  async offerToReview(offerId: string): Promise<OfferReviewRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored ? (stored as OfferReviewRow) : null;
  }

  async approveOffer(
    offerId: string,
    approval: OfferApproval,
  ): Promise<ReviewedOfferRow | null> {
    const id = assertValidOfferId(offerId);
    const nowIso = new Date().toISOString();
    const reviewedAtIso = asIsoOrNull(approval.reviewed_at);

    const sets: PgSqlFragment[] = [
      pgSql`status = 'approved'`,
      pgSql`reviewed_by = ${approval.reviewed_by}`,
      pgSql`reviewed_at = ${reviewedAtIso}::timestamptz`,
      pgSql`rejection_reason = NULL`,
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    const clearedKeys = [
      'status',
      'reviewed_by',
      'reviewed_at',
      'rejection_reason',
    ];

    if (approval.offer_name !== undefined) {
      sets.push(pgSql`offer_name = ${approval.offer_name}`);
      clearedKeys.push('offer_name');
    }
    if (approval.offer_name_display !== undefined) {
      sets.push(pgSql`offer_name_display = ${approval.offer_name_display}`);
      clearedKeys.push('offer_name_display');
    }
    if (approval.cashback_allowed !== undefined) {
      sets.push(pgSql`cashback_allowed = ${approval.cashback_allowed}`);
      clearedKeys.push('cashback_allowed');
    }

    const extraExpr = buildOfferExtraUpdateExpr({
      nullAdded: [],
      nullRemoved: clearedKeys,
      rawRemoveKeys: clearedKeys,
    });
    sets.push(pgSql`extra = ${extraExpr}`);

    const cashbackGuard =
      approval.cashback_allowed !== undefined
        ? pgSql` AND cashback_allowed IS NULL AND COALESCE((extra->'_pg_raw_overrides') ? 'cashback_allowed', false) = false`
        : pgSql``;

    const updated = await this.db.queryOne<OfferSqlRow>(
      pgSql`UPDATE ${this.offersTable}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ${id}${cashbackGuard}
            RETURNING ${OFFER_SELECT_SQL}`,
    );
    if (!updated) return null;
    return hydrateOfferRow(mapOfferRowToStored(updated), {
      minimize: true,
    }) as ReviewedOfferRow;
  }

  async rejectOffer(
    offerId: string,
    rejection: OfferRejection,
  ): Promise<ReviewedOfferRow | null> {
    const id = assertValidOfferId(offerId);
    const nowIso = new Date().toISOString();
    const reviewedAtIso = asIsoOrNull(rejection.reviewed_at);
    const clearedKeys = [
      'status',
      'extra_store',
      'reviewed_by',
      'reviewed_at',
      'rejection_reason',
    ];
    const extraExpr = buildOfferExtraUpdateExpr({
      nullAdded: [],
      nullRemoved: clearedKeys,
      rawRemoveKeys: clearedKeys,
    });

    const updated = await this.db.queryOne<OfferSqlRow>(
      pgSql`UPDATE ${this.offersTable}
            SET status = 'rejected',
                extra_store = false,
                reviewed_by = ${rejection.reviewed_by},
                reviewed_at = ${reviewedAtIso}::timestamptz,
                rejection_reason = ${rejection.rejection_reason},
                updated_at = ${nowIso}::timestamptz,
                extra = ${extraExpr}
            WHERE id = ${id}
            RETURNING ${OFFER_SELECT_SQL}`,
    );
    if (!updated) return null;
    return hydrateOfferRow(mapOfferRowToStored(updated), {
      minimize: true,
    }) as ReviewedOfferRow;
  }

  async memberRateOffer(offerId: string): Promise<MemberRateOfferRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, MEMBER_RATE_FIELDS) as MemberRateOfferRow)
      : null;
  }

  async activeXtraShops(offerId: string): Promise<XtraShopRow[]> {
    const id = assertValidOfferId(offerId);
    if (this.options.withXtraShops === false) return [];
    const rows = await this.db.query<XtraShopSqlRow>(
      pgSql`SELECT id, shop_id, shop_id_kind, shop_name,
                   cashback_rate, cashback_rate_text, cashback_rate_kind,
                   commission_rate_raw
            FROM ${this.shopsTable}
            WHERE offer_id_kind = 'objectid'
              AND offer_id = ${id}
              AND active_kind = 'bool'
              AND active = TRUE
              AND source = 'involve_shopeextra'
            ORDER BY ctid ASC`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.shop_id_kind === 'number' && row.shop_id !== null) {
        out.shopId = Number(row.shop_id);
      } else if (row.shop_id !== null) {
        out.shopId = row.shop_id;
      }
      if (row.shop_name !== null) out.shopName = row.shop_name;
      if (row.cashback_rate_kind === 'number' && row.cashback_rate !== null) {
        out.cashbackRate = Number(row.cashback_rate);
      } else if (
        row.cashback_rate_kind === 'string' &&
        row.cashback_rate_text !== null
      ) {
        out.cashbackRate = row.cashback_rate_text;
      }
      if (row.commission_rate_raw !== null) {
        out.commissionRateRaw = row.commission_rate_raw;
      }
      return out as XtraShopRow;
    });
  }

  async feeStructure(): Promise<FeeStructureRow | null> {
    const row = await this.db.queryOne<FeeRateSqlRow>(
      pgSql`SELECT id, system, system_stored, system_kind, system_raw,
                   store, store_kind, store_raw,
                   minimum_withdraw, minimum_withdraw_kind, minimum_withdraw_raw,
                   minimum_withdraw_thb, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
                   minimum_withdraw_usd, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
                   fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
                   fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
                   max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
                   withdraw_regions, global_max_cap_mode,
                   global_max_cap_percent, global_max_cap_percent_kind, global_max_cap_percent_raw,
                   global_max_cap_amount, global_max_cap_amount_kind, global_max_cap_amount_raw,
                   global_max_cap_currency,
                   global_withdraw_fee, global_withdraw_fee_kind, global_withdraw_fee_raw,
                   global_minimum_withdraw, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
                   global_withdraw_currency,
                   withdraw_processing_days_min, withdraw_processing_days_max,
                   referral_bonus_percent, referral_bonus_percent_stored,
                   referral_bonus_percent_kind, referral_bonus_percent_raw,
                   ${pgRaw(utcCol('created_at'))}, ${pgRaw(utcCol('updated_at'))},
                   extra
            FROM ${this.feeRatesTable}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    return row ? hydrateFeeRateRow(row) : null;
  }

  async termsHistoryOffer(
    offerId: string,
  ): Promise<TermsHistoryOfferRow | null> {
    const stored = await this.readStoredOffer(offerId);
    return stored
      ? (pickOfferFields(stored, TERMS_OFFER_FIELDS) as TermsHistoryOfferRow)
      : null;
  }

  async offerTermsVersions(
    key: OfferTermsKey,
  ): Promise<OfferTermsVersionRow[] | undefined> {
    const offerRef = assertValidOfferId(key.offerRef);
    if (this.options.withTerms === false) return undefined;

    const offerIds: readonly (number | null)[] = key.offerIds;
    const includeNull = offerIds.includes(null);
    const numericId = offerIds.find((v): v is number => typeof v === 'number');

    let offerIdWhere: PgSqlFragment;
    if (numericId !== undefined && includeNull) {
      offerIdWhere = pgSql`((offer_id_kind = 'number' AND offer_id = ${numericId}) OR offer_id_kind = 'null' OR offer_id_kind IS NULL)`;
    } else if (numericId !== undefined) {
      offerIdWhere = pgSql`(offer_id_kind = 'number' AND offer_id = ${numericId})`;
    } else {
      offerIdWhere = pgSql`(offer_id_kind = 'null' OR offer_id_kind IS NULL)`;
    }

    const rows = await this.db.query<TermsVersionSqlRow>(
      pgSql`SELECT id, scope, ${pgRaw(utcCol('effective_from'))},
                   effective_from_kind, effective_from_raw,
                   before, after, actor_id, actor_id_is_null,
                   actor_label, actor_role, fee_rate_id, offer_ref,
                   offer_source, offer_id, offer_id_kind, offer_id_text,
                   ${pgRaw(utcCol('recorded_at'))}, version, extra
            FROM ${this.termsTable}
            WHERE scope = 'offer'
              AND offer_source = ${key.offerSource}
              AND offer_ref = ${normalizeObjectIdHex(offerRef)}
              AND ${offerIdWhere}
            ORDER BY
              CASE effective_from_kind
                WHEN 'date' THEN 3
                WHEN 'string' THEN 2
                WHEN 'number' THEN 1
                ELSE 0
              END DESC,
              effective_from DESC NULLS LAST,
              CASE
                WHEN effective_from_kind = 'string'
                  THEN (effective_from_raw #>> '{}')
                ELSE NULL
              END COLLATE "C" DESC NULLS LAST,
              CASE
                WHEN effective_from_kind = 'number'
                  THEN (effective_from_raw::text)::numeric
                ELSE NULL
              END DESC NULLS LAST,
              id COLLATE "C" DESC`,
    );
    return rows.map((r) => {
      const mapped = mapTermsRow(r);
      if (
        typeof mapped.effective_from === 'string' &&
        TIMESTAMP_PATTERN.test(mapped.effective_from)
      ) {
        // String timestamps stay string in lean offerTermsVersions.
        return mapped;
      }
      return mapped;
    });
  }
}
