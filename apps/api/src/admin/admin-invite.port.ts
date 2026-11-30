/**
 * #6402 Part 17: the store `AdminInviteService` reaches through this port:
 * the admin accounts an invite, an accepted invite and a password reset read
 * and write, the one-time hashed tokens behind invite and reset links, and the
 * per-email invite state (the active token's hash and the delivery lease).
 * For `AdminInviteService`, `MongoAdminInviteAdapter` is the only file that
 * holds the `UserAdmin`, `AdminToken` and `AdminInviteState` models (other
 * admin services still inject `UserAdmin` until their own Parts).
 *
 * Ids cross the port as text (24 hex digits). Dates are the times the service
 * computed; the store keeps them as given. Rows come back plain, with the
 * stored field names and ids as text, and carry only what the service reads.
 * A store failure rejects: no method answers null, false, nothing written or
 * a named result when the store fails. Emails reach the port normalized
 * (trimmed and in lower case).
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AdminGeoScope } from './scope/admin-geo-scope';

/** An admin account as an invite or a reset reads it. */
export type AdminInviteAdminRow = Readonly<{
  /** The admin id, 24 hex digits. */
  _id: string;
  /**
   * The account generation. A row stored without one reads as 0, the
   * schema's default, and so does a row stored with null (only a raw write
   * stores null, and the schema's default never fills it).
   */
  session_version: number;
}>;

/** A new admin account, created from an accepted invite. */
export type NewInvitedAdmin = Readonly<{
  username: string;
  email: string;
  /** The password's hash, never the password. */
  password: string;
  /** Stored as given; absent, the schema's default (`viewer`) is stored. */
  role: string | null | undefined;
  scope: AdminGeoScope;
}>;

/** The id of a row the store created. */
export type AdminInviteCreated = Readonly<{ _id: string }>;

/** The invite state of one email, as stored after the write that answers it. */
export type AdminInviteStateRow = Readonly<{
  email: string;
  /** The hash of the only invite token that may be accepted, or null. */
  activeTokenHash: string | null;
  /** Who holds the delivery lease, or null. */
  leaseOwner: string | null;
  /** When the delivery lease ends, or null. */
  leaseExpiresAt: Date | null;
}>;

/** The answer of a lease taken while another sender still holds it. */
export type AdminInviteLeaseHeld = 'held';

/** A lease attempt for one email. */
export type AdminInviteLeaseRequest = Readonly<{
  email: string;
  leaseOwner: string;
  /** A lease that ends at or before this instant is free. */
  now: Date;
  leaseExpiresAt: Date;
}>;

/** An invite token to store as a candidate. */
export type NewInviteToken = Readonly<{
  email: string;
  role: string;
  scope: AdminGeoScope;
  tokenHash: string;
  expiresAt: Date;
}>;

/** A live invite token, as accepting it reads it. */
export type AdminInviteTokenRow = Readonly<{
  /** The token row's id, 24 hex digits. */
  _id: string;
  email: string;
  /** As stored; undefined when the row has none. */
  role: string | null | undefined;
  /** As stored; undefined when the row has none. */
  scope: unknown;
}>;

/** A reset token to store. */
export type NewResetToken = Readonly<{
  email: string;
  /** The admin id, 24 hex digits. */
  adminId: string;
  sessionVersion: number;
  tokenHash: string;
  expiresAt: Date;
}>;

/** A reset token consumed by a reset, as stored after the write. */
export type AdminResetTokenRow = Readonly<{
  /** The token row's id, 24 hex digits. */
  _id: string;
  email: string;
  /** The admin id, 24 hex digits; undefined when the row has none. */
  adminId: string | undefined;
  /** As stored; undefined when the row has none. */
  sessionVersion: number | undefined;
  usedAt: Date | null;
}>;

/** What the compare-and-set on an account's generation did. */
export type AdminPasswordWrite = Readonly<{
  /** Rows of that id at the presented generation. */
  matchedCount: number;
}>;

export abstract class AdminInvitePort {
  /**
   * The admin whose email equals `email` ignoring case, or null. The
   * password is never read.
   */
  abstract findAdminByEmail(email: string): Promise<AdminInviteAdminRow | null>;

  /**
   * Creates an admin account at generation 0. An email already stored
   * exactly as given is refused: it rejects, and nothing is stored.
   */
  abstract createAdmin(admin: NewInvitedAdmin): Promise<AdminInviteCreated>;

  /**
   * In `tx`, sets the password and moves the account's generation on by one,
   * only while the account of `adminId` is still at `sessionVersion`.
   * Version 0 also matches an account stored with no generation; any other
   * version matches only that exact value. Answers how many accounts
   * matched; the caller judges it. A token no `TransactionPort.run` issued
   * is refused: it rejects, and nothing is written.
   */
  abstract resetAdminPassword(
    write: Readonly<{
      adminId: string;
      sessionVersion: number;
      passwordHash: string;
    }>,
    tx: TransactionToken,
  ): Promise<AdminPasswordWrite>;

  /**
   * Takes the delivery lease of `email` for `leaseOwner` until
   * `leaseExpiresAt`, when it is free: no owner, no end, or an end at or
   * before `now`. With no state row it stores one (no active token). Answers
   * the state as stored after the write, `'held'` when another sender still
   * holds the lease (nothing is written), or null when the store answered no
   * row.
   */
  abstract acquireInviteLease(
    request: AdminInviteLeaseRequest,
  ): Promise<AdminInviteStateRow | AdminInviteLeaseHeld | null>;

  /** Frees the lease of `email`, only while `leaseOwner` still holds it. */
  abstract releaseInviteLease(email: string, leaseOwner: string): Promise<void>;

  /**
   * Makes `tokenHash` the email's active invite and frees the lease, only
   * while `leaseOwner` still holds it. Answers the state as stored after the
   * write, or null, writing nothing, when `leaseOwner` does not hold it:
   * another owner holds it, or the email has no state.
   */
  abstract promoteInviteToken(
    promotion: Readonly<{
      email: string;
      leaseOwner: string;
      tokenHash: string;
    }>,
  ): Promise<AdminInviteStateRow | null>;

  /** The invite state of `email`, or null. */
  abstract findInviteState(email: string): Promise<AdminInviteStateRow | null>;

  /**
   * Stores an unused invite token. A hash already stored is refused: it
   * rejects, and nothing is stored.
   */
  abstract createInviteToken(
    token: NewInviteToken,
  ): Promise<AdminInviteCreated>;

  /** Deletes the token row of this id; none stored is not an error. */
  abstract deleteTokenById(id: string): Promise<void>;

  /**
   * Deletes every invite token of `email` (its case ignored) stored under
   * `tokenHash`. Reset tokens are never deleted here.
   */
  abstract retireInviteTokens(
    retire: Readonly<{ email: string; tokenHash: string }>,
  ): Promise<void>;

  /**
   * The unused invite token stored under `tokenHash` that expires after
   * `now`, or null.
   */
  abstract findLiveInviteToken(
    lookup: Readonly<{ tokenHash: string; now: Date }>,
  ): Promise<AdminInviteTokenRow | null>;

  /** Marks the token row of this id used at `usedAt`. */
  abstract markTokenUsed(
    used: Readonly<{ id: string; usedAt: Date }>,
  ): Promise<void>;

  /**
   * Deletes every reset token of the admin (whatever its email) and every
   * reset token of `email` exactly as given (whatever its admin). Invite
   * tokens are never deleted here.
   */
  abstract clearResetTokens(
    clear: Readonly<{ adminId: string; email: string }>,
  ): Promise<void>;

  /**
   * Stores an unused reset token (no role). A hash already stored is
   * refused: it rejects, and nothing is stored.
   */
  abstract createResetToken(token: NewResetToken): Promise<AdminInviteCreated>;

  /**
   * In `tx`, marks used at `usedAt` the unused reset token of `email` exactly
   * as given, stored under `tokenHash`, that expires after `notExpiredAt`.
   * Answers it as stored after the write, or null (nothing is written). A
   * token no `TransactionPort.run` issued is refused: it rejects, and
   * nothing is written.
   */
  abstract consumeResetToken(
    consume: Readonly<{
      tokenHash: string;
      email: string;
      notExpiredAt: Date;
      usedAt: Date;
    }>,
    tx: TransactionToken,
  ): Promise<AdminResetTokenRow | null>;
}
