import { pgRaw, type PgRawSql } from '../pg-sql';

/** Matches `PARTNER_ORDER_NOTICE_RETENTION_SECONDS` in `partner-order-notice.schema.ts` (365 days). */
export const PARTNER_ORDER_NOTICE_RETENTION_SECONDS = 365 * 24 * 60 * 60;

/** Matches `MANUAL_OFFER_ACTIVATION_SOURCE` in `gototrack-activation-event.schema.ts`. */
export const MANUAL_OFFER_ACTIVATION_SOURCE = 'shop_detail_manual';

/** Declarative retention rule replacing a MongoDB TTL index on PostgreSQL (#6421). */
export interface PgExpiryRule {
  readonly key: string;
  readonly table: string;
  readonly column: string;
  readonly retentionSeconds: number;
  readonly extraWhere?: PgRawSql;
  readonly replacesMongoTtl: string;
}

/**
 * Canonical table-driven expiry rules for the 6 TTL-bearing tables in
 * `apps/api/src/data-access/postgres/migrations/0001`–`0042`.
 *
 * Each rule mirrors its MongoDB TTL index predicate and retention window
 * exact-for-exact so Postgres never retains unbounded ephemeral rows or
 * purges durable rows.
 */
export const PG_EXPIRY_RULES: readonly PgExpiryRule[] = [
  {
    key: 'partner_order_notices',
    table: 'partner_order_notices',
    column: 'received_at',
    retentionSeconds: PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
    replacesMongoTtl: 'partner_order_notice_retention_365d_v1',
  },
  {
    key: 'tracking_taps',
    table: 'tracking_taps',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw('expires_at IS NOT NULL'),
    replacesMongoTtl: 'tracking_tap_retention_expires_at_v1',
  },
  {
    key: 'affiliate_mint_reservations',
    table: 'affiliate_mint_reservations',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw(
      "expires_at IS NOT NULL AND status IN ('reserved', 'committed', 'pre_mint_failed', 'provider_rejected')",
    ),
    replacesMongoTtl: 'affiliate_mint_reservation_safe_expiry_v3',
  },
  {
    key: 'gogosense_detection_events',
    table: 'gogosense_detection_events',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw('expires_at IS NOT NULL'),
    replacesMongoTtl: 'ttl_gototrack_detection_event',
  },
  {
    key: 'gogosense_activation_events',
    table: 'gogosense_activation_events',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw(
      `expires_at_kind = 'date' AND expires_at IS NOT NULL AND source = '${MANUAL_OFFER_ACTIVATION_SOURCE}'`,
    ),
    replacesMongoTtl: 'manual_offer_activation_expiry_v1',
  },
  {
    key: 'gogosense_screenshot_jobs',
    table: 'gogosense_screenshot_jobs',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_gototrack_screenshot_job',
  },
];
