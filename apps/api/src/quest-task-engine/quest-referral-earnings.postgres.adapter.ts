import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from '../data-access/postgres/pg-sql';
import type { ReferralEarningsRow } from './quest-referral-earnings';
import {
  QuestReferralEarningsPort,
  type QuestReferralEarningsQuest,
  type QuestReferralEarningsUsername,
} from './quest-referral-earnings.port';

type QuestRow = {
  id: string;
  status: string | null;
  start_date: Date | null;
  end_date: Date | null;
  name: string | null;
  reward_caps_max_referrals_per_user: number | null;
  reward_caps_max_referrals_per_user_kind: string | null;
  reward_caps_max_referrals_per_user_raw: unknown;
  tasks: unknown;
};

type OfferRow = {
  id: string;
  countries_iso: unknown;
  countries: string | null;
};

type ProgressRow = {
  id: string;
  beneficiary_user_id: string | null;
  referee_user_id: string | null;
  progress_scope_key: string | null;
  active_award: boolean | null;
  active_award_kind: string | null;
  active_award_raw: unknown;
  award_epoch: number | null;
  award_epoch_kind: string | null;
  award_epoch_raw: unknown;
  cap_reason: string | null;
  active_awarded_points: string | null;
  active_awarded_points_kind: string | null;
  active_awarded_points_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

type UserUsernameRow = {
  id: string;
  username: string | null;
  username_kind: string | null;
  username_raw: unknown;
};

function decodeRawOrScalar<T>(
  value: T | null,
  kind: string | null,
  raw: unknown,
): unknown {
  if (
    kind === 'raw' ||
    kind === 'string' ||
    kind === 'number' ||
    kind === 'boolean'
  ) {
    return raw;
  }
  return value;
}

function decodeProgressNumber(
  value: string | null,
  kind: string | null,
  raw: unknown,
): unknown {
  if (kind !== null && kind !== undefined) {
    return raw;
  }
  if (value === null || value === undefined) {
    return undefined;
  }
  return Number(value);
}

@Injectable()
export class PostgresQuestReferralEarningsAdapter extends QuestReferralEarningsPort {
  private readonly questsTable;
  private readonly offersTable;
  private readonly progressTable;
  private readonly usersTable;

  constructor(
    private readonly pool: Pool,
    schema?: string,
  ) {
    super();
    this.questsTable = pgTable('quests', schema);
    this.offersTable = pgTable('offers', schema);
    this.progressTable = pgTable('quest_task_progress', schema);
    this.usersTable = pgTable('users', schema);
  }

  async questWithTaskOffers(
    questId: Types.ObjectId,
  ): Promise<QuestReferralEarningsQuest | null> {
    const exec = toPgPoolExecutor(this.pool);
    const questRow = await exec.queryOne<QuestRow>(pgSql`
      SELECT
        id,
        status,
        start_date,
        end_date,
        name,
        reward_caps_max_referrals_per_user,
        reward_caps_max_referrals_per_user_kind,
        reward_caps_max_referrals_per_user_raw,
        tasks
      FROM ${this.questsTable}
      WHERE id = ${questId.toHexString()}
      LIMIT 1
    `);

    if (!questRow) {
      return null;
    }

    const rawTasks = Array.isArray(questRow.tasks)
      ? (questRow.tasks as Array<Record<string, unknown>>)
      : [];

    const offerIds = Array.from(
      new Set(
        rawTasks
          .map((task) => task?.offer)
          .filter(
            (offer): offer is string =>
              typeof offer === 'string' && /^[0-9a-f]{24}$/i.test(offer),
          )
          .map((offer) => offer.toLowerCase()),
      ),
    );

    const offerMap = new Map<string, OfferRow>();
    if (offerIds.length > 0) {
      const offerRows = await exec.query<OfferRow>(pgSql`
        SELECT id, countries_iso, countries
        FROM ${this.offersTable}
        WHERE id = ANY(${offerIds}::text[])
      `);
      for (const offer of offerRows) {
        offerMap.set(offer.id.toLowerCase(), offer);
      }
    }

    const tasks = rawTasks.map((task) => {
      const copy: Record<string, unknown> = { ...task };
      if (
        typeof copy.offer === 'string' &&
        /^[0-9a-f]{24}$/i.test(copy.offer)
      ) {
        const matched = offerMap.get(copy.offer.toLowerCase());
        if (matched) {
          const populated: Record<string, unknown> = {
            _id: new Types.ObjectId(matched.id),
          };
          if (
            matched.countries_iso !== null &&
            matched.countries_iso !== undefined
          ) {
            populated.countries_iso = matched.countries_iso;
          }
          if (matched.countries !== null && matched.countries !== undefined) {
            populated.countries = matched.countries;
          }
          copy.offer = populated;
        } else {
          copy.offer = null;
        }
      }
      return copy;
    });

    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(questRow.id),
    };
    if (questRow.status !== null) out.status = questRow.status;
    if (questRow.start_date !== null) out.start_date = questRow.start_date;
    if (questRow.end_date !== null) out.end_date = questRow.end_date;

    const maxReferrals = decodeRawOrScalar(
      questRow.reward_caps_max_referrals_per_user,
      questRow.reward_caps_max_referrals_per_user_kind,
      questRow.reward_caps_max_referrals_per_user_raw,
    );
    if (maxReferrals !== null && maxReferrals !== undefined) {
      out.reward_caps = { max_referrals_per_user: maxReferrals };
    }

    if (questRow.name !== null) out.name = questRow.name;
    if (questRow.tasks !== null && questRow.tasks !== undefined) {
      out.tasks = tasks;
    }

    return out as unknown as QuestReferralEarningsQuest;
  }

  async friendReferralRows(
    questId: Types.ObjectId,
    limit: number,
  ): Promise<ReferralEarningsRow[]> {
    const exec = toPgPoolExecutor(this.pool);
    const rows = await exec.query<ProgressRow>(pgSql`
      SELECT
        id,
        beneficiary_user_id,
        referee_user_id,
        progress_scope_key,
        active_award,
        active_award_kind,
        active_award_raw,
        award_epoch,
        award_epoch_kind,
        award_epoch_raw,
        cap_reason,
        active_awarded_points::text AS active_awarded_points,
        active_awarded_points_kind,
        active_awarded_points_raw,
        stored_absent_keys,
        stored_null_keys
      FROM ${this.progressTable}
      WHERE quest_id = ${questId.toHexString()}
        AND task_type = 'friend_referral'
        AND COALESCE(extra->>'quest_id_kind', 'objectid') = 'objectid'
      LIMIT ${limit}
    `);

    return rows.map((row) => {
      const absent = new Set(row.stored_absent_keys ?? []);
      const nulls = new Set(row.stored_null_keys ?? []);
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };

      const setField = (key: string, value: unknown) => {
        if (absent.has(key)) return;
        if (nulls.has(key)) {
          out[key] = null;
          return;
        }
        if (value !== null && value !== undefined) {
          out[key] = value;
        }
      };

      setField(
        'beneficiary_user_id',
        row.beneficiary_user_id !== null
          ? new Types.ObjectId(row.beneficiary_user_id)
          : undefined,
      );
      setField(
        'referee_user_id',
        row.referee_user_id !== null
          ? new Types.ObjectId(row.referee_user_id)
          : undefined,
      );
      setField('progress_scope_key', row.progress_scope_key);
      setField(
        'active_award',
        decodeRawOrScalar(
          row.active_award,
          row.active_award_kind,
          row.active_award_raw,
        ),
      );
      setField(
        'award_epoch',
        decodeRawOrScalar(
          row.award_epoch,
          row.award_epoch_kind,
          row.award_epoch_raw,
        ),
      );
      setField('cap_reason', row.cap_reason);
      setField(
        'active_awarded_points',
        decodeProgressNumber(
          row.active_awarded_points,
          row.active_awarded_points_kind,
          row.active_awarded_points_raw,
        ),
      );

      return out as unknown as ReferralEarningsRow;
    });
  }

  async usernames(
    userIds: Types.ObjectId[],
  ): Promise<QuestReferralEarningsUsername[]> {
    if (userIds.length === 0) {
      return [];
    }
    const exec = toPgPoolExecutor(this.pool);
    const ids = userIds.map((id) => id.toHexString());
    const rows = await exec.query<UserUsernameRow>(pgSql`
      SELECT id, username, username_kind, username_raw
      FROM ${this.usersTable}
      WHERE id = ANY(${ids}::text[])
    `);

    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      const decoded = decodeRawOrScalar(
        row.username,
        row.username_kind,
        row.username_raw,
      );
      if (decoded !== null && decoded !== undefined) {
        out.username = decoded;
      }
      return out as unknown as QuestReferralEarningsUsername;
    });
  }

  async countAwaitingPhone(from: Date, to: Date): Promise<number> {
    const exec = toPgPoolExecutor(this.pool);
    const row = await exec.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.usersTable}
      WHERE referred_by IS NOT NULL
        AND referred_by <> ''
        AND created_at >= ${from}
        AND created_at <= ${to}
        AND verified_phone_e164 IS NULL
        AND COALESCE(verified_phone_e164_kind, '') <> 'null'
    `);
    return row?.count ?? 0;
  }
}
