/**
 * AdminAccountsPort: the data-access port of the admin accounts (`useradmins`)
 * for `UserAdminService` (the sign-in, the profile, changing one's own
 * password, the register route, and the roster methods no route calls) and
 * for the saver labels of `RejectionReasonsAdminController` (#6402 Part 14).
 * Both make these reads and writes only through it, and
 * `MongoAdminAccountsAdapter` is the MongoDB side; every adapter runs
 * `admin-accounts.port.contract.ts`. The admin auth guard reads the accounts
 * through a port of its own, `AdminGuardAccountsPort` (Part 15: a raw read,
 * provided globally). The Plan moves the roster methods of `admin.service.ts`
 * (Part 19) onto this port later; other admin files still read the accounts
 * themselves until then.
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
 * The labels read is the one lean read: its rows are as stored, with only
 * `_id`, `email` and `username`.
 *
 * The password hash: only `findAdminForSignIn` and `findAdminWithPasswordById`
 * answer it, for the caller's compare. Every other read leaves it out, as the
 * schema's `select: false` does, and so does every write's answer.
 *
 * Ids: an account id reaches the port as the caller had it (the text a token
 * or a request carried), and the store reads it as an id; a value that is not
 * an id's text rejects with the store's cast error before anything is sent.
 *
 * Transactions: `changeAdminPassword` runs only inside `TransactionPort.run`
 * and takes its token; its write commits or aborts with that run.
 *
 * Failures: a store failure rejects; no method answers null, a row, an empty
 * list or a count for a database that is down. A write the schema refuses (a
 * required field missing) and an email another account already holds reject
 * with the store's own error, as before the move. No method logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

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
  abstract createAdmin(fields: object): Promise<AdminAccountRow>;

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
}
