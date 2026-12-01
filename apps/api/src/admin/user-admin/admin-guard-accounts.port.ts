/**
 * AdminGuardAccountsPort: the one read the admin auth guard
 * (`AuthAdminGuard.canActivate`, `admin/jwt-auth-admin.guard.ts`) makes on
 * every admin request, behind the data-access layer (#6402 Part 15): the
 * stored identity of the admin account a signed access token names.
 * `MongoAdminGuardAccountsAdapter` is the MongoDB side, and every adapter
 * runs `admin-guard-accounts.port.contract.ts`.
 *
 * It is a port of its own beside `AdminAccountsPort` (#6402 Part 14), which
 * reads the same accounts for the sign-in and the profile, for two reasons:
 * - The guard's read is raw. It answers rows as stored, with no schema
 *   default or cast, where every `AdminAccountsPort` read answers through
 *   the schema.
 * - A global module (`AdminGuardAccountsModule`) provides it once for the
 *   30 modules that list the guard. A port with this one read keeps the
 *   admin accounts' writes out of that global scope.
 *
 * The read answers the account's id and the five fields the guard writes
 * over a token's claims (`email`, `username`, `role`, `session_version`,
 * `scope`), exactly as stored, and no other field (not the password hash,
 * not the times):
 * - a field the row lacks stays absent: a legacy row with no generation
 *   answers none, not 0, and one with no role answers none, not `viewer`;
 * - a stored null stays null;
 * - a value of another type keeps its type: a generation stored as text
 *   stays text;
 * - a nested scope comes back whole, with any key it holds.
 * The guard decides everything on what it reads; nothing here does.
 *
 * Every call reads the store: nothing is kept between calls, so a role
 * changed or an account deleted after one request shows on the next.
 *
 * Ids: the guard hands over the subject text it validated (24 hex digits,
 * in either case). The store reads it as an id, so the capitals of an id
 * name the same account. A text that is not an id's text rejects before
 * anything is sent. The id comes back as the store's own (an ObjectId on
 * MongoDB).
 *
 * Failures: a store failure rejects with the store's own error, unchanged.
 * The read never answers null for a store that is down, so the guard keeps
 * refusing the request as unavailable (503) and never as an unknown admin
 * (401). No method logs.
 */

/** The stored identity of an admin account, as the guard's read answers it. */
export type AdminGuardAccountRow = Readonly<{
  /** The store's id (an ObjectId on MongoDB). */
  _id: unknown;
  email?: unknown;
  username?: unknown;
  role?: unknown;
  /** The account generation, as stored: absent, null or another type stays so. */
  session_version?: unknown;
  /** The geo scope, as stored. */
  scope?: unknown;
}>;

export abstract class AdminGuardAccountsPort {
  /**
   * The account of `id` (the subject text of a signed access token): its id
   * and those of `email`, `username`, `role`, `session_version` and `scope`
   * it holds, as stored, and nothing else; or null when no account has that
   * id.
   */
  abstract findAdminForRequest(
    id: string,
  ): Promise<AdminGuardAccountRow | null>;
}
