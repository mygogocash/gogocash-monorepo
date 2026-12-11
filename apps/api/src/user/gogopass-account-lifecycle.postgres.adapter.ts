import type { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import { GoGoPassAccountLifecyclePort } from './gogopass-account-lifecycle.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

function requireObjectIdHex(value: Types.ObjectId): string {
  const hex =
    typeof value?.toHexString === 'function'
      ? value.toHexString()
      : String(value);
  if (!OBJECT_ID_HEX.test(hex)) {
    throw new Error(`Invalid ObjectId: ${String(value)}`);
  }
  return hex.toLowerCase();
}

function appUserIdOf(revenueCatAppUserId?: string): string {
  return typeof revenueCatAppUserId === 'string'
    ? revenueCatAppUserId.trim()
    : '';
}

/**
 * `GoGoPassAccountLifecyclePort` on PostgreSQL (`0021_memberships.sql` and
 * `0042_gogopass_billing.sql`).
 *
 * Runs the same five updates in order against `memberships`,
 * `gogopass_enrollment_permits`, and `gogopass_billing_events`. A failure on
 * any step throws immediately without running later updates.
 */
export class PostgresGoGoPassAccountLifecycleAdapter extends GoGoPassAccountLifecyclePort {
  private readonly executor: PgQueryExecutor;
  private readonly membershipsTable: ReturnType<typeof pgTable>;
  private readonly permitsTable: ReturnType<typeof pgTable>;
  private readonly billingTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.membershipsTable = pgTable('memberships', schema);
    this.permitsTable = pgTable('gogopass_enrollment_permits', schema);
    this.billingTable = pgTable('gogopass_billing_events', schema);
    this.executor = toPgExecutor(connection);
  }

  async prepareAnonymization(
    userId: Types.ObjectId,
    now: Date,
    revenueCatAppUserId?: string,
  ): Promise<void> {
    const userHex = requireObjectIdHex(userId);
    const isoNow = now.toISOString();
    const appUserId = appUserIdOf(revenueCatAppUserId);

    await this.executor.query(
      pgSql`
        UPDATE ${this.membershipsTable}
        SET
          "benefits_terminated_at" = CASE
            WHEN "benefits_terminated_at" IS NULL THEN ${isoNow}::timestamptz
            ELSE LEAST("benefits_terminated_at", ${isoNow}::timestamptz)
          END,
          "end_date" = CASE
            WHEN "end_date" IS NULL THEN ${isoNow}::timestamptz
            ELSE LEAST("end_date", ${isoNow}::timestamptz)
          END,
          "last_verified_at" = ${isoNow}::timestamptz,
          "provider_status" = 'account_deleted',
          "status" = 'expired',
          "will_renew" = false,
          "provider_app_user_id" = NULL,
          "provider_management_url" = NULL,
          "stored_null_keys" = CASE
            WHEN "stored_null_keys" IS NULL THEN NULL
            ELSE NULLIF(
              array_remove(
                array_remove("stored_null_keys", 'end_date'),
                'will_renew'
              ),
              ARRAY[]::text[]
            )
          END
        WHERE "source" = 'revenuecat'
          AND "user_id" = ${userHex}
      `,
    );

    await this.executor.query(
      pgSql`
        UPDATE ${this.permitsTable}
        SET
          "status" = 'available',
          "activated_at" = NULL,
          "app_user_id" = NULL,
          "reservation_attempt_id" = NULL,
          "reserved_until" = NULL,
          "user_id" = NULL,
          "user_id_kind" = NULL
        WHERE "status" = 'reserved'
          AND "user_id_kind" = 'objectid'
          AND "user_id" = ${userHex}
      `,
    );

    await this.executor.query(
      pgSql`
        UPDATE ${this.permitsTable}
        SET
          "reconciliation_history" = (
            SELECT COALESCE(jsonb_agg(sub.elem ORDER BY sub.ord ASC), '[]'::jsonb)
            FROM (
              SELECT t.elem, t.ord
              FROM jsonb_array_elements(
                CASE
                  WHEN jsonb_typeof("reconciliation_history") = 'array'
                    THEN "reconciliation_history"
                  ELSE '[]'::jsonb
                END
                || jsonb_build_array(
                  jsonb_build_object(
                    'action', 'released_on_account_purge',
                    'at', ${isoNow}::text
                  )
                )
              ) WITH ORDINALITY AS t(elem, ord)
              ORDER BY t.ord DESC
              LIMIT 20
            ) AS sub
          ),
          "status" = 'available',
          "activated_at" = NULL,
          "app_user_id" = NULL,
          "last_provider_inactive_at" = NULL,
          "last_provider_inactive_at_is_null" = NULL,
          "last_provider_status" = NULL,
          "provider_inactive_observations" = NULL,
          "purchase_started_at" = NULL,
          "reservation_attempt_id" = NULL,
          "reserved_until" = NULL,
          "user_id" = NULL,
          "user_id_kind" = NULL
        WHERE "status" = 'purchase_started'
          AND "user_id_kind" = 'objectid'
          AND "user_id" = ${userHex}
      `,
    );

    await this.executor.query(
      pgSql`
        UPDATE ${this.permitsTable}
        SET
          "app_user_id" = NULL,
          "reservation_attempt_id" = NULL,
          "reserved_until" = NULL,
          "user_id" = NULL,
          "user_id_kind" = NULL
        WHERE "status" = 'activated'
          AND "user_id_kind" = 'objectid'
          AND "user_id" = ${userHex}
      `,
    );

    const billingWhere = appUserId
      ? pgSql`"user_id" = ${userHex} OR "app_user_id" = ${appUserId}`
      : pgSql`"user_id" = ${userHex}`;

    await this.executor.query(
      pgSql`
        UPDATE ${this.billingTable}
        SET
          "app_user_id" = NULL,
          "user_id" = NULL,
          "user_id_is_null" = NULL
        WHERE ${billingWhere}
      `,
    );
  }
}
