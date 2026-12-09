import type { Types } from 'mongoose';
import type { Quest } from 'src/point/schemas/quest.schema';

import type { ReferralEarningsRow } from './quest-referral-earnings';

/**
 * The quest the referral earnings read reports on, lean: every stored field as
 * stored, each task's `offer` replaced by the offer's `_id`, `countries_iso`
 * and `countries` (or null when that offer is gone).
 */
export type QuestReferralEarningsQuest = Quest & {
  _id: Types.ObjectId;
  tasks?: Array<Record<string, unknown>>;
};

/** A member's name row: `_id` and `username`, as stored. */
export type QuestReferralEarningsUsername = {
  _id: unknown;
  username?: unknown;
};

/**
 * #6403 Part 9c: the reads of the admin referral earnings report
 * (`QuestReferralEarningsService`). Read only; nothing here writes. Every
 * read is lean, so a stored value keeps its stored type, and a store error
 * rejects (never an empty answer).
 */
export abstract class QuestReferralEarningsPort {
  /**
   * The quest stored under `questId`, with each task's offer populated with
   * `countries_iso` and `countries` only, or null when no quest has that id.
   */
  abstract questWithTaskOffers(
    questId: Types.ObjectId,
  ): Promise<QuestReferralEarningsQuest | null>;

  /**
   * At most `limit` progress rows of the quest's friend-referral task
   * (`quest_id` the ObjectId `questId`, `task_type` `friend_referral`), each
   * with `_id` and the seven fields the report reads. No sort: the store's
   * order.
   */
  abstract friendReferralRows(
    questId: Types.ObjectId,
    limit: number,
  ): Promise<ReferralEarningsRow[]>;

  /**
   * The `_id` and `username` of each member whose `_id` is in `userIds`. An
   * id with no member answers no row; an empty list answers an empty list.
   */
  abstract usernames(
    userIds: Types.ObjectId[],
  ): Promise<QuestReferralEarningsUsername[]>;

  /**
   * How many members were referred (`referred_by` stored, not null and not
   * empty text), joined from `from` to `to` inclusive (`createdAt`), and have
   * no `verified_phone_e164` stored.
   */
  abstract countAwaitingPhone(from: Date, to: Date): Promise<number>;
}
