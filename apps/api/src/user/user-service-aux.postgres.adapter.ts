import { Types } from 'mongoose';

import { bangkokDayKey } from 'src/ads/rewarded-ads-day';
import { memberLogRef } from 'src/common/member-log-ref';
import { normalizeReferralCode } from 'src/common/referral-code';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { resolveInviterRewardSettings } from 'src/point/referral-reward-settings';
import { buildReferralAttributionRepairedOutboxDoc } from 'src/quest-task-engine/referral-phone-verified-recovery';

import { pgInviterSetSql } from './inviter-write-pg.helpers';
import {
  followMergedAccount,
  MergedAccountUnresolvedError,
  type MergeLinkRow,
} from './merged-account';
import {
  empty,
  isPostgresUniqueViolation,
  join,
  PG_INVITER_LINK_COLUMNS,
  pgInviterLink,
  type PgInviterLinkRow,
  pgSql,
  pgStoredMergePointer,
  pgTable,
  raw,
  toObjectIdHex,
  type UserPgPrisma,
  utcCol,
} from './pg-sql';
import { type ReferralEvidence } from './referral-attribution';
import {
  type InviterRow,
  inviterChainReaches,
  referredByReader,
} from './referral-chain';
import { REFERRAL_CLAIM_METHODS } from './referral-claim';
import { type CreditReferralClaimInput } from './referral-claim-settle';
import {
  isReferralLinkShape,
  normalizeReferralLinkValue,
} from './referral-link-open';
import {
  isReferralMemberStep,
  type ReferralMemberStep,
} from './referral-member-step';
import { isReferralShareChannel } from './referral-share';
import {
  REFERRAL_VIEW_RETENTION_DAYS,
  resolveReferralViewId,
} from './referral-view-id';
import { REFERRAL_VISIT_TRAIL_CAP } from './referral-visit';
import { REFERRAL_LINK_OPEN_RETENTION_DAYS } from './schemas/referral-link-open.schema';
import { type ReferrerCard } from './referrer-card';
import type { UserDocument } from './schemas/user.schema';
import {
  type CreditReferralClaimResult,
  type UserQueryOptions,
  UserServiceAuxPort,
  type UserUpdateOptions,
} from './user-service-aux.port';

export type UserServiceAuxPrisma = UserPgPrisma;

const REFERRAL_ID_PATTERN = /^[0-9a-f]{24}$/i;

/**
 * What a log line may say about a failed write: its SQLSTATE, or the error's
 * class when it has none. Never the message, which can carry the row's values
 * (P-L3, #5862).
 */
function writeFailureOf(error: unknown): string {
  const state = sqlStateOf(error);
  if (state) return `SQLSTATE ${state}`;
  return error instanceof Error ? error.name : 'an unknown error';
}

/**
 * Evidence that earns the inviter join points as well as the cash (owner
 * decision D1, #2819): the three values MongoDB's `creditReferralClaimNow`
 * accepts (`JOIN_POINTS_EVIDENCE` in referral-claim-settle.ts). Typed as
 * evidence names, so a misspelt value fails the typecheck. The PostgreSQL
 * port spec pins every evidence value against this list, and the recorded
 * parity specs compare both stores (#9098).
 */
const JOIN_POINTS_EVIDENCE: ReadonlySet<ReferralEvidence> =
  new Set<ReferralEvidence>(['route', 'typed_code', 'friend_named']);

function evidenceEarnsJoinPoints(evidence: unknown): boolean {
  return (
    typeof evidence === 'string' &&
    (JOIN_POINTS_EVIDENCE as ReadonlySet<string>).has(evidence)
  );
}

const USER_READ_COLS = `
  id, id_firebase, email, username, country, market, locale, privilege,
  mobile, verified_phone_e164, birthdate, gender, provider, disabled,
  id_telegram, id_line, id_google, id_facebook, id_password,
  retired_password_uids, firebase_phone_uids, firebase_uids_pending_delete,
  firebase_uid_pending_delete, firebase_phones_pending_lookup,
  email_verified, ${utcCol('email_linked_at')},
  ${utcCol('email_undeliverable_at')}, email_undeliverable_reason,
  email_undeliverable_fingerprint, ${utcCol('email_undeliverable_cleared_at')},
  wallet_frozen, ${utcCol('wallet_frozen_at')}, wallet_frozen_by,
  referred_by, referral_window_days, referral_bonus_eligible, referral_code,
  credit_score::float8 AS credit_score, credit_tier,
  revenuecat_app_user_id, membership_tier, avatar_url, consent,
  ${utcCol('age_attested_at')}, terms_version_accepted,
  terms_content_sha256_accepted, ${utcCol('terms_accepted_at')},
  ${utcCol('deletion_requested_at')}, ${utcCol('deletion_scheduled_for')},
  ${utcCol('anonymized_at')}, merged_into_user_id, merged_account_ids,
  deletion_follows_user_id, session_version,
  ${utcCol('sessions_revoked_at')},
  ${utcCol('mycashback_linked_at')}, mycashback_linked_by,
  ${utcCol('mycashback_link_released_at')},
  ${utcCol('created_at')}, ${utcCol('updated_at')}
`;

const TIMESTAMP_COLS = new Set([
  'email_linked_at',
  'email_undeliverable_at',
  'email_undeliverable_cleared_at',
  'wallet_frozen_at',
  'age_attested_at',
  'terms_accepted_at',
  'deletion_requested_at',
  'deletion_scheduled_for',
  'anonymized_at',
  'sessions_revoked_at',
  'mycashback_linked_at',
  'mycashback_link_released_at',
  'created_at',
  'updated_at',
]);

const ARRAY_COLS = new Set([
  'retired_password_uids',
  'firebase_phone_uids',
  'firebase_uids_pending_delete',
  'firebase_phones_pending_lookup',
  'merged_account_ids',
]);

const SAFE_COL = /^[a-z_][a-z0-9_]*$/;

function toUserRecord(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  if (typeof row.id === 'string' && Types.ObjectId.isValid(row.id)) {
    out._id = new Types.ObjectId(row.id);
  }
  if (row.created_at instanceof Date) out.createdAt = row.created_at;
  if (row.updated_at instanceof Date) out.updatedAt = row.updated_at;
  return out;
}

function mapColumnName(field: string): string {
  if (field === '_id') return 'id';
  if (field === 'createdAt') return 'created_at';
  if (field === 'updatedAt') return 'updated_at';
  return field;
}

function buildWhereClauses(
  filter: Record<string, unknown>,
): ReturnType<typeof pgSql>[] {
  const clauses: ReturnType<typeof pgSql>[] = [];
  for (const [rawKey, value] of Object.entries(filter)) {
    if (rawKey === '$or' && Array.isArray(value)) {
      const orParts = value
        .map((sub) => {
          if (typeof sub !== 'object' || sub === null) return null;
          const subClauses = buildWhereClauses(sub as Record<string, unknown>);
          if (subClauses.length === 0) return null;
          return pgSql`(${join(subClauses, ' AND ')})`;
        })
        .filter((part): part is ReturnType<typeof pgSql> => part !== null);
      if (orParts.length > 0) {
        clauses.push(pgSql`(${join(orParts, ' OR ')})`);
      }
      continue;
    }

    const col = mapColumnName(rawKey);
    if (!SAFE_COL.test(col)) continue;
    const colRaw = raw(col);

    if (value === null) {
      clauses.push(pgSql`${colRaw} IS NULL`);
    } else if (
      typeof value === 'object' &&
      !(value instanceof Types.ObjectId) &&
      !(value instanceof Date)
    ) {
      const op = value as Record<string, unknown>;
      if ('$exists' in op) {
        clauses.push(
          op.$exists ? pgSql`${colRaw} IS NOT NULL` : pgSql`${colRaw} IS NULL`,
        );
      }
      if ('$ne' in op) {
        if (op.$ne === null) {
          clauses.push(pgSql`${colRaw} IS NOT NULL`);
        } else {
          const v =
            op.$ne instanceof Types.ObjectId ? op.$ne.toHexString() : op.$ne;
          clauses.push(pgSql`${colRaw} IS DISTINCT FROM ${v}`);
        }
      }
      if ('$in' in op && Array.isArray(op.$in)) {
        const list = op.$in.map((item) =>
          item instanceof Types.ObjectId ? item.toHexString() : item,
        );
        if (list.length === 0) {
          clauses.push(pgSql`FALSE`);
        } else {
          clauses.push(pgSql`${colRaw} IN (${join(list)})`);
        }
      }
      if ('$lte' in op && op.$lte instanceof Date) {
        clauses.push(pgSql`${colRaw} <= ${op.$lte.toISOString()}::timestamptz`);
      }
      if ('$gt' in op && typeof op.$gt === 'string') {
        clauses.push(pgSql`${colRaw} COLLATE "C" > ${op.$gt}`);
      }
    } else if (value instanceof Types.ObjectId) {
      clauses.push(pgSql`${colRaw} = ${value.toHexString()}`);
    } else if (value instanceof Date) {
      clauses.push(pgSql`${colRaw} = ${value.toISOString()}::timestamptz`);
    } else {
      clauses.push(pgSql`${colRaw} = ${value}`);
    }
  }
  return clauses;
}

/**
 * `UserServiceAuxPort` on PostgreSQL through Prisma's raw API (Wave 4D-4c).
 *
 * Uses `pg-sql.ts` (`pgTable`, `pgSql`, `utcCol`, `isPostgresUniqueViolation`),
 * translates PostgreSQL `23505` / `P2002` into `DuplicateKeyError`, and
 * preserves UTC timestamps across session timezones (`America/New_York`).
 */
export class PostgresUserServiceAuxAdapter extends UserServiceAuxPort {
  private readonly usersTable: ReturnType<typeof raw>;
  private readonly myCashbackTable: ReturnType<typeof raw>;
  private readonly myCashbackBalancesTable: ReturnType<typeof raw>;
  private readonly outboxTable: ReturnType<typeof raw>;
  private readonly sharesTable: ReturnType<typeof raw>;
  private readonly linkOpensTable: ReturnType<typeof raw>;
  private readonly visitsTable: ReturnType<typeof raw>;
  private readonly funnelTable: ReturnType<typeof raw>;
  private readonly codeEntriesTable: ReturnType<typeof raw>;
  private readonly claimsTable: ReturnType<typeof raw>;
  private readonly programmeTable: ReturnType<typeof raw>;
  private readonly questActivityTable: ReturnType<typeof raw>;
  private readonly withdrawMethodTable: ReturnType<typeof raw>;
  private readonly dataExportClaimTable: ReturnType<typeof raw>;
  private readonly notificationDeliveryTable: ReturnType<typeof raw>;
  private readonly pushDeviceTable: ReturnType<typeof raw>;
  private readonly notificationPrefTable: ReturnType<typeof raw>;
  private readonly pushOutboxTable: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: UserServiceAuxPrisma,
    schema?: string,
  ) {
    super();
    this.usersTable = pgTable('users', schema);
    this.myCashbackTable = pgTable('user_mycashbacks', schema);
    this.myCashbackBalancesTable = pgTable('user_mycashback_balances', schema);
    this.outboxTable = pgTable('quest_outbox', schema);
    this.sharesTable = pgTable('referralshares', schema);
    this.linkOpensTable = pgTable('referrallinkopens', schema);
    this.visitsTable = pgTable('referralvisits', schema);
    this.funnelTable = pgTable('referralfunneldays', schema);
    this.codeEntriesTable = pgTable('referralcodeentries', schema);
    this.claimsTable = pgTable('referralclaims', schema);
    this.programmeTable = pgTable('referralprogrammes', schema);
    this.questActivityTable = pgTable('quest_task_activities', schema);
    this.withdrawMethodTable = pgTable('withdraw_methods', schema);
    this.dataExportClaimTable = pgTable('data_export_claims', schema);
    this.notificationDeliveryTable = pgTable('notification_deliveries', schema);
    this.pushDeviceTable = pgTable('push_devices', schema);
    this.notificationPrefTable = pgTable('notification_preferences', schema);
    this.pushOutboxTable = pgTable('push_outbox', schema);
  }

  async findUserById(
    id: unknown,
    _options?: UserQueryOptions,
  ): Promise<UserDocument | null> {
    const hex = toObjectIdHex(id);
    if (!hex) return null;
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(
      pgSql`SELECT ${raw(USER_READ_COLS)} FROM ${this.usersTable}
            WHERE id = ${hex}
            LIMIT 1`,
    );
    return rows[0] ? (toUserRecord(rows[0]) as unknown as UserDocument) : null;
  }

  async findOneUser(
    filter: Record<string, unknown>,
    _options?: UserQueryOptions,
  ): Promise<UserDocument | null> {
    const clauses = buildWhereClauses(filter);
    const whereClause =
      clauses.length > 0 ? pgSql`WHERE ${join(clauses, ' AND ')}` : empty;
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(
      pgSql`SELECT ${raw(USER_READ_COLS)} FROM ${this.usersTable}
            ${whereClause}
            LIMIT 1`,
    );
    return rows[0] ? (toUserRecord(rows[0]) as unknown as UserDocument) : null;
  }

  async userExists(
    filter: Record<string, unknown>,
    _hint?: string,
  ): Promise<boolean> {
    const clauses = buildWhereClauses(filter);
    const whereClause =
      clauses.length > 0 ? pgSql`WHERE ${join(clauses, ' AND ')}` : empty;
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(
      pgSql`SELECT id FROM ${this.usersTable} ${whereClause} LIMIT 1`,
    );
    return rows.length > 0;
  }

  async findUsers(
    filter: Record<string, unknown>,
    options?: UserQueryOptions,
  ): Promise<UserDocument[]> {
    const clauses = buildWhereClauses(filter);
    const whereClause =
      clauses.length > 0 ? pgSql`WHERE ${join(clauses, ' AND ')}` : empty;
    const limitClause =
      options?.limit !== undefined && Number.isFinite(options.limit)
        ? pgSql`LIMIT ${Math.trunc(options.limit)}`
        : empty;
    const offsetClause =
      options?.skip !== undefined && Number.isFinite(options.skip)
        ? pgSql`OFFSET ${Math.trunc(options.skip)}`
        : empty;
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(
      pgSql`SELECT ${raw(USER_READ_COLS)} FROM ${this.usersTable}
            ${whereClause}
            ORDER BY id COLLATE "C" ASC
            ${limitClause} ${offsetClause}`,
    );
    return rows.map((row) => toUserRecord(row) as unknown as UserDocument);
  }

  async countUsers(
    filter: Record<string, unknown>,
    options?: { limit?: number },
  ): Promise<number> {
    const clauses = buildWhereClauses(filter);
    const whereClause =
      clauses.length > 0 ? pgSql`WHERE ${join(clauses, ' AND ')}` : empty;
    if (options?.limit !== undefined && Number.isFinite(options.limit)) {
      const rows = await this.prisma.$queryRaw<Array<{ count: string }>>(
        pgSql`SELECT count(*)::text AS count FROM (
                SELECT 1 FROM ${this.usersTable} ${whereClause} LIMIT ${Math.trunc(options.limit)}
              ) sub`,
      );
      return Number(rows[0]?.count ?? '0');
    }
    const rows = await this.prisma.$queryRaw<Array<{ count: string }>>(
      pgSql`SELECT count(*)::text AS count FROM ${this.usersTable} ${whereClause}`,
    );
    return Number(rows[0]?.count ?? '0');
  }

  async findByIdAndUpdateUser(
    id: unknown,
    update: Record<string, unknown>,
    _options?: UserUpdateOptions,
  ): Promise<UserDocument | null> {
    const hex = toObjectIdHex(id);
    if (!hex) return null;
    return this.executeUserUpdate(pgSql`WHERE id = ${hex}`, update);
  }

  async findOneAndUpdateUser(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    _options?: UserUpdateOptions,
  ): Promise<UserDocument | null> {
    const clauses = buildWhereClauses(filter);
    if (clauses.length === 0) return null;
    return this.executeUserUpdate(
      pgSql`WHERE ${join(clauses, ' AND ')}`,
      update,
    );
  }

  private buildSetAssignments(
    setObj: Record<string, unknown>,
  ): ReturnType<typeof pgSql>[] {
    const assignments: ReturnType<typeof pgSql>[] = [];
    for (const [rawKey, value] of Object.entries(setObj)) {
      const col = mapColumnName(rawKey);
      if (!SAFE_COL.test(col)) continue;
      const colRaw = raw(col);
      if (value === null) {
        assignments.push(pgSql`${colRaw} = NULL`);
      } else if (TIMESTAMP_COLS.has(col)) {
        const d = value instanceof Date ? value : new Date(String(value));
        assignments.push(pgSql`${colRaw} = ${d.toISOString()}::timestamptz`);
      } else if (ARRAY_COLS.has(col) && Array.isArray(value)) {
        assignments.push(pgSql`${colRaw} = ${value.map(String)}::text[]`);
      } else if (col === 'consent') {
        assignments.push(pgSql`${colRaw} = ${JSON.stringify(value)}::jsonb`);
      } else if (value instanceof Types.ObjectId) {
        assignments.push(pgSql`${colRaw} = ${value.toHexString()}`);
      } else {
        assignments.push(pgSql`${colRaw} = ${value}`);
      }
    }
    return assignments;
  }

  private async executeUserUpdate(
    whereClause: ReturnType<typeof pgSql>,
    update: Record<string, unknown>,
  ): Promise<UserDocument | null> {
    const setObj =
      (update.$set as Record<string, unknown> | undefined) ??
      (Object.keys(update).some((k) => k.startsWith('$')) ? {} : update);
    const assignments: ReturnType<typeof pgSql>[] =
      this.buildSetAssignments(setObj);

    const unsetObj = update.$unset as Record<string, unknown> | undefined;
    if (unsetObj) {
      for (const rawKey of Object.keys(unsetObj)) {
        const col = mapColumnName(rawKey);
        if (!SAFE_COL.test(col)) continue;
        assignments.push(pgSql`${raw(col)} = NULL`);
      }
    }

    const incObj = update.$inc as Record<string, number> | undefined;
    if (incObj) {
      for (const [rawKey, delta] of Object.entries(incObj)) {
        const col = mapColumnName(rawKey);
        if (!SAFE_COL.test(col)) continue;
        const colRaw = raw(col);
        assignments.push(
          pgSql`${colRaw} = COALESCE(${colRaw}, 0) + ${Number(delta)}`,
        );
      }
    }

    const addToSetObj = update.$addToSet as Record<string, unknown> | undefined;
    if (addToSetObj) {
      for (const [rawKey, rawVal] of Object.entries(addToSetObj)) {
        const col = mapColumnName(rawKey);
        if (!SAFE_COL.test(col) || !ARRAY_COLS.has(col)) continue;
        const colRaw = raw(col);
        const items =
          typeof rawVal === 'object' &&
          rawVal !== null &&
          '$each' in rawVal &&
          Array.isArray((rawVal as { $each: unknown[] }).$each)
            ? (rawVal as { $each: unknown[] }).$each.map(String)
            : [String(rawVal)];
        assignments.push(
          pgSql`${colRaw} = ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(${colRaw}, ARRAY[]::text[]) || ${items}::text[]) AS x)`,
        );
      }
    }

    if (assignments.length === 0) return null;

    try {
      const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>(
        pgSql`UPDATE ${this.usersTable}
              SET ${join(assignments, ', ')}
              ${whereClause}
              RETURNING ${raw(USER_READ_COLS)}`,
      );
      return rows[0]
        ? (toUserRecord(rows[0]) as unknown as UserDocument)
        : null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    }
  }

  async updateOneUser(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    _options?: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number }> {
    const updated = await this.findOneAndUpdateUser(filter, update);
    return { modifiedCount: updated ? 1 : 0 };
  }

  async updateManyUsers(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<unknown> {
    const clauses = buildWhereClauses(filter);
    const whereClause =
      clauses.length > 0 ? pgSql`WHERE ${join(clauses, ' AND ')}` : empty;
    const setObj = (update.$set as Record<string, unknown> | undefined) ?? {};
    const assignments = this.buildSetAssignments(setObj);
    const unsetObj = update.$unset as Record<string, unknown> | undefined;
    if (unsetObj) {
      for (const rawKey of Object.keys(unsetObj)) {
        const col = mapColumnName(rawKey);
        if (!SAFE_COL.test(col)) continue;
        assignments.push(pgSql`${raw(col)} = NULL`);
      }
    }
    if (assignments.length === 0) return { modifiedCount: 0 };
    const modifiedCount = await this.prisma.$executeRaw(
      pgSql`UPDATE ${this.usersTable} SET ${join(assignments, ', ')} ${whereClause}`,
    );
    return { modifiedCount };
  }

  async resolveReferrerCard(
    value?: string | null,
  ): Promise<ReferrerCard | null> {
    const rawVal = typeof value === 'string' ? value.trim() : '';
    if (!rawVal) return null;

    let rows: Array<{
      username: string | null;
      avatar_url: string | null;
      disabled: boolean | null;
    }> = [];
    if (REFERRAL_ID_PATTERN.test(rawVal) && Types.ObjectId.isValid(rawVal)) {
      rows = await this.prisma.$queryRaw(
        pgSql`SELECT username, avatar_url, disabled FROM ${this.usersTable}
              WHERE id = ${rawVal.toLowerCase()} LIMIT 1`,
      );
    } else {
      const code = normalizeReferralCode(rawVal);
      if (code.length !== 6) return null;
      rows = await this.prisma.$queryRaw(
        pgSql`SELECT username, avatar_url, disabled FROM ${this.usersTable}
              WHERE referral_code = ${code} AND referral_code COLLATE "C" > ''
              LIMIT 1`,
      );
    }
    const row = rows[0];
    if (!row || row.disabled === true) return null;
    return {
      avatar_url: typeof row.avatar_url === 'string' ? row.avatar_url : null,
      username: typeof row.username === 'string' ? row.username : null,
    };
  }

  async readReferredBy(userId: string): Promise<unknown> {
    return this.referredByReader()(userId);
  }

  /**
   * The shared walk reader, as the MongoDB adapter builds it: each hop reads
   * `referred_by` and the merge pointer, so an inviter that was merged reads
   * as the account it became (#4336 L3). A plain `referred_by` read made a
   * loop through a merged account look clear.
   */
  referredByReader(): (userId: string) => Promise<unknown> {
    return referredByReader({
      findById: (id) => ({
        select: () => ({
          lean: () => ({ exec: () => this.readInviterLinkRow(id) }),
        }),
      }),
    });
  }

  private async readInviterLinkRow(id: unknown): Promise<InviterRow | null> {
    const hex = toObjectIdHex(id);
    if (!hex) return null;
    const rows = await this.prisma.$queryRaw<PgInviterLinkRow[]>(
      pgSql`SELECT ${PG_INVITER_LINK_COLUMNS}
            FROM ${this.usersTable}
            WHERE id = ${hex} LIMIT 1`,
    );
    return rows[0] ? pgInviterLink(rows[0]) : null;
  }

  async rawMergeLinkLoader(
    userId: Types.ObjectId | string,
  ): Promise<MergeLinkRow | null> {
    const hex = toObjectIdHex(userId);
    if (!hex) return null;
    const rows = await this.prisma.$queryRaw<
      Array<Omit<PgInviterLinkRow, 'referred_by'>>
    >(
      pgSql`SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
            FROM ${this.usersTable}
            WHERE id = ${hex} LIMIT 1`,
    );
    const row = rows[0];
    return row ? { _id: row.id, ...pgStoredMergePointer(row) } : null;
  }

  async clearUndeliverableMark(
    address: string,
    now: Date = new Date(),
  ): Promise<number> {
    const normalized = address.trim().toLowerCase();
    if (!normalized) return 0;
    return this.prisma.$executeRaw(
      pgSql`UPDATE ${this.usersTable}
            SET email_undeliverable_at = NULL,
                email_undeliverable_reason = NULL,
                email_undeliverable_fingerprint = NULL,
                email_undeliverable_cleared_at = ${now.toISOString()}::timestamptz
            WHERE email = ${normalized}
              AND email_undeliverable_at IS NOT NULL`,
    );
  }

  async resolveReferralCodeToUserId(
    rawCode?: string | null,
  ): Promise<Types.ObjectId | null> {
    const code = normalizeReferralCode(rawCode ?? '');
    if (!code) return null;
    const rows = await this.prisma.$queryRaw<
      Array<Omit<PgInviterLinkRow, 'referred_by'>>
    >(
      pgSql`SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
            FROM ${this.usersTable}
            WHERE referral_code = ${code} AND referral_code COLLATE "C" > ''
            LIMIT 1`,
    );
    const owner = rows[0];
    const hex = toObjectIdHex(owner?.id);
    if (!owner || !hex) return null;
    // A code still held by a closed (merged) account names the account it
    // was merged into, as on MongoDB (#4336 slice C, #9096). A merge link
    // that cannot be followed is no referral, never the closed account.
    try {
      const { account } = await followMergedAccount<MergeLinkRow>(
        { _id: hex, ...pgStoredMergePointer(owner) },
        (id) => this.rawMergeLinkLoader(id),
      );
      return new Types.ObjectId(String(account._id));
    } catch (error) {
      if (error instanceof MergedAccountUnresolvedError) return null;
      throw error;
    }
  }

  async findMyCashbacksByIds(
    ids: unknown[],
  ): Promise<Array<Record<string, unknown>>> {
    const hexIds = ids
      .map((id) => toObjectIdHex(id))
      .filter((hex): hex is string => hex !== null);
    if (hexIds.length === 0) return [];
    const accounts = await this.prisma.$queryRaw<
      Array<{
        id: string;
        buyer_id: string | null;
        buyer_token: string | null;
        phone_number: string | null;
        email: string | null;
        publisher_id: string | null;
        first_name: string | null;
        last_name: string | null;
        balance_stored: boolean;
        banned: boolean | null;
        banned_stored: boolean;
        created_at: Date | string | null;
        updated_at: Date | string | null;
        extra: unknown;
      }>
    >(
      pgSql`SELECT id, buyer_id, buyer_token, phone_number, email, publisher_id,
                   first_name, last_name, balance_stored, banned, banned_stored,
                   ${raw(utcCol('created_at'))}, ${raw(utcCol('updated_at'))}, extra
            FROM ${this.myCashbackTable}
            WHERE id IN (${join(hexIds)})
            ORDER BY id COLLATE "C" ASC`,
    );
    if (accounts.length === 0) return [];
    const balances = await this.prisma.$queryRaw<
      Array<{
        user_mycashback_id: string;
        entry_id: string | null;
        amount: string | null;
        currency: string | null;
        last_updated: Date | null;
      }>
    >(
      pgSql`SELECT user_mycashback_id, entry_id, amount::text AS amount, currency,
                   ${raw(utcCol('last_updated'))}
            FROM ${this.myCashbackBalancesTable}
            WHERE user_mycashback_id IN (${join(hexIds)})
            ORDER BY user_mycashback_id COLLATE "C" ASC, array_index ASC`,
    );
    const balancesByAccount = new Map<string, Array<Record<string, unknown>>>();
    for (const entry of balances) {
      const list = balancesByAccount.get(entry.user_mycashback_id) ?? [];
      const item: Record<string, unknown> = {};
      if (entry.entry_id && Types.ObjectId.isValid(entry.entry_id)) {
        item._id = new Types.ObjectId(entry.entry_id);
      }
      if (entry.amount !== null && entry.amount !== undefined) {
        item.amount = Number(entry.amount);
      }
      if (entry.currency !== null && entry.currency !== undefined) {
        item.currency = entry.currency;
      }
      if (entry.last_updated instanceof Date) {
        item.last_updated = entry.last_updated;
      }
      list.push(item);
      balancesByAccount.set(entry.user_mycashback_id, list);
    }
    return accounts.map((row) => {
      const id = String(row.id);
      const out: Record<string, unknown> = {
        _id: Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : id,
      };
      if (row.buyer_id !== null) out.buyerId = row.buyer_id;
      if (row.buyer_token !== null) out.buyerToken = row.buyer_token;
      if (row.phone_number !== null) out.phoneNumber = row.phone_number;
      if (row.email !== null) out.email = row.email;
      if (row.publisher_id !== null) {
        out.publisherId = Types.ObjectId.isValid(row.publisher_id)
          ? new Types.ObjectId(row.publisher_id)
          : row.publisher_id;
      }
      if (row.first_name !== null) out.firstName = row.first_name;
      if (row.last_name !== null) out.lastName = row.last_name;
      if (row.balance_stored === true) {
        out.balance = balancesByAccount.get(id) ?? [];
      }
      if (row.banned_stored === true) out.banned = row.banned;
      if (row.created_at !== null) {
        out.createdAt =
          row.created_at instanceof Date
            ? row.created_at
            : new Date(row.created_at);
      }
      if (row.updated_at !== null) {
        out.updatedAt =
          row.updated_at instanceof Date
            ? row.updated_at
            : new Date(row.updated_at);
      }
      if (
        row.extra !== null &&
        typeof row.extra === 'object' &&
        !Array.isArray(row.extra)
      ) {
        for (const [k, v] of Object.entries(
          row.extra as Record<string, unknown>,
        )) {
          if (!(k in out)) out[k] = v;
        }
      }
      return out;
    });
  }

  hasQuestOutbox(): boolean {
    return true;
  }

  async upsertQuestOutbox(
    _filter: Record<string, unknown>,
    doc: object,
  ): Promise<void> {
    const record = doc as Record<string, unknown>;
    const id = toObjectIdHex(record._id) ?? new Types.ObjectId().toHexString();
    const sourceType = String(record.source_type ?? '');
    const sourceEventId = String(record.source_event_id ?? '');
    const aggregateId =
      toObjectIdHex(record.aggregate_id) ??
      toObjectIdHex(record.user_id) ??
      String(record.aggregate_id ?? '');
    const eventType = String(record.event_type ?? sourceType);
    const transitionVersion =
      typeof record.transition_version === 'number' &&
      Number.isFinite(record.transition_version)
        ? Math.trunc(record.transition_version)
        : 1;
    const occurredAt =
      record.occurred_at instanceof Date ? record.occurred_at : new Date();
    const payload =
      record.payload !== undefined && typeof record.payload === 'object'
        ? record.payload
        : doc;
    const status = String(record.status ?? 'pending');
    const attempts =
      typeof record.attempts === 'number' && Number.isFinite(record.attempts)
        ? Math.trunc(record.attempts)
        : 0;
    await this.prisma.$executeRaw(
      pgSql`INSERT INTO ${this.outboxTable}
              (id, source_type, source_event_id, aggregate_id, event_type, transition_version, occurred_at, payload, status, attempts)
            VALUES (
              ${id},
              ${sourceType},
              ${sourceEventId},
              ${aggregateId},
              ${eventType},
              ${transitionVersion},
              ${occurredAt.toISOString()}::timestamptz,
              ${JSON.stringify(payload)}::jsonb,
              ${status},
              ${attempts}
            )
            ON CONFLICT (source_type, source_event_id) DO NOTHING`,
    );
  }

  hasReferralShare(): boolean {
    return true;
  }

  async recordReferralShare(input: {
    channel: string;
    referralCode: string;
    referrerUserId: string;
  }): Promise<void> {
    if (!isReferralShareChannel(input.channel)) return;
    const referrerHex = toObjectIdHex(input.referrerUserId);
    if (!referrerHex) return;
    const code = normalizeReferralLinkValue(input.referralCode);
    if (!code) return;
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + REFERRAL_VIEW_RETENTION_DAYS * 86_400_000,
    );
    try {
      await this.prisma.$executeRaw(
        pgSql`INSERT INTO ${this.sharesTable}
                (id, referrer_id, referral_code, channel, shared_at, expires_at, created_at, updated_at)
              VALUES (
                ${new Types.ObjectId().toHexString()},
                ${referrerHex},
                ${code},
                ${input.channel},
                ${now.toISOString()}::timestamptz,
                ${expiresAt.toISOString()}::timestamptz,
                ${now.toISOString()}::timestamptz,
                ${now.toISOString()}::timestamptz
              )`,
      );
    } catch {
      // Never throws: share beacon must not break user sharing.
    }
  }

  hasReferralLinkOpen(): boolean {
    return true;
  }

  async recordReferralLinkOpen(input: {
    linkShape?: string | null;
    resolved: boolean;
    value?: string | null;
  }): Promise<void> {
    if (!isReferralLinkShape(input.linkShape)) return;
    const code = normalizeReferralLinkValue(input.value);
    if (!code) return;
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + REFERRAL_LINK_OPEN_RETENTION_DAYS * 86_400_000,
    );
    try {
      await this.prisma.$executeRaw(
        pgSql`INSERT INTO ${this.linkOpensTable}
                (id, referral_code, link_shape, resolved, expires_at, created_at, updated_at)
              VALUES (
                ${new Types.ObjectId().toHexString()},
                ${code},
                ${input.linkShape},
                ${input.resolved},
                ${expiresAt.toISOString()}::timestamptz,
                ${now.toISOString()}::timestamptz,
                ${now.toISOString()}::timestamptz
              )`,
      );
    } catch {
      // Never throws: fire-and-forget beacon.
    }
  }

  hasReferralVisits(): boolean {
    return true;
  }

  hasReferralVisitFunnel(): boolean {
    return true;
  }

  async recordReferralVisitStep(input: {
    consentGranted: boolean;
    device: string | null;
    linkShape?: string | null;
    referralCode: string;
    step: string;
    viewId: string | null;
  }): Promise<void> {
    if (!input.viewId || !input.referralCode) return;
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + REFERRAL_VIEW_RETENTION_DAYS * 86_400_000,
    );
    const linkShape = isReferralLinkShape(input.linkShape)
      ? input.linkShape
      : null;
    const device = input.device ?? 'unknown';
    await this.prisma.$executeRaw(
      pgSql`INSERT INTO ${this.visitsTable}
              (id, view_id, referral_code, link_shape, device, consent_granted, steps_reached, trail, first_seen_at, last_seen_at, expires_at, created_at, updated_at)
            VALUES (
              ${new Types.ObjectId().toHexString()},
              ${input.viewId},
              ${input.referralCode},
              ${linkShape},
              ${device},
              ${input.consentGranted},
              ${[input.step]}::text[],
              ${JSON.stringify(input.consentGranted ? [{ step: input.step, at: now.toISOString() }] : [])}::jsonb,
              ${now.toISOString()}::timestamptz,
              ${now.toISOString()}::timestamptz,
              ${expiresAt.toISOString()}::timestamptz,
              ${now.toISOString()}::timestamptz,
              ${now.toISOString()}::timestamptz
            )`,
    );
  }

  async convertReferralVisitToMember(input: {
    consentGranted: boolean;
    consentId?: string | null;
    device: string | null;
    userId?: string | null;
  }): Promise<void> {
    const hex = toObjectIdHex(input.userId);
    const viewId = input.consentId
      ? resolveReferralViewId({
          headers: { 'x-pdpa-consent-id': input.consentId },
        })
      : null;
    if (!hex || !viewId) return;
    const now = new Date();
    await this.prisma.$executeRaw(
      pgSql`UPDATE ${this.visitsTable}
            SET converted_user_id = ${hex},
                converted_at = ${now.toISOString()}::timestamptz,
                expires_at = NULL,
                consent_granted = ${input.consentGranted},
                device = COALESCE(device, ${input.device}),
                last_seen_at = ${now.toISOString()}::timestamptz,
                updated_at = ${now.toISOString()}::timestamptz
            WHERE view_id = ${viewId}
              AND converted_user_id IS NULL`,
    );
  }

  async recordReferralMemberStep(input: {
    now?: Date;
    step: ReferralMemberStep;
    userId: Types.ObjectId;
  }): Promise<void> {
    if (!isReferralMemberStep(input.step)) return;
    const now = input.now ?? new Date();
    const hex = input.userId.toHexString();
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{
          id: string;
          device: string | null;
          consent_granted: boolean | null;
          steps_reached: string[] | null;
          trail: unknown;
        }>
      >(
        pgSql`SELECT id, device, consent_granted, steps_reached, trail
              FROM ${this.visitsTable}
              WHERE converted_user_id = ${hex}`,
      );
      if (rows.length === 0) return;
      const alreadyReached = rows.some(
        (r) =>
          Array.isArray(r.steps_reached) &&
          r.steps_reached.includes(input.step),
      );
      for (const row of rows) {
        const steps = Array.isArray(row.steps_reached)
          ? row.steps_reached.includes(input.step)
            ? row.steps_reached
            : [...row.steps_reached, input.step]
          : [input.step];
        const trail = Array.isArray(row.trail) ? [...row.trail] : [];
        if (row.consent_granted === true) {
          trail.push({ step: input.step, at: now.toISOString() });
        }
        await this.prisma.$executeRaw(
          pgSql`UPDATE ${this.visitsTable}
                SET steps_reached = ${steps}::text[],
                    last_seen_at = ${now.toISOString()}::timestamptz,
                    trail = ${JSON.stringify(trail.slice(-REFERRAL_VISIT_TRAIL_CAP))}::jsonb,
                    updated_at = ${now.toISOString()}::timestamptz
                WHERE id = ${row.id}`,
        );
      }
      if (!alreadyReached) {
        const day = bangkokDayKey(now);
        const device = rows[0]?.device ?? 'unknown';
        const consentGranted = rows[0]?.consent_granted === true;
        await this.prisma.$executeRaw(
          pgSql`INSERT INTO ${this.funnelTable}
                  (id, day, device, step, consent_granted, count, created_at, updated_at)
                VALUES (
                  ${new Types.ObjectId().toHexString()},
                  ${day},
                  ${device},
                  ${input.step},
                  ${consentGranted},
                  1,
                  ${now.toISOString()}::timestamptz,
                  ${now.toISOString()}::timestamptz
                )
                ON CONFLICT (day, device, step, consent_granted) DO UPDATE
                SET count = ${this.funnelTable}.count + 1,
                    updated_at = ${now.toISOString()}::timestamptz`,
        );
      }
    } catch {
      // Never throws: funnel writes must not break member flows.
    }
  }

  async findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.$queryRaw<
      Array<{ referral_code: string | null; first_seen_at: Date | null }>
    >(
      pgSql`SELECT referral_code, ${raw(utcCol('first_seen_at'))}
            FROM ${this.visitsTable}
            WHERE converted_user_id = ${friendId.toHexString()}`,
    );
    return rows.map((row) => ({
      referral_code: row.referral_code ?? undefined,
      first_seen_at: row.first_seen_at ?? undefined,
    }));
  }

  async previewReferralVisitRetention(input: {
    consentId?: string | null;
  }): Promise<{ deletesOn: Date | null; held: number }> {
    const viewId = input.consentId
      ? resolveReferralViewId({
          headers: { 'x-pdpa-consent-id': input.consentId },
        })
      : null;
    if (!viewId) return { deletesOn: null, held: 0 };
    const rows = await this.prisma.$queryRaw<
      Array<{ count: string; max_expires: Date | null }>
    >(
      pgSql`SELECT count(*)::text AS count,
                   max(expires_at) AT TIME ZONE 'UTC' AS max_expires
            FROM ${this.visitsTable}
            WHERE view_id = ${viewId}
              AND converted_user_id IS NULL`,
    );
    const held = Number(rows[0]?.count ?? '0');
    const maxExpires = rows[0]?.max_expires;
    const deletesOn =
      held > 0 && maxExpires instanceof Date ? maxExpires : null;
    return { deletesOn, held };
  }

  async purgeExpiredReferralVisits(input: {
    consentId?: string | null;
  }): Promise<{ deleted: number }> {
    const viewId = input.consentId
      ? resolveReferralViewId({
          headers: { 'x-pdpa-consent-id': input.consentId },
        })
      : null;
    if (!viewId) return { deleted: 0 };
    const deleted = await this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.visitsTable}
            WHERE view_id = ${viewId}
              AND converted_user_id IS NULL`,
    );
    return { deleted };
  }

  hasReferralCodeEntry(): boolean {
    return true;
  }

  async recordReferralCodeEntry(input: {
    resolvedInviterId: string | null;
    source: string;
    typed: string;
    userId: Types.ObjectId;
  }): Promise<void> {
    await this.prisma.$executeRaw(
      pgSql`INSERT INTO ${this.codeEntriesTable}
              (id, user_id, typed, source, resolved_inviter_id, created_at)
            VALUES (
              ${new Types.ObjectId().toHexString()},
              ${input.userId.toHexString()},
              ${input.typed},
              ${input.source},
              ${toObjectIdHex(input.resolvedInviterId)},
              ${new Date().toISOString()}::timestamptz
            )`,
    );
  }

  hasReferralClaim(): boolean {
    return true;
  }

  async findReferralClaimsForFriend(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.$queryRaw<
      Array<{ inviter_id: string; status: string }>
    >(
      pgSql`SELECT inviter_id, status FROM ${this.claimsTable}
            WHERE claimant_id = ${friendId.toHexString()}
              AND status IN ('pending', 'approved', 'rejected')`,
    );
    return rows.map((r) => ({
      inviter_id: new Types.ObjectId(r.inviter_id),
      status: r.status,
    }));
  }

  async createReferralClaim(doc: Record<string, unknown>): Promise<void> {
    const id = toObjectIdHex(doc._id) ?? new Types.ObjectId().toHexString();
    const claimantId = toObjectIdHex(doc.claimant_id);
    const inviterId = toObjectIdHex(doc.inviter_id) ?? '';
    const evidence = String(doc.evidence ?? '');
    const masked = typeof doc.masked === 'string' ? doc.masked : '';
    const namedBy = typeof doc.named_by === 'string' ? doc.named_by : '';
    const status = String(doc.status ?? 'pending');
    const now = new Date();
    try {
      await this.prisma.$executeRaw(
        pgSql`INSERT INTO ${this.claimsTable}
                (id, claimant_id, inviter_id, evidence, masked, named_by, status, created_at)
              VALUES (
                ${id},
                ${claimantId},
                ${inviterId},
                ${evidence},
                ${masked},
                ${namedBy},
                ${status},
                ${now.toISOString()}::timestamptz
              )`,
      );
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    }
  }

  async findReferralClaimsByInviter(
    inviterId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const methods = [...REFERRAL_CLAIM_METHODS];
    const rows = await this.prisma.$queryRaw<
      Array<{
        created_at: Date | null;
        masked: string | null;
        status: string | null;
      }>
    >(
      pgSql`SELECT ${raw(utcCol('created_at'))}, masked, status
            FROM ${this.claimsTable}
            WHERE inviter_id = ${inviterId.toHexString()}
              AND named_by IN (${join(methods)})
            ORDER BY created_at DESC NULLS LAST
            LIMIT 50`,
    );
    return rows.map((row) => ({
      createdAt: row.created_at ?? undefined,
      masked: row.masked ?? '',
      status: row.status ?? 'pending',
    }));
  }

  async findPendingReferralClaimsForClaimant(
    claimantId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.$queryRaw<Array<{ inviter_id: string }>>(
      pgSql`SELECT inviter_id FROM ${this.claimsTable}
            WHERE claimant_id = ${claimantId.toHexString()}
              AND status = 'pending'`,
    );
    return rows.map((row) => ({
      inviter_id: new Types.ObjectId(row.inviter_id),
    }));
  }

  async findApprovedReferralClaimsForUser(
    claimantId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        decided_by: string | null;
        evidence: string | null;
        inviter_id: string;
        status: string;
      }>
    >(
      pgSql`SELECT decided_by, evidence, inviter_id, status FROM ${this.claimsTable}
            WHERE claimant_id = ${claimantId.toHexString()}
              AND status = 'approved'`,
    );
    return rows.map((row) => ({
      decided_by: row.decided_by ?? undefined,
      evidence: row.evidence ?? undefined,
      inviter_id: new Types.ObjectId(row.inviter_id),
      status: row.status,
    }));
  }

  async creditReferralClaimNow(
    input: CreditReferralClaimInput,
    warn?: (message: string) => void,
  ): Promise<CreditReferralClaimResult> {
    const inviterHex = toObjectIdHex(input.inviterId);
    if (!inviterHex) return { credited: false, reason: 'already_referred' };
    if (
      await inviterChainReaches(
        this.referredByReader(),
        inviterHex,
        input.friendId.toHexString(),
      )
    ) {
      return { credited: false, reason: 'referral_cycle' };
    }
    // An inviter the import kept raw is an inviter (#9097): MongoDB's "no
    // inviter yet" filter does not match it either.
    const updated = await this.prisma.$executeRaw(
      pgSql`UPDATE ${this.usersTable}
            SET ${pgInviterSetSql(inviterHex)}
            WHERE id = ${input.friendId.toHexString()}
              AND (referred_by IS NULL OR referred_by = '')
              AND referred_by_raw IS NULL`,
    );
    if (updated === 0) return { credited: false, reason: 'already_referred' };
    /*
     * The walk after the write fails closed, as `recordInviterIfUnset` does
     * on MongoDB (#9000): a walk that throws (a merge link that broke after
     * the first walk, or a failed read) proves nothing, so the write is taken
     * back before the error leaves. Left in place, an unchecked inviter would
     * stand and every retry would read "already referred".
     */
    let loops = true;
    try {
      loops = await inviterChainReaches(
        this.referredByReader(),
        inviterHex,
        input.friendId.toHexString(),
      );
    } finally {
      if (loops) {
        await this.prisma.$executeRaw(
          pgSql`UPDATE ${this.usersTable}
                SET ${pgInviterSetSql(null)}
                WHERE id = ${input.friendId.toHexString()}
                  AND referred_by = ${inviterHex}
                  AND referred_by_raw IS NULL`,
        );
      }
    }
    if (loops) return { credited: false, reason: 'referral_cycle' };

    const now = input.now ?? new Date();
    const refs = `friendRef=${memberLogRef(input.friendId.toHexString())} inviterRef=${memberLogRef(inviterHex)}`;
    // Join points only for evidence somebody can vouch for (owner decision
    // D1, #2819): the check MongoDB's `creditReferralClaimNow` makes (#9098).
    if (evidenceEarnsJoinPoints(input.evidence)) {
      const outboxDoc = buildReferralAttributionRepairedOutboxDoc({
        userId: input.friendId,
        referrerId: new Types.ObjectId(inviterHex),
        occurredAt: now,
      });
      try {
        await this.upsertQuestOutbox({}, outboxDoc);
      } catch (error) {
        warn?.(
          `Referral join points not queued for ${refs}: ${writeFailureOf(error)}`,
        );
      }
    }
    await this.recordAutomaticApproval(input, { inviterHex, now, refs }, warn);
    return { credited: true };
  }

  /**
   * The approved, automatic claim row MongoDB's `creditReferralClaimNow`
   * leaves after every credit (#9098), in the columns the MongoDB copy gives
   * that document: `decided_by` 'auto' (a rule decided, not a person),
   * `decided_at` the credit's instant, the evidence and the method only when
   * the call names them, and the write time as `created_at` and `updated_at`
   * with `version` 0, as Mongoose stamps a new document.
   * `attributionRestsOnInviterWord` reads this row to decide join points.
   *
   * Best-effort, as on MongoDB: the credit already stands, so a refused row
   * is only reported.
   */
  private async recordAutomaticApproval(
    input: CreditReferralClaimInput,
    credit: { inviterHex: string; now: Date; refs: string },
    warn?: (message: string) => void,
  ): Promise<void> {
    const writtenAt = new Date().toISOString();
    try {
      await this.prisma.$executeRaw(
        pgSql`INSERT INTO ${this.claimsTable}
                (id, claimant_id, named_by, evidence, masked, inviter_id, status,
                 decided_by, decided_at, created_at, updated_at, version)
              VALUES (
                ${new Types.ObjectId().toHexString()},
                ${input.friendId.toHexString()},
                ${input.namedBy || null},
                ${input.evidence || null},
                ${input.masked ?? null},
                ${credit.inviterHex},
                'approved',
                'auto',
                ${credit.now.toISOString()}::timestamptz,
                ${writtenAt}::timestamptz,
                ${writtenAt}::timestamptz,
                0
              )`,
      );
    } catch (error) {
      warn?.(
        `referral_claim_audit_write_failed ${credit.refs}: ${writeFailureOf(error)}`,
      );
    }
  }

  hasReferralProgramme(): boolean {
    return true;
  }

  async readReferralBonusPaused(): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<
      Array<{ referral_bonus_paused: boolean | null }>
    >(pgSql`SELECT referral_bonus_paused FROM ${this.programmeTable} LIMIT 1`);
    return resolveInviterRewardSettings(
      rows[0]
        ? { referral_bonus_paused: rows[0].referral_bonus_paused ?? undefined }
        : null,
    ).referral_bonus_paused;
  }

  async deleteQuestTaskActivitiesForUser(actorKey: string): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.questActivityTable} WHERE actor_key = ${actorKey}`,
    );
  }

  async deleteWithdrawMethodsForUser(userId: Types.ObjectId): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.withdrawMethodTable} WHERE user_id = ${userId.toHexString()}`,
    );
  }

  async deleteDataExportClaimsForUser(userId: Types.ObjectId): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.dataExportClaimTable} WHERE id = ${userId.toHexString()}`,
    );
  }

  async deleteReferralVisitsForUser(userId: Types.ObjectId): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.visitsTable} WHERE converted_user_id = ${userId.toHexString()}`,
    );
  }

  async deleteNotificationDeliveriesForUser(
    userId: Types.ObjectId,
  ): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.notificationDeliveryTable} WHERE user_id = ${userId.toHexString()}`,
    );
  }

  async deletePushDevicesForUser(userId: Types.ObjectId): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.pushDeviceTable} WHERE user_id = ${userId.toHexString()}`,
    );
  }

  async deleteNotificationPreferencesForUser(
    userId: Types.ObjectId,
  ): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.notificationPrefTable} WHERE user_id = ${userId.toHexString()}`,
    );
  }

  async deletePushOutboxForUser(userId: Types.ObjectId): Promise<number> {
    return this.prisma.$executeRaw(
      pgSql`DELETE FROM ${this.pushOutboxTable} WHERE user_id = ${userId.toHexString()}`,
    );
  }
}
