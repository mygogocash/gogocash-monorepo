import { pgRaw, type PgRawSql } from '../pg-sql';

/** Matches `PARTNER_ORDER_NOTICE_RETENTION_SECONDS` in `partner-order-notice.schema.ts` (365 days). */
export const PARTNER_ORDER_NOTICE_RETENTION_SECONDS = 365 * 24 * 60 * 60;

/** Matches `MOBILE_AUTH_HANDOFF_TTL_SECONDS` in `mobile-auth-handoff.schema.ts` (2 minutes). */
export const MOBILE_AUTH_HANDOFF_TTL_SECONDS = 2 * 60;

/** Matches `SIWE_NONCE_TTL_SECONDS` in `siwe-nonce.schema.ts` (5 minutes). */
export const SIWE_NONCE_TTL_SECONDS = 5 * 60;

/** Matches `RESEND_WEBHOOK_EVENT_TTL_SECONDS` in `resend-webhook-event.schema.ts` (35 days). */
export const RESEND_WEBHOOK_EVENT_TTL_SECONDS = 35 * 24 * 60 * 60;

/** Matches `InvolveTrackingLivenessRunSchema` TTL in `involve-tracking-liveness-run.schema.ts` (30 days). */
export const INVOLVE_TRACKING_LIVENESS_TTL_SECONDS = 30 * 24 * 60 * 60;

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
  readonly inventoryFiles?: readonly string[];
}

/** Explicit exclusion for a MongoDB TTL collection that has no PostgreSQL table (#6421). */
export interface PgExpiryExclusion {
  readonly key: string;
  readonly collection: string;
  readonly inventoryFiles: readonly string[];
  readonly reason: string;
}

/**
 * Canonical table-driven expiry rules for all 26 TTL-bearing tables in
 * `apps/api/src/data-access/postgres/migrations/*.sql`.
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
    inventoryFiles: [
      'apps/api/src/ops-alert/schemas/partner-order-notice.schema.ts',
      'apps/api/src/ops-alert/partner-order-notice-index.migration.ts',
    ],
  },
  {
    key: 'tracking_taps',
    table: 'tracking_taps',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw('expires_at IS NOT NULL'),
    replacesMongoTtl: 'tracking_tap_retention_expires_at_v1',
    inventoryFiles: [
      'apps/api/src/tracking-tap/schemas/tracking-tap.schema.ts',
      'apps/api/src/tracking-tap/tracking-tap-index.migration.ts',
    ],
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
    inventoryFiles: [
      'apps/api/src/involve/schemas/affiliate-mint-reservation.schema.ts',
      'apps/api/src/involve/involve.service.ts',
    ],
  },
  {
    key: 'gogosense_detection_events',
    table: 'gogosense_detection_events',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw('expires_at IS NOT NULL'),
    replacesMongoTtl: 'ttl_gototrack_detection_event',
    inventoryFiles: [
      'apps/api/src/gototrack/schemas/gototrack-detection-event.schema.ts',
    ],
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
    inventoryFiles: [
      'apps/api/src/gototrack/schemas/gototrack-activation-event.schema.ts',
      'apps/api/src/involve/involve.service.ts',
    ],
  },
  {
    key: 'gogosense_screenshot_jobs',
    table: 'gogosense_screenshot_jobs',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_gototrack_screenshot_job',
    inventoryFiles: [
      'apps/api/src/gototrack/schemas/gototrack-screenshot-job.schema.ts',
    ],
  },
  {
    key: 'admin_activity_events',
    table: 'admin_activity_events',
    column: 'expire_at',
    retentionSeconds: 0,
    extraWhere: pgRaw('expire_at IS NOT NULL'),
    replacesMongoTtl: 'ttl_admin_activity_read_event',
    inventoryFiles: [
      'apps/api/src/admin/activity/schemas/admin-activity-event.schema.ts',
    ],
  },
  {
    key: 'admin_money_operation_previews',
    table: 'admin_money_operation_previews',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_expires_at',
    inventoryFiles: [
      'apps/api/src/admin/money-operations/schemas/admin-money-operation.schema.ts',
    ],
  },
  {
    key: 'admin_tokens',
    table: 'admin_tokens',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'expiresAt_1',
    inventoryFiles: ['apps/api/src/admin/schemas/admin-token.schema.ts'],
  },
  {
    key: 'admin_refresh_chains',
    table: 'admin_refresh_chains',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'expires_at_1',
    inventoryFiles: [
      'apps/api/src/admin/session/schemas/admin-refresh-chain.schema.ts',
    ],
  },
  {
    key: 'admin_login_failures',
    table: 'admin_login_failures',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'expiresAt_1',
    inventoryFiles: ['apps/api/src/admin/user-admin/admin-login-lockout.ts'],
  },
  {
    key: 'email_otp_verifications',
    table: 'email_otp_verifications',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'expiresAt_1',
    inventoryFiles: ['apps/api/src/auth/schemas/email-otp.schema.ts'],
  },
  {
    key: 'mobile_auth_handoffs',
    table: 'mobile_auth_handoffs',
    column: 'created_at',
    retentionSeconds: MOBILE_AUTH_HANDOFF_TTL_SECONDS,
    extraWhere: pgRaw('created_at IS NOT NULL'),
    replacesMongoTtl: 'createdAt_1',
    inventoryFiles: ['apps/api/src/auth/schemas/mobile-auth-handoff.schema.ts'],
  },
  {
    key: 'reauth_proofs',
    table: 'reauth_proofs',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_reauth_proof_expires_at',
    inventoryFiles: ['apps/api/src/auth/schemas/reauth-proof.schema.ts'],
  },
  {
    key: 'siwe_nonces',
    table: 'siwe_nonces',
    column: 'created_at',
    retentionSeconds: SIWE_NONCE_TTL_SECONDS,
    extraWhere: pgRaw('created_at IS NOT NULL'),
    replacesMongoTtl: 'createdAt_1',
    inventoryFiles: ['apps/api/src/auth/schemas/siwe-nonce.schema.ts'],
  },
  {
    key: 'telegram_auth_replays',
    table: 'telegram_auth_replays',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_telegram_auth_replay',
    inventoryFiles: [
      'apps/api/src/auth/schemas/telegram-auth-replay.schema.ts',
    ],
  },
  {
    key: 'resend_webhook_events',
    table: 'resend_webhook_events',
    column: 'created_at',
    retentionSeconds: RESEND_WEBHOOK_EVENT_TTL_SECONDS,
    extraWhere: pgRaw('created_at IS NOT NULL'),
    replacesMongoTtl: 'createdAt_1',
    inventoryFiles: [
      'apps/api/src/email/resend-webhook/schemas/resend-webhook-event.schema.ts',
    ],
  },
  {
    key: 'involve_tracking_liveness_runs',
    table: 'involve_tracking_liveness_runs',
    column: 'finished_at',
    retentionSeconds: INVOLVE_TRACKING_LIVENESS_TTL_SECONDS,
    extraWhere: pgRaw('finished_at IS NOT NULL'),
    replacesMongoTtl: 'involve_tracking_liveness_finished_ttl',
    inventoryFiles: [
      'apps/api/src/involve/schemas/involve-tracking-liveness-run.schema.ts',
    ],
  },
  {
    key: 'member_sign_in_events',
    table: 'member_sign_in_events',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_member_sign_in_event',
    inventoryFiles: [
      'apps/api/src/member-sign-in/schemas/member-sign-in-event.schema.ts',
    ],
  },
  {
    key: 'play_integrity_challenges',
    table: 'play_integrity_challenges',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_play_integrity_challenge_expires_at',
    inventoryFiles: [
      'apps/api/src/play-integrity/schemas/play-integrity-challenge.schema.ts',
    ],
  },
  {
    key: 'play_integrity_verdicts',
    table: 'play_integrity_verdicts',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_play_integrity_verdict_expires_at',
    inventoryFiles: [
      'apps/api/src/play-integrity/schemas/play-integrity-verdict.schema.ts',
    ],
  },
  {
    key: 'referrallinkopens',
    table: 'referrallinkopens',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_referral_link_open',
    inventoryFiles: ['apps/api/src/user/schemas/referral-link-open.schema.ts'],
  },
  {
    key: 'referralshares',
    table: 'referralshares',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'ttl_referral_share',
    inventoryFiles: ['apps/api/src/user/schemas/referral-share.schema.ts'],
  },
  {
    key: 'referralvisits',
    table: 'referralvisits',
    column: 'expires_at',
    retentionSeconds: 0,
    extraWhere: pgRaw('expires_at IS NOT NULL'),
    replacesMongoTtl: 'ttl_referral_visit',
    inventoryFiles: ['apps/api/src/user/schemas/referral-visit.schema.ts'],
  },
  {
    key: 'withdraw_payout_identifier_rejections',
    table: 'withdraw_payout_identifier_rejections',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'expiresAt_1',
    inventoryFiles: [
      'apps/api/src/withdraw/mongo-payout-shadow-histogram.store.ts',
    ],
  },
  {
    key: 'user_contact_otps',
    table: 'user_contact_otps',
    column: 'expires_at',
    retentionSeconds: 0,
    replacesMongoTtl: 'expiresAt_1',
    inventoryFiles: [
      'apps/api/src/withdraw/schemas/user-contact-otp.schema.ts',
    ],
  },
];

/**
 * MongoDB TTL collections that deliberately have no PostgreSQL table in
 * `migrations/*.sql` and therefore no expiry-sweep rule.
 */
export const PG_EXPIRY_EXCLUSIONS: readonly PgExpiryExclusion[] = [
  {
    key: 'rate_limit_hits',
    collection: 'rate_limit_hits',
    inventoryFiles: ['apps/api/src/auth/mongo-rate-limit.store.ts'],
    reason:
      'Mongo-only MongoRateLimitHitStore (RateLimitSharedModule); no rate_limit_hits Postgres table exists in migrations/*.sql.',
  },
];
