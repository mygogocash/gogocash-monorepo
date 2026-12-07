import { Types } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { MERCHANT_ORDER_ADV_SUB_FIELDS } from 'src/quest-task-engine/merchant-order-claim';
import { buildTapSnapshot } from 'src/tracking-tap/tap-snapshot';

import {
  CLAIM_MEMBER_FIELDS,
  CLAIM_OFFER_FIELDS,
  MissingOrderClaimPort,
  type ClaimListMember,
  type ClaimListOffer,
  type ClaimListQuery,
  type ClaimMemberRow,
  type ClaimOfferRow,
  type ClaimPage,
  type ClaimTapLookup,
  type ClaimTapSnapshot,
  type ClaimWithRefsRow,
  type MissingOrderClaimRow,
  type NewMissingOrderClaim,
  type TrackedOrderCandidateRow,
} from './missing-order-claim.port';
import { MISSING_ORDER_TRACKED_LOOKUP_LIMIT } from './missing-order-tracked-order';
import { MISSION_ORDER_SCHEMA_VERSION } from './schemas/missing-order.schema';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const TAP_SNAPSHOT_STATEMENT_TIMEOUT = '500ms';
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function toUtcDate(value: string, label: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp for ${label}: ${value}`);
  }
  return parsed;
}

function toFiniteNumber(value: unknown, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for ${label}: ${String(value)}`);
  }
  return parsed;
}

function requireObjectIdHex(value: unknown, label: string): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Invalid ObjectId for ${label}: ${String(value)}`);
}

function deferQuery<T>(run: () => Promise<T>): Promise<T> {
  let settled: Promise<T> | undefined;
  const start = (): Promise<T> => {
    if (settled === undefined) {
      settled = run();
    }
    return settled;
  };
  return {
    then<TResult1 = T, TResult2 = never>(
      onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?:
        ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      return start().then(onfulfilled, onrejected);
    },
    catch<TResult = never>(
      onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
    ): Promise<T | TResult> {
      return start().catch(onrejected);
    },
    finally(onfinally?: (() => void) | null): Promise<T> {
      return start().finally(onfinally);
    },
    [Symbol.toStringTag]: 'Promise',
  } as Promise<T>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function decodeEncodedJson(value: unknown): unknown {
  if (isPlainObject(value) && typeof value.$oid === 'string') {
    if (OBJECT_ID_HEX.test(value.$oid)) {
      return new Types.ObjectId(value.$oid.toLowerCase());
    }
  }
  return value;
}

function decodeScalarOrExtra(
  colValue: unknown,
  extra: unknown,
  field: string,
  storedNulls: Set<string>,
): unknown {
  if (isPlainObject(extra) && hasOwn(extra, field)) {
    return decodeEncodedJson(extra[field]);
  }
  if (colValue !== null && colValue !== undefined) {
    return colValue;
  }
  if (storedNulls.has(field)) {
    return null;
  }
  return undefined;
}

function assignIfDefined(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== undefined) out[key] = value;
}

function decodeIdShape(
  value: string | null,
  kind: string | null,
  raw: unknown,
): unknown {
  if (kind === 'objectid' || kind === 'string') return value;
  if (kind === 'null') return null;
  if (kind === 'json') return raw;
  return undefined;
}

function decodeDateShape(
  value: string | null,
  kind: string | null,
  raw: unknown,
  label: string,
): unknown {
  if (kind === 'date' && value !== null) return toUtcDate(value, label);
  if (kind === 'null') return null;
  if (kind === 'text' || kind === 'number') return raw;
  return undefined;
}

function decodeArrayShape(
  value: string[] | null,
  kind: string | null,
  raw: unknown,
): unknown {
  if (kind === 'array') return value ?? [];
  if (kind === 'null') return null;
  if (kind === 'json') return raw;
  return undefined;
}

function decodeNotes(rawNotes: unknown): unknown {
  if (!Array.isArray(rawNotes)) return rawNotes;
  return rawNotes.map((entry) => {
    if (!isPlainObject(entry)) return entry;
    const copy: Record<string, unknown> = { ...entry };
    if (typeof copy.created_at === 'string') {
      copy.created_at = toUtcDate(copy.created_at, 'note.created_at');
    }
    return copy;
  });
}

const ADV_SUB_COLUMNS_RAW: readonly PgRawSql[] =
  MERCHANT_ORDER_ADV_SUB_FIELDS.map((field) => pgRaw(field));

function buildTrackedOrderRegexClause(orderNumber: string): PgSqlFragment {
  const pattern = `(^|\\|)[[:space:]]*${escapeRegexLiteral(orderNumber)}[[:space:]]*(\\||$)`;
  const branches = ADV_SUB_COLUMNS_RAW.map(
    (fieldSql) => pgSql`${fieldSql} ~* ${pattern}`,
  );
  return pgSql`(${pgJoin(branches, ' OR ')})`;
}

type RawClaimRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  offer_id: string | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  customer_snapshot: unknown;
  offer_snapshot: unknown;
  order_id: string | null;
  purchase_date: string | null;
  purchase_date_kind: string | null;
  purchase_date_raw: unknown;
  order_amount: string | null;
  currency: string | null;
  remarks: string | null;
  evidence_refs: string[] | null;
  evidence_refs_kind: string | null;
  evidence_refs_raw: unknown;
  notes: unknown;
  assigned_to: string | null;
  resolution_note: string | null;
  rejection_reason: string | null;
  rejection_reason_type: string | null;
  resolved_at: string | null;
  schema_version: number | null;
  legacy_collection: string | null;
  legacy_id: string | null;
  dedupe_key: string | null;
  migration_checksum: string | null;
  source_updated_at: string | null;
  migrated_at: string | null;
  seed_marker: string | null;
  seed_record_key: string | null;
  attachments: string[] | null;
  order_id_legacy: string | null;
  purchase_date_legacy: string | null;
  note: string | null;
  tap_id: string | null;
  tap_id_kind: string | null;
  tap_id_raw: unknown;
  tap_occurred_at: string | null;
  tap_partner: string | null;
  tap_flow: string | null;
  tap_client_platform: string | null;
  tap_client_version: string | null;
  status: string | null;
  amount: string | null;
  partner_submitted_at: string | null;
  partner_submitted_at_kind: string | null;
  partner_submitted_at_raw: unknown;
  partner_submitted_by: string | null;
  partner_submitted_by_name: string | null;
  partner_submitted_to: string | null;
  partner_record_conversion_ids: string[] | null;
  partner_record_conversion_ids_kind: string | null;
  partner_record_conversion_ids_raw: unknown;
  partner_record_status: string | null;
  partner_record_linked_at: string | null;
  resolved_by: string | null;
  created_at: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: string | null;
};

const CLAIM_COLUMNS_SQL = pgRaw(
  `id,
   user_id, user_id_kind, user_id_raw,
   offer_id, offer_id_kind, offer_id_raw,
   customer_snapshot, offer_snapshot,
   order_id,
   ${utcCol('purchase_date')}, purchase_date_kind, purchase_date_raw,
   order_amount, currency, remarks,
   evidence_refs, evidence_refs_kind, evidence_refs_raw,
   notes,
   assigned_to, resolution_note, rejection_reason, rejection_reason_type,
   ${utcCol('resolved_at')},
   schema_version,
   legacy_collection, legacy_id, dedupe_key, migration_checksum,
   ${utcCol('source_updated_at')},
   ${utcCol('migrated_at')},
   seed_marker, seed_record_key, attachments,
   order_id_legacy, purchase_date_legacy, note,
   tap_id, tap_id_kind, tap_id_raw,
   ${utcCol('tap_occurred_at')},
   tap_partner, tap_flow, tap_client_platform, tap_client_version,
   status, amount,
   ${utcCol('partner_submitted_at')}, partner_submitted_at_kind, partner_submitted_at_raw,
   partner_submitted_by, partner_submitted_by_name, partner_submitted_to,
   partner_record_conversion_ids, partner_record_conversion_ids_kind, partner_record_conversion_ids_raw,
   partner_record_status,
   ${utcCol('partner_record_linked_at')},
   resolved_by,
   ${utcCol('created_at')}, created_at_kind, created_at_raw,
   ${utcCol('updated_at')}`,
);

function rowToClaimBase(raw: RawClaimRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: raw.id,
  };

  if (raw.customer_snapshot !== null) {
    out.customer_snapshot = raw.customer_snapshot;
  }
  if (raw.offer_snapshot !== null) {
    out.offer_snapshot = raw.offer_snapshot;
  }
  if (raw.order_id !== null) out.order_id = raw.order_id;
  assignIfDefined(
    out,
    'purchase_date',
    decodeDateShape(
      raw.purchase_date,
      raw.purchase_date_kind,
      raw.purchase_date_raw,
      'purchase_date',
    ),
  );
  if (raw.order_amount !== null) {
    out.order_amount = toFiniteNumber(raw.order_amount, 'order_amount');
  }
  out.currency = raw.currency ?? 'THB';
  out.remarks = raw.remarks ?? '';
  out.evidence_refs =
    decodeArrayShape(
      raw.evidence_refs,
      raw.evidence_refs_kind,
      raw.evidence_refs_raw,
    ) ?? [];
  out.notes = raw.notes !== null ? decodeNotes(raw.notes) : [];
  if (raw.assigned_to !== null) out.assigned_to = raw.assigned_to;
  if (raw.resolution_note !== null) out.resolution_note = raw.resolution_note;
  if (raw.rejection_reason !== null) {
    out.rejection_reason = raw.rejection_reason;
  }
  if (raw.rejection_reason_type !== null) {
    out.rejection_reason_type = raw.rejection_reason_type;
  }
  if (raw.resolved_at !== null) {
    out.resolved_at = toUtcDate(raw.resolved_at, 'resolved_at');
  }
  out.schema_version = raw.schema_version ?? MISSION_ORDER_SCHEMA_VERSION;
  if (raw.legacy_collection !== null) {
    out.legacy_collection = raw.legacy_collection;
  }
  if (raw.legacy_id !== null) out.legacy_id = raw.legacy_id;
  if (raw.dedupe_key !== null) out.dedupe_key = raw.dedupe_key;
  if (raw.migration_checksum !== null) {
    out.migration_checksum = raw.migration_checksum;
  }
  if (raw.source_updated_at !== null) {
    out.source_updated_at = toUtcDate(
      raw.source_updated_at,
      'source_updated_at',
    );
  }
  if (raw.migrated_at !== null) {
    out.migrated_at = toUtcDate(raw.migrated_at, 'migrated_at');
  }
  if (raw.seed_marker !== null) out.seed_marker = raw.seed_marker;
  if (raw.seed_record_key !== null) out.seed_record_key = raw.seed_record_key;
  if (raw.attachments !== null) out.attachments = raw.attachments;
  if (raw.order_id_legacy !== null) out.orderId = raw.order_id_legacy;
  if (raw.purchase_date_legacy !== null) {
    out.purchaseDate = raw.purchase_date_legacy;
  }
  if (raw.note !== null) out.note = raw.note;
  assignIfDefined(
    out,
    'tap_id',
    decodeIdShape(raw.tap_id, raw.tap_id_kind, raw.tap_id_raw),
  );
  if (raw.tap_occurred_at !== null) {
    out.tap_occurred_at = toUtcDate(raw.tap_occurred_at, 'tap_occurred_at');
  }
  if (raw.tap_partner !== null) out.tap_partner = raw.tap_partner;
  if (raw.tap_flow !== null) out.tap_flow = raw.tap_flow;
  if (raw.tap_client_platform !== null) {
    out.tap_client_platform = raw.tap_client_platform;
  }
  if (raw.tap_client_version !== null) {
    out.tap_client_version = raw.tap_client_version;
  }
  out.status = raw.status ?? 'pending';
  if (raw.amount !== null) out.amount = raw.amount;
  assignIfDefined(
    out,
    'partner_submitted_at',
    decodeDateShape(
      raw.partner_submitted_at,
      raw.partner_submitted_at_kind,
      raw.partner_submitted_at_raw,
      'partner_submitted_at',
    ),
  );
  if (raw.partner_submitted_by !== null) {
    out.partner_submitted_by = raw.partner_submitted_by;
  }
  if (raw.partner_submitted_by_name !== null) {
    out.partner_submitted_by_name = raw.partner_submitted_by_name;
  }
  if (raw.partner_submitted_to !== null) {
    out.partner_submitted_to = raw.partner_submitted_to;
  }
  assignIfDefined(
    out,
    'partner_record_conversion_ids',
    decodeArrayShape(
      raw.partner_record_conversion_ids,
      raw.partner_record_conversion_ids_kind,
      raw.partner_record_conversion_ids_raw,
    ),
  );
  if (raw.partner_record_status !== null) {
    out.partner_record_status = raw.partner_record_status;
  }
  if (raw.partner_record_linked_at !== null) {
    out.partner_record_linked_at = toUtcDate(
      raw.partner_record_linked_at,
      'partner_record_linked_at',
    );
  }
  if (raw.resolved_by !== null) out.resolved_by = raw.resolved_by;
  assignIfDefined(
    out,
    'createdAt',
    decodeDateShape(
      raw.created_at,
      raw.created_at_kind,
      raw.created_at_raw,
      'createdAt',
    ),
  );
  if (raw.updated_at !== null) {
    out.updatedAt = toUtcDate(raw.updated_at, 'updatedAt');
  }

  return out;
}

type RefResolution =
  { kind: 'absent' } | { kind: 'null' } | { kind: 'id'; id: string };

function inspectPopulatedRef(
  value: string | null,
  kind: string | null,
  raw: unknown,
  field: string,
): RefResolution {
  if (kind === null || kind === undefined) return { kind: 'absent' };
  if (kind === 'null') return { kind: 'null' };
  if (kind === 'objectid' && value !== null && OBJECT_ID_HEX.test(value)) {
    return { kind: 'id', id: value.toLowerCase() };
  }
  if (kind === 'string') {
    throw new Error(`Invalid ${field} ObjectId on claim: ${String(value)}`);
  }
  throw new Error(`Invalid ${field} value on claim: ${JSON.stringify(raw)}`);
}

function buildListWhereSql(
  memberHex: string,
  query: ClaimListQuery,
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [
    pgSql`user_id = ${memberHex} AND user_id_kind = 'objectid'`,
  ];

  const search = query.search ?? '';
  if (search.length > 0) {
    clauses.push(
      pgSql`(
        (order_id IS NOT NULL AND STRPOS(LOWER(order_id), LOWER(${search})) > 0)
        OR (order_id_legacy IS NOT NULL AND STRPOS(LOWER(order_id_legacy), LOWER(${search})) > 0)
      )`,
    );
  } else {
    clauses.push(pgSql`(order_id IS NOT NULL OR order_id_legacy IS NOT NULL)`);
  }

  if (query.status !== undefined) {
    clauses.push(pgSql`status = ${query.status}`);
  }
  if (query.purchasedFrom !== undefined) {
    clauses.push(
      pgSql`purchase_date_kind = 'date' AND purchase_date >= ${query.purchasedFrom.toISOString()}::timestamptz`,
    );
  }
  if (query.purchasedTo !== undefined) {
    clauses.push(
      pgSql`purchase_date_kind = 'date' AND purchase_date <= ${query.purchasedTo.toISOString()}::timestamptz`,
    );
  }

  return pgJoin(clauses, ' AND ');
}

/**
 * Direct-`pg` PostgreSQL implementation of {@link MissingOrderClaimPort}
 * (#6463 Part 12 & Wave 3D-4b).
 */
export class PostgresMissingOrderClaimAdapter extends MissingOrderClaimPort {
  private readonly db: PgPoolExecutor;
  private readonly offersTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly trackingTapsTable: PgRawSql;
  private readonly missionOrdersTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.usersTable = pgTable('users', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.trackingTapsTable = pgTable('tracking_taps', schema);
    this.missionOrdersTable = pgTable('mission_orders', schema);
  }

  async findClaimOffer(offerId: string): Promise<ClaimOfferRow | null> {
    const hex = requireObjectIdHex(offerId, 'findClaimOffer.offerId');
    const row = await this.db.queryOne<{
      id: string;
      source: string | null;
      offer_id: string | number | null;
      offer_id_kind: string | null;
      offer_id_raw: unknown;
      offer_name: string | null;
      offer_name_display: string | null;
      stored_null_keys: string[] | null;
      extra: unknown;
    }>(
      pgSql`SELECT
              id,
              source,
              offer_id,
              offer_id_kind,
              offer_id_raw,
              offer_name,
              offer_name_display,
              stored_null_keys,
              extra
            FROM ${this.offersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    if (!row) return null;

    const storedNulls = new Set(row.stored_null_keys ?? []);
    const out: Record<string, unknown> = { _id: row.id };

    for (const field of CLAIM_OFFER_FIELDS) {
      if (field === 'offer_id') {
        if (row.offer_id_kind === 'string' && row.offer_id_raw !== null) {
          out.offer_id = row.offer_id_raw;
        } else if (row.offer_id !== null && row.offer_id !== undefined) {
          out.offer_id = toFiniteNumber(row.offer_id, 'offer.offer_id');
        } else if (storedNulls.has('offer_id')) {
          out.offer_id = null;
        }
        continue;
      }
      assignIfDefined(
        out,
        field,
        decodeScalarOrExtra(row[field], row.extra, field, storedNulls),
      );
    }

    return out as ClaimOfferRow;
  }

  findClaimMember(userId: string): Promise<ClaimMemberRow | null> {
    const hex = requireObjectIdHex(userId, 'findClaimMember.userId');
    return deferQuery(() => this.loadClaimMember(hex));
  }

  private async loadClaimMember(hex: string): Promise<ClaimMemberRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      username: string | null;
      email: string | null;
      mobile: string | null;
      phone: string | null;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
      stored_null_keys: string[] | null;
      extra: unknown;
    }>(
      pgSql`SELECT
              id,
              username,
              email,
              mobile,
              phone,
              merged_into_user_id,
              merged_into_user_id_raw,
              stored_null_keys,
              extra
            FROM ${this.usersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    if (!row) return null;

    const storedNulls = new Set(row.stored_null_keys ?? []);
    const out: Record<string, unknown> = { _id: row.id };

    for (const field of CLAIM_MEMBER_FIELDS) {
      if (field === 'name') {
        assignIfDefined(
          out,
          'name',
          decodeScalarOrExtra(null, row.extra, 'name', storedNulls),
        );
        continue;
      }
      if (field === 'merged_into_user_id') {
        if (row.merged_into_user_id !== null) {
          out.merged_into_user_id = row.merged_into_user_id;
        } else if (
          row.merged_into_user_id_raw !== null &&
          row.merged_into_user_id_raw !== undefined
        ) {
          out.merged_into_user_id = row.merged_into_user_id_raw;
        } else if (storedNulls.has('merged_into_user_id')) {
          out.merged_into_user_id = null;
        }
        continue;
      }
      assignIfDefined(
        out,
        field,
        decodeScalarOrExtra(row[field], row.extra, field, storedNulls),
      );
    }

    return out as ClaimMemberRow;
  }

  findTrackedOrderCandidates(
    userId: string,
    orderNumber: string,
  ): Promise<TrackedOrderCandidateRow[]> {
    const hex = requireObjectIdHex(userId, 'findTrackedOrderCandidates.userId');
    return deferQuery(() => this.loadTrackedOrderCandidates(hex, orderNumber));
  }

  private async loadTrackedOrderCandidates(
    memberHex: string,
    orderNumber: string,
  ): Promise<TrackedOrderCandidateRow[]> {
    const orderClause = buildTrackedOrderRegexClause(orderNumber);
    const rows = await this.db.query<{
      id: string;
      merchant_id: string | number | null;
      merchant_id_raw: unknown;
      offer_name: string | null;
      adv_sub1: string | null;
      adv_sub2: string | null;
      adv_sub3: string | null;
      adv_sub4: string | null;
      adv_sub5: string | null;
      conversion_id: string | number | null;
      conversion_id_kind: string | null;
      conversion_id_raw: unknown;
      provider_conversion_id: string | null;
      quest_synthetic_reward: boolean | null;
      reward_idempotency_key: string | null;
      quest_payout_key: string | null;
      conversion_status: string | null;
      datetime_conversion: string | null;
      stored_null_keys: string[] | null;
      extra: unknown;
    }>(
      pgSql`SELECT
              id,
              merchant_id,
              merchant_id_raw,
              offer_name,
              adv_sub1,
              adv_sub2,
              adv_sub3,
              adv_sub4,
              adv_sub5,
              conversion_id,
              conversion_id_kind,
              conversion_id_raw,
              provider_conversion_id,
              quest_synthetic_reward,
              reward_idempotency_key,
              quest_payout_key,
              conversion_status,
              ${pgRaw(utcCol('datetime_conversion'))},
              stored_null_keys,
              extra
            FROM ${this.conversionsTable}
            WHERE user_id = ${memberHex}
              AND ${orderClause}
            LIMIT ${MISSING_ORDER_TRACKED_LOOKUP_LIMIT}`,
    );

    return rows.map((row) => {
      const storedNulls = new Set(row.stored_null_keys ?? []);
      const out: Record<string, unknown> = { _id: row.id };

      if (row.merchant_id_raw !== null && row.merchant_id_raw !== undefined) {
        out.merchant_id = row.merchant_id_raw;
      } else if (row.merchant_id !== null && row.merchant_id !== undefined) {
        out.merchant_id = toFiniteNumber(
          row.merchant_id,
          'conversion.merchant_id',
        );
      } else if (storedNulls.has('merchant_id')) {
        out.merchant_id = null;
      }

      assignIfDefined(
        out,
        'offer_name',
        decodeScalarOrExtra(
          row.offer_name,
          row.extra,
          'offer_name',
          storedNulls,
        ),
      );
      for (const field of MERCHANT_ORDER_ADV_SUB_FIELDS) {
        assignIfDefined(
          out,
          field,
          decodeScalarOrExtra(row[field], row.extra, field, storedNulls),
        );
      }

      if (
        row.conversion_id_kind === 'string' &&
        row.conversion_id_raw !== null &&
        row.conversion_id_raw !== undefined
      ) {
        out.conversion_id = row.conversion_id_raw;
      } else if (
        row.conversion_id !== null &&
        row.conversion_id !== undefined
      ) {
        out.conversion_id = toFiniteNumber(
          row.conversion_id,
          'conversion.conversion_id',
        );
      } else if (storedNulls.has('conversion_id')) {
        out.conversion_id = null;
      }

      assignIfDefined(
        out,
        'provider_conversion_id',
        decodeScalarOrExtra(
          row.provider_conversion_id,
          row.extra,
          'provider_conversion_id',
          storedNulls,
        ),
      );
      if (row.quest_synthetic_reward !== null) {
        out.quest_synthetic_reward = row.quest_synthetic_reward;
      } else if (storedNulls.has('quest_synthetic_reward')) {
        out.quest_synthetic_reward = null;
      }
      assignIfDefined(
        out,
        'reward_idempotency_key',
        decodeScalarOrExtra(
          row.reward_idempotency_key,
          row.extra,
          'reward_idempotency_key',
          storedNulls,
        ),
      );
      assignIfDefined(
        out,
        'quest_payout_key',
        decodeScalarOrExtra(
          row.quest_payout_key,
          row.extra,
          'quest_payout_key',
          storedNulls,
        ),
      );
      if (row.conversion_status !== null) {
        out.conversion_status = row.conversion_status;
      } else if (storedNulls.has('conversion_status')) {
        out.conversion_status = null;
      }
      if (row.datetime_conversion !== null) {
        out.datetime_conversion = toUtcDate(
          row.datetime_conversion,
          'conversion.datetime_conversion',
        );
      } else if (storedNulls.has('datetime_conversion')) {
        out.datetime_conversion = null;
      }

      return out as TrackedOrderCandidateRow;
    });
  }

  async findClaimTapSnapshot(
    lookup: ClaimTapLookup,
  ): Promise<ClaimTapSnapshot | undefined> {
    const userHex = requireObjectIdHex(
      lookup.userId,
      'findClaimTapSnapshot.userId',
    );
    if (
      typeof lookup.providerOfferId !== 'number' ||
      !Number.isFinite(lookup.providerOfferId)
    ) {
      return undefined;
    }

    const beforeMs = lookup.purchaseDate.getTime() + DAY_MS;
    if (!Number.isFinite(beforeMs)) {
      return undefined;
    }
    const beforeIso = new Date(beforeMs).toISOString();

    try {
      const row = await this.db.runWithStatementTimeout(
        TAP_SNAPSHOT_STATEMENT_TIMEOUT,
        (tx) =>
          tx.queryOne<{
            id: string;
            occurred_at: string | null;
            partner: string | null;
            flow: string | null;
            client_platform: string | null;
            client_platform_kind: string | null;
            client_platform_raw: unknown;
            client_version: string | null;
            client_version_kind: string | null;
            client_version_raw: unknown;
            extra: unknown;
          }>(
            pgSql`SELECT
                    id,
                    ${pgRaw(utcCol('occurred_at'))},
                    partner,
                    flow,
                    client_platform,
                    client_platform_kind,
                    client_platform_raw,
                    client_version,
                    client_version_kind,
                    client_version_raw,
                    extra
                  FROM ${this.trackingTapsTable}
                  WHERE user_id = ${userHex}
                    AND partner = ${lookup.partner}
                    AND offer_id = ${lookup.providerOfferId}
                    AND result = 'success'
                    AND occurred_at < ${beforeIso}::timestamptz
                  ORDER BY occurred_at DESC
                  LIMIT 1`,
          ),
      );

      if (!row) return undefined;

      const extraObj = isPlainObject(row.extra) ? row.extra : null;
      const flowValue =
        row.flow !== null
          ? row.flow
          : extraObj && hasOwn(extraObj, 'flow')
            ? extraObj.flow
            : undefined;
      const clientPlatformValue =
        row.client_platform !== null
          ? row.client_platform
          : row.client_platform_kind === 'string'
            ? row.client_platform_raw
            : undefined;
      const clientVersionValue =
        row.client_version !== null
          ? row.client_version
          : row.client_version_kind === 'string'
            ? row.client_version_raw
            : undefined;

      const snapshot = buildTapSnapshot({
        _id: row.id,
        occurred_at:
          row.occurred_at !== null
            ? toUtcDate(row.occurred_at, 'tracking_tap.occurred_at')
            : undefined,
        partner: row.partner ?? undefined,
        flow: flowValue,
        client_platform: clientPlatformValue,
        client_version: clientVersionValue,
      });
      if (!snapshot) return undefined;

      const out: ClaimTapSnapshot = {
        tap_id: snapshot.tap_id.toHexString(),
        tap_occurred_at: snapshot.tap_occurred_at,
        tap_partner: snapshot.tap_partner,
        tap_flow: snapshot.tap_flow,
      };
      if (snapshot.tap_client_platform !== undefined) {
        out.tap_client_platform = snapshot.tap_client_platform;
      }
      if (snapshot.tap_client_version !== undefined) {
        out.tap_client_version = snapshot.tap_client_version;
      }
      return out;
    } catch {
      return undefined;
    }
  }

  async hasOpenClaimForOrder(
    userId: string,
    orderNumber: string,
  ): Promise<boolean> {
    const memberHex = requireObjectIdHex(userId, 'hasOpenClaimForOrder.userId');
    const normalized = orderNumber.trim().toLowerCase();
    const row = await this.db.queryOne<{ found: number }>(
      pgSql`SELECT 1 AS found
            FROM ${this.missionOrdersTable}
            WHERE user_id = ${memberHex}
              AND (user_id_kind = 'objectid' OR user_id_kind IS NULL)
              AND status IS DISTINCT FROM 'rejected'
              AND (
                LOWER(BTRIM(order_id)) = ${normalized}
                OR LOWER(BTRIM(order_id_legacy)) = ${normalized}
              )
            LIMIT 1`,
    );
    return row !== null;
  }

  async createMissingOrderClaim(
    claim: NewMissingOrderClaim,
  ): Promise<MissingOrderClaimRow> {
    const userHex = requireObjectIdHex(
      claim.user_id,
      'createMissingOrderClaim.user_id',
    );
    const offerHex = requireObjectIdHex(
      claim.offer_id,
      'createMissingOrderClaim.offer_id',
    );
    const tapHex =
      claim.tap_id !== undefined
        ? requireObjectIdHex(claim.tap_id, 'createMissingOrderClaim.tap_id')
        : null;

    const id = new Types.ObjectId().toHexString();
    const now = new Date();
    const nowIso = now.toISOString();
    const purchaseIso = claim.purchase_date.toISOString();
    const tapOccurredIso =
      claim.tap_occurred_at !== undefined
        ? claim.tap_occurred_at.toISOString()
        : null;

    const evidenceRefs = [...claim.evidence_refs];
    const customerSnapshotJson = JSON.stringify(claim.customer_snapshot);
    const offerSnapshotJson = JSON.stringify(claim.offer_snapshot);
    const notesJson = JSON.stringify(claim.notes);

    await this.db.execute(
      pgSql`INSERT INTO ${this.missionOrdersTable} (
              id,
              user_id, user_id_kind, user_id_raw,
              offer_id, offer_id_kind, offer_id_raw,
              customer_snapshot, offer_snapshot,
              evidence_refs, evidence_refs_kind, evidence_refs_raw,
              order_id,
              purchase_date, purchase_date_kind, purchase_date_raw,
              remarks,
              order_amount,
              currency,
              status,
              notes,
              schema_version,
              dedupe_key,
              tap_id, tap_id_kind, tap_id_raw,
              tap_occurred_at,
              tap_partner,
              tap_flow,
              tap_client_platform,
              tap_client_version,
              created_at, created_at_kind, created_at_raw,
              updated_at
            ) VALUES (
              ${id},
              ${userHex}, 'objectid', NULL,
              ${offerHex}, 'objectid', NULL,
              ${customerSnapshotJson}::jsonb, ${offerSnapshotJson}::jsonb,
              ${evidenceRefs}::text[], 'array', NULL,
              ${claim.order_id},
              ${purchaseIso}::timestamptz, 'date', NULL,
              ${claim.remarks},
              ${String(claim.order_amount)},
              ${claim.currency},
              ${claim.status},
              ${notesJson}::jsonb,
              ${claim.schema_version},
              ${claim.dedupe_key},
              ${tapHex}, ${tapHex !== null ? 'objectid' : null}, NULL,
              ${tapOccurredIso}::timestamptz,
              ${claim.tap_partner ?? null},
              ${claim.tap_flow ?? null},
              ${claim.tap_client_platform ?? null},
              ${claim.tap_client_version ?? null},
              ${nowIso}::timestamptz, 'date', NULL,
              ${nowIso}::timestamptz
            )`,
    );

    const out: MissingOrderClaimRow = {
      _id: id,
      user_id: userHex,
      offer_id: offerHex,
      customer_snapshot: { ...claim.customer_snapshot },
      offer_snapshot: { ...claim.offer_snapshot },
      evidence_refs: evidenceRefs,
      order_id: claim.order_id,
      purchase_date: claim.purchase_date,
      remarks: claim.remarks,
      order_amount: claim.order_amount,
      currency: claim.currency,
      status: claim.status,
      notes: [...claim.notes],
      schema_version: claim.schema_version,
      dedupe_key: claim.dedupe_key,
      createdAt: now,
      updatedAt: now,
    };

    if (tapHex !== null) out.tap_id = tapHex;
    if (claim.tap_occurred_at !== undefined) {
      out.tap_occurred_at = claim.tap_occurred_at;
    }
    if (claim.tap_partner !== undefined) out.tap_partner = claim.tap_partner;
    if (claim.tap_flow !== undefined) out.tap_flow = claim.tap_flow;
    if (claim.tap_client_platform !== undefined) {
      out.tap_client_platform = claim.tap_client_platform;
    }
    if (claim.tap_client_version !== undefined) {
      out.tap_client_version = claim.tap_client_version;
    }

    return out;
  }

  async listClaims(
    userId: string,
    query: ClaimListQuery,
    page: ClaimPage,
  ): Promise<ClaimWithRefsRow[]> {
    const memberHex = requireObjectIdHex(userId, 'listClaims.userId');
    const safeSkip = Math.max(0, Math.floor(page.skip));
    const safeLimit = Math.max(0, Math.floor(page.limit));
    if (safeLimit === 0) return [];

    const whereSql = buildListWhereSql(memberHex, query);
    const rawRows = await this.db.query<RawClaimRow>(
      pgSql`SELECT ${CLAIM_COLUMNS_SQL}
            FROM ${this.missionOrdersTable}
            WHERE ${whereSql}
            ORDER BY id COLLATE "C" ASC
            LIMIT ${safeLimit}
            OFFSET ${safeSkip}`,
    );

    if (rawRows.length === 0) return [];

    const offerIds = new Set<string>();
    const userIds = new Set<string>();
    const offerRefs = rawRows.map((raw) => {
      const ref = inspectPopulatedRef(
        raw.offer_id,
        raw.offer_id_kind,
        raw.offer_id_raw,
        'offer_id',
      );
      if (ref.kind === 'id') offerIds.add(ref.id);
      return ref;
    });
    const userRefs = rawRows.map((raw) => {
      const ref = inspectPopulatedRef(
        raw.user_id,
        raw.user_id_kind,
        raw.user_id_raw,
        'user_id',
      );
      if (ref.kind === 'id') userIds.add(ref.id);
      return ref;
    });

    const offersById = new Map<string, ClaimListOffer>();
    if (offerIds.size > 0) {
      const offerRows = await this.db.query<{
        id: string;
        offer_name: string | null;
        stored_null_keys: string[] | null;
      }>(
        pgSql`SELECT id, offer_name, stored_null_keys
              FROM ${this.offersTable}
              WHERE id = ANY(${[...offerIds]}::text[])`,
      );
      for (const offer of offerRows) {
        const storedNulls = new Set(offer.stored_null_keys ?? []);
        const item: ClaimListOffer = { _id: offer.id };
        if (offer.offer_name !== null) {
          item.offer_name = offer.offer_name;
        } else if (storedNulls.has('offer_name')) {
          item.offer_name = null;
        }
        offersById.set(offer.id, item);
      }
    }

    const usersById = new Map<string, ClaimListMember>();
    if (userIds.size > 0) {
      const userRows = await this.db.query<{
        id: string;
        email: string | null;
        stored_null_keys: string[] | null;
        extra: unknown;
      }>(
        pgSql`SELECT id, email, stored_null_keys, extra
              FROM ${this.usersTable}
              WHERE id = ANY(${[...userIds]}::text[])`,
      );
      for (const user of userRows) {
        const storedNulls = new Set(user.stored_null_keys ?? []);
        const item: ClaimListMember = { _id: user.id };
        const nameVal = decodeScalarOrExtra(
          null,
          user.extra,
          'name',
          storedNulls,
        );
        if (nameVal !== undefined) item.name = nameVal;
        const emailVal = decodeScalarOrExtra(
          user.email,
          user.extra,
          'email',
          storedNulls,
        );
        if (emailVal !== undefined) item.email = emailVal;
        usersById.set(user.id, item);
      }
    }

    return rawRows.map((raw, index) => {
      const out = rowToClaimBase(raw) as ClaimWithRefsRow;
      const offerRef = offerRefs[index];
      if (offerRef.kind === 'null') {
        out.offer_id = null;
      } else if (offerRef.kind === 'id') {
        out.offer_id = offersById.get(offerRef.id) ?? null;
      }
      const userRef = userRefs[index];
      if (userRef.kind === 'null') {
        out.user_id = null;
      } else if (userRef.kind === 'id') {
        out.user_id = usersById.get(userRef.id) ?? null;
      }
      return out;
    });
  }

  async countClaims(userId: string, query: ClaimListQuery): Promise<number> {
    const memberHex = requireObjectIdHex(userId, 'countClaims.userId');
    const whereSql = buildListWhereSql(memberHex, query);
    const row = await this.db.queryOne<{ total: string | number }>(
      pgSql`SELECT COUNT(*)::bigint AS total
            FROM ${this.missionOrdersTable}
            WHERE ${whereSql}`,
    );
    return row ? toFiniteNumber(row.total, 'countClaims.total') : 0;
  }
}
