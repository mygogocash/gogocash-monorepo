/**
 * AdminGoGoPassPort: the data-access port of `admin/gogopass` (#6402
 * Part 9b). `AdminGoGoPassService` reads the store only through it.
 * `MongoAdminGoGoPassAdapter` is the MongoDB side, and every adapter runs
 * `admin-gogopass.port.contract.ts`. Nothing here writes.
 *
 * Every method is a read the service sent before the move, call for call:
 * the member set with its usernames (the summary), one page of it (the
 * members table), one member's membership, the fee waivers used in given
 * benefit months, and the GoGoPass Quest bonus rows of given members. The
 * memberships are the admin module's own. The accounts, the waivers and the
 * points belong to `user`, `withdraw` and `point`, and are read here as they
 * were before the move (#6402 question 2, option A).
 *
 * The member set: a RevenueCat membership (`source` `revenuecat`) for the
 * `gogopass` entitlement in the given environment, whose `provider_status` is
 * one of the contract's five (`ADMIN_V2_GOGOPASS_MEMBER_STATUSES`).
 *
 * No method returns a store type. A member id crosses as text, 24 hex
 * characters in lower case, and the adapter turns the text back into the
 * store's own kind where it filters on it. A row has exactly the fields its
 * caller reads: a field the stored row lacks is absent, one stored as null
 * stays null, and every other value crosses as stored.
 *
 * Every read stops after 5 seconds instead of scanning on, and a read that
 * passes that limit fails like any other. A store failure rejects: no method
 * answers an empty list, a zero or a missing row for a database that is down.
 * No method throws at once (a read that cannot even be built rejects too),
 * and no method logs.
 */
import type { AdminV2GoGoPassMemberStatus } from '@gogocash/contracts';

import type { GoGoPassBenefitEnvironment } from 'src/customer-billing/gogopass-benefits';
import type { AdminCountrySet } from '../scope/admin-geo-scope';

/** A member id as text from a caller: 24 hex characters, in either case. */
export const MEMBER_ID_TEXT = /^[0-9a-f]{24}$/i;

/** One membership as the reads project it. `user_id` is the member's id. */
export type GoGoPassMembershipRow = {
  user_id: string;
  provider_status?: string;
  provider_store?: string;
  start_date?: Date;
  end_date?: Date;
  original_purchase_at?: Date;
  will_renew?: boolean;
};

/**
 * A membership of the member set with its account. `user` holds the account's
 * `username` alone, and is empty when the account has none.
 */
export type GoGoPassMemberRow = GoGoPassMembershipRow & {
  user: { username?: string };
};

/** One page of members, and how many members match on every page. */
export type GoGoPassMembersPage = {
  rows: GoGoPassMemberRow[];
  total: number;
};

/** What the members table asks for. */
export type GoGoPassMembersPageQuery = {
  countrySet: AdminCountrySet;
  environment: GoGoPassBenefitEnvironment;
  /** One of the five statuses, or every one of them when absent. */
  status?: AdminV2GoGoPassMemberStatus;
  /** The text to look for; empty looks for nothing and keeps every member. */
  search: string;
  /** The page, from 1. */
  page: number;
  /** Rows per page, a positive whole number. */
  limit: number;
};

/** A member, and the instant that member's current benefit month started. */
export type GoGoPassBenefitPeriod = {
  user_id: string;
  period_start: Date;
};

/** A withdrawal fee waiver a member used. */
export type GoGoPassWaiverRow = {
  user_id: string;
  /** The fee it took off, in baht. */
  discount_amount?: number;
};

/** One GoGoPass Quest bonus row: points added (`add`) or taken back (`remove`). */
export type GoGoPassBonusPointRow = {
  user_id: string;
  type?: string;
  point?: number;
};

export abstract class AdminGoGoPassPort {
  /**
   * Every membership of the member set in `environment` whose account can be
   * read in `countrySet`, with that account's username, in no promised order.
   * A membership whose account is missing, or erased (`anonymized_at` set),
   * is left out.
   *
   * `'all'` reads every market. A list of markets reads an account whose
   * `market` is one of them; when the home market (`TH`) is in the list, an
   * account with no market, or a null one, is read too. An empty list
   * matches no account (the service never asks with one).
   */
  abstract listMembers(
    countrySet: AdminCountrySet,
    environment: GoGoPassBenefitEnvironment,
  ): Promise<GoGoPassMemberRow[]>;

  /**
   * One page of the same memberships as `listMembers`, narrowed to `status`
   * when one is given and to `search` when it is not empty. Newest
   * `start_date` first, and the lower member id first when two start
   * together. `rows` is page `page` of `limit` rows; `total` counts every
   * membership that matches, whatever the page, and is 0 when none does.
   *
   * `search` matches a username that contains it, case ignored, every
   * character matching itself (no pattern). When `search` is 24 hex
   * characters, in either case, it also matches the member with that id.
   */
  abstract pageMembers(
    query: GoGoPassMembersPageQuery,
  ): Promise<GoGoPassMembersPage>;

  /**
   * The member's membership if it is in the member set of `environment`,
   * else null. `userId` is 24 hex characters in lower case. The account is
   * not read: whether it exists, is erased or is in scope is the caller's
   * check.
   */
  abstract findMembership(
    userId: string,
    environment: GoGoPassBenefitEnvironment,
  ): Promise<GoGoPassMembershipRow | null>;

  /**
   * The withdrawal fee waivers (benefit `withdraw_fee_waiver_v1`, slot 1 or
   * 2) each member used in the benefit month that started at its
   * `period_start`, exactly. A member's waiver in another member's month, or
   * in a month that started at another instant, is not read. In no promised
   * order. An empty list sends no read at all and answers no rows.
   */
  abstract waiverRedemptions(
    periods: readonly GoGoPassBenefitPeriod[],
  ): Promise<GoGoPassWaiverRow[]>;

  /**
   * The GoGoPass Quest bonus rows (action `quest_task_v2_gogopass_bonus`,
   * type `add` or `remove`) of the given members, in no promised order. An
   * empty list sends no read at all and answers no rows.
   */
  abstract bonusPoints(
    userIds: readonly string[],
  ): Promise<GoGoPassBonusPointRow[]>;
}
