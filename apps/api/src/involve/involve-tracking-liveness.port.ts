import type { ClientSession, Types } from 'mongoose';

import type {
  InvolveTrackingLivenessRunKind,
  InvolveTrackingLivenessRunStatus,
} from './schemas/involve-tracking-liveness-run.schema';

/**
 * Admin tracking-liveness port of the data-access layer (#6398 Part 4 PR B).
 * Offer catalogue rows and `involve_tracking_liveness_runs` job rows go
 * through it. `MongoInvolveTrackingLivenessAdapter` is the MongoDB side;
 * every adapter runs `involve-tracking-liveness.port.contract.ts`.
 *
 * HTTP probes and Involve feed loads stay in the service. A store read or
 * write that fails throws.
 */

export type OfferUpdateResult = {
  matchedCount?: number;
  n?: number;
  modifiedCount?: number;
};

export type TrackingLivenessRunRow = Record<string, unknown> & {
  _id: Types.ObjectId;
  kind: InvolveTrackingLivenessRunKind;
  status: InvolveTrackingLivenessRunStatus;
  started_at?: Date | null;
  actor_type: 'admin' | 'system';
  actor_id?: string;
  actor_label?: string;
  country_set: 'all' | string[];
};

export abstract class InvolveTrackingLivenessPort {
  /** Creates run-collection indexes at boot; a failure is stored for `ensureRunIndexesOrThrow`. */
  abstract startRunIndexSetup(): Promise<void>;

  /** Rejects when `startRunIndexSetup` failed. */
  abstract ensureRunIndexesOrThrow(): Promise<void>;

  abstract countCatalogOffers(filter: Record<string, unknown>): Promise<number>;

  abstract listHealthPage(
    filter: Record<string, unknown>,
    page: number,
    limit: number,
  ): Promise<Record<string, unknown>[]>;

  abstract findOfferById(
    id: Types.ObjectId,
  ): Promise<Record<string, unknown> | null>;

  abstract findRunById(
    runId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null>;

  abstract patchOfferById(
    offerId: Types.ObjectId,
    $set: Record<string, unknown>,
  ): Promise<void>;

  abstract offerUpdateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { session?: ClientSession },
  ): Promise<OfferUpdateResult>;

  abstract findOffersForProbe(
    filter: Record<string, unknown>,
    select: string,
  ): Promise<Record<string, unknown>[]>;

  abstract claimNextQueuedRun(
    now: Date,
  ): Promise<TrackingLivenessRunRow | null>;

  abstract patchRunById(
    runId: Types.ObjectId,
    $set: Record<string, unknown>,
  ): Promise<void>;

  abstract createQueuedRun(
    doc: Record<string, unknown>,
  ): Promise<TrackingLivenessRunRow>;

  abstract findInflightRun(
    kind: InvolveTrackingLivenessRunKind,
  ): Promise<Record<string, unknown> | null>;

  abstract reapStaleRuns(
    filter: Record<string, unknown>,
    $set: Record<string, unknown>,
  ): Promise<void>;

  abstract groupHopClassCounts(
    filter: Record<string, unknown>,
  ): Promise<Array<{ _id: string | null; count: number }>>;

  abstract findLastSucceededCatalogProbe(): Promise<Record<
    string,
    unknown
  > | null>;

  /** Persist: non-paused hop — hop fields only. */
  abstract persistHopFieldsOnly(
    offerId: Types.ObjectId,
    hopFields: Record<string, unknown>,
  ): Promise<void>;

  /** Persist: paused hop — first hide attempt on a customer-live row. */
  abstract tryHideLiveOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult>;

  /** Persist: paused hop — hide when still not marked unavailable. */
  abstract tryHideNotYetUnavailableOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult>;

  /** Persist: paused hop — hide when skip_auto_hide is not set. */
  abstract tryHideWhenAutoHideAllowed(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
  ): Promise<OfferUpdateResult>;

  /** Persist: paused hop failed hide — hop fields only. */
  abstract persistHopFieldsFallback(
    offerId: Types.ObjectId,
    hopFields: Record<string, unknown>,
  ): Promise<void>;
}
