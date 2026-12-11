import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import { resolveMemberRateFeePercent } from 'src/offer/member-rate-rule';
import { isProgramManualFeeEnabled } from 'src/offer/program-fee-mode';

import type { ImpactRefreshSet } from './impact-catalogue-refresh';
import {
  ImpactPort,
  type ImpactMintReceipt,
  type ImpactOfferRow,
  type ImpactRefreshOutcome,
  type ImpactStoredProgramme,
} from './impact.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const logger = new Logger('ProgramManualFee');

export type PostgresImpactAdapterOptions = {
  /** Pass `null` in tests to simulate an unwired FeeRate dependency. */
  readonly feeRatePool?: Pool | null;
  readonly schema?: string;
};

function numericValue(value: unknown): unknown {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
}

/**
 * `ImpactPort` on PostgreSQL (`0033_offers.sql`, `0027_deeplinks.sql`,
 * `0034_fee_rates.sql`). Uses direct parameterized `pgSql` queries without
 * reading the clock except on `deeplinks` upsert timestamps.
 */
export class PostgresImpactAdapter extends ImpactPort {
  private readonly executor: ReturnType<typeof toPgPoolExecutor>;
  private readonly feeRateExecutor: ReturnType<typeof toPgPoolExecutor> | null;
  private readonly offersTable: ReturnType<typeof pgTable>;
  private readonly deeplinksTable: ReturnType<typeof pgTable>;
  private readonly feeRatesTable: ReturnType<typeof pgTable>;

  constructor(pool: Pool, options: PostgresImpactAdapterOptions = {}) {
    super();
    this.executor = toPgPoolExecutor(pool);
    const feePool =
      options.feeRatePool === undefined ? pool : options.feeRatePool;
    this.feeRateExecutor = feePool ? toPgPoolExecutor(feePool) : null;
    this.offersTable = pgTable('offers', options.schema);
    this.deeplinksTable = pgTable('deeplinks', options.schema);
    this.feeRatesTable = pgTable('fee_rates', options.schema);
  }

  async manualFeePercent(): Promise<number | undefined> {
    if (!isProgramManualFeeEnabled()) return undefined;
    if (!this.feeRateExecutor) {
      logger.error('manual_fee_flag_skipped reason=no_fee_structure_model');
      return undefined;
    }
    try {
      const row = await this.feeRateExecutor.queryOne<{
        system: string | null;
        system_kind: string | null;
        system_raw: string | null;
      }>(
        pgSql`SELECT system, system_kind, system_raw FROM ${this.feeRatesTable} ORDER BY row_id ASC LIMIT 1`,
      );
      if (!row) return resolveMemberRateFeePercent(undefined);
      if (row.system_kind === 'text') {
        return resolveMemberRateFeePercent(row.system_raw);
      }
      if (row.system_kind === 'null') {
        return resolveMemberRateFeePercent(null);
      }
      return resolveMemberRateFeePercent(numericValue(row.system));
    } catch (error) {
      logger.error(
        `manual_fee_flag_skipped reason=fee_read_failed (${
          error instanceof Error ? error.name : 'UnknownError'
        })`,
      );
      return undefined;
    }
  }

  async readStoredProgrammes(limit: number): Promise<ImpactStoredProgramme[]> {
    const rows = await this.executor.query<{
      offer_id: string | number | null;
      commissions: unknown;
    }>(
      pgSql`
        SELECT offer_id, commissions
        FROM ${this.offersTable}
        WHERE source = ${'impact'}
          AND (sync_mode IS NULL OR sync_mode <> ${'manual'})
        ORDER BY seq ASC NULLS LAST, id ASC
        LIMIT ${limit}
      `,
    );
    return rows.map((row) => {
      const plain: ImpactStoredProgramme = {};
      if (row.offer_id !== null) {
        plain.offer_id = Number(row.offer_id);
      }
      if (row.commissions !== null) {
        plain.commissions = row.commissions;
      }
      return plain;
    });
  }

  async manualFeeBefore(
    offerId: number,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    if (feePercent === undefined) return null;
    try {
      const row = await this.executor.queryOne<{
        id: string;
        brand_id: string | null;
        source: string | null;
        offer_id: string | number | null;
        fee_mode: string | null;
        commission_store: string | number | null;
        commissions: unknown;
        product_type: unknown;
        upsize_special_commission: string | number | null;
        upsize_product_types: unknown;
        countries_iso: unknown;
        countries: string | null;
      }>(
        pgSql`
          SELECT
            id,
            brand_id,
            source,
            offer_id,
            fee_mode,
            commission_store,
            commissions,
            product_type,
            upsize_special_commission,
            upsize_product_types,
            countries_iso,
            countries
          FROM ${this.offersTable}
          WHERE source = ${'impact'}
            AND offer_id = ${offerId}::bigint
            AND (sync_mode IS NULL OR sync_mode <> ${'manual'})
          LIMIT 1
        `,
      );
      if (!row) return null;
      const out: Record<string, unknown> = { _id: row.id };
      if (row.brand_id !== null) out.brand_id = row.brand_id;
      if (row.source !== null) out.source = row.source;
      if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
      if (row.fee_mode !== null) out.fee_mode = row.fee_mode;
      if (row.commission_store !== null) {
        out.commission_store = numericValue(row.commission_store);
      }
      if (row.commissions !== null) out.commissions = row.commissions;
      if (row.product_type !== null) out.product_type = row.product_type;
      if (row.upsize_special_commission !== null) {
        out.upsize_special_commission = numericValue(
          row.upsize_special_commission,
        );
      }
      if (row.upsize_product_types !== null) {
        out.upsize_product_types = row.upsize_product_types;
      }
      if (row.countries_iso !== null) out.countries_iso = row.countries_iso;
      if (row.countries !== null) out.countries = row.countries;
      return out;
    } catch (error) {
      logger.error(
        `manual_fee_flag_skipped reason=before_read_failed (${
          error instanceof Error ? error.name : 'UnknownError'
        })`,
      );
      return null;
    }
  }

  async refreshProgramme(
    offerId: number,
    set: ImpactRefreshSet,
  ): Promise<ImpactRefreshOutcome> {
    const commissionsJson = JSON.stringify(set.commissions);
    const syncedAtIso = set.partner_last_synced_at.toISOString();
    const row = await this.executor.queryOne<{
      matched: boolean;
      modified: boolean;
    }>(
      pgSql`
        WITH target AS (
          SELECT id
          FROM ${this.offersTable}
          WHERE source = ${'impact'}
            AND offer_id = ${offerId}::bigint
            AND (sync_mode IS NULL OR sync_mode <> ${'manual'})
          LIMIT 1
          FOR UPDATE
        ),
        upd AS (
          UPDATE ${this.offersTable} AS o
          SET
            commissions = ${commissionsJson}::jsonb,
            partner_last_synced_at = ${syncedAtIso}::timestamptz,
            partner_last_sync_state = ${set.partner_last_sync_state},
            partner_last_sync_error = ${set.partner_last_sync_error}
          FROM target t
          WHERE o.id = t.id
            AND (
              o.commissions IS DISTINCT FROM ${commissionsJson}::jsonb
              OR o.partner_last_synced_at IS DISTINCT FROM ${syncedAtIso}::timestamptz
              OR o.partner_last_sync_state IS DISTINCT FROM ${set.partner_last_sync_state}
              OR o.partner_last_sync_error IS DISTINCT FROM ${set.partner_last_sync_error}
            )
          RETURNING o.id
        )
        SELECT
          EXISTS (SELECT 1 FROM target) AS matched,
          EXISTS (SELECT 1 FROM upd) AS modified
      `,
    );
    if (!row?.matched) return 'unmatched';
    return row.modified ? 'written' : 'unchanged';
  }

  async readOffer(offerId: number): Promise<ImpactOfferRow | null> {
    const row = await this.executor.queryOne<{
      tracking_link: string | null;
      allows_deep_linking: boolean | null;
      commissions: unknown;
    }>(
      pgSql`
        SELECT tracking_link, allows_deep_linking, commissions
        FROM ${this.offersTable}
        WHERE source = ${'impact'}
          AND offer_id = ${offerId}::bigint
        LIMIT 1
      `,
    );
    if (!row) return null;
    const out: ImpactOfferRow = {};
    if (row.tracking_link !== null) out.tracking_link = row.tracking_link;
    if (row.allows_deep_linking !== null) {
      out.allows_deep_linking = row.allows_deep_linking;
    }
    if (row.commissions !== null) out.commissions = row.commissions;
    return out;
  }

  async recordMintReceipt(
    receipt: ImpactMintReceipt,
    tappedAt: Date,
  ): Promise<void> {
    if (!OBJECT_ID_HEX.test(receipt.userId)) {
      throw new Error('Invalid ObjectId for Impact mint receipt userId');
    }
    const id = randomBytes(12).toString('hex');
    const userId = receipt.userId.toLowerCase();
    const tappedAtIso = tappedAt.toISOString();
    const nowIso = new Date().toISOString();
    await this.executor.execute(
      pgSql`
        INSERT INTO ${this.deeplinksTable} (
          id,
          source,
          source_kind,
          user_id,
          user_id_kind,
          offer_id,
          offer_id_kind,
          merchant_id,
          destination_hash,
          destination_hash_kind,
          deeplink,
          destination_url,
          destination_url_kind,
          click_date,
          click_date_kind,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${'impact'},
          ${'string'},
          ${userId},
          ${'objectid'},
          ${receipt.offerId}::bigint,
          ${'number'},
          ${receipt.merchantId}::bigint,
          ${receipt.destinationHash},
          ${'string'},
          ${receipt.deeplink},
          ${receipt.destinationUrl},
          ${'string'},
          ARRAY[${tappedAtIso}::timestamptz],
          ${'array'},
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        ON CONFLICT (source, user_id, offer_id, merchant_id, destination_hash)
        WHERE destination_hash IS NOT NULL AND source IS NOT NULL
        DO UPDATE SET
          deeplink = EXCLUDED.deeplink,
          destination_url = EXCLUDED.destination_url,
          destination_url_kind = ${'string'},
          click_date = COALESCE(${this.deeplinksTable}.click_date, '{}'::timestamptz[]) || EXCLUDED.click_date,
          click_date_kind = ${'array'},
          click_date_scalar = NULL,
          updated_at = EXCLUDED.updated_at
      `,
    );
  }
}
