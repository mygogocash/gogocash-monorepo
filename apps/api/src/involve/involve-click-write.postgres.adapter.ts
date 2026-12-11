import { randomBytes } from 'node:crypto';

import {
  isPgUniqueViolation,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  assertObjectIdHex,
  DEEPLINK_SELECT_SQL,
  mapDeeplinkSqlRowToCachedDestination,
  offerExtraCleanupExpr,
  offerStoredNullKeysExpr,
  type DeeplinkSqlRow,
} from './involve-deeplink.postgres';
import {
  InvolveClickWritePort,
  type BrandMintFailureCount,
  type BrandMintHide,
  type DestinationLinkCreated,
  type ManualActivationReceipt,
  type NewDestinationLink,
  type TrackingRelink,
  type XtraClick,
} from './involve-click-write.port';
import type {
  CachedDestinationRow,
  ExactDestinationRead,
} from './involve-read.port';
import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

function newObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

function isPgErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

type FailureCountRow = {
  consecutive_mint_failures: number | null;
  tracking_liveness_skip_auto_hide: boolean | null;
  offer_id: string | number | null;
  offer_name: string | null;
  offer_name_display: string | null;
  stored_null_keys: string[] | null;
};

/**
 * `InvolveClickWritePort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6465 Part 6).
 * Preserves Mongoose filter/upsert/atomic increment/circuit-hide semantics and
 * duplicate-key classification across `users`, `offers`, `deeplinks`, and
 * `gogosense_activation_events`.
 */
export class PostgresInvolveClickWriteAdapter extends InvolveClickWritePort {
  private readonly db: PgPoolExecutor;
  private readonly usersTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly deeplinksTable: PgRawSql;
  private readonly activationEventsTable: PgRawSql;

  constructor(pool: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.usersTable = pgTable('users', schema);
    this.offersTable = pgTable('offers', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.activationEventsTable = pgTable('gogosense_activation_events', schema);
  }

  async findMemberIdByEmail(email: string): Promise<string | null> {
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id FROM ${this.usersTable} WHERE email = ${email} LIMIT 1`,
    );
    return row ? row.id : null;
  }

  async createDestinationLink(
    link: NewDestinationLink,
  ): Promise<DestinationLinkCreated> {
    const memberHex = assertObjectIdHex(link.userId, 'link.userId');
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    const clickIso = link.clickedAt.toISOString();
    const deeplinkSelect = pgRaw(DEEPLINK_SELECT_SQL);

    let inserted: DeeplinkSqlRow | null;
    try {
      inserted = await this.db.queryOne<DeeplinkSqlRow>(
        pgSql`INSERT INTO ${this.deeplinksTable} (
                id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
                deeplink, click_date, click_date_kind, source, source_kind,
                destination_url, destination_url_kind, destination_hash, destination_hash_kind,
                created_at, updated_at, version
              )
              VALUES (
                ${id},
                ${String(link.offerId)}::bigint,
                'number',
                ${String(link.merchantId)}::bigint,
                ${memberHex},
                'objectid',
                ${link.deeplink},
                ARRAY[${clickIso}::timestamptz],
                'array',
                ${link.source},
                'string',
                ${link.destinationUrl},
                'string',
                ${link.destinationHash},
                'string',
                ${nowIso}::timestamptz,
                ${nowIso}::timestamptz,
                0
              )
              RETURNING ${deeplinkSelect}`,
      );
    } catch (error) {
      if (isPgUniqueViolation(error) || isPgErrorCode(error, '23505')) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
    return {
      outcome: 'created',
      row: mapDeeplinkSqlRowToCachedDestination(inserted!),
    };
  }

  async recordXtraClick(click: XtraClick): Promise<void> {
    const memberHex = assertObjectIdHex(click.userId, 'click.userId');
    const id = newObjectIdHex();
    const clickIso = click.clickedAt.toISOString();
    const nowIso = new Date().toISOString();

    await this.db.query(
      pgSql`WITH existing AS (
              SELECT id FROM ${this.deeplinksTable}
              WHERE source = ${XTRA_CLICK_SOURCE}
                AND user_id = ${memberHex}
                AND offer_id = ${String(click.offerId)}::bigint
                AND merchant_id = ${String(click.merchantId)}::bigint
              ORDER BY created_at ASC NULLS LAST, id ASC
              LIMIT 1
            ),
            updated AS (
              UPDATE ${this.deeplinksTable}
              SET click_date = COALESCE(click_date, ARRAY[]::timestamptz[]) || ARRAY[${clickIso}::timestamptz],
                  click_date_kind = 'array',
                  updated_at = ${nowIso}::timestamptz
              WHERE id IN (SELECT id FROM existing)
              RETURNING id
            )
            INSERT INTO ${this.deeplinksTable} (
              id, source, source_kind, user_id, user_id_kind,
              offer_id, offer_id_kind, merchant_id, deeplink,
              click_date, click_date_kind, created_at, updated_at, version
            )
            SELECT
              ${id},
              ${XTRA_CLICK_SOURCE},
              'string',
              ${memberHex},
              'objectid',
              ${String(click.offerId)}::bigint,
              'number',
              ${String(click.merchantId)}::bigint,
              ${click.deeplink},
              ARRAY[${clickIso}::timestamptz],
              'array',
              ${nowIso}::timestamptz,
              ${nowIso}::timestamptz,
              0
            WHERE NOT EXISTS (SELECT 1 FROM updated)`,
    );
  }

  async insertManualActivationReceipt(
    receipt: ManualActivationReceipt,
  ): Promise<void> {
    const idHex = assertObjectIdHex(receipt.id, 'receipt.id');
    const nullFields: string[] = [];
    if (receipt.offer_id === null) nullFields.push('offer_id');
    if (receipt.provider_offer_id === null) {
      nullFields.push('provider_offer_id');
    }
    if (receipt.source === null) nullFields.push('source');

    await this.db.query(
      pgSql`INSERT INTO ${this.activationEventsTable} (
              id, user_id, user_id_kind, merchant_id, offer_id,
              network_merchant_id, provider_offer_id, provider_merchant_id,
              catalog_offer_id, catalog_offer_source, catalog_max_cap,
              catalog_currency, catalog_policy_version, tracking_days,
              confirm_days, retention_days, source, deeplink,
              expires_at, expires_at_kind, null_fields, created_at, updated_at
            )
            VALUES (
              ${idHex},
              ${receipt.user_id},
              'string',
              ${receipt.merchant_id},
              ${receipt.offer_id ?? null},
              ${receipt.network_merchant_id ?? null},
              ${receipt.provider_offer_id ?? null},
              ${receipt.provider_merchant_id ?? null},
              ${receipt.catalog_offer_id !== undefined ? String(receipt.catalog_offer_id) : null}::bigint,
              ${receipt.catalog_offer_source ?? null},
              ${receipt.catalog_max_cap !== undefined ? String(receipt.catalog_max_cap) : null},
              ${receipt.catalog_currency ?? null},
              ${receipt.catalog_policy_version !== undefined ? String(receipt.catalog_policy_version) : null}::bigint,
              ${receipt.tracking_days ?? null},
              ${receipt.confirm_days ?? null},
              ${receipt.retention_days ?? null},
              ${receipt.source ?? null},
              ${receipt.deeplink},
              ${receipt.expires_at ? receipt.expires_at.toISOString() : null}::timestamptz,
              ${receipt.expires_at ? 'date' : 'null'},
              ${nullFields.length > 0 ? nullFields : null}::text[],
              ${receipt.createdAt.toISOString()}::timestamptz,
              ${receipt.updatedAt.toISOString()}::timestamptz
            )`,
    );
  }

  async touchExactDestination(
    read: ExactDestinationRead,
    clickedAt: Date,
  ): Promise<CachedDestinationRow | null> {
    const memberHex = assertObjectIdHex(read.userId, 'read.userId');
    const clickIso = clickedAt.toISOString();
    const nowIso = new Date().toISOString();
    const deeplinkSelect = pgRaw(DEEPLINK_SELECT_SQL);

    const updated = await this.db.queryOne<DeeplinkSqlRow>(
      pgSql`UPDATE ${this.deeplinksTable}
            SET click_date = COALESCE(click_date, ARRAY[]::timestamptz[]) || ARRAY[${clickIso}::timestamptz],
                click_date_kind = 'array',
                updated_at = ${nowIso}::timestamptz
            WHERE source = ${read.source}
              AND user_id = ${memberHex}
              AND offer_id = ${String(read.offerId)}::bigint
              AND merchant_id = ${String(read.merchantId)}::bigint
              AND destination_hash = ${read.destinationHash}
            RETURNING ${deeplinkSelect}`,
    );
    return updated ? mapDeeplinkSqlRowToCachedDestination(updated) : null;
  }

  async appendExactTap(
    read: ExactDestinationRead,
    clickedAt: Date,
  ): Promise<void> {
    const memberHex = assertObjectIdHex(read.userId, 'read.userId');
    const clickIso = clickedAt.toISOString();
    const nowIso = new Date().toISOString();

    await this.db.query(
      pgSql`UPDATE ${this.deeplinksTable}
            SET click_date = COALESCE(click_date, ARRAY[]::timestamptz[]) || ARRAY[${clickIso}::timestamptz],
                click_date_kind = 'array',
                updated_at = ${nowIso}::timestamptz
            WHERE source = ${read.source}
              AND user_id = ${memberHex}
              AND offer_id = ${String(read.offerId)}::bigint
              AND merchant_id = ${String(read.merchantId)}::bigint
              AND destination_hash = ${read.destinationHash}`,
    );
  }

  async appendLegacyTap(linkId: string, clickedAt: Date): Promise<void> {
    const idHex = assertObjectIdHex(linkId, 'linkId');
    const clickIso = clickedAt.toISOString();
    const nowIso = new Date().toISOString();

    await this.db.query(
      pgSql`UPDATE ${this.deeplinksTable}
            SET click_date = COALESCE(click_date, ARRAY[]::timestamptz[]) || ARRAY[${clickIso}::timestamptz],
                click_date_kind = 'array',
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${idHex}
              AND destination_hash IS NULL
              AND destination_hash_kind IS NULL`,
    );
  }

  async saveTrackingRelink(
    offerId: string,
    relink: TrackingRelink,
  ): Promise<void> {
    const idHex = assertObjectIdHex(offerId, 'offerId');
    const nowIso = new Date().toISOString();
    const syncedAtIso = relink.partner_last_synced_at.toISOString();
    const nonNullKeys = [
      'tracking_link',
      'provider_offer_id',
      'provider_merchant_id',
      'partner_last_sync_state',
      'partner_last_synced_at',
      ...(relink.partner_last_sync_error !== null
        ? ['partner_last_sync_error']
        : []),
    ];
    const nullKeys =
      relink.partner_last_sync_error === null
        ? ['partner_last_sync_error']
        : [];
    const nullKeysExpr = offerStoredNullKeysExpr(nonNullKeys, nullKeys);
    const extraExpr = offerExtraCleanupExpr(
      [...nonNullKeys, ...nullKeys],
      false,
    );

    await this.db.query(
      pgSql`UPDATE ${this.offersTable}
            SET tracking_link = ${relink.tracking_link},
                provider_offer_id = ${String(relink.provider_offer_id)}::bigint,
                provider_offer_id_kind = 'number',
                provider_offer_id_raw = NULL,
                provider_merchant_id = ${String(relink.provider_merchant_id)}::bigint,
                provider_merchant_id_kind = 'number',
                provider_merchant_id_raw = NULL,
                partner_last_sync_state = ${relink.partner_last_sync_state},
                partner_last_sync_error = ${relink.partner_last_sync_error},
                partner_last_synced_at = ${syncedAtIso}::timestamptz,
                stored_null_keys = ${nullKeysExpr},
                extra = ${extraExpr},
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${idHex}`,
    );
  }

  async countBrandMintFailure(
    offerId: string,
    now: Date,
  ): Promise<BrandMintFailureCount | null> {
    const idHex = assertObjectIdHex(offerId, 'offerId');
    const nowIso = now.toISOString();
    const updatedIso = new Date().toISOString();
    const writtenKeys = [
      'consecutive_mint_failures',
      'mint_circuit_last_failure_at',
      'mint_circuit_updated_at',
    ];
    const nullKeysExpr = offerStoredNullKeysExpr(writtenKeys);
    const extraExpr = offerExtraCleanupExpr(writtenKeys, false);

    const row = await this.db.queryOne<FailureCountRow>(
      pgSql`UPDATE ${this.offersTable}
            SET consecutive_mint_failures = COALESCE(consecutive_mint_failures, 0) + 1,
                mint_circuit_last_failure_at = ${nowIso}::timestamptz,
                mint_circuit_updated_at = ${nowIso}::timestamptz,
                stored_null_keys = ${nullKeysExpr},
                extra = ${extraExpr},
                updated_at = ${updatedIso}::timestamptz
            WHERE id = ${idHex}
            RETURNING consecutive_mint_failures, tracking_liveness_skip_auto_hide, offer_id, offer_name, offer_name_display, stored_null_keys`,
    );
    if (!row) return null;

    const nullKeys = new Set(row.stored_null_keys ?? []);
    const out: BrandMintFailureCount = {};
    if (
      row.consecutive_mint_failures !== null ||
      nullKeys.has('consecutive_mint_failures')
    ) {
      out.consecutive_mint_failures = row.consecutive_mint_failures as number;
    }
    if (
      row.tracking_liveness_skip_auto_hide !== null ||
      nullKeys.has('tracking_liveness_skip_auto_hide')
    ) {
      out.tracking_liveness_skip_auto_hide =
        row.tracking_liveness_skip_auto_hide as boolean;
    }
    if (row.offer_id !== null || nullKeys.has('offer_id')) {
      out.offer_id = row.offer_id === null ? undefined : Number(row.offer_id);
      if (row.offer_id === null && nullKeys.has('offer_id')) {
        (out as Record<string, unknown>).offer_id = null;
      }
    }
    if (row.offer_name !== null || nullKeys.has('offer_name')) {
      out.offer_name = row.offer_name as string;
    }
    if (row.offer_name_display !== null || nullKeys.has('offer_name_display')) {
      out.offer_name_display = row.offer_name_display as string;
    }
    return out;
  }

  async hideLiveBrandAfterMintFailures(
    offerId: string,
    hide: BrandMintHide,
  ): Promise<boolean> {
    const idHex = assertObjectIdHex(offerId, 'offerId');
    const hideIso = hide.now.toISOString();
    const updatedIso = new Date().toISOString();
    const nonNullKeys = [
      'partner_availability',
      'partner_last_synced_at',
      'partner_last_sync_state',
      'partner_hidden_reason',
      'partner_hidden_at',
      'partner_hidden_by_type',
      'partner_hidden_by_id',
      'partner_hidden_by_label',
      'partner_hidden_was_live',
    ];
    const nullKeys = ['partner_last_sync_error'];
    const nullKeysExpr = offerStoredNullKeysExpr(nonNullKeys, nullKeys);
    const extraExpr = offerExtraCleanupExpr(
      [...nonNullKeys, ...nullKeys],
      false,
    );

    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.offersTable}
            SET partner_availability = 'unavailable',
                partner_last_synced_at = ${hideIso}::timestamptz,
                partner_last_sync_state = 'succeeded',
                partner_last_sync_error = NULL,
                partner_hidden_reason = 'mint_failures',
                partner_hidden_at = ${hideIso}::timestamptz,
                partner_hidden_by_type = ${hide.actor.type},
                partner_hidden_by_id = ${hide.actor.id},
                partner_hidden_by_label = ${hide.actor.label},
                partner_hidden_was_live = true,
                stored_null_keys = ${nullKeysExpr},
                extra = ${extraExpr},
                updated_at = ${updatedIso}::timestamptz
            WHERE id = ${idHex}
              AND tracking_liveness_skip_auto_hide IS NOT TRUE
              AND disabled IS NOT TRUE
              AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
              AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
              AND (cashback_allowed IS NULL OR cashback_allowed <> false)
            RETURNING id`,
    );
    return row !== null;
  }

  async hideListedBrandAfterMintFailures(
    offerId: string,
    hide: BrandMintHide,
  ): Promise<boolean> {
    const idHex = assertObjectIdHex(offerId, 'offerId');
    const hideIso = hide.now.toISOString();
    const updatedIso = new Date().toISOString();
    const nonNullKeys = [
      'partner_availability',
      'partner_last_synced_at',
      'partner_last_sync_state',
      'partner_hidden_reason',
      'partner_hidden_at',
      'partner_hidden_by_type',
      'partner_hidden_by_id',
      'partner_hidden_by_label',
      'partner_hidden_was_live',
    ];
    const nullKeys = ['partner_last_sync_error'];
    const nullKeysExpr = offerStoredNullKeysExpr(nonNullKeys, nullKeys);
    const extraExpr = offerExtraCleanupExpr(
      [...nonNullKeys, ...nullKeys],
      false,
    );

    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.offersTable}
            SET partner_availability = 'unavailable',
                partner_last_synced_at = ${hideIso}::timestamptz,
                partner_last_sync_state = 'succeeded',
                partner_last_sync_error = NULL,
                partner_hidden_reason = 'mint_failures',
                partner_hidden_at = ${hideIso}::timestamptz,
                partner_hidden_by_type = ${hide.actor.type},
                partner_hidden_by_id = ${hide.actor.id},
                partner_hidden_by_label = ${hide.actor.label},
                partner_hidden_was_live = false,
                stored_null_keys = ${nullKeysExpr},
                extra = ${extraExpr},
                updated_at = ${updatedIso}::timestamptz
            WHERE id = ${idHex}
              AND tracking_liveness_skip_auto_hide IS NOT TRUE
              AND (partner_availability IS NULL OR partner_availability <> 'unavailable')
            RETURNING id`,
    );
    return row !== null;
  }

  async markBrandUnavailableAfterMintFailures(
    offerId: string,
    now: Date,
  ): Promise<void> {
    const idHex = assertObjectIdHex(offerId, 'offerId');
    const nowIso = now.toISOString();
    const updatedIso = new Date().toISOString();
    const nonNullKeys = [
      'partner_availability',
      'partner_last_synced_at',
      'partner_last_sync_state',
    ];
    const nullKeys = ['partner_last_sync_error'];
    const nullKeysExpr = offerStoredNullKeysExpr(nonNullKeys, nullKeys);
    const extraExpr = offerExtraCleanupExpr(
      [...nonNullKeys, ...nullKeys],
      false,
    );

    await this.db.query(
      pgSql`UPDATE ${this.offersTable}
            SET partner_availability = 'unavailable',
                partner_last_synced_at = ${nowIso}::timestamptz,
                partner_last_sync_state = 'succeeded',
                partner_last_sync_error = NULL,
                stored_null_keys = ${nullKeysExpr},
                extra = ${extraExpr},
                updated_at = ${updatedIso}::timestamptz
            WHERE id = ${idHex}
              AND tracking_liveness_skip_auto_hide IS NOT TRUE`,
    );
  }

  async closeBrandMintCircuit(offerId: string, now: Date): Promise<void> {
    const idHex = assertObjectIdHex(offerId, 'offerId');
    const nowIso = now.toISOString();
    const updatedIso = new Date().toISOString();
    const nonNullKeys = [
      'consecutive_mint_failures',
      'mint_circuit_updated_at',
    ];
    const nullKeys = ['mint_circuit_last_failure_at'];
    const nullKeysExpr = offerStoredNullKeysExpr(nonNullKeys, nullKeys);
    const extraExpr = offerExtraCleanupExpr(
      [...nonNullKeys, ...nullKeys],
      false,
    );

    await this.db.query(
      pgSql`UPDATE ${this.offersTable}
            SET consecutive_mint_failures = 0,
                mint_circuit_last_failure_at = NULL,
                mint_circuit_updated_at = ${nowIso}::timestamptz,
                stored_null_keys = ${nullKeysExpr},
                extra = ${extraExpr},
                updated_at = ${updatedIso}::timestamptz
            WHERE id = ${idHex}`,
    );
  }
}
