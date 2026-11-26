/**
 * #6402 Part 16: the admin session store `AdminSessionService` reaches
 * through this port: the admin row a refresh re-reads, the account
 * generation (`session_version`) a revocation advances, and the refresh
 * chains (one per device session) a login starts, a refresh adopts and
 * rotates, and a logout ends. For `AdminSessionService`, `MongoAdminSessionAdapter`
 * is the only file that holds the `UserAdmin` and `AdminRefreshChain` models
 * (other admin services still inject `UserAdmin` until their own Parts).
 *
 * Ids cross the port as text: an admin id is its 24 hex digits, a chain id and
 * a token id (`jti`) are the texts the signed tokens carry. Dates are the
 * times the service computed; the store keeps them as given. Rows come back
 * plain, with the stored field names, ids as text. A store failure rejects: no
 * method answers null, zero or a named result when the store fails. An admin
 * id that is not 24 hex digits rejects too (it is never "no such admin"); the
 * service validates every id first, so only a store whose ids differ sees it.
 */
import type { AdminSessionChannel } from './admin-session.service';

/** The admin a refresh re-reads: what the new tokens carry. */
export type AdminSessionAdminRow = Readonly<{
  /** The admin id, 24 hex digits. */
  _id: string;
  email?: string;
  username?: string;
  role?: string;
  /** The account generation as stored; absent on a row from before it existed. */
  session_version?: number;
}>;

/** A refresh chain as stored: one device session's live token. */
export type AdminRefreshChainRow = Readonly<{
  /** The admin id, 24 hex digits. */
  admin_id: string;
  chain_id: string;
  session_channel: AdminSessionChannel;
  /** The only token id that may be presented next. */
  current_jti: string;
  /** When the chain ended (a reuse or a logout); null while it is live. */
  revoked_at: Date | null;
  /** When the chain expires with its token (the store's TTL anchor). */
  expires_at: Date;
}>;

/** What the compare-and-set on the account generation did. */
export type AdminSessionVersionWrite = Readonly<{
  /** The store confirmed the write. */
  acknowledged: boolean;
  /** Rows of that id at the presented generation. */
  matchedCount: number;
  /** Rows whose generation moved on. */
  modifiedCount: number;
}>;

/** A chain a login starts, or a refresh adopts, for one admin's device. */
export type AdminChainStart = Readonly<{
  adminId: string;
  chainId: string;
  channel: AdminSessionChannel;
  /** The token id the chain's live token carries. */
  currentJti: string;
  expiresAt: Date;
}>;

/** A logout's end of one presented chain. */
export type AdminChainTombstone = Readonly<{
  adminId: string;
  chainId: string;
  channel: AdminSessionChannel;
  /** The presented token id, kept only when the chain was never stored. */
  presentedJti: string;
  /** The presented token's own expiry, kept only when the chain was never stored. */
  expiresAt: Date;
  revokedAt: Date;
}>;

/** One refresh of a chain: rotate it, or end it on a reused token. */
export type AdminChainRotation = Readonly<{
  adminId: string;
  chainId: string;
  channel: AdminSessionChannel;
  presentedJti: string;
  /** The successor's token id and expiry, stored when the presented id is current. */
  nextJti: string;
  nextExpiresAt: Date;
  /** Stored as the chain's end when the presented id is not current. */
  revokedAt: Date;
}>;

/** The answer of an adoption: whether this call stored the chain. */
export type AdminChainAdoption = 'adopted' | 'already_exists';

export abstract class AdminSessionPort {
  /** The admin with this id, or null when there is none. */
  abstract findAdminById(adminId: string): Promise<AdminSessionAdminRow | null>;

  /**
   * Ends the account generation the presented token belongs to: one
   * compare-and-set that moves the admin's `session_version` on by one, only
   * while it still equals `presentedVersion`. Version 0 also matches a row
   * that has no version at all (an admin from before the field existed); any
   * other version matches only that exact value. Answers what the write did;
   * the caller judges it.
   */
  abstract bumpSessionVersion(
    adminId: string,
    presentedVersion: number,
  ): Promise<AdminSessionVersionWrite>;

  /**
   * Stores a new live chain (`revoked_at` null). A chain id that is already
   * stored is refused: it rejects, as any store failure does.
   */
  abstract startChain(chain: AdminChainStart): Promise<void>;

  /**
   * Stores a live chain for a token minted without one, unless a chain of
   * that id is already stored, whoever it belongs to and whatever its state:
   * that row is left as it is. Two adoptions racing for one new id store one
   * row; each answers one of the two results.
   */
  abstract adoptChain(chain: AdminChainStart): Promise<AdminChainAdoption>;

  /**
   * One atomic write that decides both outcomes on the live chain of this
   * id, admin and channel: when `presentedJti` is its current token id, it
   * moves on to `nextJti` and `nextExpiresAt`; otherwise (a reused token) the
   * chain ends at `revokedAt`, its token id and expiry kept. Answers the chain
   * as it was BEFORE the write, so the caller can tell the two apart, or null
   * when no live chain of this id, admin and channel exists (nothing is
   * written then).
   */
  abstract rotateChain(
    rotation: AdminChainRotation,
  ): Promise<AdminRefreshChainRow | null>;

  /**
   * Ends the chain of this id, admin and channel at `revokedAt`, live or
   * not. When none is stored, stores it ended, with the presented token id
   * and expiry (a tombstone, so a token of that chain is never adopted
   * later). A chain id stored for another admin or channel is refused: it
   * rejects, and that row is left as it is.
   */
  abstract revokeChain(tombstone: AdminChainTombstone): Promise<void>;
}
