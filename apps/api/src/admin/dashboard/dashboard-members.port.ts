/**
 * DashboardMembersPort: the data-access port of the admin dashboard's member
 * reads (#6402 Part 10). `DashboardService` counts members and MyCashback
 * accounts, reads the insights page's member mix and reads the growth block's
 * activity only through it. `MongoDashboardMembersAdapter` is the MongoDB
 * side, and every adapter runs `dashboard-members.port.contract.ts`. Nothing
 * here writes.
 *
 * Every method is a read the service sent before the move, call for call, so
 * two methods can hold the same read where the service sent it twice (the
 * stats and insights member counts; this period's and the period before's new
 * members). Members and MyCashback accounts belong to `user`; the growth
 * block also reads deeplinks (`involve`), conversions and withdrawals
 * (`withdraw`) and points (`point`), as the service did before the move
 * (#6402 question 2, option A).
 *
 * Markets: `'all'` reads every member. A list of markets reads a member whose
 * `market` is one of them, and, when the home market (`TH`) is in the list, a
 * member with no market or a null one. An empty list reads no member (the
 * service refuses one first). MyCashback accounts and the growth block have
 * no market and are never narrowed.
 *
 * A join date is a stored date: a member whose `createdAt` is missing, null or
 * not a date is never in a time window, before or after a date.
 *
 * Timing: every method but `growthActivity` only builds its read, and the read
 * is sent when the caller awaits it, as the store's own query was. A read that
 * cannot even be built throws at once, so the list of reads the service builds
 * stops there and sends none of them. `growthActivity` is one read of its own
 * and rejects instead.
 *
 * No method returns a store type: counts are numbers, and a member id crosses
 * as text (a store id as its 24 hex characters). A store failure rejects: no
 * method answers a zero, an empty list or a missing growth block for a
 * database that is down. No method logs.
 */
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type { GrowthTruthWindows } from './growth-truth';

/** A window of time, both ends kept. */
export type DashboardTimeWindow = { from: Date; to: Date };

/** One group of the member mix: its key as text, and its member count. */
export type MemberMixGroup = { _id: string; users: number };

/**
 * The insights page's member mix, over the members of the admin's markets:
 *
 * - `timeSeries`: the members who joined in the window, per Bangkok day
 *   (`YYYY-MM-DD`), the earliest day first;
 * - `providers`: every member per sign-in provider, in lower case (a missing,
 *   null or unreadable provider is `''`), the largest group first and then
 *   by key, at most 8 groups;
 * - `countries`: every member per `country` as stored (missing, null or
 *   unreadable is `''`), in the same order and with the same cap.
 */
export type MemberMix = {
  timeSeries: MemberMixGroup[];
  providers: MemberMixGroup[];
  countries: MemberMixGroup[];
};

/** A member id as text, or null where the record holds a null one. */
export type MemberIdText = string | null;

/**
 * The members active in a window: the member ids of the deeplinks minted or
 * clicked in it, the conversions in it whose member id is a store id, and the
 * points and withdrawals written in it. One list per record, in that order,
 * each holding every id once, in no promised order.
 */
export type ActiveMemberIds = [
  links: MemberIdText[],
  conversions: MemberIdText[],
  points: MemberIdText[],
  withdrawals: MemberIdText[],
];

/**
 * The members who shopped in a window: the member ids of the deeplinks clicked
 * in it, and of its conversions whose member id is a store id, leaving out a
 * quest's reward (`quest_synthetic_reward: true`, or the offer name
 * `reward_conversion_quest`). One list per record, each id once, in no
 * promised order.
 */
export type ShopperMemberIds = [
  links: MemberIdText[],
  conversions: MemberIdText[],
];

/** What the growth block is built from (see `growth-truth.ts`). */
export type DashboardGrowthActivity = {
  /** The members whose account is not disabled (`disabled` is not `true`). */
  registeredMembers: number;
  /** The members who joined in `d30Cohort`, its end left out, as text. */
  cohortMemberIds: string[];
  /** The members active in `trailing30d`. */
  activeMemberIds30d: ActiveMemberIds;
  /** The members who shopped in `trailing30d`. */
  shopperMemberIds30d: ShopperMemberIds;
  /** The members active in `last7d`. */
  activeMemberIds7d: ActiveMemberIds;
};

export abstract class DashboardMembersPort {
  /** `GET /admin/dashboard/stats`: the members of `countrySet`. */
  abstract countMembers(countrySet: AdminCountrySet): Promise<number>;

  /** `GET /admin/dashboard/stats`: every MyCashback account. */
  abstract countMyCashbackAccounts(): Promise<number>;

  /** The insights page's member total: the same members as `countMembers`. */
  abstract countMembersForInsights(
    countrySet: AdminCountrySet,
  ): Promise<number>;

  /** The insights page's account total: every MyCashback account. */
  abstract countMyCashbackAccountsForInsights(): Promise<number>;

  /** The members of `countrySet` who joined at `at` or before. */
  abstract countMembersJoinedBy(
    at: Date,
    countrySet: AdminCountrySet,
  ): Promise<number>;

  /** The MyCashback accounts made at `at` or before. */
  abstract countMyCashbackAccountsJoinedBy(at: Date): Promise<number>;

  /** The members of `countrySet` who joined in `window`. */
  abstract countMembersJoinedIn(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<number>;

  /** The MyCashback accounts made in `window`. */
  abstract countMyCashbackAccountsJoinedIn(
    window: DashboardTimeWindow,
  ): Promise<number>;

  /** The members of `countrySet` whose join date is missing or null. */
  abstract countMembersWithNoJoinDate(
    countrySet: AdminCountrySet,
  ): Promise<number>;

  /** The members of `countrySet` who joined after `at` (a join date to come). */
  abstract countMembersJoinedAfter(
    at: Date,
    countrySet: AdminCountrySet,
  ): Promise<number>;

  /**
   * The member mix of `countrySet`, with `window` for its days, as a list of
   * one document (the store's own answer).
   */
  abstract memberMix(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<MemberMix[]>;

  /**
   * The members of `countrySet` who joined in `window`, the period before
   * the one asked for (#3680): the same read as `countMembersJoinedIn`.
   */
  abstract countMembersJoinedInPeriodBefore(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<number>;

  /**
   * The growth block's reads, over every market. Rejects when any of them
   * fails, a read that cannot be built included.
   */
  abstract growthActivity(
    windows: GrowthTruthWindows,
  ): Promise<DashboardGrowthActivity>;
}
