/**
 * AdminMyCashbackUsersPort: the data-access port of the MyCashback-user
 * methods of the root file `admin/admin.service.ts` (#6402 Part 12):
 * `updateUser` (the member it checks), `getMyCashBackUser` (the account and
 * the market of the member who links it), `listMyCashbackUsers` (a page of
 * accounts, its total, the linked accounts and the page's link stamps),
 * `myCashbackUsersSummary` (the bounded frame counts and linked accounts) and
 * `myCashbackUsersMatchedIds` (the bounded ids a search matched).
 * `AdminService` makes these reads only through it, and
 * `MongoAdminMyCashbackUsersAdapter` is the MongoDB side; every adapter runs
 * `admin-mycashback-users.port.contract.ts`.
 *
 * Each method is one read the service sent before the move, call for call,
 * and nothing here writes. The accounts (`usermycashbacks`) and the members
 * (`users`) belong to the user module; the admin service reads them here as
 * it did before the move (#6402 question 2, option A). Who may read, every
 * refusal and its order, the head-office checks, the early answers, the
 * trim and the cut of the search and the link stamps are decided in the
 * service and are not changed here.
 *
 * Rows are plain objects (no document methods), with each value as the
 * store keeps it: an id stays the store's id (an ObjectId on MongoDB), a
 * date a date, a value of another type than the schema names stays as it
 * is, and a field the row lacks stays absent (no default). An id given to
 * the port is text.
 *
 * Failures: a store failure rejects with the store's own error; no method
 * answers null, an empty list or a zero for a database that is down, and a
 * read with a time limit that passes it rejects. No method throws at once,
 * and none logs.
 */

/** A stored row: plain, every field the read answers, each value as the store keeps it. */
export type MyCashbackStoredRow = { readonly _id: unknown } & Readonly<
  Record<string, unknown>
>;

/** A stored member: every field as stored, among them the three `updateUser` checks. */
export type MyCashbackMemberRow = MyCashbackStoredRow & {
  readonly market?: unknown;
  readonly email?: unknown;
  readonly mobile?: unknown;
};

/** The member who links an account, read as its id and market only. */
export type MyCashbackLinkOwnerRow = {
  readonly _id: unknown;
  readonly market?: unknown;
};

/** A member read as its id and whole link list only. */
export type MyCashbackLinkingMemberRow = {
  readonly _id: unknown;
  readonly mycashback_linked_ids?: unknown;
};

/**
 * The accounts a list, a count or the matched ids read, as the service
 * decided them from the request. An account matches when it meets every
 * part that is set:
 * - `search` (the service trimmed it and cut it at 100 characters; empty
 *   searches nothing): the account's email, phone number, buyer id, first
 *   name or last name holds the search as written, in any case (each
 *   character as itself, never as a pattern); and, when the search is
 *   exactly 24 hexadecimal characters in either case, also the account with
 *   that id and every account whose publisher id is that id;
 * - `status`: `'active'` is an account that is not banned (one with no ban
 *   stored counts as active), `'banned'` one that is, `'linked'` one whose
 *   id is in `linkedIds` and `'unlinked'` one whose id is not; with no
 *   `linkedIds`, `'linked'` matches no account and `'unlinked'` every
 *   account. Any other value sets nothing;
 * - `bannedFilter`: `'active'` and `'banned'` as for `status`, in its place
 *   when both name a ban; any other value sets nothing.
 */
export type MyCashbackUsersCriteria = {
  readonly search: string;
  readonly status: string;
  readonly bannedFilter: string;
  /** The ids of the accounts some member links to, as text. */
  readonly linkedIds?: readonly string[];
};

/** A page of a list: `skip` accounts passed, then at most `limit` answered. */
export type MyCashbackUsersPage = {
  readonly skip: number;
  readonly limit: number;
};

/** The order of a plain list: by name, or the newest first. */
export type MyCashbackUsersListSort = 'name' | 'newest';

export abstract class AdminMyCashbackUsersPort {
  /**
   * The member (`users`) with this id, every stored field as stored, or
   * null when no member has it (`updateUser`). The id is 24 hexadecimal
   * characters.
   */
  abstract findMemberById(
    memberId: string,
  ): Promise<MyCashbackMemberRow | null>;

  /**
   * The account with this id, every stored field but `withdrawalPassword`,
   * or null when no account has it (`getMyCashBackUser`). The buyer token
   * stays in: the service builds its preview from it and drops it. The id
   * is 24 hexadecimal characters, in either case.
   */
  abstract findMyCashbackUserById(
    mycashbackId: string,
  ): Promise<MyCashbackStoredRow | null>;

  /**
   * The member whose link list holds this account id, read as its id and
   * market only (the market as stored, absent when the member stores none),
   * or null when no member links the account (`getMyCashBackUser` for a
   * scope that is not head office). A text that cannot be an id answers
   * null at once, without a read.
   */
  abstract findLinkOwnerMarket(
    mycashbackId: string,
  ): Promise<MyCashbackLinkOwnerRow | null>;

  /**
   * The accounts the criteria match, the highest balance total first: the
   * sum of the amounts of every balance entry whatever its currency (no
   * conversion), a missing list or amount counting as 0; the newest first
   * between equal totals. Each account is every stored field but
   * `withdrawalPassword` and `buyerToken` (`listMyCashbackUsers`, sorted by
   * balance).
   */
  abstract listMyCashbackUsersByBalance(
    criteria: MyCashbackUsersCriteria,
    page: MyCashbackUsersPage,
  ): Promise<MyCashbackStoredRow[]>;

  /**
   * The accounts the criteria match, in the sort's order: `'name'` by first
   * name, then last name, then email, each rising; `'newest'` the newest
   * first. Each account is every stored field but `withdrawalPassword` and
   * `buyerToken` (`listMyCashbackUsers`, sorted by name or newest).
   */
  abstract listMyCashbackUsers(
    criteria: MyCashbackUsersCriteria,
    sort: MyCashbackUsersListSort,
    page: MyCashbackUsersPage,
  ): Promise<MyCashbackStoredRow[]>;

  /** How many accounts the criteria match, with no time limit (the list's total). */
  abstract countMyCashbackUsers(
    criteria: MyCashbackUsersCriteria,
  ): Promise<number>;

  /**
   * How many accounts the criteria match, with a time limit: a count that
   * passes `maxTimeMS` rejects (`myCashbackUsersSummary`'s frame counts).
   */
  abstract countMyCashbackUsersWithin(
    criteria: MyCashbackUsersCriteria,
    maxTimeMS: number,
  ): Promise<number>;

  /**
   * Every distinct value of the members' link lists, each as its text, a
   * null or missing value left out, in no set order (the linked accounts of
   * the list's `linked` and `unlinked` filters and of the frame counts).
   * Values are as stored: a text that is no id is answered too, and the
   * service keeps only the ids. With `maxTimeMS` a read that passes it
   * rejects; without it, the read has no time limit.
   */
  abstract listLinkedMyCashbackIds(maxTimeMS?: number): Promise<string[]>;

  /**
   * Every member whose link list holds at least one of these account ids,
   * read as its id and its whole link list, as stored, in no set order (the
   * link stamps of a listed page). No ids answer no member.
   */
  abstract findMembersLinkingAny(
    mycashbackIds: readonly string[],
  ): Promise<MyCashbackLinkingMemberRow[]>;

  /**
   * The ids, as text, of the accounts the criteria match, the newest first
   * and the higher id first between two of the same instant, at most
   * `limit`; a read that passes `maxTimeMS` rejects
   * (`myCashbackUsersMatchedIds`).
   */
  abstract listMatchedMyCashbackUserIds(
    criteria: MyCashbackUsersCriteria,
    bounds: { readonly limit: number; readonly maxTimeMS: number },
  ): Promise<string[]>;
}
