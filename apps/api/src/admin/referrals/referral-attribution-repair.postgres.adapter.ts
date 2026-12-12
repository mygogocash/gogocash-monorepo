import { Types } from 'mongoose';

import { normalizeReferralCode } from 'src/common/referral-code';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { referralScopeKey } from 'src/quest-task-engine/quest-task-progress.service';
import {
  followMergedAccount,
  type MergeLinkRow,
} from 'src/user/merged-account';
import { pgStoredMergePointer } from 'src/user/pg-sql';

import {
  insertPgAdminActivity,
  insertPgReferralJoinPointsOutbox,
  pgMarketScopeWhere,
  pgNullableDate,
  pgRunTransaction,
  pgStripUsersMarkersSql,
} from '../admin-3e2c-pg.helpers';
import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  AttributionRepairStore,
  RepairRecord,
} from './referral-attribution-repair';
import { ReferralAttributionRepairPort } from './referral-attribution-repair.port';

const CHAIN_RETRY_LIMIT = 3;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

type PgRepairRow = {
  id: string;
  seq: number;
  action: RepairRecord['action'];
  friend_id: string;
  from_inviter: string | null;
  to_inviter: string | null;
  actor_id: string;
  actor_label: string;
  reason: string;
  occurred_at: string;
  reverts: string | null;
  prev_hash: string | null;
  hash: string;
};

const REPAIR_COLUMNS = pgSql`
  id,
  seq,
  action,
  friend_id,
  from_inviter,
  to_inviter,
  actor_id,
  actor_label,
  reason,
  ${utcCol('occurred_at')},
  reverts,
  prev_hash,
  hash
`;

function decodeRepairRow(row: PgRepairRow | null): RepairRecord | null {
  if (!row) return null;
  return {
    id: row.id,
    seq: Number(row.seq),
    action: row.action,
    friend_id: row.friend_id,
    from_inviter: row.from_inviter ?? null,
    to_inviter: row.to_inviter ?? null,
    actor_id: row.actor_id,
    actor_label: row.actor_label,
    reason: row.reason,
    occurred_at: fromUtcIso(row.occurred_at)!,
    reverts: row.reverts ?? null,
    prev_hash: row.prev_hash ?? null,
    hash: row.hash,
  };
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link ReferralAttributionRepairPort} (#2608),
 * backed by `users` (`0005`), `referralpayouts` (`0057`),
 * `referral_attribution_repairs` (`0058`), `admin_activity_events` (`0052`),
 * `quest_outbox` (`0048`), and `quest_task_progress` (`0048`).
 */
export class PostgresReferralAttributionRepairAdapter extends ReferralAttributionRepairPort {
  private readonly connection: PgConnection;
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly payoutsTable: PgRawSql;
  private readonly repairsTable: PgRawSql;
  private readonly activityTable: PgRawSql;
  private readonly outboxTable: PgRawSql;
  private readonly progressTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
    this.payoutsTable = pgTable('referralpayouts', schema);
    this.repairsTable = pgTable('referral_attribution_repairs', schema);
    this.activityTable = pgTable('admin_activity_events', schema);
    this.outboxTable = pgTable('quest_outbox', schema);
    this.progressTable = pgTable('quest_task_progress', schema);
  }

  async findFriendById(
    friendId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    const idHex = requireObjectIdHex(friendId, 'friend id');
    const row = await this.db.queryOne<{
      id: string;
      market: string | null;
      referred_by: string | null;
      username: string | null;
      referral_code: string | null;
    }>(pgSql`
      SELECT id, market, referred_by, username, referral_code
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.market !== null ? { market: row.market } : {}),
      ...(row.referred_by !== null ? { referred_by: row.referred_by } : {}),
      ...(row.username !== null ? { username: row.username } : {}),
      ...(row.referral_code !== null
        ? { referral_code: row.referral_code }
        : {}),
    };
  }

  async resolveReferralCodeOwner(code: string): Promise<Types.ObjectId | null> {
    const normalized = normalizeReferralCode(code);
    if (!normalized) return null;
    try {
      const owner = await this.readMergeLinkByCode(normalized);
      if (!owner) return null;
      const { account } = await followMergedAccount<MergeLinkRow>(
        owner,
        (nextId) => this.readMergeLinkById(nextId),
      );
      return new Types.ObjectId(String(account._id));
    } catch {
      return null;
    }
  }

  async readInviterUsernames(
    ids: readonly string[],
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const hexIds = ids
      .filter((value) => OBJECT_ID_HEX.test(value))
      .map((value) => value.toLowerCase());
    if (hexIds.length === 0) return new Map();

    const rows = await this.db.query<{
      id: string;
      username: string | null;
    }>(pgSql`
      SELECT id, username
      FROM ${this.usersTable}
      WHERE id = ANY(${hexIds}::text[])
        AND ${pgMarketScopeWhere(countrySet)}
    `);
    return new Map(rows.map((row) => [row.id, row.username ?? '']));
  }

  store(): AttributionRepairStore {
    const execFor = (session?: unknown): PgQueryExecutor =>
      resolvePgExecutor(
        this.connection,
        (session as TransactionToken | null | undefined) ?? null,
      );

    return {
      readUser: async (id, session) => {
        if (!Types.ObjectId.isValid(id)) return null;
        const row = await execFor(session).queryOne<{
          id: string;
          referred_by: string | null;
          username: string | null;
          merged_into_user_id: string | null;
          merged_into_user_id_raw: unknown;
          stored_null_keys: string[] | null;
        }>(pgSql`
          SELECT id, referred_by, username, merged_into_user_id,
                 merged_into_user_id_raw, stored_null_keys
          FROM ${this.usersTable}
          WHERE id = ${id.toLowerCase()}
          LIMIT 1
        `);
        if (!row) return null;
        return {
          _id: row.id,
          referred_by: row.referred_by ?? null,
          username: row.username ?? '',
          // As stored, raw column included, so the repair refuses a closed
          // account and its loop guard follows merges (#9096).
          ...pgStoredMergePointer(row),
        };
      },

      creditedForFriend: async (friendId, referrerId, session) => {
        const friendHex = friendId.toLowerCase();
        const row =
          referrerId && Types.ObjectId.isValid(referrerId)
            ? await execFor(session).queryOne<{
                count: number;
                total: string | number;
              }>(pgSql`
                SELECT COUNT(*)::int AS count,
                       COALESCE(SUM(bonus_amount), 0) AS total
                FROM ${this.payoutsTable}
                WHERE referee_id = ${friendHex}
                  AND referrer_id = ${referrerId.toLowerCase()}
              `)
            : await execFor(session).queryOne<{
                count: number;
                total: string | number;
              }>(pgSql`
                SELECT COUNT(*)::int AS count,
                       COALESCE(SUM(bonus_amount), 0) AS total
                FROM ${this.payoutsTable}
                WHERE referee_id = ${friendHex}
              `);
        return {
          count: Number(row?.count ?? 0),
          total: Number(row?.total ?? 0),
        };
      },

      setInviterIfUnset: async (friendId, inviterId, session) => {
        const inviterHex = inviterId.toLowerCase();
        const count = await execFor(session).execute(pgSql`
          UPDATE ${this.usersTable}
          SET referred_by = ${inviterHex},
              referred_by_kind = NULL,
              referred_by_raw = NULL,
              updated_at = now(),
              ${pgStripUsersMarkersSql(['referred_by', 'updatedAt', 'updated_at'])}
          WHERE id = ${friendId.toLowerCase()}
            AND (referred_by IS NULL OR referred_by = '')
            AND referred_by_raw IS NULL
        `);
        return count === 1;
      },

      restoreInviterIfStill: async (friendId, expected, previous, session) => {
        const expectedHex = expected.toLowerCase();
        const previousHex = previous ? previous.toLowerCase() : null;
        const count = await execFor(session).execute(pgSql`
          UPDATE ${this.usersTable}
          SET referred_by = ${previousHex},
              referred_by_kind = NULL,
              referred_by_raw = NULL,
              updated_at = now(),
              ${pgStripUsersMarkersSql(['referred_by', 'updatedAt', 'updated_at'])}
          WHERE id = ${friendId.toLowerCase()}
            AND LOWER(referred_by) = ${expectedHex}
        `);
        return count === 1;
      },

      lastRepair: async (session) =>
        decodeRepairRow(
          await execFor(session).queryOne<PgRepairRow>(pgSql`
            SELECT ${REPAIR_COLUMNS}
            FROM ${this.repairsTable}
            ORDER BY seq DESC
            LIMIT 1
          `),
        ),

      findRepair: async (id, session) => {
        if (!Types.ObjectId.isValid(id)) return null;
        return decodeRepairRow(
          await execFor(session).queryOne<PgRepairRow>(pgSql`
            SELECT ${REPAIR_COLUMNS}
            FROM ${this.repairsTable}
            WHERE id = ${id.toLowerCase()}
            LIMIT 1
          `),
        );
      },

      findUndoOf: async (repairId, session) =>
        decodeRepairRow(
          await execFor(session).queryOne<PgRepairRow>(pgSql`
            SELECT ${REPAIR_COLUMNS}
            FROM ${this.repairsTable}
            WHERE reverts = ${repairId}
            LIMIT 1
          `),
        ),

      listForFriend: async (friendId, session) => {
        const rows = await execFor(session).query<PgRepairRow>(pgSql`
          SELECT ${REPAIR_COLUMNS}
          FROM ${this.repairsTable}
          WHERE friend_id = ${friendId}
          ORDER BY seq ASC
        `);
        return rows.map((row) => decodeRepairRow(row)!);
      },

      insertRepair: async (doc, session) => {
        const tx = (session as TransactionToken | null | undefined) ?? null;
        const exec = execFor(session);
        const id = newObjectIdHex();
        try {
          const row = await exec.queryOne<PgRepairRow>(pgSql`
            INSERT INTO ${this.repairsTable} (
              id,
              seq,
              action,
              friend_id,
              from_inviter,
              to_inviter,
              actor_id,
              actor_label,
              reason,
              occurred_at,
              reverts,
              prev_hash,
              hash
            ) VALUES (
              ${id},
              ${doc.seq},
              ${doc.action},
              ${doc.friend_id},
              ${doc.from_inviter},
              ${doc.to_inviter},
              ${doc.actor_id},
              ${doc.actor_label},
              ${doc.reason},
              ${toIsoParam(doc.occurred_at)}::timestamptz,
              ${doc.reverts},
              ${doc.prev_hash},
              ${doc.hash}
            )
            RETURNING ${REPAIR_COLUMNS}
          `);
          return decodeRepairRow(row)!;
        } catch (error) {
          rethrowPgDuplicate(tx, error);
        }
      },

      appendActivity: async (input, session) => {
        await insertPgAdminActivity(execFor(session), this.activityTable, {
          actor_type:
            (input.actor_type as 'admin' | 'customer' | 'system') ?? 'admin',
          actor_id:
            typeof input.actor_id === 'string' ? input.actor_id : undefined,
          actor_label:
            typeof input.actor_label === 'string'
              ? input.actor_label
              : undefined,
          action: String(input.action),
          entity_type: String(input.entity_type),
          entity_id:
            typeof input.entity_id === 'string' ? input.entity_id : undefined,
          summary: String(input.summary),
          metadata:
            (input.metadata as Record<string, unknown> | undefined) ??
            undefined,
          occurred_at: pgNullableDate(input.occurred_at) ?? undefined,
        });
      },

      queueJoinPoints: async (friendId, inviterId, occurredAt, session) =>
        insertPgReferralJoinPointsOutbox(
          execFor(session),
          this.outboxTable,
          new Types.ObjectId(friendId),
          new Types.ObjectId(inviterId),
          occurredAt,
        ),

      questPointsEarned: async (friendId, inviterId, session) => {
        if (!OBJECT_ID_HEX.test(friendId) || !OBJECT_ID_HEX.test(inviterId)) {
          return false;
        }
        const friend = new Types.ObjectId(friendId);
        const inviter = new Types.ObjectId(inviterId);
        const scopes = [
          referralScopeKey(inviter, friend, 'joined'),
          referralScopeKey(inviter, friend, 'purchased'),
        ];
        const row = await execFor(session).queryOne<{ id: string }>(pgSql`
          SELECT id
          FROM ${this.progressTable}
          WHERE progress_scope_key = ANY(${scopes}::text[])
            AND (active_award = TRUE OR completed = TRUE OR award_epoch > 0)
          LIMIT 1
        `);
        return row !== null;
      },

      joinPointsUnsettled: async (friendId, session) => {
        const statuses = ['pending', 'leased', 'retryable'];
        const row = await execFor(session).queryOne<{ id: string }>(pgSql`
          SELECT id
          FROM ${this.outboxTable}
          WHERE source_type = 'account_registration'
            AND aggregate_id = ${friendId.toLowerCase()}
            AND status = ANY(${statuses}::text[])
          LIMIT 1
        `);
        return row !== null;
      },

      transaction: async <T>(
        fn: (session: unknown) => Promise<T>,
      ): Promise<T> => {
        for (let attempt = 1; ; attempt += 1) {
          try {
            return await pgRunTransaction(this.connection, (tx) => fn(tx));
          } catch (error) {
            const duplicate =
              error instanceof DuplicateKeyError || isPgUniqueViolation(error);
            if (!duplicate || attempt >= CHAIN_RETRY_LIMIT) throw error;
          }
        }
      },
    };
  }

  private async readMergeLinkByCode(
    code: string,
  ): Promise<MergeLinkRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
    }>(pgSql`
      SELECT id, merged_into_user_id, merged_into_user_id_raw
      FROM ${this.usersTable}
      WHERE referral_code = ${code}
      LIMIT 1
    `);
    return toMergeLinkRow(row);
  }

  private async readMergeLinkById(
    id: Types.ObjectId,
  ): Promise<MergeLinkRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      merged_into_user_id: string | null;
      merged_into_user_id_raw: unknown;
    }>(pgSql`
      SELECT id, merged_into_user_id, merged_into_user_id_raw
      FROM ${this.usersTable}
      WHERE id = ${id.toHexString().toLowerCase()}
      LIMIT 1
    `);
    return toMergeLinkRow(row);
  }
}

function toMergeLinkRow(
  row: {
    id: string;
    merged_into_user_id: string | null;
    merged_into_user_id_raw: unknown;
  } | null,
): MergeLinkRow | null {
  if (!row) return null;
  const pointer =
    row.merged_into_user_id !== null
      ? row.merged_into_user_id
      : row.merged_into_user_id_raw !== null &&
          row.merged_into_user_id_raw !== undefined
        ? row.merged_into_user_id_raw
        : undefined;
  return {
    _id: new Types.ObjectId(row.id),
    ...(pointer !== undefined ? { merged_into_user_id: pointer } : {}),
  };
}
