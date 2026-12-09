import { Types } from 'mongoose';

import {
  escapeLikeLiteral,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
} from 'src/admin/admin-b2-pg.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from 'src/offer/program-fee-mode';
import type { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';

import {
  buildBrandMarkerStripSets,
  buildBrandPatchSetsSql,
  buildOfferSetFragments,
  buildStagedImportColumns,
  CANDIDATE_OFFER_SELECT_SQL,
  decodeCandidateOfferRow,
  decodeGroupingMovingOutRow,
  decodeProductImportRow,
  encodeBrandTermsInsert,
  hydrateBrandRowFromPg,
  type PgGroupingMovingOutSqlRow,
  type PgProductImportSqlRow,
  PRODUCT_IMPORT_SELECT_SQL,
  serializeSwitchOffRecord,
} from './brand-ops.postgres.codec';
import {
  type ActiveGroupingRow,
  BrandOpsPort,
  type GroupingMovingOutRow,
} from './brand-ops.port';
import {
  BRAND_FULL_SELECT_SQL,
  BRAND_OFFER_SELECT_SQL,
  decodeOfferRowForBrand,
  type PgBrandFullRow,
  type PgBrandOfferSqlRow,
} from './brand-postgres.helpers';
import type { UpdateBrandDto } from './dto/update-brand.dto';
import type { AffiliateProductImport } from './schemas/affiliate-product-import.schema';
import type { BrandDocument, BrandSwitchedOff } from './schemas/brand.schema';

const MANAGED_SOURCES = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
] as const;

const OFFER_BRAND_KIND_OK_SQL = pgSql`(brand_id_kind IS NULL OR brand_id_kind = 'objectid')`;
const OFFER_LIVE_SQL = pgSql`disabled IS DISTINCT FROM TRUE AND (disabled_text IS NULL OR disabled_text <> 'true')`;
const OFFER_DISABLED_SQL = pgSql`(disabled IS TRUE OR disabled_text = 'true')`;
const BRAND_SWITCH_STRIP_KEYS = [
  'disabled',
  'switched_off',
  'updatedAt',
  'updated_at',
] as const;

/**
 * Direct-pg PostgreSQL adapter for {@link BrandOpsPort} (Wave 4D-2), backed
 * by `brands`, `offers`, `fee_rates`, `brand_terms_versions`,
 * `affiliate_product_imports`, `catalog_products`, and `brand_groupings`.
 */
export class PostgresBrandOpsAdapter extends BrandOpsPort {
  private readonly connection: PgConnection;
  private readonly db: PgQueryExecutor;
  private readonly brandsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly brandTermsTable: PgRawSql;
  private readonly productImportsTable: PgRawSql;
  private readonly catalogProductsTable: PgRawSql;
  private readonly brandGroupingsTable: PgRawSql;
  private readonly withTerms: boolean;

  constructor(
    connection: PgConnection,
    schema?: string,
    options: { readonly withTerms?: boolean } = {},
  ) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.connection = connection;
    this.db = toPgExecutor(connection);
    this.brandsTable = pgTable('brands', schema);
    this.offersTable = pgTable('offers', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.brandTermsTable = pgTable('brand_terms_versions', schema);
    this.productImportsTable = pgTable('affiliate_product_imports', schema);
    this.catalogProductsTable = pgTable('catalog_products', schema);
    this.brandGroupingsTable = pgTable('brand_groupings', schema);
    this.withTerms = options.withTerms !== false;
  }

  private execFor(tx?: TransactionToken): PgQueryExecutor {
    return resolvePgExecutor(this.connection, tx);
  }

  readManualFeeFlagPercent(): Promise<number | undefined> {
    return manualFeeFlagPercent({
      findOne: () => ({
        lean: () =>
          this.db.queryOne<{ system: unknown }>(
            pgSql`SELECT system FROM ${this.feeRatesTable} LIMIT 1`,
          ),
      }),
    });
  }

  readManualFeeFlagBeforeForIntegration(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const offerHex = requireObjectIdHex(integrationId, 'integration_id');
    return manualFeeFlagBefore(
      {
        findOne: () => ({
          select: () => ({
            lean: async () => {
              const row = await this.db.queryOne<PgBrandOfferSqlRow>(
                pgSql`SELECT ${BRAND_OFFER_SELECT_SQL}
                      FROM ${this.offersTable}
                      WHERE id = ${offerHex}
                        AND brand_id = ${brandHex}
                        AND ${OFFER_BRAND_KIND_OK_SQL}
                        AND sync_mode = 'managed'
                      LIMIT 1`,
              );
              return row
                ? decodeOfferRowForBrand(row, { hydrate: false })
                : null;
            },
          }),
        }),
      },
      { _id: integrationId, brand_id: brandId, sync_mode: 'managed' },
      feePercent,
    );
  }

  hasBrandTermsHistory(): boolean {
    return this.withTerms;
  }

  async createBrandTermsVersion(
    record: Record<string, unknown>,
  ): Promise<void> {
    if (!this.withTerms) return;
    const p = encodeBrandTermsInsert(record);
    await this.db.execute(pgSql`
      INSERT INTO ${this.brandTermsTable} (
        id, scope, effective_from, effective_from_kind, effective_from_raw,
        before, after, actor_id, actor_id_is_null, actor_label, actor_role,
        fee_rate_id, offer_ref, offer_source, offer_id, offer_id_kind,
        offer_id_text, recorded_at, version, extra
      ) VALUES (
        ${p.id},
        ${p.scope},
        ${p.effIso}::timestamptz,
        ${p.effKind},
        ${p.effRaw}::jsonb,
        ${p.beforeJson}::jsonb,
        ${p.afterJson}::jsonb,
        ${p.actorId},
        ${p.actorIdIsNull},
        ${p.actorLabelJson}::jsonb,
        ${p.actorRoleJson}::jsonb,
        ${p.feeRateId},
        ${p.offerRef},
        ${p.offerSource},
        ${p.offerIdNum},
        ${p.offerIdKind},
        ${p.offerIdText},
        ${p.recordedAtIso}::timestamptz,
        ${0},
        ${p.extraJson}::jsonb
      )
    `);
  }

  async findIntegrationOfBrand(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
  ): Promise<Offer | null> {
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const offerHex = requireObjectIdHex(integrationId, 'integration_id');
    const row = await this.db.queryOne<PgBrandOfferSqlRow>(
      pgSql`SELECT ${BRAND_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE id = ${offerHex}
              AND brand_id = ${brandHex}
              AND ${OFFER_BRAND_KIND_OK_SQL}
            LIMIT 1`,
    );
    return row
      ? (decodeOfferRowForBrand(row, { hydrate: false }) as unknown as Offer)
      : null;
  }

  async updateManagedIntegrationSyncOutcome(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    patch: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<OfferDocument | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const offerHex = requireObjectIdHex(integrationId, 'integration_id');
    const nowIso = toIsoParam(new Date())!;
    const sets = buildOfferSetFragments(patch, nowIso);
    try {
      const updated = await exec.queryOne<PgBrandOfferSqlRow>(
        pgSql`UPDATE ${this.offersTable}
              SET ${pgJoin(sets, ', ')}
              WHERE id = ${offerHex}
                AND brand_id = ${brandHex}
                AND ${OFFER_BRAND_KIND_OK_SQL}
                AND sync_mode = 'managed'
              RETURNING ${BRAND_OFFER_SELECT_SQL}`,
      );
      return updated
        ? (decodeOfferRowForBrand(updated, {
            hydrate: true,
          }) as unknown as OfferDocument)
        : null;
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async listProductImports(
    brandId: Types.ObjectId,
    status?: 'pending_review' | 'approved' | 'rejected',
  ): Promise<AffiliateProductImport[]> {
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const statusWhere = status ? pgSql`AND status = ${status}` : pgSql``;
    const rows = await this.db.query<PgProductImportSqlRow>(
      pgSql`SELECT ${PRODUCT_IMPORT_SELECT_SQL}
            FROM ${this.productImportsTable}
            WHERE brand_id = ${brandHex}
              ${statusWhere}
            ORDER BY updated_at DESC NULLS LAST, id DESC`,
    );
    return rows.map(decodeProductImportRow);
  }

  async findUnlinkedIntegrationCandidates(input: {
    source?: string;
    search?: string;
  }): Promise<Array<Record<string, unknown>>> {
    const sourceFilter = input.source
      ? pgSql`source = ${input.source} AND COALESCE((extra->>'_pg_source_is_null')::boolean, false) = false`
      : pgSql`source = ANY(${[...MANAGED_SOURCES]}::text[]) AND COALESCE((extra->>'_pg_source_is_null')::boolean, false) = false`;

    const trimmedSearch = input.search?.trim() ?? '';
    let searchFilter = pgSql``;
    if (trimmedSearch.length > 0) {
      const pattern = `%${escapeLikeLiteral(trimmedSearch)}%`;
      const searchClauses: PgSqlFragment[] = [
        pgSql`partner_display_name ILIKE ${pattern} ESCAPE '\\'`,
        pgSql`offer_name ILIKE ${pattern} ESCAPE '\\'`,
        pgSql`offer_name_display ILIKE ${pattern} ESCAPE '\\'`,
        pgSql`provider_external_id ILIKE ${pattern} ESCAPE '\\'`,
        pgSql`(countries_kind IS DISTINCT FROM 'absent' AND countries ILIKE ${pattern} ESCAPE '\\')`,
      ];
      const numericId = Number(trimmedSearch);
      if (Number.isFinite(numericId)) {
        searchClauses.push(
          pgSql`offer_id = ${String(numericId)}::numeric`,
          pgSql`merchant_id = ${String(numericId)}::numeric`,
        );
      }
      searchFilter = pgSql`AND (${pgJoin(searchClauses, ' OR ')})`;
    }

    const rows = await this.db.query<PgBrandOfferSqlRow>(
      pgSql`SELECT ${CANDIDATE_OFFER_SELECT_SQL}
            FROM ${this.offersTable}
            WHERE (brand_id IS NULL OR brand_id_kind = 'absent')
              AND ${sourceFilter}
              AND sync_mode IS DISTINCT FROM 'manual'
              AND status = 'pending_review'
              AND partner_availability IS DISTINCT FROM 'unavailable'
              ${searchFilter}
            ORDER BY partner_display_name ASC NULLS FIRST, offer_name ASC NULLS FIRST, id ASC
            LIMIT 500`,
    );
    return rows.map(decodeCandidateOfferRow);
  }

  async upsertStagedProductImport(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    externalProductId: string,
    setFields: Record<string, unknown>,
  ): Promise<AffiliateProductImport | null> {
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const integrationHex = requireObjectIdHex(integrationId, 'integration_id');
    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date())!;
    const cols = buildStagedImportColumns(setFields, nowIso);
    const insertedStatus =
      typeof setFields.status === 'string'
        ? setFields.status
        : 'pending_review';

    const row = await this.db.queryOne<PgProductImportSqlRow>(
      pgSql`INSERT INTO ${this.productImportsTable} (
              id, brand_id, integration_id, external_product_id,
              partner_title, partner_description, destination_url,
              partner_currency, partner_price_amount, partner_availability,
              status, partner_last_synced_at, partner_last_sync_state,
              partner_payload_hash, created_at, updated_at
            ) VALUES (
              ${id},
              ${brandHex},
              ${integrationHex},
              ${externalProductId},
              ${cols.partnerTitle},
              ${cols.partnerDescription},
              ${cols.destinationUrl},
              ${cols.partnerCurrency},
              ${cols.partnerPriceAmount},
              ${cols.partnerAvailability},
              ${insertedStatus},
              ${cols.partnerLastSyncedAtIso}::timestamptz,
              ${cols.partnerLastSyncState},
              ${cols.partnerPayloadHash},
              ${nowIso}::timestamptz,
              ${nowIso}::timestamptz
            )
            ON CONFLICT (brand_id, integration_id, external_product_id)
            DO UPDATE SET ${pgJoin(cols.updateSets, ', ')}
            RETURNING ${PRODUCT_IMPORT_SELECT_SQL}`,
    );
    return row ? decodeProductImportRow(row) : null;
  }

  async findProductImportForReview(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const importHex = requireObjectIdHex(importId, 'import_id');
    const row = await exec.queryOne<PgProductImportSqlRow>(
      pgSql`SELECT ${PRODUCT_IMPORT_SELECT_SQL}
            FROM ${this.productImportsTable}
            WHERE id = ${importHex}
              AND brand_id = ${brandHex}
            LIMIT 1`,
    );
    return row ? decodeProductImportRow(row) : null;
  }

  async rejectProductImport(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    patch: {
      rejection_reason?: string;
      reviewed_by?: string;
      reviewed_at: Date;
    },
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const importHex = requireObjectIdHex(importId, 'import_id');
    const nowIso = toIsoParam(new Date())!;
    const row = await exec.queryOne<PgProductImportSqlRow>(
      pgSql`UPDATE ${this.productImportsTable}
            SET status = 'rejected',
                rejection_reason = ${patch.rejection_reason ?? null},
                reviewed_by = ${patch.reviewed_by ?? null},
                reviewed_at = ${patch.reviewed_at.toISOString()}::timestamptz,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${importHex}
              AND brand_id = ${brandHex}
              AND status = 'pending_review'
            RETURNING ${PRODUCT_IMPORT_SELECT_SQL}`,
    );
    return row ? decodeProductImportRow(row) : null;
  }

  async existsCatalogProductForBrand(
    brandId: Types.ObjectId,
    catalogProductId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const productHex = requireObjectIdHex(
      catalogProductId,
      'catalog_product_id',
    );
    const row = await exec.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.catalogProductsTable}
            WHERE id = ${productHex}
              AND brand_id = ${brandHex}
            LIMIT 1`,
    );
    return Boolean(row);
  }

  async approveProductImport(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    patch: {
      approved_catalog_product_id: Types.ObjectId;
      reviewed_by?: string;
      reviewed_at: Date;
    },
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const importHex = requireObjectIdHex(importId, 'import_id');
    const catalogHex = requireObjectIdHex(
      patch.approved_catalog_product_id,
      'approved_catalog_product_id',
    );
    const nowIso = toIsoParam(new Date())!;
    const row = await exec.queryOne<PgProductImportSqlRow>(
      pgSql`UPDATE ${this.productImportsTable}
            SET status = 'approved',
                approved_catalog_product_id = ${catalogHex},
                reviewed_by = ${patch.reviewed_by ?? null},
                reviewed_at = ${patch.reviewed_at.toISOString()}::timestamptz,
                rejection_reason = NULL,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${importHex}
              AND brand_id = ${brandHex}
              AND status = 'pending_review'
            RETURNING ${PRODUCT_IMPORT_SELECT_SQL}`,
    );
    return row ? decodeProductImportRow(row) : null;
  }

  async findBrandLeanById(
    brandId: Types.ObjectId,
    projection?: string,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const row = await exec.queryOne<PgBrandFullRow>(
      pgSql`SELECT ${BRAND_FULL_SELECT_SQL}
            FROM ${this.brandsTable}
            WHERE id = ${brandHex}
            LIMIT 1`,
    );
    if (!row) return null;
    const fields =
      projection && projection.trim().length > 0
        ? projection
            .trim()
            .split(/\s+/)
            .filter((token) => token.length > 0 && !token.startsWith('-'))
        : undefined;
    return hydrateBrandRowFromPg(
      row,
      fields && fields.length > 0 ? fields : undefined,
    );
  }

  async updateBrandById(
    brandId: Types.ObjectId,
    patch: Partial<UpdateBrandDto>,
    tx?: TransactionToken,
  ): Promise<BrandDocument | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const nowIso = toIsoParam(new Date())!;
    const sets = buildBrandPatchSetsSql(
      patch as Readonly<Record<string, unknown>>,
      nowIso,
    );
    try {
      const updated = await exec.queryOne<PgBrandFullRow>(
        pgSql`UPDATE ${this.brandsTable}
              SET ${pgJoin(sets, ', ')}
              WHERE id = ${brandHex}
              RETURNING ${BRAND_FULL_SELECT_SQL}`,
      );
      return updated
        ? (hydrateBrandRowFromPg(updated) as unknown as BrandDocument)
        : null;
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  async mirrorBrandFieldsToOffers(
    brandId: Types.ObjectId,
    patch: Partial<Offer>,
    tx?: TransactionToken,
  ): Promise<void> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const nowIso = toIsoParam(new Date())!;
    const sets = buildOfferSetFragments(
      patch as Readonly<Record<string, unknown>>,
      nowIso,
    );
    try {
      await exec.execute(
        pgSql`UPDATE ${this.offersTable}
              SET ${pgJoin(sets, ', ')}
              WHERE brand_id = ${brandHex}
                AND ${OFFER_BRAND_KIND_OK_SQL}`,
      );
    } catch (error) {
      rethrowPgDuplicate(tx, error);
    }
  }

  disableBrandLegacy(
    brandId: Types.ObjectId,
  ): Promise<{ _id: Types.ObjectId } | null> {
    return this.disableBrandInternal(brandId);
  }

  disableBrandInTx(
    brandId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<{ _id: Types.ObjectId } | null> {
    return this.disableBrandInternal(brandId, tx);
  }

  private async disableBrandInternal(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<{ _id: Types.ObjectId } | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const nowIso = toIsoParam(new Date())!;
    const stripSets = buildBrandMarkerStripSets(BRAND_SWITCH_STRIP_KEYS);
    const updated = await exec.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.brandsTable}
            SET disabled = TRUE,
                switched_off = NULL,
                ${pgJoin(stripSets, ', ')},
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${brandHex}
            RETURNING id`,
    );
    return updated ? { _id: new Types.ObjectId(updated.id) } : null;
  }

  async disableBrandOffers(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<void> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const nowIso = toIsoParam(new Date())!;
    const sets = buildOfferSetFragments({ disabled: true }, nowIso);
    await exec.execute(
      pgSql`UPDATE ${this.offersTable}
            SET ${pgJoin(sets, ', ')}
            WHERE brand_id = ${brandHex}
              AND ${OFFER_BRAND_KIND_OK_SQL}`,
    );
  }

  async findLiveBrandOfferIds(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<Types.ObjectId[]> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const rows = await exec.query<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.offersTable}
            WHERE brand_id = ${brandHex}
              AND ${OFFER_BRAND_KIND_OK_SQL}
              AND ${OFFER_LIVE_SQL}
            ORDER BY id ASC`,
    );
    return rows.map((r) => new Types.ObjectId(r.id));
  }

  async claimBrandSwitchOff(
    brandId: Types.ObjectId,
    record: BrandSwitchedOff,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const nowIso = toIsoParam(new Date())!;
    const recordJson = JSON.stringify(serializeSwitchOffRecord(record));
    const stripSets = buildBrandMarkerStripSets(BRAND_SWITCH_STRIP_KEYS);
    const updated = await exec.queryOne<PgBrandFullRow>(
      pgSql`UPDATE ${this.brandsTable}
            SET disabled = TRUE,
                switched_off = ${recordJson}::jsonb,
                ${pgJoin(stripSets, ', ')},
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${brandHex}
              AND disabled IS DISTINCT FROM TRUE
              AND switched_off IS NULL
              AND NOT ('switched_off' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
            RETURNING ${BRAND_FULL_SELECT_SQL}`,
    );
    return updated ? hydrateBrandRowFromPg(updated) : null;
  }

  async disableBrandOffersByIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<void> {
    if (offerIds.length === 0) return;
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const idList = offerIds.map((id) => requireObjectIdHex(id, 'offer_ids'));
    const nowIso = toIsoParam(new Date())!;
    const sets = buildOfferSetFragments({ disabled: true }, nowIso);
    await exec.execute(
      pgSql`UPDATE ${this.offersTable}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ANY(${idList}::text[])
              AND brand_id = ${brandHex}
              AND ${OFFER_BRAND_KIND_OK_SQL}
              AND ${OFFER_LIVE_SQL}`,
    );
  }

  async findRestorableBrandOfferIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<Types.ObjectId[]> {
    if (offerIds.length === 0) return [];
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const idList = offerIds.map((id) => requireObjectIdHex(id, 'offer_ids'));
    const rows = await exec.query<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.offersTable}
            WHERE id = ANY(${idList}::text[])
              AND brand_id = ${brandHex}
              AND ${OFFER_BRAND_KIND_OK_SQL}
              AND ${OFFER_DISABLED_SQL}
            ORDER BY id ASC`,
    );
    return rows.map((r) => new Types.ObjectId(r.id));
  }

  async enableBrandOffersByIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<void> {
    if (offerIds.length === 0) return;
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const idList = offerIds.map((id) => requireObjectIdHex(id, 'offer_ids'));
    const nowIso = toIsoParam(new Date())!;
    const sets = buildOfferSetFragments({ disabled: false }, nowIso);
    await exec.execute(
      pgSql`UPDATE ${this.offersTable}
            SET ${pgJoin(sets, ', ')}
            WHERE id = ANY(${idList}::text[])
              AND brand_id = ${brandHex}
              AND ${OFFER_BRAND_KIND_OK_SQL}
              AND ${OFFER_DISABLED_SQL}`,
    );
  }

  async clearBrandSwitchOff(
    brandId: Types.ObjectId,
    switchedOffAt: Date,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const nowIso = toIsoParam(new Date())!;
    const targetAtIso = switchedOffAt.toISOString();
    const stripSets = buildBrandMarkerStripSets(BRAND_SWITCH_STRIP_KEYS);
    const updated = await exec.queryOne<PgBrandFullRow>(
      pgSql`UPDATE ${this.brandsTable}
            SET disabled = FALSE,
                switched_off = NULL,
                ${pgJoin(stripSets, ', ')},
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${brandHex}
              AND switched_off IS NOT NULL
              AND (switched_off ? 'at')
              AND (switched_off->>'at')::timestamptz = ${targetAtIso}::timestamptz
            RETURNING ${BRAND_FULL_SELECT_SQL}`,
    );
    return updated ? hydrateBrandRowFromPg(updated) : null;
  }

  async findAppliedGroupingsMovingOut(
    brandId: Types.ObjectId,
  ): Promise<GroupingMovingOutRow[]> {
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const rows = await this.db.query<PgGroupingMovingOutSqlRow>(
      pgSql`SELECT id, country, brand_after, links
            FROM ${this.brandGroupingsTable}
            WHERE status = 'applied'
              AND EXISTS (
                SELECT 1
                FROM jsonb_array_elements(links) AS elem
                WHERE elem->>'before_brand_id' = ${brandHex}
              )
            ORDER BY applied_at DESC
            LIMIT 20`,
    );
    return rows.map(decodeGroupingMovingOutRow);
  }

  async countBrandOffers(
    brandId: Types.ObjectId,
    options?: { liveOnly?: boolean },
    tx?: TransactionToken,
  ): Promise<number> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const liveClause = options?.liveOnly
      ? pgSql`AND ${OFFER_LIVE_SQL}`
      : pgSql``;
    const row = await exec.queryOne<{ cnt: number }>(
      pgSql`SELECT COUNT(*)::int AS cnt
            FROM ${this.offersTable}
            WHERE brand_id = ${brandHex}
              AND ${OFFER_BRAND_KIND_OK_SQL}
              ${liveClause}`,
    );
    return Number(row?.cnt ?? 0);
  }

  async findAppliedGroupingsOnBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<ActiveGroupingRow[]> {
    const exec = this.execFor(tx);
    const brandHex = requireObjectIdHex(brandId, 'brand_id');
    const rows = await exec.query<{ id: string; country: string | null }>(
      pgSql`SELECT id, country
            FROM ${this.brandGroupingsTable}
            WHERE brand_id = ${brandHex}
              AND status = 'applied'
            ORDER BY applied_at DESC
            LIMIT 20`,
    );
    return rows.map((row) => ({
      _id: String(row.id),
      country: typeof row.country === 'string' ? row.country : '',
    }));
  }
}
