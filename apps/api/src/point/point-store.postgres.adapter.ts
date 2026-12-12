import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  AdminCountrySet,
  isEmptyCountryAssignment,
  isHqCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import { isAccountClosed } from 'src/admin/wallets/frozen-wallet-refusal';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  DirectPgTransactionAdapter,
  isPgUniqueViolation,
  pgDirectExecutorOf,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgPoolConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  LinkedBrandNames,
  loadLinkedBrandNamesFrom,
} from 'src/offer/customer-offer-names';
import { mergedAccountRefusal } from 'src/user/merged-account-lock';
import { DEFAULT_MARKET } from 'src/utils/market';

import {
  CONVERSION_SELECT_COLUMNS,
  HEX_24_RE,
  rowToConversion,
} from './daily-points-pg.helpers';
import {
  acceptExistingAdminPointGrant,
  assertLockedAdminPointRecipientOpen,
  CommitAdminPointGrantInput,
  CommitAdminPointGrantResult,
  DeeplinkSummaryRow,
  InsertPointNoKeyInput,
  LegacyQuestExtraOffer,
  MemberLockedCreditRefusals,
  MemberLockedPointCreditResult,
  MemberMergeState,
  LegacyQuestRankParts,
  MirrorActiveQuestExtraPointsInput,
  PointStorePort,
  QuestRankUserConversionsResult,
  UpdateQuestCampaignStoreInput,
  UpdateQuestRewardsStoreInput,
  UpdateQuestTasksStoreInput,
  UpsertIdempotentPointInput,
  UpsertIdempotentPointResult,
} from './point-store.port';
import { PURCHASE_BALANCE_ONLY_ACTION } from './purchase-balance-only';
import {
  populateTaskOfferCountries,
  QUEST_SELECT_COLUMNS,
  QuestPgRow,
  rowToQuest,
  toObjectIdHex,
  toUtcIsoOrNull,
} from './quest-postgres.mapper';
import { questTaskV2LedgerKeyPrefix } from './quest-task-v2-leaderboard';
import { QuestType } from './quest-type';

/**
 * Thrown inside `creditPointsUnderMemberLock`'s transaction to roll it back:
 * for a closed member the caller keeps no record of, for a refusal the
 * caller's record already holds, and for a key a rival paid while this credit
 * waited for the lock. After the rollback a row under the key answers
 * `replayed` (the house order), and otherwise `answer` does.
 */
class LockedCreditRolledBack extends Error {
  constructor(readonly answer: MemberLockedPointCreditResult) {
    super(`locked_credit_rolled_back_${answer.outcome}`);
  }
}

/**
 * True when the users row holds a merge pointer of any shape, as Mongo's
 * `hasMergePointer` reads one (#9046 round 4). The user adapter keeps a
 * well-formed id in `merged_into_user_id`, and any other stored value ('',
 * 0, {}, text that is not an id) only in `merged_into_user_id_raw`. A JSON
 * null there is a stored null, not a pointer.
 */
const HOLDS_MERGE_POINTER = pgRaw(
  `(merged_into_user_id IS NOT NULL OR COALESCE(jsonb_typeof(merged_into_user_id_raw), 'null') <> 'null')`,
);

/** The closed fields of a locked users row, typed and as stored. */
type LockedMemberClosedFields = {
  anonymized_at: Date | null;
  anonymized_at_raw: unknown;
  deletion_scheduled_for: Date | null;
  deletion_scheduled_for_raw: unknown;
  deletion_scheduled_for_text: string | null;
};

/**
 * The fields `isAccountClosed` reads, from a locked users row (#9046 round
 * 4). A date the user adapter could not type is kept only in
 * `anonymized_at_raw`, or in `deletion_scheduled_for_raw` (text also in
 * `deletion_scheduled_for_text`). Any stored value counts, as in Mongo; pg
 * reads a JSON null as null, which counts as none.
 */
function closedFieldsOf(row: LockedMemberClosedFields): {
  anonymized_at: unknown;
  deletion_scheduled_for: unknown;
} {
  return {
    anonymized_at: row.anonymized_at ?? row.anonymized_at_raw,
    deletion_scheduled_for:
      row.deletion_scheduled_for ??
      row.deletion_scheduled_for_raw ??
      row.deletion_scheduled_for_text,
  };
}

const ACTIVE_OFFER_SQL_FILTER = pgSql`
  disabled IS NOT TRUE
  AND COALESCE(status, '') NOT IN ('pending_review', 'rejected')
  AND cashback_allowed IS NOT FALSE
`;

const POINT_SELECT_COLUMNS = pgSql`
  id,
  user_id,
  user_id_kind,
  point,
  conversion_id,
  "type",
  action,
  idempotency_key,
  created_at,
  updated_at
`;

const SOCIAL_REWARD_SELECT_COLUMNS = pgSql`
  id,
  user_id,
  user_id_kind,
  quest_id,
  reward_status,
  "type",
  action,
  legacy_payout_key,
  extra,
  created_at,
  updated_at
`;

const DAY_MS = 86_400_000;
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

function bangkokDayBounds(value: string): { start: Date; end: Date } | null {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const utcMidnight = Date.UTC(
    parsed.getUTCFullYear(),
    parsed.getUTCMonth(),
    parsed.getUTCDate(),
  );
  return {
    start: new Date(utcMidnight - BANGKOK_UTC_OFFSET_MS),
    end: new Date(utcMidnight + DAY_MS - BANGKOK_UTC_OFFSET_MS - 1),
  };
}

function serializeQuestTask(
  task: Record<string, unknown>,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(task)) {
    if (value === undefined) continue;
    if (key === 'offer' && value !== null) {
      if (value instanceof Types.ObjectId) {
        copy.offer = value.toHexString();
      } else if (
        typeof value === 'object' &&
        '_id' in (value as Record<string, unknown>)
      ) {
        copy.offer = toObjectIdHex((value as { _id: unknown })._id);
      } else {
        copy.offer = value;
      }
      continue;
    }
    copy[key] = value;
  }
  return copy;
}

function questTypeSqlClause(questType: QuestType): PgSqlFragment {
  return questType === 'sponsor'
    ? pgSql`quest_type = 'sponsor'`
    : pgSql`(quest_type IS NULL OR quest_type = 'ggq')`;
}

function activeQuestSqlClause(now: Date, questType?: QuestType): PgSqlFragment {
  const nowIso = now.toISOString();
  const typeClause = questType ? questTypeSqlClause(questType) : pgSql`TRUE`;
  return pgSql`
    ${typeClause}
    AND COALESCE(publication_status, '') <> 'draft'
    AND COALESCE(status, '') <> 'close'
    AND (start_date IS NULL OR start_date <= ${nowIso}::timestamptz)
    AND (end_date IS NULL OR end_date >= ${nowIso}::timestamptz)
  `;
}

function marketScopeSqlClause(
  column: PgRawSql,
  countrySet: AdminCountrySet,
): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (isEmptyCountryAssignment(countrySet)) return pgSql`FALSE`;
  const codes = [...countrySet];
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(${column} = ANY(${codes}::text[]) OR ${column} IS NULL)`;
  }
  return pgSql`${column} = ANY(${codes}::text[])`;
}

function approvedUserConversionsSqlClause(userHex: string): PgSqlFragment {
  const affSub1 = `user_id:${userHex}`;
  return pgSql`(
    (
      user_id_kind = 'objectid'
      AND user_id = ${userHex}
      AND lower(btrim(COALESCE(conversion_status, ''))) IN ('approved', 'paid')
    )
    OR (
      aff_sub1 = ${affSub1}
      AND conversion_status IN ('approved', 'paid')
    )
  )`;
}

function toJsDate(value: unknown): Date | undefined {
  if (value instanceof Date) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return undefined;
}

interface OfferPgRow extends Record<string, unknown> {
  id: string;
  offer_id: string | number | null;
  merchant_id: string | number | null;
  offer_name: string | null;
  offer_name_display: string | null;
  logo: string | null;
  logo_circle: string | null;
  logo_mobile: string | null;
  logo_desktop: string | null;
  tracking_link: string | null;
  preview_url: string | null;
  disabled: boolean | null;
  status: string | null;
  extra_point: string | number | null;
  countries_iso: unknown;
  countries: string | null;
  brand_id?: string | null;
}

/**
 * Direct-`pg` Postgres adapter for {@link PointStorePort}.
 * Zero `@prisma/client`; UTC-anchored ISO `::timestamptz` binds throughout.
 */
export class PostgresPointStoreAdapter extends PointStorePort {
  private readonly db: PgQueryExecutor;
  private readonly txAdapter: DirectPgTransactionAdapter;
  private readonly users: PgRawSql;
  private readonly points: PgRawSql;
  private readonly conversions: PgRawSql;
  private readonly offers: PgRawSql;
  private readonly quests: PgRawSql;
  private readonly socialRewards: PgRawSql;
  private readonly deeplinks: PgRawSql;
  private readonly membershipTiers: PgRawSql;
  private readonly brands: PgRawSql;
  private readonly adminActivityEvents: PgRawSql;

  constructor(
    connection: PgPoolConnection & Pick<Pool, 'connect'>,
    schema?: string,
  ) {
    super();
    this.db = toPgExecutor(connection);
    this.txAdapter = new DirectPgTransactionAdapter(connection);
    this.users = pgTable('users', schema);
    this.points = pgTable('points', schema);
    this.conversions = pgTable('conversions', schema);
    this.offers = pgTable('offers', schema);
    this.quests = pgTable('quests', schema);
    this.socialRewards = pgTable('social_rewards', schema);
    this.deeplinks = pgTable('deeplinks', schema);
    this.membershipTiers = pgTable('membership_tiers', schema);
    this.brands = pgTable('brands', schema);
    this.adminActivityEvents = pgTable('admin_activity_events', schema);
  }

  private executorFor(session?: unknown): PgQueryExecutor {
    if (!session) return this.db;
    const token = session as TransactionToken;
    try {
      return pgDirectExecutorOf(token);
    } catch (error) {
      if (error instanceof DuplicateKeyError) throw error;
      if (
        error instanceof Error &&
        error.message === 'the Postgres transaction has ended'
      ) {
        throw error;
      }
      try {
        return postgresExecutorOf(token);
      } catch (pgTxError) {
        if (pgTxError instanceof DuplicateKeyError) throw pgTxError;
        if (
          pgTxError instanceof Error &&
          pgTxError.message === 'the Postgres transaction has ended'
        ) {
          throw pgTxError;
        }
        return this.db;
      }
    }
  }

  private rowToPoint(row: Record<string, unknown>): Record<string, unknown> {
    const createdAt = toJsDate(row.created_at);
    const updatedAt = toJsDate(row.updated_at);
    const userIdHex = String(row.user_id);
    return {
      _id: new Types.ObjectId(String(row.id)),
      user_id:
        row.user_id_kind === 'objectid' && HEX_24_RE.test(userIdHex)
          ? new Types.ObjectId(userIdHex)
          : userIdHex,
      point: Number(row.point),
      ...(row.conversion_id !== null && row.conversion_id !== undefined
        ? { conversion_id: Number(row.conversion_id) }
        : {}),
      type: row.type,
      action: row.action,
      ...(row.idempotency_key !== null && row.idempotency_key !== undefined
        ? { idempotency_key: row.idempotency_key }
        : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    };
  }

  private rowToOffer(
    row: OfferPgRow,
    includeBrandId: boolean,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
    if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
    if (row.offer_name !== null) out.offer_name = row.offer_name;
    if (row.offer_name_display !== null) {
      out.offer_name_display = row.offer_name_display;
    }
    if (row.logo !== null) out.logo = row.logo;
    if (row.logo_circle !== null) out.logo_circle = row.logo_circle;
    if (row.logo_mobile !== null) out.logo_mobile = row.logo_mobile;
    if (row.logo_desktop !== null) out.logo_desktop = row.logo_desktop;
    if (row.tracking_link !== null) out.tracking_link = row.tracking_link;
    if (row.preview_url !== null) out.preview_url = row.preview_url;
    if (row.disabled !== null) out.disabled = row.disabled;
    if (row.status !== null) out.status = row.status;
    if (row.extra_point !== null) out.extra_point = Number(row.extra_point);
    if (row.countries_iso !== null) out.countries_iso = row.countries_iso;
    if (row.countries !== null) out.countries = row.countries;
    if (includeBrandId && row.brand_id !== null && row.brand_id !== undefined) {
      out.brand_id = row.brand_id;
    }
    return out;
  }

  private rowToSocialReward(
    row: Record<string, unknown>,
  ): Record<string, unknown> {
    const createdAt = toJsDate(row.created_at);
    const updatedAt = toJsDate(row.updated_at);
    const userIdHex = String(row.user_id ?? '');
    const questIdHex = row.quest_id ? String(row.quest_id) : null;
    return {
      _id: new Types.ObjectId(String(row.id)),
      user_id:
        row.user_id_kind === 'objectid' && HEX_24_RE.test(userIdHex)
          ? new Types.ObjectId(userIdHex)
          : userIdHex,
      ...(questIdHex
        ? {
            quest_id: HEX_24_RE.test(questIdHex)
              ? new Types.ObjectId(questIdHex)
              : questIdHex,
          }
        : {}),
      reward_status: Boolean(row.reward_status),
      type: row.type,
      action: row.action,
      ...(row.legacy_payout_key !== null
        ? { legacy_payout_key: row.legacy_payout_key }
        : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    };
  }

  private async populateTaskOffersForQuests(
    quests: Array<Record<string, unknown>>,
    includeBrandId: boolean,
    executor: PgQueryExecutor = this.db,
  ): Promise<Array<Record<string, unknown>>> {
    const offerIds = new Set<string>();
    for (const quest of quests) {
      const tasks = quest.tasks;
      if (!Array.isArray(tasks)) continue;
      for (const task of tasks) {
        if (
          task &&
          typeof task === 'object' &&
          'offer' in task &&
          (task as { offer?: unknown }).offer != null
        ) {
          const hex = toObjectIdHex((task as { offer: unknown }).offer);
          if (HEX_24_RE.test(hex)) offerIds.add(hex);
        }
      }
    }
    if (offerIds.size === 0) return quests;

    const brandIdSelect = includeBrandId ? pgSql`, brand_id` : pgSql``;
    const rows = await executor.query<OfferPgRow>(pgSql`
      SELECT
        id,
        offer_id,
        merchant_id,
        offer_name,
        offer_name_display,
        logo,
        logo_circle,
        logo_mobile,
        logo_desktop,
        tracking_link,
        preview_url,
        disabled,
        status,
        extra_point,
        countries_iso,
        countries
        ${brandIdSelect}
      FROM ${this.offers}
      WHERE id = ANY(${[...offerIds]}::text[])
    `);
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      byId.set(row.id, this.rowToOffer(row, includeBrandId));
    }

    return quests.map((quest) => {
      const tasks = quest.tasks;
      if (!Array.isArray(tasks) || tasks.length === 0) return quest;
      return {
        ...quest,
        tasks: tasks.map((task) => {
          if (
            !task ||
            typeof task !== 'object' ||
            !('offer' in task) ||
            (task as { offer?: unknown }).offer == null
          ) {
            return task;
          }
          const hex = toObjectIdHex((task as { offer: unknown }).offer);
          if (!HEX_24_RE.test(hex)) return task;
          const populated = byId.get(hex);
          return {
            ...(task as Record<string, unknown>),
            offer: populated ?? null,
          };
        }),
      };
    });
  }

  async upsertIdempotentPoint(
    input: UpsertIdempotentPointInput,
  ): Promise<UpsertIdempotentPointResult> {
    const id = new Types.ObjectId().toHexString();
    const userHex = toObjectIdHex(input.userId);
    const nowIso = new Date().toISOString();

    const inserted = await this.db.queryOne<Record<string, unknown>>(pgSql`
      INSERT INTO ${this.points} (
        id,
        user_id,
        user_id_kind,
        point,
        conversion_id,
        "type",
        action,
        idempotency_key,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${userHex},
        'objectid',
        ${String(input.point)}::float8,
        ${String(input.conversion_id)}::float8,
        ${input.type},
        ${input.action},
        ${input.idempotency_key},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (idempotency_key) WHERE idempotency_key > '' DO NOTHING
      RETURNING ${POINT_SELECT_COLUMNS}
    `);

    if (inserted) {
      return { value: this.rowToPoint(inserted), inserted: true };
    }

    const existing = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${POINT_SELECT_COLUMNS}
      FROM ${this.points}
      WHERE idempotency_key = ${input.idempotency_key}
      LIMIT 1
    `);

    return {
      value: existing ? this.rowToPoint(existing) : null,
      inserted: false,
    };
  }

  async creditPointsUnderMemberLock(
    input: UpsertIdempotentPointInput,
    refusals: MemberLockedCreditRefusals,
  ): Promise<MemberLockedPointCreditResult> {
    const userHex = toObjectIdHex(input.userId);
    const readSpent = (db: PgQueryExecutor) =>
      db.queryOne<Record<string, unknown>>(pgSql`
        SELECT ${POINT_SELECT_COLUMNS}
        FROM ${this.points}
        WHERE idempotency_key = ${input.idempotency_key}
        LIMIT 1
      `);
    try {
      return await this.txAdapter.run(
        async (tx): Promise<MemberLockedPointCreditResult> => {
          const db = pgDirectExecutorOf(tx);
          const spent = await readSpent(db);
          if (spent) {
            return { outcome: 'replayed', value: this.rowToPoint(spent) };
          }
          const locked = await db.queryOne<
            { id: string } & LockedMemberClosedFields
          >(pgSql`
          UPDATE ${this.users}
          SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1
          WHERE id = ${userHex}
            AND NOT ${HOLDS_MERGE_POINTER}
          RETURNING id, anonymized_at, anonymized_at_raw,
            deletion_scheduled_for, deletion_scheduled_for_raw,
            deletion_scheduled_for_text
        `);
          if (!locked) {
            // READ COMMITTED: this new statement sees a key a rival committed
            // after the first read (the callback, or another run), before a
            // merge made the lock miss. That key is paid: answer the replay,
            // never merged or missing (#9046 review).
            const spentSince = await readSpent(db);
            if (spentSince) {
              return {
                outcome: 'replayed',
                value: this.rowToPoint(spentSince),
              };
            }
            const member = await db.queryOne<{ merged: boolean }>(pgSql`
            SELECT ${HOLDS_MERGE_POINTER} AS merged
            FROM ${this.users}
            WHERE id = ${userHex}
            LIMIT 1
          `);
            return { outcome: member?.merged === true ? 'merged' : 'missing' };
          }
          const record = refusals.record;
          if (record) {
            // READ COMMITTED: this statement sees a key a rival paid while
            // this credit waited for the lock. A paid key answers before the
            // record is read or written (the house order).
            const spentSince = await readSpent(db);
            if (spentSince) {
              throw new LockedCreditRolledBack({
                outcome: 'replayed',
                value: this.rowToPoint(spentSince),
              });
            }
            // Under the lock, so a refusal stored by an earlier credit of
            // the same record stands, whatever the member is now (#9095
            // follow-up).
            if (await record.refusedBefore(tx)) {
              throw new LockedCreditRolledBack({ outcome: 'refused' });
            }
          }
          // Refused on the locked row, after merged (the house order), and
          // only when the caller refuses closed members. Without a record
          // the throw rolls back, so the refusal leaves no lock bump. With
          // one, the refusal is stored in this transaction and commits with
          // the lock bump, so no later credit of the record can pass it.
          if (refusals.closed && isAccountClosed(closedFieldsOf(locked))) {
            if (!record) {
              throw new LockedCreditRolledBack({ outcome: 'closed' });
            }
            await record.storeClosedRefusal(tx);
            return { outcome: 'closed' };
          }
          const nowIso = new Date().toISOString();
          const created = await db.queryOne<Record<string, unknown>>(pgSql`
          INSERT INTO ${this.points} (
            id,
            user_id,
            user_id_kind,
            point,
            conversion_id,
            "type",
            action,
            idempotency_key,
            created_at,
            updated_at
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            ${userHex},
            'objectid',
            ${String(input.point)}::float8,
            ${String(input.conversion_id)}::float8,
            ${input.type},
            ${input.action},
            ${input.idempotency_key},
            ${nowIso}::timestamptz,
            ${nowIso}::timestamptz
          )
          RETURNING ${POINT_SELECT_COLUMNS}
        `);
          if (!created) {
            throw new Error('point_credit_under_member_lock_not_inserted');
          }
          // The paid mark commits with the row, or neither does.
          await record?.markPaid(tx);
          return { outcome: 'inserted', value: this.rowToPoint(created) };
        },
      );
    } catch (error) {
      if (error instanceof LockedCreditRolledBack) {
        // A key a rival committed after the first read is paid: the replay
        // answers before the refusal (the house order).
        const spentSince = await readSpent(this.db);
        if (spentSince) {
          return { outcome: 'replayed', value: this.rowToPoint(spentSince) };
        }
        return error.answer;
      }
      if (
        !(error instanceof DuplicateKeyError) &&
        !isPgUniqueViolation(error)
      ) {
        throw error;
      }
      const winner = await readSpent(this.db);
      if (!winner) throw error;
      return { outcome: 'replayed', value: this.rowToPoint(winner) };
    }
  }

  async insertPointIfNoLegacyDuplicate(
    input: InsertPointNoKeyInput,
  ): Promise<{ row: Record<string, unknown>; inserted: boolean }> {
    const userHex = toObjectIdHex(input.userId);
    const existing = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${POINT_SELECT_COLUMNS}
      FROM ${this.points}
      WHERE user_id = ${userHex}
        AND user_id_kind = 'objectid'
        AND conversion_id = ${String(input.conversion_id)}::float8
        AND "type" = 'add'
        AND action = ${input.action}
      LIMIT 1
    `);

    if (existing) {
      return { row: this.rowToPoint(existing), inserted: false };
    }

    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const inserted = await this.db.queryOne<Record<string, unknown>>(pgSql`
      INSERT INTO ${this.points} (
        id,
        user_id,
        user_id_kind,
        point,
        conversion_id,
        "type",
        action,
        idempotency_key,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${userHex},
        'objectid',
        ${String(input.point)}::float8,
        ${String(input.conversion_id)}::float8,
        'add',
        ${input.action},
        NULL,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      RETURNING ${POINT_SELECT_COLUMNS}
    `);

    if (!inserted) {
      throw new Error('Failed to insert point row');
    }

    return { row: this.rowToPoint(inserted), inserted: true };
  }

  async memberMergeState(userId: string): Promise<MemberMergeState> {
    const row = await this.db.queryOne<{ merged: boolean }>(pgSql`
      SELECT ${HOLDS_MERGE_POINTER} AS merged
      FROM ${this.users}
      WHERE id = ${toObjectIdHex(userId)}
      LIMIT 1
    `);
    if (!row) return 'missing';
    return row.merged === true ? 'merged' : 'open';
  }

  async findUserIdById(id: string): Promise<string | null> {
    const hex = toObjectIdHex(id);
    if (!HEX_24_RE.test(hex)) return null;
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.users}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? row.id : null;
  }

  async findUsersByFieldIn(
    field: 'email' | 'mobile',
    candidates: readonly string[],
    limit: number,
  ): Promise<Array<Record<string, unknown>>> {
    if (candidates.length === 0) return [];
    const candidateList = [...candidates];
    const col = field === 'email' ? pgSql`email` : pgSql`mobile`;
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT id, ${col}
      FROM ${this.users}
      WHERE ${col} = ANY(${candidateList}::text[])
      LIMIT ${limit}
    `);
    return rows.map((row) => ({
      _id: new Types.ObjectId(String(row.id)),
      ...(row[field] !== null && row[field] !== undefined
        ? { [field]: row[field] }
        : {}),
    }));
  }

  async commitAdminPointGrant(
    input: CommitAdminPointGrantInput,
  ): Promise<CommitAdminPointGrantResult> {
    const recipientHex = toObjectIdHex(input.recipientId);
    const ledgerEffect = {
      ...input.ledgerEffect,
      user_id: new Types.ObjectId(recipientHex),
    };

    try {
      return await this.txAdapter.run(async (tx) => {
        const db = pgDirectExecutorOf(tx);
        const existing = await db.queryOne<Record<string, unknown>>(pgSql`
          SELECT ${POINT_SELECT_COLUMNS}
          FROM ${this.points}
          WHERE idempotency_key = ${input.ledgerEffect.idempotency_key}
          LIMIT 1
        `);
        if (existing) {
          const accepted = acceptExistingAdminPointGrant(
            this.rowToPoint(existing),
            ledgerEffect,
            input.requestKey,
          );
          return { granted: accepted, replayed: true };
        }

        const locked = await db.queryOne<Record<string, unknown>>(pgSql`
          UPDATE ${this.users}
          SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1
          WHERE id = ${recipientHex}
            AND merged_into_user_id IS NULL
          RETURNING
            id,
            email,
            wallet_frozen,
            anonymized_at,
            deletion_scheduled_for,
            disabled
        `);
        if (!locked) {
          const maybeMerged = await db.queryOne<{
            merged_into_user_id: string | null;
          }>(pgSql`
            SELECT merged_into_user_id
            FROM ${this.users}
            WHERE id = ${recipientHex}
            LIMIT 1
          `);
          if (maybeMerged && maybeMerged.merged_into_user_id !== null) {
            throw mergedAccountRefusal();
          }
          throw new BadRequestException('That member does not exist.');
        }

        assertLockedAdminPointRecipientOpen(locked, input.actor);

        const pointId = new Types.ObjectId().toHexString();
        const nowIso = new Date().toISOString();
        const created = await db.queryOne<Record<string, unknown>>(pgSql`
          INSERT INTO ${this.points} (
            id,
            user_id,
            user_id_kind,
            point,
            conversion_id,
            "type",
            action,
            idempotency_key,
            created_at,
            updated_at
          ) VALUES (
            ${pointId},
            ${recipientHex},
            'objectid',
            ${String(input.ledgerEffect.point)}::float8,
            ${String(input.ledgerEffect.conversion_id)}::float8,
            ${input.ledgerEffect.type},
            ${input.ledgerEffect.action},
            ${input.ledgerEffect.idempotency_key},
            ${nowIso}::timestamptz,
            ${nowIso}::timestamptz
          )
          RETURNING ${POINT_SELECT_COLUMNS}
        `);
        if (!created) {
          throw new ConflictException('The points grant was not committed.');
        }

        const granted = this.rowToPoint(created);
        const activity = input.activityInput(pointId);
        const activityId = new Types.ObjectId().toHexString();
        const occurredIso = (activity.occurred_at ?? new Date()).toISOString();
        await db.execute(pgSql`
          INSERT INTO ${this.adminActivityEvents} (
            id,
            occurred_at,
            actor_type,
            actor_id,
            actor_label,
            action,
            entity_type,
            entity_id,
            summary,
            metadata,
            access_kind,
            via,
            expire_at
          ) VALUES (
            ${activityId},
            ${occurredIso}::timestamptz,
            ${activity.actor_type},
            ${activity.actor_id ?? null},
            ${activity.actor_label ?? null},
            ${activity.action},
            ${activity.entity_type},
            ${activity.entity_id ?? null},
            ${activity.summary},
            ${JSON.stringify(activity.metadata ?? {})}::jsonb,
            NULL,
            NULL,
            NULL
          )
        `);

        return { granted, replayed: false };
      });
    } catch (error) {
      if (
        !(error instanceof DuplicateKeyError) &&
        !isPgUniqueViolation(error)
      ) {
        throw error;
      }
      const winner = await this.db.queryOne<Record<string, unknown>>(pgSql`
        SELECT ${POINT_SELECT_COLUMNS}
        FROM ${this.points}
        WHERE idempotency_key = ${input.ledgerEffect.idempotency_key}
        LIMIT 1
      `);
      if (!winner) throw error;
      const accepted = acceptExistingAdminPointGrant(
        this.rowToPoint(winner),
        ledgerEffect,
        input.requestKey,
      );
      return { granted: accepted, replayed: true };
    }
  }

  async userExists(userId: string): Promise<boolean> {
    const hex = new Types.ObjectId(toObjectIdHex(userId)).toHexString();
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.users}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async findQuestRankConversionUsers(input: {
    startDate?: string;
    endDate?: string;
    userId?: string;
    countrySet: AdminCountrySet;
  }): Promise<Array<{ user_id: string }>> {
    const baseFilter = input.userId
      ? approvedUserConversionsSqlClause(toObjectIdHex(input.userId))
      : pgSql`
          conversion_status IN ('approved', 'paid')
          AND (
            user_id IS NOT NULL
            OR (user_id_kind IS NOT NULL AND user_id_kind <> 'null')
          )
        `;
    const dateFilter =
      input.startDate && input.endDate
        ? pgSql`
            AND datetime_conversion >= ${new Date(input.startDate).toISOString()}::timestamptz
            AND datetime_conversion <= ${new Date(input.endDate).toISOString()}::timestamptz
          `
        : pgSql``;

    const rows = await this.db.query<{ user_id: string | null }>(pgSql`
      SELECT substring(aff_sub1 FROM 9) AS user_id
      FROM ${this.conversions}
      WHERE ${baseFilter}
        AND ${marketScopeSqlClause(pgRaw('market'), input.countrySet)}
        ${dateFilter}
      GROUP BY aff_sub1
    `);
    return rows.map((row) => ({ user_id: row.user_id ?? '' }));
  }

  async findQuestRankUserConversions(
    userId: string,
    startDate: string,
    endDate: string,
  ): Promise<QuestRankUserConversionsResult> {
    const userHex = new Types.ObjectId(toObjectIdHex(userId)).toHexString();
    const user = await this.db.queryOne<{
      username: string | null;
      email: string | null;
    }>(pgSql`
      SELECT username, email
      FROM ${this.users}
      WHERE id = ${userHex}
      LIMIT 1
    `);
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${CONVERSION_SELECT_COLUMNS}
      FROM ${this.conversions}
      WHERE ${approvedUserConversionsSqlClause(userHex)}
        AND datetime_conversion >= ${new Date(startDate).toISOString()}::timestamptz
        AND datetime_conversion <= ${new Date(endDate).toISOString()}::timestamptz
    `);
    return {
      username: user?.username || '',
      email: user?.email || '',
      conversions: rows.map((row) => rowToConversion(row as any)),
    };
  }

  async findPublishedQuestCoveringRange(
    startDate: string,
    endDate: string,
  ): Promise<Record<string, unknown> | null> {
    const startBounds = bangkokDayBounds(startDate);
    const endBounds = bangkokDayBounds(endDate);
    const startBoundIso = (
      startBounds ? startBounds.end : new Date(startDate)
    ).toISOString();
    const endBoundIso = (
      endBounds ? endBounds.start : new Date(endDate)
    ).toISOString();

    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE ${questTypeSqlClause('ggq')}
        AND COALESCE(publication_status, '') <> 'draft'
        AND start_date <= ${startBoundIso}::timestamptz
        AND end_date >= ${endBoundIso}::timestamptz
      ORDER BY start_date DESC NULLS LAST, id DESC
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async findTaskV2QuestRankRows(
    questId: string,
    userId?: string,
  ): Promise<Array<Record<string, unknown>>> {
    const prefix = questTaskV2LedgerKeyPrefix(questId);
    const upperBound = `${prefix}\uffff`;
    const userClause = userId
      ? pgSql`AND p.user_id = ${toObjectIdHex(userId)} AND p.user_id_kind = 'objectid'`
      : pgSql``;

    const rows = await this.db.query<{
      id: string;
      username: string | null;
      email: string | null;
      point: number;
      extra_point_referral: number;
    }>(pgSql`
      SELECT
        u.id,
        u.username,
        u.email,
        SUM(
          CASE
            WHEN p."type" = 'add' THEN p.point
            WHEN p."type" = 'remove' THEN -p.point
            ELSE 0
          END
        )::float8 AS point,
        SUM(
          CASE
            WHEN strpos(p.idempotency_key, ':referrer:') > 0 THEN (
              CASE
                WHEN p."type" = 'add' THEN p.point
                WHEN p."type" = 'remove' THEN -p.point
                ELSE 0
              END
            )
            ELSE 0
          END
        )::float8 AS extra_point_referral
      FROM ${this.points} p
      JOIN ${this.users} u
        ON p.user_id_kind = 'objectid'
       AND u.id = p.user_id
      WHERE p.idempotency_key >= ${prefix}
        AND p.idempotency_key < ${upperBound}
        AND p."type" IN ('add', 'remove')
        ${userClause}
      GROUP BY u.id, u.username, u.email
      HAVING SUM(
        CASE
          WHEN p."type" = 'add' THEN p.point
          WHEN p."type" = 'remove' THEN -p.point
          ELSE 0
        END
      ) > 0
      ORDER BY point DESC, u.id ASC
    `);

    return rows.map((row) => {
      const oid = new Types.ObjectId(row.id);
      return {
        _id: oid,
        user_id: oid,
        ...(row.username !== null ? { username: row.username } : {}),
        ...(row.email !== null ? { email: row.email } : {}),
        point: Number(row.point),
        conversion: [],
        unique_merchants: [],
        extra_point_received: 0,
        extra_point_referral: Number(row.extra_point_referral),
        point_social_reward: 0,
        bonus_over_300_received: 0,
      };
    });
  }

  async findLegacyExtraPointOffers(
    hiddenOfferIds: readonly string[],
  ): Promise<LegacyQuestExtraOffer[]> {
    const hiddenHexes = hiddenOfferIds
      .map(toObjectIdHex)
      .filter((hex) => HEX_24_RE.test(hex));
    const hiddenFilter =
      hiddenHexes.length > 0
        ? pgSql`AND NOT (id = ANY(${hiddenHexes}::text[]))`
        : pgSql``;

    const rows = await this.db.query<{
      merchant_id: string | number | null;
      extra_point: string | number | null;
    }>(pgSql`
      SELECT merchant_id, extra_point
      FROM ${this.offers}
      WHERE extra_point > 1
        AND ${ACTIVE_OFFER_SQL_FILTER}
        ${hiddenFilter}
    `);

    return rows.map((row) => ({
      merchant_id: Number(row.merchant_id),
      extra_point: Number(row.extra_point),
    }));
  }

  async findLegacyQuestRankParts(input: {
    startDate: string;
    endDate: string;
    extraOffer: readonly LegacyQuestExtraOffer[];
    userId?: string;
  }): Promise<LegacyQuestRankParts> {
    const startIso = new Date(input.startDate).toISOString();
    const endIso = new Date(input.endDate).toISOString();

    const refRows = await this.db.query<{
      user_id: string;
      total_extra_points: number;
      username: string | null;
      email: string | null;
    }>(pgSql`
      SELECT
        p.user_id,
        SUM(p.point)::float8 AS total_extra_points,
        u.username,
        u.email
      FROM ${this.points} p
      JOIN ${this.users} u
        ON p.user_id_kind = 'objectid'
       AND u.id = p.user_id
      WHERE p.action = 'referral'
        AND p."type" = 'add'
        AND p.created_at >= ${startIso}::timestamptz
        AND p.created_at <= ${endIso}::timestamptz
      GROUP BY p.user_id, u.username, u.email
    `);

    const extraPointReference = refRows.map((row) => {
      const oid = new Types.ObjectId(row.user_id);
      return {
        _id: oid,
        totalExtraPoints: Number(row.total_extra_points),
        user: {
          _id: oid,
          ...(row.username !== null ? { username: row.username } : {}),
          ...(row.email !== null ? { email: row.email } : {}),
        },
      };
    });

    const userFilter = input.userId
      ? pgSql`AND p.user_id = ${toObjectIdHex(input.userId)} AND p.user_id_kind = 'objectid'`
      : pgSql``;

    const joinedPointRows = await this.db.query<{
      user_id: string;
      username: string | null;
      email: string | null;
      point: number;
      merchant_id: string | number | null;
      currency: string | null;
    }>(pgSql`
      SELECT
        p.user_id,
        u.username,
        u.email,
        p.point::float8 AS point,
        c.merchant_id,
        c.currency
      FROM ${this.points} p
      JOIN ${this.users} u
        ON p.user_id_kind = 'objectid'
       AND u.id = p.user_id
      JOIN ${this.conversions} c
        ON p.conversion_id = c.conversion_id::float8
      WHERE p."type" = 'add'
        AND p.conversion_id IS NOT NULL
        AND p.action <> ${PURCHASE_BALANCE_ONLY_ACTION}
        AND c.datetime_conversion >= ${startIso}::timestamptz
        AND c.datetime_conversion <= ${endIso}::timestamptz
        ${userFilter}
    `);

    const groupedByUser = new Map<
      string,
      {
        user_id: string;
        username: string | null;
        email: string | null;
        point: number;
        merchantIds: Set<number>;
        conversionMap: Map<string, Record<string, unknown>>;
      }
    >();

    for (const row of joinedPointRows) {
      let entry = groupedByUser.get(row.user_id);
      if (!entry) {
        entry = {
          user_id: row.user_id,
          username: row.username,
          email: row.email,
          point: 0,
          merchantIds: new Set<number>(),
          conversionMap: new Map(),
        };
        groupedByUser.set(row.user_id, entry);
      }
      const pt = Number(row.point);
      entry.point += pt;
      const merchantId =
        row.merchant_id !== null && row.merchant_id !== undefined
          ? Number(row.merchant_id)
          : null;
      if (merchantId !== null && Number.isFinite(merchantId)) {
        entry.merchantIds.add(merchantId);
      }
      const convObj = {
        currencyOld: row.currency ?? undefined,
        currency: 'THB',
        totalSaleAmount: pt,
        items: [],
        rate: 1,
        saleAmount: pt,
        merchant_id: merchantId ?? undefined,
      };
      const convKey = JSON.stringify([
        convObj.currencyOld ?? null,
        convObj.totalSaleAmount,
        convObj.merchant_id ?? null,
      ]);
      if (!entry.conversionMap.has(convKey)) {
        entry.conversionMap.set(convKey, convObj);
      }
    }

    const pointsList = [...groupedByUser.values()].map((entry) => {
      const uniqueMerchants = [...entry.merchantIds];
      const extraPointReceived = input.extraOffer.reduce(
        (sum, offer) =>
          entry.merchantIds.has(offer.merchant_id)
            ? sum + offer.extra_point
            : sum,
        0,
      );
      const afterExtra = entry.point + extraPointReceived;
      const bonusOver300 = afterExtra >= 300 ? 50 : 0;
      const totalPoint = afterExtra + bonusOver300;
      const oid = new Types.ObjectId(entry.user_id);
      return {
        _id: oid,
        user_id: oid,
        ...(entry.username !== null ? { username: entry.username } : {}),
        ...(entry.email !== null ? { email: entry.email } : {}),
        point: totalPoint,
        unique_merchants: uniqueMerchants,
        conversion: [...entry.conversionMap.values()],
        extra_point_received: extraPointReceived,
        bonus_over_300_received: bonusOver300,
      };
    });

    const socialRows = await this.db.query<{
      user_id: string;
      username: string | null;
      email: string | null;
      total_add_point_social: number;
    }>(pgSql`
      SELECT
        p.user_id,
        u.username,
        u.email,
        SUM(p.point)::float8 AS total_add_point_social
      FROM ${this.points} p
      JOIN ${this.users} u
        ON p.user_id_kind = 'objectid'
       AND u.id = p.user_id
      WHERE p.action COLLATE "C" LIKE 'reward_quest_social%'
        AND p."type" = 'add'
        AND p.updated_at >= ${startIso}::timestamptz
        AND p.updated_at <= ${endIso}::timestamptz
      GROUP BY p.user_id, u.username, u.email
    `);

    const addPointSocial = socialRows.map((row) => {
      const oid = new Types.ObjectId(row.user_id);
      return {
        _id: oid,
        user_id: oid,
        ...(row.username !== null ? { username: row.username } : {}),
        ...(row.email !== null ? { email: row.email } : {}),
        totalAddPointSocial: Number(row.total_add_point_social),
      };
    });

    return {
      extraPointReference,
      pointsList,
      addPointSocial,
    };
  }

  async findLatestPointConversionDate(): Promise<Date | null> {
    const row = await this.db.queryOne<{ latest: Date | string | null }>(pgSql`
      SELECT MAX(c.datetime_conversion) AS latest
      FROM ${this.points} p
      JOIN ${this.conversions} c
        ON p.conversion_id = c.conversion_id::float8
      WHERE p."type" = 'add'
        AND p.conversion_id IS NOT NULL
    `);
    return toJsDate(row?.latest) ?? null;
  }

  async findLiveQuestById(
    id: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    const hex = toObjectIdHex(id);
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${hex}
        AND ${activeQuestSqlClause(now)}
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async findQuestById(id: string): Promise<Record<string, unknown> | null> {
    const hex = toObjectIdHex(id);
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async findQuestByIdForAdminLeaderboard(
    id: string,
    includeOfferCountries: boolean,
  ): Promise<Record<string, unknown> | null> {
    const quest = await this.findQuestById(id);
    if (!quest || !includeOfferCountries) return quest;
    return populateTaskOfferCountries(this.db, this.offers, quest);
  }

  async findQuestRankPayoutConversions(
    questId: string,
    userIds: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    const userHexes = userIds
      .filter((id) => HEX_24_RE.test(id))
      .map((id) => toObjectIdHex(id));
    const orClause =
      userHexes.length > 0
        ? pgSql`(adv_sub3 = ${questId} OR (user_id_kind = 'objectid' AND user_id = ANY(${userHexes}::text[])))`
        : pgSql`adv_sub3 = ${questId}`;

    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${CONVERSION_SELECT_COLUMNS}
      FROM ${this.conversions}
      WHERE offer_name = 'reward_conversion_quest'
        AND quest_synthetic_reward IS TRUE
        AND conversion_status = 'approved'
        AND ${orClause}
    `);
    return rows.map((row) => rowToConversion(row as any));
  }

  async findQuestByIdWithOffers(
    id: string,
  ): Promise<Record<string, unknown> | null> {
    const quest = await this.findQuestById(id);
    if (!quest) return null;
    const [populated] = await this.populateTaskOffersForQuests([quest], false);
    return populated;
  }

  async aggregateDeeplinkSummaries(
    taskKeys: ReadonlyArray<{ offer_id: number; merchant_id: number }>,
  ): Promise<DeeplinkSummaryRow[]> {
    if (taskKeys.length === 0) return [];
    const keyPredicates = taskKeys.map(
      (k) =>
        pgSql`(offer_id = ${k.offer_id} AND offer_id_kind IS DISTINCT FROM 'string' AND merchant_id = ${k.merchant_id})`,
    );
    let combinedPredicate = keyPredicates[0];
    for (let i = 1; i < keyPredicates.length; i += 1) {
      combinedPredicate = pgSql`${combinedPredicate} OR ${keyPredicates[i]}`;
    }

    const rows = await this.db.query<{
      offer_id: string | number;
      merchant_id: string | number;
      generated_count: number;
      latest_click: Date | string | null;
      sample_deeplink: string | null;
    }>(pgSql`
      WITH matched AS (
        SELECT
          offer_id,
          merchant_id,
          deeplink,
          CASE
            WHEN click_date_kind = 'array' THEN (
              SELECT MAX(d) FROM unnest(click_date) AS d
            )
            ELSE NULL
          END AS latest_click
        FROM ${this.deeplinks}
        WHERE ${combinedPredicate}
      )
      SELECT
        offer_id,
        merchant_id,
        COUNT(*)::int AS generated_count,
        MAX(latest_click) AS latest_click,
        (ARRAY_AGG(deeplink ORDER BY latest_click DESC NULLS LAST))[1] AS sample_deeplink
      FROM matched
      GROUP BY offer_id, merchant_id
    `);

    return rows.map((row) => ({
      _id: {
        offer_id: Number(row.offer_id),
        merchant_id: Number(row.merchant_id),
      },
      generated_count: Number(row.generated_count),
      latest_click: toJsDate(row.latest_click) ?? null,
      sample_deeplink: row.sample_deeplink ?? null,
    }));
  }

  async findActiveOffersByIds(
    offerIds: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    if (offerIds.length === 0) return [];
    const hexes = offerIds.map(toObjectIdHex);
    const rows = await this.db.query<OfferPgRow>(pgSql`
      SELECT
        id,
        offer_id,
        merchant_id,
        offer_name,
        offer_name_display,
        logo,
        logo_circle,
        logo_mobile,
        logo_desktop,
        tracking_link,
        preview_url,
        disabled,
        status,
        extra_point,
        countries_iso,
        countries
      FROM ${this.offers}
      WHERE id = ANY(${hexes}::text[])
        AND ${ACTIVE_OFFER_SQL_FILTER}
    `);
    return rows.map((row) => this.rowToOffer(row, false));
  }

  async findActiveMembershipTierIds(
    tierIds: readonly string[],
    session?: unknown,
  ): Promise<string[]> {
    if (tierIds.length === 0) return [];
    const exec = this.executorFor(session);
    const hexes = tierIds.map(toObjectIdHex);
    const rows = await exec.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.membershipTiers}
      WHERE id = ANY(${hexes}::text[])
        AND is_active IS TRUE
    `);
    return rows.map((row) => row.id.toLowerCase());
  }

  async updateQuestTasks(
    input: UpdateQuestTasksStoreInput,
  ): Promise<Record<string, unknown> | null> {
    const exec = this.executorFor(input.session);
    const questHex = toObjectIdHex(input.questId);
    const nowIso = input.now.toISOString();
    const updatedIso = new Date().toISOString();

    const revisionClause = input.currentConfigRevisionUndefined
      ? pgSql`(config_revision = 0 OR config_revision IS NULL)`
      : pgSql`config_revision = ${input.expectedRevision}`;

    const clauses: PgSqlFragment[] = [pgSql`id = ${questHex}`, revisionClause];

    if (input.economicChange) {
      if (input.questStarted) {
        clauses.push(
          pgSql`(end_date IS NULL OR end_date > ${nowIso}::timestamptz)`,
        );
      } else {
        clauses.push(pgSql`start_date > ${nowIso}::timestamptz`);
      }
      if (input.requireDraftPublication) {
        clauses.push(pgSql`publication_status = 'draft'`);
      }
      if (input.requireUnfrozenTaskV2) {
        clauses.push(pgSql`task_v2_state_frozen_at IS NULL`);
      }
    }

    let whereSql = clauses[0];
    for (let i = 1; i < clauses.length; i += 1) {
      whereSql = pgSql`${whereSql} AND ${clauses[i]}`;
    }

    const patch = input.patch;
    const audience = patch.audience as
      { kind?: string; tier_ids?: string[] } | undefined;
    const rewardCaps = patch.reward_caps as
      | {
          max_awards_per_user?: number | null;
          max_referrals_per_user?: number | null;
        }
      | undefined;
    const serializedTasks = Array.isArray(patch.tasks)
      ? JSON.stringify(
          patch.tasks.map((t) =>
            serializeQuestTask(t as Record<string, unknown>),
          ),
        )
      : null;
    const hiddenBackupIds = Array.isArray(patch.hidden_backup_offer_ids)
      ? patch.hidden_backup_offer_ids.map(toObjectIdHex)
      : null;

    const updated = await exec.queryOne<QuestPgRow>(pgSql`
      UPDATE ${this.quests}
      SET
        reward_model = ${(patch.reward_model as string | null | undefined) ?? null},
        timezone = ${(patch.timezone as string | null | undefined) ?? null},
        audience_kind = ${audience?.kind ?? null},
        audience_tier_ids = ${Array.isArray(audience?.tier_ids) ? audience.tier_ids : null}::text[],
        reward_caps_max_awards_per_user = ${rewardCaps?.max_awards_per_user ?? null},
        reward_caps_max_referrals_per_user = ${rewardCaps?.max_referrals_per_user ?? null},
        tasks = ${serializedTasks}::jsonb,
        hidden_backup_offer_ids = ${hiddenBackupIds}::text[],
        config_revision = COALESCE(config_revision, 0) + 1,
        updated_at = ${updatedIso}::timestamptz
      WHERE ${whereSql}
      RETURNING ${QUEST_SELECT_COLUMNS}
    `);

    if (!updated) return null;
    const [populated] = await this.populateTaskOffersForQuests(
      [rowToQuest(updated)],
      false,
      exec,
    );
    return populated;
  }

  async mirrorActiveQuestExtraPoints(
    input: MirrorActiveQuestExtraPointsInput,
  ): Promise<void> {
    const exec = this.executorFor(input.session);
    const resetHexes = input.resetOfferIds.map(toObjectIdHex);
    if (resetHexes.length > 0) {
      await exec.execute(pgSql`
        UPDATE ${this.offers}
        SET extra_point = 1
        WHERE id = ANY(${resetHexes}::text[])
      `);
    }
    if (input.activeOfferPoints.length === 0) return;

    const ids = input.activeOfferPoints.map((e) => toObjectIdHex(e.offerId));
    const pts = input.activeOfferPoints.map((e) => String(e.extraPoint));
    await exec.execute(pgSql`
      UPDATE ${this.offers} AS o
      SET extra_point = v.extra_point::numeric
      FROM unnest(${ids}::text[], ${pts}::text[]) AS v(id, extra_point)
      WHERE o.id = v.id
    `);
  }

  async updateQuestRewards(
    input: UpdateQuestRewardsStoreInput,
  ): Promise<Record<string, unknown> | null> {
    const exec = this.executorFor(input.session);
    const questHex = toObjectIdHex(input.questId);
    const nowIso = input.now.toISOString();
    const updatedIso = new Date().toISOString();

    const revisionClause = input.currentConfigRevisionUndefined
      ? pgSql`(config_revision = 0 OR config_revision IS NULL)`
      : pgSql`config_revision = ${input.expectedRevision}`;

    const windowClause = input.rewardQuestStarted
      ? pgSql`(end_date IS NULL OR end_date > ${nowIso}::timestamptz)`
      : pgSql`start_date > ${nowIso}::timestamptz`;

    const clauses: PgSqlFragment[] = [
      pgSql`id = ${questHex}`,
      revisionClause,
      windowClause,
    ];
    if (input.requireDraftPublication) {
      clauses.push(pgSql`publication_status = 'draft'`);
    }
    if (input.requireUnfrozenTaskV2) {
      clauses.push(pgSql`task_v2_state_frozen_at IS NULL`);
    }

    let whereSql = clauses[0];
    for (let i = 1; i < clauses.length; i += 1) {
      whereSql = pgSql`${whereSql} AND ${clauses[i]}`;
    }

    const patch = input.patch;
    const serializedRewards = Array.isArray(patch.rewards)
      ? JSON.stringify(patch.rewards)
      : null;

    const updated = await exec.queryOne<QuestPgRow>(pgSql`
      UPDATE ${this.quests}
      SET
        rewards = ${serializedRewards}::jsonb,
        reward_distribution_mode = ${(patch.reward_distribution_mode as string | null | undefined) ?? null},
        reward_distribution_delay_days = ${(patch.reward_distribution_delay_days as number | null | undefined) ?? null},
        reward_distribution_scheduled_at = ${toUtcIsoOrNull(patch.reward_distribution_scheduled_at)}::timestamptz,
        config_revision = COALESCE(config_revision, 0) + 1,
        updated_at = ${updatedIso}::timestamptz
      WHERE ${whereSql}
      RETURNING ${QUEST_SELECT_COLUMNS}
    `);

    if (!updated) return null;
    const [populated] = await this.populateTaskOffersForQuests(
      [rowToQuest(updated)],
      false,
      exec,
    );
    return populated;
  }

  async findStoredQuestType(questId: string): Promise<unknown> {
    const hex = toObjectIdHex(questId);
    const row = await this.db.queryOne<{ quest_type: string | null }>(pgSql`
      SELECT quest_type
      FROM ${this.quests}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row?.quest_type ?? null;
  }

  async findOverlappingQuest(input: {
    startDate: Date;
    endDate: Date;
    excludeQuestId: string;
    questType: QuestType;
  }): Promise<{ name?: unknown } | null> {
    if (input.questType === 'sponsor') return null;
    const excludeHex = toObjectIdHex(input.excludeQuestId);
    const row = await this.db.queryOne<{ name: string | null }>(pgSql`
      SELECT name
      FROM ${this.quests}
      WHERE ${questTypeSqlClause('ggq')}
        AND COALESCE(publication_status, '') <> 'draft'
        AND COALESCE(status, '') <> 'close'
        AND start_date <= ${input.endDate.toISOString()}::timestamptz
        AND end_date >= ${input.startDate.toISOString()}::timestamptz
        AND id <> ${excludeHex}
      LIMIT 1
    `);
    return row ? { name: row.name ?? undefined } : null;
  }

  async findQuestForCampaignWrite(
    questId: string,
  ): Promise<Record<string, unknown> | null> {
    return this.findQuestById(questId);
  }

  async updateQuestCampaign(
    input: UpdateQuestCampaignStoreInput,
  ): Promise<Record<string, unknown> | null> {
    const exec = this.executorFor(input.session);
    const questHex = toObjectIdHex(input.questId);
    const nowIso = input.now.toISOString();
    const updatedIso = new Date().toISOString();

    const campaignRevisionClause = input.currentCampaignRevisionUndefined
      ? pgSql`(campaign_revision = 0 OR campaign_revision IS NULL)`
      : pgSql`campaign_revision = ${input.expectedRevision}`;

    const clauses: PgSqlFragment[] = [
      pgSql`id = ${questHex}`,
      campaignRevisionClause,
    ];

    if (input.campaignEconomicChange) {
      const configRevisionClause = input.currentConfigRevisionUndefined
        ? pgSql`(config_revision = 0 OR config_revision IS NULL)`
        : pgSql`config_revision = ${input.expectedConfigRevision}`;
      clauses.push(configRevisionClause);
      clauses.push(pgSql`start_date > ${nowIso}::timestamptz`);
      if (input.requireDraftPublication) {
        clauses.push(pgSql`publication_status = 'draft'`);
      }
    }
    if (input.taskV2EconomicChange) {
      clauses.push(pgSql`task_v2_state_frozen_at IS NULL`);
    }

    let whereSql = clauses[0];
    for (let i = 1; i < clauses.length; i += 1) {
      whereSql = pgSql`${whereSql} AND ${clauses[i]}`;
    }

    const patch = input.patch;
    const setClauses: PgSqlFragment[] = [
      pgSql`campaign_revision = COALESCE(campaign_revision, 0) + 1`,
      pgSql`updated_at = ${updatedIso}::timestamptz`,
    ];
    if (input.campaignEconomicChange) {
      setClauses.push(
        pgSql`config_revision = COALESCE(config_revision, 0) + 1`,
      );
    }

    if ('start_date' in patch) {
      setClauses.push(
        pgSql`start_date = ${toUtcIsoOrNull(patch.start_date)}::timestamptz`,
      );
    }
    if ('end_date' in patch) {
      setClauses.push(
        pgSql`end_date = ${toUtcIsoOrNull(patch.end_date)}::timestamptz`,
      );
    }
    if ('facebook_post' in patch) {
      setClauses.push(
        pgSql`facebook_post = ${(patch.facebook_post as string | null) ?? null}`,
      );
    }
    if ('facebook_page' in patch) {
      setClauses.push(
        pgSql`facebook_page = ${(patch.facebook_page as string | null) ?? null}`,
      );
    }
    if ('line' in patch) {
      setClauses.push(pgSql`line = ${(patch.line as string | null) ?? null}`);
    }
    if ('reward_distribution_mode' in patch) {
      setClauses.push(
        pgSql`reward_distribution_mode = ${(patch.reward_distribution_mode as string | null) ?? null}`,
      );
    }
    if ('reward_distribution_delay_days' in patch) {
      setClauses.push(
        pgSql`reward_distribution_delay_days = ${(patch.reward_distribution_delay_days as number | null) ?? null}`,
      );
    }
    if ('reward_distribution_scheduled_at' in patch) {
      setClauses.push(
        pgSql`reward_distribution_scheduled_at = ${toUtcIsoOrNull(patch.reward_distribution_scheduled_at)}::timestamptz`,
      );
    }
    if ('name' in patch) {
      setClauses.push(pgSql`name = ${(patch.name as string | null) ?? null}`);
    }
    if ('description_en' in patch) {
      setClauses.push(
        pgSql`description_en = ${(patch.description_en as string | null) ?? null}`,
      );
    }
    if ('description_th' in patch) {
      setClauses.push(
        pgSql`description_th = ${(patch.description_th as string | null) ?? null}`,
      );
    }
    if ('status' in patch) {
      setClauses.push(
        pgSql`status = ${(patch.status as string | null) ?? null}`,
      );
    }
    if ('quest_type' in patch) {
      setClauses.push(
        pgSql`quest_type = ${(patch.quest_type as string | null) ?? null}`,
      );
    }
    if ('reward_model' in patch) {
      setClauses.push(
        pgSql`reward_model = ${(patch.reward_model as string | null) ?? null}`,
      );
    }
    if ('qa_marker' in patch) {
      setClauses.push(
        pgSql`qa_marker = ${(patch.qa_marker as string | null) ?? null}`,
      );
    }
    if ('tasks' in patch) {
      const serializedTasks = Array.isArray(patch.tasks)
        ? JSON.stringify(
            patch.tasks.map((t) =>
              serializeQuestTask(t as Record<string, unknown>),
            ),
          )
        : null;
      setClauses.push(pgSql`tasks = ${serializedTasks}::jsonb`);
    }

    let setSql = setClauses[0];
    for (let i = 1; i < setClauses.length; i += 1) {
      setSql = pgSql`${setSql}, ${setClauses[i]}`;
    }

    const saved = await exec.queryOne<QuestPgRow>(pgSql`
      UPDATE ${this.quests}
      SET ${setSql}
      WHERE ${whereSql}
      RETURNING ${QUEST_SELECT_COLUMNS}
    `);
    return saved ? rowToQuest(saved) : null;
  }

  async closeQuest(
    questId: string,
    expectedCampaignRevision: number,
  ): Promise<Record<string, unknown> | null> {
    const questHex = toObjectIdHex(questId);
    const updatedIso = new Date().toISOString();
    const revisionClause =
      expectedCampaignRevision === 0
        ? pgSql`(campaign_revision = 0 OR campaign_revision IS NULL)`
        : pgSql`campaign_revision = ${expectedCampaignRevision}`;

    const updated = await this.db.queryOne<QuestPgRow>(pgSql`
      UPDATE ${this.quests}
      SET
        status = 'close',
        campaign_revision = COALESCE(campaign_revision, 0) + 1,
        updated_at = ${updatedIso}::timestamptz
      WHERE id = ${questHex}
        AND ${revisionClause}
        AND COALESCE(publication_status, '') <> 'draft'
        AND COALESCE(status, '') <> 'close'
      RETURNING ${QUEST_SELECT_COLUMNS}
    `);
    return updated ? rowToQuest(updated) : null;
  }

  async findLiveQuests(): Promise<Array<Record<string, unknown>>> {
    const now = new Date();
    const rows = await this.db.query<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE ${activeQuestSqlClause(now)}
      ORDER BY start_date DESC NULLS LAST, id DESC
    `);
    return rows.map(rowToQuest);
  }

  async findOpenGgqQuestWithOffers(): Promise<Record<string, unknown> | null> {
    const now = new Date();
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE ${activeQuestSqlClause(now, 'ggq')}
      ORDER BY start_date DESC NULLS LAST, id DESC
      LIMIT 1
    `);
    if (!row) return null;
    const [populated] = await this.populateTaskOffersForQuests(
      [rowToQuest(row)],
      true,
    );
    return populated;
  }

  async loadLinkedBrandNames(
    offers: Iterable<unknown>,
  ): Promise<LinkedBrandNames> {
    return loadLinkedBrandNamesFrom(
      {
        findEnabledBrandNames: async (brandIds) => {
          if (brandIds.length === 0) return [];
          const rows = await this.db.query<{
            id: string;
            brand_name: string | null;
          }>(pgSql`
            SELECT id, brand_name
            FROM ${this.brands}
            WHERE id = ANY(${[...brandIds]}::text[])
              AND disabled IS NOT TRUE
          `);
          return rows;
        },
      },
      offers,
    );
  }

  async findAllQuestsWithOffers(): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
    `);
    return this.populateTaskOffersForQuests(rows.map(rowToQuest), false);
  }

  async findOpenGgqQuest(): Promise<Record<string, unknown> | null> {
    const now = new Date();
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE ${activeQuestSqlClause(now, 'ggq')}
      ORDER BY start_date DESC NULLS LAST, id DESC
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async findSocialRewardsByUser(
    userId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const userHex = new Types.ObjectId(toObjectIdHex(userId)).toHexString();
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${SOCIAL_REWARD_SELECT_COLUMNS}
      FROM ${this.socialRewards}
      WHERE user_id = ${userHex}
        AND user_id_kind = 'objectid'
    `);
    return rows.map((row) => this.rowToSocialReward(row));
  }

  async findReconciledOpenGgqQuest(): Promise<Record<string, unknown> | null> {
    const now = new Date();
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE ${activeQuestSqlClause(now, 'ggq')}
        AND (reward_model IS NULL OR reward_model = 'legacy_v1')
        AND legacy_payout_reconciliation_status = 'ready'
        AND legacy_payout_reconciliation_version = 1
      ORDER BY start_date DESC NULLS LAST, id DESC
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async upsertSocialReward(input: {
    userId: string;
    questId: string;
    type: string;
    action: string;
    payoutKey: string;
  }): Promise<Record<string, unknown> | null> {
    const id = new Types.ObjectId().toHexString();
    const userHex = new Types.ObjectId(
      toObjectIdHex(input.userId),
    ).toHexString();
    const questHex = new Types.ObjectId(
      toObjectIdHex(input.questId),
    ).toHexString();
    const nowIso = new Date().toISOString();

    const inserted = await this.db.queryOne<Record<string, unknown>>(pgSql`
      INSERT INTO ${this.socialRewards} (
        id,
        user_id,
        user_id_kind,
        quest_id,
        reward_status,
        "type",
        action,
        legacy_payout_key,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${userHex},
        'objectid',
        ${questHex},
        FALSE,
        ${input.type},
        ${input.action},
        ${input.payoutKey},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (legacy_payout_key)
        WHERE legacy_payout_key IS NOT NULL AND legacy_payout_key > ''
        DO NOTHING
      RETURNING ${SOCIAL_REWARD_SELECT_COLUMNS}
    `);

    if (inserted) return this.rowToSocialReward(inserted);

    const existing = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${SOCIAL_REWARD_SELECT_COLUMNS}
      FROM ${this.socialRewards}
      WHERE legacy_payout_key = ${input.payoutKey}
      LIMIT 1
    `);
    return existing ? this.rowToSocialReward(existing) : null;
  }

  async findSocialRewardByIdAndUser(
    id: string,
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    const idHex = new Types.ObjectId(toObjectIdHex(id)).toHexString();
    const userHex = new Types.ObjectId(toObjectIdHex(userId)).toHexString();
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${SOCIAL_REWARD_SELECT_COLUMNS}
      FROM ${this.socialRewards}
      WHERE id = ${idHex}
        AND user_id = ${userHex}
        AND user_id_kind = 'objectid'
      LIMIT 1
    `);
    return row ? this.rowToSocialReward(row) : null;
  }

  async findReconciledQuestById(
    questId: string,
  ): Promise<Record<string, unknown> | null> {
    const questHex = toObjectIdHex(questId);
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${questHex}
        AND legacy_payout_reconciliation_status = 'ready'
        AND legacy_payout_reconciliation_version = 1
        AND (reward_model IS NULL OR reward_model = 'legacy_v1')
      LIMIT 1
    `);
    return row ? rowToQuest(row) : null;
  }

  async countCompletedSocialRewards(
    questId: string,
    userId: string,
  ): Promise<number> {
    const questHex = toObjectIdHex(questId);
    const userHex = toObjectIdHex(userId);
    const row = await this.db.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.socialRewards}
      WHERE quest_id = ${questHex}
        AND user_id = ${userHex}
        AND user_id_kind = 'objectid'
        AND reward_status IS TRUE
    `);
    return row?.count ?? 0;
  }

  async claimSocialRewardIfUnclaimed(input: {
    id: string;
    userId: string;
    payoutKey: string;
  }): Promise<Record<string, unknown> | null> {
    const idHex = toObjectIdHex(input.id);
    const userHex = toObjectIdHex(input.userId);
    const nowIso = new Date().toISOString();

    const updated = await this.db.queryOne<Record<string, unknown>>(pgSql`
      UPDATE ${this.socialRewards}
      SET
        reward_status = TRUE,
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${idHex}
        AND user_id = ${userHex}
        AND user_id_kind = 'objectid'
        AND legacy_payout_key = ${input.payoutKey}
        AND reward_status IS FALSE
      RETURNING ${SOCIAL_REWARD_SELECT_COLUMNS}
    `);
    if (updated) return this.rowToSocialReward(updated);

    const winner = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${SOCIAL_REWARD_SELECT_COLUMNS}
      FROM ${this.socialRewards}
      WHERE id = ${idHex}
        AND user_id = ${userHex}
        AND user_id_kind = 'objectid'
        AND legacy_payout_key = ${input.payoutKey}
        AND reward_status IS TRUE
      LIMIT 1
    `);
    if (winner) return this.rowToSocialReward(winner);

    throw new HttpException('Social reward claim changed concurrently', 409);
  }

  async findPublishedQuests(): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE COALESCE(publication_status, '') <> 'draft'
    `);
    return rows.map(rowToQuest);
  }

  async findQuestEndTRoundConversions(
    startDate: string,
    endDate: string,
    countrySet: AdminCountrySet,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${CONVERSION_SELECT_COLUMNS}
      FROM ${this.conversions}
      WHERE offer_name = 'reward_conversion_quest'
        AND adv_sub2 = ${`Reward Quest ${startDate} - ${endDate}`}
        AND ${marketScopeSqlClause(pgRaw('market'), countrySet)}
      ORDER BY created_at ASC NULLS FIRST
    `);
    return rows.map((row) => rowToConversion(row as any));
  }

  async userIdsInMarketScope(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
  ): Promise<Set<string>> {
    if (isHqCountrySet(countrySet)) {
      return new Set(userIds.filter((id) => HEX_24_RE.test(id)));
    }
    const validHexes = [
      ...new Set(userIds.filter((id) => HEX_24_RE.test(id)).map(toObjectIdHex)),
    ];
    if (validHexes.length === 0) return new Set();
    const rows = await this.db.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.users}
      WHERE id = ANY(${validHexes}::text[])
        AND ${marketScopeSqlClause(pgRaw('market'), countrySet)}
    `);
    return new Set(rows.map((row) => row.id));
  }
}
