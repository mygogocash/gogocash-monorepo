import type { AdminV2RewardHistoryStatus } from '@gogocash/contracts';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type { RewardKind } from './reward-record';
import type {
  RewardSummaryPeriods,
  RewardsSummaryFacet,
} from './rewards-summary';

/**
 * #6405 Part 15c: the reads behind `GET /admin/rewards`, its summary and its
 * Given by list (`RewardsService`). Reads only: nothing here writes, and no
 * read runs in a transaction.
 *
 * Every method rejects when the store fails. None answers an empty list,
 * zero, `undefined` or `null` for a store that is down.
 */

/** The filters of one Rewards history page, already checked by the service. */
export type RewardHistoryPageQuery = {
  /**
   * `given` reads wallet credits and reward conversions only. `all` reads both
   * of them and the payouts in `UNPAID_PAYOUT_STATUSES`. Any other status reads
   * only the payouts in that status.
   */
  status: AdminV2RewardHistoryStatus;
  /** 1-based page and its size. */
  page: number;
  limit: number;
  /** The admin's markets. An empty assignment never reaches the port. */
  countrySet: AdminCountrySet;
  /** A member's 24-character id. */
  memberId?: string;
  kind?: RewardKind;
  /** Both ends included: a record's time, or a later payout's pay_at. */
  range?: { from?: Date; to?: Date };
  /** The lower-case 24-character id of the admin who gave it. */
  giverId?: string;
  /**
   * Search text, escaped so that every character matches itself, ignoring
   * case, in the member's username, the member id, the reason or the
   * reference.
   */
  search?: string;
};

/**
 * One page of rows and the number of rows that match in all. A row is a
 * plain object with the fields the list shows (`source` names its shape)
 * and the joined `member` row, when the member exists.
 */
export type RewardHistoryPage = {
  rows: Array<Record<string, unknown>>;
  total: number;
};

/** One admin who gave a reward: the id in lower case and the username. */
export type RewardGiverRow = { id?: unknown; username?: unknown };

export abstract class RewardsReadPort {
  /**
   * This Bangkok year's reward credits and reward conversions of the admin's
   * markets, per currency and type (`kinds`) and the distinct members per
   * currency (`members`), each amount cut to whole minor units before it is
   * added. Stops after `REWARD_SUMMARY_MAX_TIME_MS` and rejects. `undefined`
   * only when the store answers no row.
   */
  abstract rewardsSummary(
    periods: RewardSummaryPeriods,
    countrySet: AdminCountrySet,
  ): Promise<RewardsSummaryFacet | undefined>;

  /**
   * The member with this id, as stored (every field), as a plain row; `null`
   * when no member has it. Read to check the member is in the admin's
   * markets.
   */
  abstract findMemberForScope(
    memberId: string,
  ): Promise<Record<string, unknown> | null>;

  /**
   * One page of the Rewards history in the list's order: `given` newest
   * first by the record's time then id; `scheduled` the next payout first;
   * any other status newest first by the record's time, else pay_at. The
   * geo scope reads the member's market (the home market also matches a
   * member with none), and the search applies after it. Stops after
   * `REWARDS_READ_MAX_TIME_MS` and rejects.
   */
  abstract rewardHistoryPage(
    query: RewardHistoryPageQuery,
  ): Promise<RewardHistoryPage>;

  /**
   * The admins who gave a reward credit or a reward conversion to a member
   * of the admin's markets, once per stored ID string, sorted by username then
   * id, at most 200, only those that still have an account. IDs that differ
   * only in case are grouped separately, so one admin can appear twice, once
   * per spelling. Stops after `REWARDS_READ_MAX_TIME_MS` and rejects.
   */
  abstract rewardGivers(countrySet: AdminCountrySet): Promise<RewardGiverRow[]>;
}
