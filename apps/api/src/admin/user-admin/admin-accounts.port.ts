/**
 * AdminAccountsPort: the data-access port of the admin accounts (`useradmins`)
 * for `UserAdminService` (the sign-in, the profile, changing one's own
 * password, the register route, and the roster methods no route calls) and
 * for the saver labels of `RejectionReasonsAdminController` (#6402 Part 14),
 * and for the roster methods of `AdminService` (list, edit and delete an
 * admin, under the roster lock; #6402 Part 19). They make these reads and
 * writes only through it, and `MongoAdminAccountsAdapter` is the MongoDB
 * side; every adapter runs `admin-accounts.port.contract.ts` and
 * `admin-accounts.roster.contract.ts`. The admin auth guard reads the
 * accounts through a port of its own, `AdminGuardAccountsPort` (Part 15: a
 * raw read, provided globally).
 *
 * Each method is one call the service or the controller sent before the move,
 * call for call. Who may sign in, register or change an account, what a write
 * sets, the password checks and every refusal are decided by the callers and
 * are not changed here.
 *
 * Rows are plain objects (no document methods), with each value as the read
 * gives it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. Every account read and write answers through the schema: a row stored
 * without `role` or `session_version` answers the schema's defaults (`viewer`,
 * 0), a value of another type is cast to its field's type (a generation
 * stored as text answers a number), a stored scope answers its region and
 * country lists (empty when stored without them), a value stored as null
 * stays null, and a field with no default that the row lacks stays absent.
 * The lean reads answer rows as stored, with no default and no cast: the
 * labels read (only `_id`, `email` and `username`), and the roster's page and
 * in-run read (every stored field but the hash).
 *
 * The password hash: only `findAdminForSignIn` and `findAdminWithPasswordById`
 * answer it, for the caller's compare. Every other read leaves it out, as the
 * schema's `select: false` does, and so does every write's answer.
 *
 * Ids: an account id reaches the port as the caller had it (the text a token
 * or a request carried), and the store reads it as an id; a value that is not
 * an id's text rejects with the store's cast error before anything is sent.
 *
 * Transactions: `changeAdminPassword` and the roster's lock, in-run read,
 * count and writes run only inside `TransactionPort.run` and take its token;
 * their reads see the run's own writes, and their writes commit or abort with
 * that run.
 *
 * Failures: a store failure rejects; no method answers null, a row, an empty
 * list or a count for a database that is down. A write the schema refuses (a
 * required field missing) and an email another account already holds reject
 * with the store's own error, as before the move. No method logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AdminCountrySet, AdminGeoScope } from '../scope/admin-geo-scope';

/** An account id as the caller had it: the text a token or a request carried. */
export type AdminAccountId = string | number;

/** An admin account as the schema reads it, without its password hash. */
export type AdminAccountRow = Readonly<{
  /** The store's id (an ObjectId on MongoDB). */
  _id: unknown;
  username?: string;
  email?: string;
  /** `viewer` for a row stored without one; null when stored null. */
  role?: string | null;
  /** The account generation: 0 for a row stored without one; null when stored null. */
  session_version?: number | null;
  /** The geo scope, with its region and country lists. */
  scope?: unknown;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
}>;

/** An account with its password hash, for the two reads that compare it. */
export type AdminAccountWithPasswordRow = AdminAccountRow &
  Readonly<{ password?: string }>;

/** An account as the labels read answers it: as stored, three fields only. */
export type AdminLabelRow = Readonly<{
  _id: unknown;
  email?: unknown;
  username?: unknown;
}>;

/** What a delete did. */
export type AdminAccountDelete = Readonly<{
  acknowledged: boolean;
  deletedCount: number;
}>;

/** A change of one's own password: the new hash, at the generation read. */
export type AdminPasswordChange = Readonly<{
  id: string;
  /** The generation the caller read (0 for none, a stored null, or a value that is not one). */
  sessionVersion: number;
  /** The new password's hash, never the password. */
  passwordHash: string;
}>;

/**
 * The roster list's question (#6402 Part 19): the accounts a viewer of
 * `countrySet` may see, optionally narrowed by `search`.
 * - `'all'` (head office) sees every account; an empty assignment sees none.
 * - A viewer of some countries sees the accounts with no scope kind, the
 *   head-office accounts (a kind that is neither `region` nor `country`), the
 *   country accounts that share one of its countries, and the region accounts
 *   of a region (Southeast Asia, the one region the roster knows) that holds
 *   one of its countries.
 * - `search` matches, as literal text in any letter case, inside the
 *   username or the email.
 */
export type AdminRosterQuery = Readonly<{
  countrySet: AdminCountrySet;
  search?: string;
}>;

/** A page of the roster: how many accounts to pass over, and at most how many to answer. */
export type AdminRosterPage = Readonly<{ skip: number; limit: number }>;

/** An account as stored (a lean read): every field but the password hash. */
export type AdminRosterRow = Readonly<
  Record<string, unknown> & {
    _id: unknown;
    username?: unknown;
    email?: unknown;
    role?: unknown;
    scope?: unknown;
  }
>;

/**
 * The account a roster write may change: its id (24 hex digits, checked by
 * the caller) and the role the caller read in the same run. `undefined`
 * stands for an account stored with no role, a null role or an empty one.
 */
export type AdminRosterTarget = Readonly<{
  id: string;
  role: string | undefined;
}>;

/** What a roster edit sets: the role, the scope, or both. */
export type AdminRosterPatch = Readonly<{
  role?: string;
  scope?: AdminGeoScope;
}>;

export abstract class AdminAccountsPort {
  /**
   * The sign-in read: the account whose email is exactly `email` (case and
   * all), with its password hash, or null.
   */
  abstract findAdminForSignIn(
    email: string,
  ): Promise<AdminAccountWithPasswordRow | null>;

  /** The account whose email is exactly `email`, without its hash, or null. */
  abstract findAdminByEmail(email: string): Promise<AdminAccountRow | null>;

  /**
   * Case-insensitive email lookup used by Cloudflare Access SSO so mixed-case
   * stored emails still match. Returns up to 2 rows so callers can fail closed
   * if ambiguous case variants exist.
   */
  abstract findAdminsByEmailIgnoreCase?(
    email: string,
    tx?: TransactionToken | null,
  ): Promise<AdminAccountRow[]>;

  /** The account of `id`, without its hash, or null. */
  abstract findAdminById(id: AdminAccountId): Promise<AdminAccountRow | null>;

  /** The account of `id` with its password hash, or null. */
  abstract findAdminWithPasswordById(
    id: string,
  ): Promise<AdminAccountWithPasswordRow | null>;

  /** Every account, without hashes, in the order the store keeps them. */
  abstract listAdmins(): Promise<AdminAccountRow[]>;

  /**
   * Stores an account from `fields` as given: the schema keeps the fields it
   * knows, fills its defaults and stamps the times, and its validators run.
   * Answers the account as stored, without its hash. A required field
   * missing, or an email another account holds, rejects and stores nothing.
   */
  abstract createAdmin(
    fields: object,
    tx?: TransactionToken | null,
  ): Promise<AdminAccountRow>;

  /**
   * Sets the fields of `patch` the schema knows (it drops the others) on the
   * account of `id`, and answers the account as stored after the write, or
   * null when no account has that id (nothing is written then).
   */
  abstract updateAdmin(
    id: AdminAccountId,
    patch: object,
  ): Promise<AdminAccountRow | null>;

  /**
   * Sets the display name of the account of `id`, and answers the account as
   * stored after the write, or null when no account has that id.
   */
  abstract renameAdmin(
    id: string,
    username: string,
  ): Promise<AdminAccountRow | null>;

  /** Deletes the account of `id`; answers what the store did (0 or 1 rows). */
  abstract deleteAdmin(id: AdminAccountId): Promise<AdminAccountDelete>;

  /**
   * In `tx`: sets the password hash and moves the account's generation on by
   * one, only while the account of `id` is still at `sessionVersion`.
   * Generation 0 also matches an account stored with no generation (the
   * increment then stores 1); it never matches one stored as null. Any other
   * generation matches only that exact value. Answers how many accounts
   * matched; the caller judges it.
   */
  abstract changeAdminPassword(
    change: AdminPasswordChange,
    tx: TransactionToken,
  ): Promise<Readonly<{ matchedCount: number }>>;

  /**
   * The accounts a saver text names: each text that is an id's text matches
   * the account of that id, and every text matches an account of that email
   * or that username, exactly. Each as stored, with only `_id`, `email` and
   * `username` (a field the row lacks stays absent). No order.
   */
  abstract findAdminLabels(texts: readonly string[]): Promise<AdminLabelRow[]>;
  /**
   * A page of the roster (#6402 Part 19): the accounts `query` names, as
   * stored, in the order the store keeps them, after passing over
   * `page.skip` and at most `page.limit` of them. An empty assignment
   * answers none and asks the store nothing.
   */
  abstract findRosterPage(
    query: AdminRosterQuery,
    page: AdminRosterPage,
  ): Promise<AdminRosterRow[]>;

  /** How many accounts `query` names, every page together (0 for an empty assignment). */
  abstract countRoster(query: AdminRosterQuery): Promise<number>;

  /**
   * In `tx`: takes the roster lock, the one record every roster change
   * writes first, so two changes that could each leave no superadmin never
   * commit side by side: the second waits for, or is re-run after, the
   * first. The record is created on its first take.
   */
  abstract takeRosterLock(tx: TransactionToken): Promise<void>;

  /** In `tx`: the account of `id` (24 hex digits) as stored, without its hash, or null. */
  abstract findRosterAccount(
    id: string,
    tx: TransactionToken,
  ): Promise<AdminRosterRow | null>;

  /** In `tx`: how many accounts are stored with one of `roles`, exactly. */
  abstract countAdminsWithRole(
    roles: readonly string[],
    tx: TransactionToken,
  ): Promise<number>;

  /**
   * In `tx`: sets `patch` on the account of `target`, only while it still
   * holds the role the caller read, and answers it as stored after the
   * write (through the schema, without its hash), or null when no account
   * matches (nothing is written then).
   */
  abstract updateRosterAccount(
    target: AdminRosterTarget,
    patch: AdminRosterPatch,
    tx: TransactionToken,
  ): Promise<AdminAccountRow | null>;

  /**
   * In `tx`: deletes the account of `target`, only while it still holds the
   * role the caller read, and answers it as it was (through the schema,
   * without its hash), or null when no account matches (nothing is deleted
   * then).
   */
  abstract deleteRosterAccount(
    target: AdminRosterTarget,
    tx: TransactionToken,
  ): Promise<AdminAccountRow | null>;
}
