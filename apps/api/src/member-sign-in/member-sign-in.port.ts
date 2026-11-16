import type {
  AdminV2SignInAction,
  AdminV2SignInMethod,
} from '@gogocash/contracts';

/**
 * The member sign-in port of the data-access layer (Neon move, #6399
 * Part 1). The sign-in log's four duties and the retention-index check go
 * through it. `MongoMemberSignInAdapter` is the MongoDB side, and every
 * adapter runs the shared contract in `member-sign-in.port.contract.ts`.
 *
 * Ids cross as 24-character hex strings. The adapter turns them into the
 * store's own id values for the query. No Mongoose document and no BSON
 * value comes back. Writes here run outside a transaction, so none take a
 * token. A store failure throws. `insert` is the one the service catches,
 * because a sign-in must not wait on the log; `purge` is not caught,
 * because erasure retries the account when the delete fails.
 *
 * On MongoDB the retention index is the collection's expiry index. A
 * Postgres adapter has no expiry index: it needs a retention sweep, and it
 * must not report the index present unless that sweep is in place.
 */

/** The row `record` builds. The store adds the row id. */
export type MemberSignInInsert = {
  userId: string;
  at: Date;
  action: AdminV2SignInAction;
  authMethod: AdminV2SignInMethod;
  ip: string;
  ipTrusted: boolean;
  platform: string | null;
  appVersion: string | null;
  userAgent: string | null;
  expiresAt: Date;
};

/**
 * One admin page, after the service has clamped the page and the limit and
 * normalised the IP prefix (lower case, and `::ffff:` removed before a digit).
 */
export type MemberSignInPageQuery = {
  userId: string;
  /** Included. */
  start?: Date;
  /** Excluded. */
  endExclusive?: Date;
  ipPrefix?: string;
  skip: number;
  limit: number;
};

/** One stored sign-in as a plain row. The admin page has no `user_agent`. */
export type MemberSignInReadRow = {
  at: Date;
  action: AdminV2SignInAction;
  auth_method: AdminV2SignInMethod;
  ip: string;
  ip_trusted: boolean;
  platform: string | null;
  app_version: string | null;
  user_agent?: string | null;
};

export type MemberSignInPageResult = {
  rows: MemberSignInReadRow[];
  total: number;
};

export abstract class MemberSignInPort {
  /**
   * Inserts one sign-in row. Throws when the store refuses the write. The
   * service catches that throw; this method does not.
   */
  abstract insert(row: MemberSignInInsert): Promise<void>;

  /**
   * One member's rows, newest `at` first, and a higher row id first when
   * `at` ties. `skip` and `limit` slice the rows. `total` counts the same
   * filter and ignores `skip` and `limit`. An IP prefix matches the start
   * of the stored IP only: it is anchored, a dot is a dot, and case does
   * not matter. A date range includes `start` and excludes `endExclusive`.
   * The rows have no user agent, no row id, no member id and no expiry.
   * Throws when the store cannot be read, and does not answer an empty page
   * for that.
   */
  abstract page(query: MemberSignInPageQuery): Promise<MemberSignInPageResult>;

  /**
   * Every row of the member, oldest `at` first, and a lower row id first
   * when `at` ties. The rows carry the user agent and no row id, member id
   * or expiry. Throws when the store cannot be read, and does not answer an
   * empty list for that.
   */
  abstract gather(userId: string): Promise<MemberSignInReadRow[]>;

  /**
   * Deletes every row of the member and no other member's rows. Answers how
   * many were deleted. Zero is a real answer when the member has none.
   * Throws when the store refuses the delete, and does not answer zero for
   * that.
   */
  abstract purge(userId: string): Promise<number>;

  /**
   * True when the retention index is present. On MongoDB that is
   * `ttl_member_sign_in_event` after the model's `init()`. Throws when the
   * index list cannot be read, and does not answer false for that. A
   * Postgres adapter answers true only when its retention sweep is in place.
   */
  abstract retentionIndexPresent(): Promise<boolean>;
}
