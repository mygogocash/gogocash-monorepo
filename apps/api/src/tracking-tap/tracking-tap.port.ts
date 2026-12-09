import type { Types } from 'mongoose';

import type {
  TrackingTapFlow,
  TrackingTapResult,
} from './schemas/tracking-tap.schema';
import type { TapClientPlatform } from './tap-client';
import type { TapRetentionOrder } from './tap-retention';
import type { TapSnapshotSource } from './tap-snapshot';

/**
 * The tracking-tap log, the `tracking_taps` collection, as a port of the
 * data-access layer (#6398 Part 1). `TrackingTapService` records taps and
 * reads a member's recent ones through it, and `TrackingTapMemberDataService`
 * exports and erases a member's rows through it. The dropped-tap counts are a
 * second collection with their own port (`TrackingTapDropCountPort`).
 *
 * Every method throws when the store fails. None answers "nothing" for a
 * failure: the services decide what a failed read or write means to their
 * caller, and the port never decides it for them.
 */

/** One tap row as the service builds it. Optional fields are left out, not null. */
export type NewTrackingTap = {
  readonly _id: Types.ObjectId;
  readonly occurred_at: Date;
  readonly flow: TrackingTapFlow;
  readonly partner: string;
  readonly result: TrackingTapResult;
  /** When the store deletes the row if no order links to it. */
  readonly expires_at: Date;
  readonly user_id?: Types.ObjectId;
  readonly offer_id?: number;
  readonly merchant_id?: number;
  readonly shop_id?: string;
  readonly countries?: string[];
  readonly latency_ms?: number;
  readonly client_platform?: TapClientPlatform;
  readonly client_version?: string;
  readonly failure_code?: string;
  readonly http_status?: number;
  readonly upstream_status?: number;
};

/** A member's taps on one programme through one flow, from `since` on. */
export type MemberTapWindow = {
  readonly userId: Types.ObjectId;
  readonly offerId: number;
  readonly partner: string;
  readonly flow: TrackingTapFlow;
  /** The caller's clock: the oldest `occurred_at` that counts. */
  readonly since: Date;
};

/**
 * The tap fields an order link reads. `result` and `user_id` are as stored,
 * so a legacy row with another type reads as it is and the caller checks it.
 */
export type LinkableTap = TapSnapshotSource & {
  result?: unknown;
  user_id?: unknown;
};

/** A tap's retention fields as stored, unchecked: the caller validates them. */
export type TapRetentionState = {
  orders: unknown;
  hold: unknown;
  version: unknown;
};

/**
 * One compare-and-set of a tap's order list. `version` is the
 * `retention_version` the caller read (`undefined` when the row has none),
 * `expiresAt` is `null` to remove the deadline.
 */
export type TapRetentionWrite = {
  readonly tapId: Types.ObjectId;
  readonly version: number | undefined;
  readonly orders: TapRetentionOrder[];
  readonly hold: boolean;
  readonly expiresAt: Date | null;
};

export abstract class TrackingTapPort {
  /** Appends one tap row exactly as given. A row with the same `_id` is refused (a thrown duplicate). */
  abstract recordTap(row: NewTrackingTap): Promise<void>;

  /**
   * The `_id` of the member's newest successful tap in the window, or `null`
   * when there is none. Reads under a 500 ms time limit.
   */
  abstract latestSuccessfulTapId(window: MemberTapWindow): Promise<unknown>;

  /**
   * The `result` of the member's newest tap in the window, whatever its
   * result, or `null` when there is none. Reads under a 500 ms time limit.
   */
  abstract latestTapResult(window: MemberTapWindow): Promise<unknown>;

  /**
   * The fields an order link reads of one tap, or `null` when no row has this
   * id. `tapId` is the 24-character hex the caller has already checked.
   * Reads under a 500 ms time limit.
   */
  abstract findTapForLink(tapId: string): Promise<LinkableTap | null>;

  /**
   * A tap's retention fields as stored, or `null` when the row is gone.
   * Reads under a 500 ms time limit.
   */
  abstract findRetentionState(
    tapId: Types.ObjectId,
  ): Promise<TapRetentionState | null>;

  /**
   * Writes the order list, the hold flag, the deadline and one version bump,
   * only if the row still has the version the caller read and is not already
   * held (`retention_hold` is not `true`). Answers `'stale'` when no row
   * matched (another write or `holdTap` moved first, the row is already held,
   * or the row is gone) and `'written'` otherwise.
   */
  abstract replaceRetention(
    write: TapRetentionWrite,
  ): Promise<'written' | 'stale'>;

  /**
   * Keeps a tap for good: atomically sets the hold flag and removes the
   * deadline, with no version change (so `retention_version: null` rows still
   * succeed). Does nothing when the row is gone.
   */
  abstract holdTap(tapId: Types.ObjectId): Promise<void>;

  /**
   * The `countries_iso` of one programme's offer in the `offers` collection,
   * as stored and unchecked (the caller validates it), or `null` when no offer
   * matches. `partner` names the offer's source: `involve` also matches an
   * offer stored with no source, any other partner matches its own source
   * only. Reads under a 1.5 second time limit.
   */
  abstract readOfferCountries(
    partner: string,
    offerId: number,
  ): Promise<unknown>;

  /** Every tap row of one member, oldest first, as stored. Empty when there are none. */
  abstract listForMember(
    userId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>>;

  /**
   * Deletes every tap row of one member, whatever its retention, and answers
   * how many were deleted (0 when the member has none).
   */
  abstract deleteAllForMember(userId: Types.ObjectId): Promise<number>;
}
