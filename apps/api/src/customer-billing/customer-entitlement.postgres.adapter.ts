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
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';

import {
  CustomerEntitlementPort,
  type EntitlementMember,
  type EntitlementMembership,
  type EntitlementPeriod,
  type EntitlementPermit,
  type EntitlementTier,
  type EntitlementWrite,
  type InactiveLook,
  type InactiveLookRelease,
  type MembershipExpiryFields,
  type MembershipProjectionFence,
  type MembershipPurchaseFields,
  type PermitIdentity,
  type SlotReservation,
} from './customer-entitlement.port';
import {
  asIsoOrNull,
  decodeInstant,
  isValidObjectIdHex,
  normalizeObjectIdHex,
  utcCol,
} from './postgres-billing.helpers';
import type { GoGoPassEnrollmentPermitStatus } from './schemas/gogopass-enrollment-permit.schema';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const HTTPS_URL = /^https:\/\//;

const MEMBERSHIP_COLS = pgRaw(
  `id, user_id, tier_id, ${utcCol('tier_assignment_started_at')}, status,
   ${utcCol('start_date')}, ${utcCol('end_date')}, ${utcCol('cancelled_at')},
   cancellation_reason, source, provider_app_user_id,
   provider_entitlement_id, provider_product_id, provider_store,
   provider_management_url, provider_environment, provider_status,
   will_renew, ${utcCol('original_purchase_at')}, ${utcCol('last_verified_at')},
   ${utcCol('provider_observed_at')}, ${utcCol('benefits_terminated_at')},
   provider_entitlement_periods, provider_snapshot_sha256,
   stored_null_keys, ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const PERMIT_COLS = pgRaw(
  `id, slot::text AS slot, status, user_id, user_id_kind, app_user_id,
   ${utcCol('reserved_until')}, reservation_attempt_id,
   ${utcCol('activated_at')}, ${utcCol('purchase_started_at')},
   provider_inactive_observations::text AS provider_inactive_observations,
   ${utcCol('last_provider_inactive_at')}, last_provider_inactive_at_is_null,
   last_provider_status, reconciliation_history,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

type RawBillingMemberRow = {
  id: string;
  revenuecat_app_user_id: string | null;
  disabled: boolean | null;
  deletion_requested_at: string | null;
  anonymized_at: string | null;
};

type RawClaimedMemberRow = {
  id: string;
  revenuecat_app_user_id: string;
};

type RawTierRow = {
  is_active: boolean | null;
};

type RawMembershipRow = {
  id: string;
  user_id: string | null;
  tier_id: string | null;
  tier_assignment_started_at: string | null;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  source: string | null;
  provider_app_user_id: string | null;
  provider_entitlement_id: string | null;
  provider_product_id: string | null;
  provider_store: string | null;
  provider_management_url: string | null;
  provider_environment: string | null;
  provider_status: string | null;
  will_renew: boolean | null;
  original_purchase_at: string | null;
  last_verified_at: string | null;
  provider_observed_at: string | null;
  benefits_terminated_at: string | null;
  provider_entitlement_periods: unknown;
  provider_snapshot_sha256: string | null;
  stored_null_keys: string[] | null;
  created_at: string | null;
  updated_at: string | null;
};

type RawPermitRow = {
  id: string;
  slot: string | null;
  status: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  app_user_id: string | null;
  reserved_until: string | null;
  reservation_attempt_id: string | null;
  activated_at: string | null;
  purchase_started_at: string | null;
  provider_inactive_observations: string | null;
  last_provider_inactive_at: string | null;
  last_provider_inactive_at_is_null: boolean | null;
  last_provider_status: string | null;
  reconciliation_history: unknown;
  created_at: string | null;
  updated_at: string | null;
};

type RawStartedPurchaseRow = {
  id: string;
  app_user_id: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  status: string | null;
};

type CountRow = { count: number | string };

function validateHttpsUrl(url: string | undefined): string | null {
  if (url === undefined) return null;
  const trimmed = url.trim();
  if (!HTTPS_URL.test(trimmed)) {
    throw new Error('provider_management_url must start with https://');
  }
  return trimmed;
}

function serializePeriods(periods: EntitlementPeriod[]): string {
  return JSON.stringify(
    periods.map((p) => ({
      start_date: p.start_date.toISOString(),
      end_date: p.end_date.toISOString(),
      tier_id: normalizeObjectIdHex(p.tier_id),
      entitlement_id: p.entitlement_id.trim(),
      product_id: p.product_id.trim(),
      environment: p.environment,
    })),
  );
}

function decodePeriods(raw: unknown): EntitlementPeriod[] | undefined {
  if (raw === null || raw === undefined) return undefined;
  const arr =
    typeof raw === 'string'
      ? (JSON.parse(raw) as Array<Record<string, unknown>>)
      : (raw as Array<Record<string, unknown>>);
  if (!Array.isArray(arr)) return undefined;
  return arr.map((item) => ({
    start_date: new Date(String(item.start_date)),
    end_date: new Date(String(item.end_date)),
    tier_id: String(item.tier_id),
    entitlement_id: String(item.entitlement_id),
    product_id: String(item.product_id),
    environment: item.environment as 'production' | 'sandbox',
  }));
}

function reviveHistoryEntry(
  entry: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...entry };
  if (typeof out.at === 'string') out.at = new Date(out.at);
  if (typeof out.eligible_after === 'string') {
    out.eligible_after = new Date(out.eligible_after);
  }
  return out;
}

function decodeHistory(
  raw: unknown,
): Array<Record<string, unknown>> | undefined {
  if (raw === null || raw === undefined) return undefined;
  const arr =
    typeof raw === 'string'
      ? (JSON.parse(raw) as Array<Record<string, unknown>>)
      : (raw as Array<Record<string, unknown>>);
  if (!Array.isArray(arr)) return undefined;
  return arr.map(reviveHistoryEntry);
}

function toMembershipRow(row: RawMembershipRow): EntitlementMembership {
  const nulls = new Set(row.stored_null_keys ?? []);
  const out: EntitlementMembership = { _id: row.id };
  if (row.user_id !== null) out.user_id = row.user_id;
  if (row.tier_id !== null) out.tier_id = row.tier_id;
  const tierAssignmentStartedAt = decodeInstant(row.tier_assignment_started_at);
  if (tierAssignmentStartedAt !== undefined) {
    out.tier_assignment_started_at = tierAssignmentStartedAt;
  }
  if (row.status !== null) out.status = row.status;
  const startDate = decodeInstant(row.start_date);
  if (startDate !== undefined) out.start_date = startDate;
  const endDate = decodeInstant(row.end_date);
  if (endDate !== undefined) {
    out.end_date = endDate;
  } else if (nulls.has('end_date')) {
    (out as Record<string, unknown>).end_date = null;
  }
  const cancelledAt = decodeInstant(row.cancelled_at);
  out.cancelled_at = cancelledAt ?? null;
  out.cancellation_reason = row.cancellation_reason ?? null;
  if (row.source !== null) out.source = row.source;
  if (row.provider_app_user_id !== null) {
    out.provider_app_user_id = row.provider_app_user_id;
  }
  if (row.provider_entitlement_id !== null) {
    out.provider_entitlement_id = row.provider_entitlement_id;
  }
  if (row.provider_product_id !== null) {
    out.provider_product_id = row.provider_product_id;
  }
  if (row.provider_store !== null) {
    out.provider_store = row.provider_store;
  } else if (nulls.has('provider_store')) {
    (out as Record<string, unknown>).provider_store = null;
  }
  if (row.provider_management_url !== null) {
    out.provider_management_url = row.provider_management_url;
  }
  if (
    row.provider_environment === 'production' ||
    row.provider_environment === 'sandbox'
  ) {
    out.provider_environment = row.provider_environment;
  }
  if (row.provider_status !== null) out.provider_status = row.provider_status;
  if (row.will_renew !== null) {
    out.will_renew = row.will_renew;
  } else if (nulls.has('will_renew')) {
    (out as Record<string, unknown>).will_renew = null;
  }
  const originalPurchaseAt = decodeInstant(row.original_purchase_at);
  if (originalPurchaseAt !== undefined) {
    out.original_purchase_at = originalPurchaseAt;
  } else if (nulls.has('original_purchase_at')) {
    (out as Record<string, unknown>).original_purchase_at = null;
  }
  const lastVerifiedAt = decodeInstant(row.last_verified_at);
  if (lastVerifiedAt !== undefined) out.last_verified_at = lastVerifiedAt;
  const providerObservedAt = decodeInstant(row.provider_observed_at);
  if (providerObservedAt !== undefined) {
    out.provider_observed_at = providerObservedAt;
  }
  const benefitsTerminatedAt = decodeInstant(row.benefits_terminated_at);
  if (benefitsTerminatedAt !== undefined) {
    out.benefits_terminated_at = benefitsTerminatedAt;
  }
  const periods = decodePeriods(row.provider_entitlement_periods);
  if (periods !== undefined) out.provider_entitlement_periods = periods;
  if (row.provider_snapshot_sha256 !== null) {
    out.provider_snapshot_sha256 = row.provider_snapshot_sha256;
  }
  const createdAt = decodeInstant(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = decodeInstant(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function toPermitRow(row: RawPermitRow): EntitlementPermit {
  const out: EntitlementPermit = {
    _id: row.id,
    status: (row.status ?? 'available') as GoGoPassEnrollmentPermitStatus,
  };
  if (row.slot !== null) out.slot = Number(row.slot);
  if (row.user_id !== null) out.user_id = row.user_id;
  if (row.app_user_id !== null) out.app_user_id = row.app_user_id;
  const reservedUntil = decodeInstant(row.reserved_until);
  if (reservedUntil !== undefined) out.reserved_until = reservedUntil;
  if (row.reservation_attempt_id !== null) {
    out.reservation_attempt_id = row.reservation_attempt_id;
  }
  const activatedAt = decodeInstant(row.activated_at);
  if (activatedAt !== undefined) out.activated_at = activatedAt;
  const purchaseStartedAt = decodeInstant(row.purchase_started_at);
  if (purchaseStartedAt !== undefined) {
    out.purchase_started_at = purchaseStartedAt;
  }
  if (row.provider_inactive_observations !== null) {
    out.provider_inactive_observations = Number(
      row.provider_inactive_observations,
    );
  }
  const lastInactiveAt = decodeInstant(row.last_provider_inactive_at);
  if (lastInactiveAt !== undefined) {
    out.last_provider_inactive_at = lastInactiveAt;
  } else if (row.last_provider_inactive_at_is_null === true) {
    out.last_provider_inactive_at = null;
  }
  if (row.last_provider_status !== null) {
    out.last_provider_status = row.last_provider_status;
  }
  const history = decodeHistory(row.reconciliation_history);
  if (history !== undefined) out.reconciliation_history = history;
  const createdAt = decodeInstant(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = decodeInstant(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

/**
 * `CustomerEntitlementPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `users` (`0005_core_users.sql`), `memberships` & `membership_tiers`
 * (`0021_memberships.sql`), `quests` (`0030_quests.sql`), and
 * `gogopass_enrollment_permits` (`0042_gogopass_billing.sql`).
 */
export class PostgresCustomerEntitlementAdapter extends CustomerEntitlementPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly tiersTable: PgRawSql;
  private readonly membershipsTable: PgRawSql;
  private readonly permitsTable: PgRawSql;
  private readonly questsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
    this.tiersTable = pgTable('membership_tiers', schema);
    this.membershipsTable = pgTable('memberships', schema);
    this.permitsTable = pgTable('gogopass_enrollment_permits', schema);
    this.questsTable = pgTable('quests', schema);
  }

  async findBillingMember(userId: string): Promise<EntitlementMember | null> {
    if (!isValidObjectIdHex(userId)) return null;
    const deletionCol = pgRaw(utcCol('deletion_requested_at'));
    const anonymizedCol = pgRaw(utcCol('anonymized_at'));
    const row = await this.db.queryOne<RawBillingMemberRow>(
      pgSql`SELECT id, revenuecat_app_user_id, disabled, ${deletionCol}, ${anonymizedCol}
            FROM ${this.usersTable}
            WHERE id = ${userId.toLowerCase()}`,
    );
    if (row === null) return null;
    const deletionRequestedAt = decodeInstant(row.deletion_requested_at);
    const anonymizedAt = decodeInstant(row.anonymized_at);
    return {
      _id: row.id,
      ...(row.revenuecat_app_user_id !== null
        ? { revenuecat_app_user_id: row.revenuecat_app_user_id }
        : {}),
      ...(row.disabled !== null ? { disabled: row.disabled } : {}),
      ...(deletionRequestedAt !== undefined
        ? { deletion_requested_at: deletionRequestedAt }
        : {}),
      ...(anonymizedAt !== undefined ? { anonymized_at: anonymizedAt } : {}),
    };
  }

  async claimAppUserId(
    userId: string,
    candidate: string,
  ): Promise<EntitlementWrite<EntitlementMember>> {
    const id = normalizeObjectIdHex(userId);
    const normalized = candidate.trim().toLowerCase();
    if (!UUID_V4.test(normalized)) {
      throw new Error('revenuecat_app_user_id must be a version 4 UUID');
    }
    const now = new Date().toISOString();
    try {
      const row = await this.db.queryOne<RawClaimedMemberRow>(
        pgSql`UPDATE ${this.usersTable}
              SET revenuecat_app_user_id = ${normalized},
                  updated_at = ${now}::timestamptz
              WHERE id = ${id}
                AND anonymized_at IS NULL
                AND deletion_requested_at IS NULL
                AND disabled IS NOT TRUE
                AND (revenuecat_app_user_id IS NULL OR revenuecat_app_user_id = '')
              RETURNING id, revenuecat_app_user_id`,
      );
      return {
        outcome: 'written',
        row: row
          ? {
              _id: row.id,
              revenuecat_app_user_id: row.revenuecat_app_user_id,
            }
          : null,
      };
    } catch (error) {
      if (
        sqlStateOf(error) === '23505' &&
        uniqueViolationName(error) === 'uniq_user_revenuecat_app_user_id'
      ) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
  }

  async findEligibleMembersByAppUserIds(
    appUserIds: string[],
  ): Promise<EntitlementMember[]> {
    if (appUserIds.length === 0) return [];
    const normalized = appUserIds.map((id) => id.trim().toLowerCase());
    const rows = await this.db.query<RawClaimedMemberRow>(
      pgSql`SELECT id, revenuecat_app_user_id
            FROM ${this.usersTable}
            WHERE anonymized_at IS NULL
              AND deletion_requested_at IS NULL
              AND disabled IS NOT TRUE
              AND revenuecat_app_user_id = ANY(${normalized}::text[])`,
    );
    return rows.map((row) => ({
      _id: row.id,
      revenuecat_app_user_id: row.revenuecat_app_user_id,
    }));
  }

  async projectMembershipBadge(
    userId: string,
    revenueCatAppUserId: unknown,
    active: boolean,
  ): Promise<void> {
    const id = normalizeObjectIdHex(userId);
    const rcClause =
      typeof revenueCatAppUserId === 'string'
        ? pgSql`revenuecat_app_user_id = ${revenueCatAppUserId.trim().toLowerCase()}`
        : revenueCatAppUserId === null || revenueCatAppUserId === undefined
          ? pgSql`revenuecat_app_user_id IS NULL`
          : pgSql`FALSE`;
    const now = new Date().toISOString();
    await this.db.execute(
      pgSql`UPDATE ${this.usersTable}
            SET membership_tier = ${active ? 'gogopass' : null},
                updated_at = ${now}::timestamptz
            WHERE id = ${id}
              AND anonymized_at IS NULL
              AND deletion_requested_at IS NULL
              AND disabled IS NOT TRUE
              AND ${rcClause}`,
    );
  }

  async findEnrollmentTier(tierId: string): Promise<EntitlementTier | null> {
    const id = normalizeObjectIdHex(tierId);
    const row = await this.db.queryOne<RawTierRow>(
      pgSql`SELECT is_active FROM ${this.tiersTable} WHERE id = ${id}`,
    );
    if (row === null) return null;
    return row.is_active !== null ? { is_active: row.is_active } : {};
  }

  async findPurchaseTier(tierId: string): Promise<EntitlementTier | null> {
    return this.findEnrollmentTier(tierId);
  }

  async findMembership(userId: string): Promise<EntitlementMembership | null> {
    const id = normalizeObjectIdHex(userId);
    const row = await this.db.queryOne<RawMembershipRow>(
      pgSql`SELECT ${MEMBERSHIP_COLS}
            FROM ${this.membershipsTable}
            WHERE user_id = ${id}`,
    );
    return row ? toMembershipRow(row) : null;
  }

  async findRevenueCatMembership(
    userId: string,
  ): Promise<EntitlementMembership | null> {
    const id = normalizeObjectIdHex(userId);
    const row = await this.db.queryOne<RawMembershipRow>(
      pgSql`SELECT ${MEMBERSHIP_COLS}
            FROM ${this.membershipsTable}
            WHERE source = 'revenuecat'
              AND user_id = ${id}`,
    );
    return row ? toMembershipRow(row) : null;
  }

  async expireMembership(
    fence: MembershipProjectionFence,
    fields: MembershipExpiryFields,
  ): Promise<EntitlementMembership | null> {
    const userId = normalizeObjectIdHex(fence.userId);
    const observedAtIso = asIsoOrNull(fence.observedAt);
    const mgmtUrl = validateHttpsUrl(fields.provider_management_url);
    const periodsJson = serializePeriods(fields.provider_entitlement_periods);
    const now = new Date().toISOString();

    const row = await this.db.queryOne<RawMembershipRow>(
      pgSql`UPDATE ${this.membershipsTable}
            SET end_date = ${asIsoOrNull(fields.end_date)}::timestamptz,
                last_verified_at = ${asIsoOrNull(fields.last_verified_at)}::timestamptz,
                provider_entitlement_periods = ${periodsJson}::jsonb,
                provider_management_url = COALESCE(${mgmtUrl}, provider_management_url),
                provider_status = ${fields.provider_status.trim()},
                provider_observed_at = ${asIsoOrNull(fields.provider_observed_at)}::timestamptz,
                status = ${fields.status},
                will_renew = ${fields.will_renew},
                stored_null_keys = NULLIF(
                  array_remove(
                    array_remove(coalesce(stored_null_keys, ARRAY[]::text[]), 'end_date'),
                    'will_renew'
                  ),
                  ARRAY[]::text[]
                ),
                updated_at = ${now}::timestamptz
            WHERE user_id = ${userId}
              AND benefits_terminated_at IS NULL
              AND source = 'revenuecat'
              AND (provider_observed_at IS NULL OR provider_observed_at <= ${observedAtIso}::timestamptz)
            RETURNING ${MEMBERSHIP_COLS}`,
    );
    return row ? toMembershipRow(row) : null;
  }

  async writePurchasedMembership(
    fence: MembershipProjectionFence,
    fields: MembershipPurchaseFields,
  ): Promise<EntitlementWrite<EntitlementMembership>> {
    const fenceUserId = normalizeObjectIdHex(fence.userId);
    const fenceObservedIso = asIsoOrNull(fence.observedAt);
    const userId = normalizeObjectIdHex(fields.user_id);
    const tierId = normalizeObjectIdHex(fields.tier_id);
    const mgmtUrl = validateHttpsUrl(fields.provider_management_url);
    const sha256 = fields.provider_snapshot_sha256.toLowerCase();
    if (!SHA256_HEX.test(sha256)) {
      throw new Error('provider_snapshot_sha256 must be 64 hex characters');
    }
    if (
      fields.provider_environment !== 'production' &&
      fields.provider_environment !== 'sandbox'
    ) {
      throw new Error('Invalid provider_environment');
    }
    const periodsJson = serializePeriods(fields.provider_entitlement_periods);
    const now = new Date().toISOString();
    const id = new Types.ObjectId().toHexString();

    const row = await this.db.queryOne<RawMembershipRow>(
      pgSql`INSERT INTO ${this.membershipsTable} (
              id, user_id, tier_id, tier_assignment_started_at, status,
              start_date, end_date, cancelled_at, cancellation_reason, source,
              provider_app_user_id, provider_entitlement_id, provider_product_id,
              provider_store, provider_management_url, provider_environment,
              provider_status, will_renew, original_purchase_at, last_verified_at,
              provider_observed_at, provider_entitlement_periods,
              provider_snapshot_sha256, created_at, updated_at
            ) VALUES (
              ${id},
              ${userId},
              ${tierId},
              ${asIsoOrNull(fields.tier_assignment_started_at)}::timestamptz,
              ${fields.status},
              ${asIsoOrNull(fields.start_date)}::timestamptz,
              ${asIsoOrNull(fields.end_date)}::timestamptz,
              ${null},
              ${null},
              ${fields.source},
              ${fields.provider_app_user_id.trim().toLowerCase()},
              ${fields.provider_entitlement_id.trim()},
              ${fields.provider_product_id.trim()},
              ${fields.provider_store.trim()},
              ${mgmtUrl},
              ${fields.provider_environment},
              ${fields.provider_status.trim()},
              ${fields.will_renew ?? null},
              ${asIsoOrNull(fields.original_purchase_at)}::timestamptz,
              ${asIsoOrNull(fields.last_verified_at)}::timestamptz,
              ${asIsoOrNull(fields.provider_observed_at)}::timestamptz,
              ${periodsJson}::jsonb,
              ${sha256},
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            ON CONFLICT (user_id) DO UPDATE SET
              tier_id = EXCLUDED.tier_id,
              tier_assignment_started_at = EXCLUDED.tier_assignment_started_at,
              status = EXCLUDED.status,
              start_date = EXCLUDED.start_date,
              end_date = EXCLUDED.end_date,
              cancelled_at = EXCLUDED.cancelled_at,
              cancellation_reason = EXCLUDED.cancellation_reason,
              source = EXCLUDED.source,
              provider_app_user_id = EXCLUDED.provider_app_user_id,
              provider_entitlement_id = EXCLUDED.provider_entitlement_id,
              provider_product_id = EXCLUDED.provider_product_id,
              provider_store = EXCLUDED.provider_store,
              provider_management_url = COALESCE(EXCLUDED.provider_management_url, ${this.membershipsTable}.provider_management_url),
              provider_environment = EXCLUDED.provider_environment,
              provider_status = EXCLUDED.provider_status,
              will_renew = COALESCE(EXCLUDED.will_renew, ${this.membershipsTable}.will_renew),
              original_purchase_at = EXCLUDED.original_purchase_at,
              last_verified_at = EXCLUDED.last_verified_at,
              provider_observed_at = EXCLUDED.provider_observed_at,
              provider_entitlement_periods = EXCLUDED.provider_entitlement_periods,
              provider_snapshot_sha256 = EXCLUDED.provider_snapshot_sha256,
              stored_null_keys = NULL,
              updated_at = EXCLUDED.updated_at
            WHERE ${this.membershipsTable}.user_id = ${fenceUserId}
              AND ${this.membershipsTable}.benefits_terminated_at IS NULL
              AND ${this.membershipsTable}.source = 'revenuecat'
              AND (
                ${this.membershipsTable}.provider_observed_at IS NULL
                OR ${this.membershipsTable}.provider_observed_at <= ${fenceObservedIso}::timestamptz
              )
            RETURNING ${MEMBERSHIP_COLS}`,
    );
    if (row === null) {
      return { outcome: 'duplicate' };
    }
    return { outcome: 'written', row: toMembershipRow(row) };
  }

  async findPermit(userId: string): Promise<EntitlementPermit | null> {
    const id = normalizeObjectIdHex(userId);
    const row = await this.db.queryOne<RawPermitRow>(
      pgSql`SELECT ${PERMIT_COLS}
            FROM ${this.permitsTable}
            WHERE user_id = ${id}
              AND user_id_kind = 'objectid'`,
    );
    return row ? toPermitRow(row) : null;
  }

  async reserveSlot(
    reservation: SlotReservation,
  ): Promise<EntitlementWrite<EntitlementPermit>> {
    const userId = normalizeObjectIdHex(reservation.userId);
    const appUserId = reservation.appUserId.trim().toLowerCase();
    const attemptId = reservation.attemptId.trim().toLowerCase();
    const reservedUntilIso = asIsoOrNull(reservation.reservedUntil);
    const nowIso = asIsoOrNull(reservation.now);
    const stamped = new Date().toISOString();
    const id = new Types.ObjectId().toHexString();

    try {
      const row = await this.db.queryOne<RawPermitRow>(
        pgSql`INSERT INTO ${this.permitsTable} (
                id, slot, status, user_id, user_id_kind, app_user_id,
                reserved_until, reservation_attempt_id, reconciliation_history,
                created_at, updated_at, version
              ) VALUES (
                ${id},
                ${String(reservation.slot)}::numeric,
                'reserved',
                ${userId},
                'objectid',
                ${appUserId},
                ${reservedUntilIso}::timestamptz,
                ${attemptId},
                '[]'::jsonb,
                ${stamped}::timestamptz,
                ${stamped}::timestamptz,
                0
              )
              ON CONFLICT (slot) DO UPDATE SET
                status = 'reserved',
                user_id = EXCLUDED.user_id,
                user_id_kind = 'objectid',
                app_user_id = EXCLUDED.app_user_id,
                app_user_id_number = NULL,
                reserved_until = EXCLUDED.reserved_until,
                reservation_attempt_id = EXCLUDED.reservation_attempt_id,
                activated_at = NULL,
                purchase_started_at = NULL,
                provider_inactive_observations = NULL,
                last_provider_inactive_at = NULL,
                last_provider_inactive_at_is_null = NULL,
                last_provider_status = NULL,
                updated_at = EXCLUDED.updated_at
              WHERE (
                ${this.permitsTable}.status = 'available'
                OR (
                  ${this.permitsTable}.status = 'reserved'
                  AND ${this.permitsTable}.reserved_until <= ${nowIso}::timestamptz
                )
              )
              RETURNING ${PERMIT_COLS}`,
      );
      if (row === null) {
        return { outcome: 'duplicate' };
      }
      return { outcome: 'written', row: toPermitRow(row) };
    } catch (error) {
      if (sqlStateOf(error) === '23505') {
        const name = uniqueViolationName(error);
        if (
          name === 'uniq_gogopass_permit_slot' ||
          name === 'uniq_gogopass_permit_user' ||
          name === 'uniq_gogopass_permit_app_user'
        ) {
          return { outcome: 'duplicate' };
        }
      }
      throw error;
    }
  }

  async releaseReservation(
    userId: string,
    attemptId: string,
  ): Promise<boolean> {
    const id = normalizeObjectIdHex(userId);
    const normalizedAttempt = attemptId.trim().toLowerCase();
    const stamped = new Date().toISOString();
    const count = await this.db.execute(
      pgSql`UPDATE ${this.permitsTable}
            SET status = 'available',
                activated_at = NULL,
                app_user_id = NULL,
                app_user_id_number = NULL,
                reservation_attempt_id = NULL,
                reserved_until = NULL,
                purchase_started_at = NULL,
                last_provider_inactive_at = NULL,
                last_provider_inactive_at_is_null = NULL,
                last_provider_status = NULL,
                provider_inactive_observations = NULL,
                user_id = NULL,
                user_id_kind = NULL,
                updated_at = ${stamped}::timestamptz
            WHERE reservation_attempt_id = ${normalizedAttempt}
              AND status = 'reserved'
              AND user_id = ${id}
              AND user_id_kind = 'objectid'`,
    );
    return count === 1;
  }

  async startPurchase(
    reservation: PermitIdentity & { attemptId: string; now: Date },
  ): Promise<EntitlementPermit | null> {
    const userId = normalizeObjectIdHex(reservation.userId);
    const appUserId = reservation.appUserId.trim().toLowerCase();
    const attemptId = reservation.attemptId.trim().toLowerCase();
    const nowIso = asIsoOrNull(reservation.now);
    const stamped = new Date().toISOString();

    const row = await this.db.queryOne<RawPermitRow>(
      pgSql`UPDATE ${this.permitsTable}
            SET purchase_started_at = ${nowIso}::timestamptz,
                status = 'purchase_started',
                reserved_until = NULL,
                updated_at = ${stamped}::timestamptz
            WHERE app_user_id = ${appUserId}
              AND reservation_attempt_id = ${attemptId}
              AND reserved_until > ${nowIso}::timestamptz
              AND status = 'reserved'
              AND user_id = ${userId}
              AND user_id_kind = 'objectid'
            RETURNING ${PERMIT_COLS}`,
    );
    return row ? toPermitRow(row) : null;
  }

  async findStartedPurchase(
    appUserId: string,
  ): Promise<EntitlementPermit | null> {
    const normalized = appUserId.trim().toLowerCase();
    const row = await this.db.queryOne<RawStartedPurchaseRow>(
      pgSql`SELECT id, app_user_id, user_id, user_id_kind, status
            FROM ${this.permitsTable}
            WHERE app_user_id = ${normalized}
              AND status = 'purchase_started'`,
    );
    if (row === null) return null;
    return {
      _id: row.id,
      ...(row.app_user_id !== null ? { app_user_id: row.app_user_id } : {}),
      ...(row.user_id !== null ? { user_id: row.user_id } : {}),
      status: (row.status ??
        'purchase_started') as GoGoPassEnrollmentPermitStatus,
    };
  }

  async activateStartedPurchase(
    identity: PermitIdentity & { now: Date },
  ): Promise<void> {
    await this.activatePermit(identity);
  }

  async countCommittedSeats(now: Date): Promise<number> {
    const nowIso = asIsoOrNull(now);
    const row = await this.db.queryOne<CountRow>(
      pgSql`SELECT count(*)::int AS count
            FROM ${this.permitsTable}
            WHERE status = 'activated'
               OR status = 'purchase_started'
               OR (status = 'reserved' AND reserved_until > ${nowIso}::timestamptz)`,
    );
    return row ? Number(row.count) : 0;
  }

  async hasActivatedPermit(identity: PermitIdentity): Promise<boolean> {
    const userId = normalizeObjectIdHex(identity.userId);
    const appUserId = identity.appUserId.trim().toLowerCase();
    const row = await this.db.queryOne<{ found: number }>(
      pgSql`SELECT 1 AS found
            FROM ${this.permitsTable}
            WHERE app_user_id = ${appUserId}
              AND user_id = ${userId}
              AND user_id_kind = 'objectid'
              AND status = 'activated'
            LIMIT 1`,
    );
    return row !== null;
  }

  async activatePermit(
    identity: PermitIdentity & { now: Date },
  ): Promise<boolean> {
    const userId = normalizeObjectIdHex(identity.userId);
    const appUserId = identity.appUserId.trim().toLowerCase();
    const nowIso = asIsoOrNull(identity.now);
    const stamped = new Date().toISOString();

    const count = await this.db.execute(
      pgSql`UPDATE ${this.permitsTable}
            SET activated_at = ${nowIso}::timestamptz,
                status = 'activated',
                last_provider_inactive_at = NULL,
                last_provider_inactive_at_is_null = NULL,
                last_provider_status = NULL,
                provider_inactive_observations = NULL,
                reservation_attempt_id = NULL,
                reserved_until = NULL,
                updated_at = ${stamped}::timestamptz
            WHERE app_user_id = ${appUserId}
              AND user_id = ${userId}
              AND user_id_kind = 'objectid'
              AND status = 'purchase_started'`,
    );
    return count === 1;
  }

  async releaseAfterInactiveLooks(
    release: InactiveLookRelease,
  ): Promise<boolean> {
    const userId = normalizeObjectIdHex(release.userId);
    const appUserId = release.appUserId.trim().toLowerCase();
    const cutoffIso = asIsoOrNull(release.observationCutoff);
    const startedIso = asIsoOrNull(release.startedAtOrBefore);
    const stamped = new Date().toISOString();
    const appendedJson = JSON.stringify([release.history]);

    const count = await this.db.execute(
      pgSql`UPDATE ${this.permitsTable}
            SET reconciliation_history = (
                  SELECT coalesce(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
                  FROM (
                    SELECT elem, ord
                    FROM jsonb_array_elements(
                      CASE
                        WHEN reconciliation_history IS NULL
                          OR jsonb_typeof(reconciliation_history) <> 'array'
                          THEN '[]'::jsonb
                        ELSE reconciliation_history
                      END || ${appendedJson}::jsonb
                    ) WITH ORDINALITY AS t(elem, ord)
                    ORDER BY ord DESC
                    LIMIT 20
                  ) sub
                ),
                status = 'available',
                activated_at = NULL,
                app_user_id = NULL,
                app_user_id_number = NULL,
                last_provider_inactive_at = NULL,
                last_provider_inactive_at_is_null = NULL,
                last_provider_status = NULL,
                provider_inactive_observations = NULL,
                purchase_started_at = NULL,
                reservation_attempt_id = NULL,
                reserved_until = NULL,
                user_id = NULL,
                user_id_kind = NULL,
                updated_at = ${stamped}::timestamptz
            WHERE app_user_id = ${appUserId}
              AND status = 'purchase_started'
              AND user_id = ${userId}
              AND user_id_kind = 'objectid'
              AND last_provider_inactive_at <= ${cutoffIso}::timestamptz
              AND provider_inactive_observations >= ${String(release.minInactiveObservations)}::numeric
              AND purchase_started_at <= ${startedIso}::timestamptz`,
    );
    return count === 1;
  }

  async recordInactiveLook(look: InactiveLook): Promise<void> {
    const userId = normalizeObjectIdHex(look.userId);
    const appUserId = look.appUserId.trim().toLowerCase();
    const cutoffIso = asIsoOrNull(look.observationCutoff);
    const nowIso = asIsoOrNull(look.now);
    const stamped = new Date().toISOString();

    await this.db.execute(
      pgSql`UPDATE ${this.permitsTable}
            SET provider_inactive_observations = coalesce(provider_inactive_observations, 0) + 1,
                last_provider_inactive_at = ${nowIso}::timestamptz,
                last_provider_inactive_at_is_null = NULL,
                last_provider_status = ${look.providerStatus.trim()},
                updated_at = ${stamped}::timestamptz
            WHERE app_user_id = ${appUserId}
              AND status = 'purchase_started'
              AND user_id = ${userId}
              AND user_id_kind = 'objectid'
              AND (
                last_provider_inactive_at IS NULL
                OR last_provider_inactive_at <= ${cutoffIso}::timestamptz
              )`,
    );
  }

  async countIncompatibleQuests(now: Date): Promise<number> {
    const nowIso = asIsoOrNull(now);
    const row = await this.db.queryOne<CountRow>(
      pgSql`SELECT count(*)::int AS count
            FROM ${this.questsTable}
            WHERE publication_status IS DISTINCT FROM 'draft'
              AND status IS DISTINCT FROM 'close'
              AND end_date >= ${nowIso}::timestamptz
              AND (
                reward_model IS DISTINCT FROM 'task_v2'
                OR provisional_scoring_state IN ('live', 'frozen')
                OR (
                  tasks IS NOT NULL
                  AND jsonb_typeof(tasks) = 'array'
                  AND jsonb_path_exists(
                    tasks,
                    '$[*] ? ((!exists(@.enabled) || @.enabled != false) && @.task_type == "brand_purchase" && (@.points > 0 || @.extra_point > 0))'
                  )
                )
              )`,
    );
    return row ? Number(row.count) : 0;
  }
}
