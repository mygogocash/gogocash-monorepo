import type { Model, Types } from 'mongoose';

import { unavailableAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import type { Offer } from 'src/offer/schemas/offer.schema';

import type { InvolveTrackingHopObservation } from './involve-tracking-hop';
import { trackingHopPersistFields } from './involve-tracking-hop';

export type TrackingLivenessActor = {
  type: 'admin' | 'system';
  id: string;
  label: string;
};

export type PersistHopResult = {
  hidden: boolean;
  observation: InvolveTrackingHopObservation;
};

function hideMatched(result: { matchedCount?: number; n?: number }): boolean {
  return (result.matchedCount ?? result.n ?? 0) > 0;
}

/**
 * Persist hop fields. Hide only on paused_interstitial when skip_auto_hide is
 * not set — the hide predicate, not a JS check, so an override racing the
 * GET still wins.
 */
export async function persistHopObservationAndMaybeHide(input: {
  offerModel: Model<Offer>;
  offerId: Types.ObjectId;
  observation: InvolveTrackingHopObservation;
  actor: TrackingLivenessActor;
  now?: Date;
}): Promise<PersistHopResult> {
  const now = input.now ?? new Date();
  const hopFields = trackingHopPersistFields(input.observation, now);
  if (input.observation.class !== 'paused_interstitial') {
    await input.offerModel.updateOne(
      { _id: input.offerId },
      { $set: hopFields },
    );
    return { hidden: false, observation: input.observation };
  }

  const hide = await input.offerModel.updateOne(
    {
      _id: input.offerId,
      tracking_liveness_skip_auto_hide: { $ne: true },
    },
    {
      $set: {
        ...unavailableAffiliateSyncPatch(now),
        ...hopFields,
        tracking_liveness_applied_by_type: input.actor.type,
        tracking_liveness_applied_by_id: input.actor.id,
        tracking_liveness_applied_by_label: input.actor.label,
        tracking_liveness_applied_at: now,
      },
    },
  );
  if (!hideMatched(hide)) {
    await input.offerModel.updateOne(
      { _id: input.offerId },
      { $set: hopFields },
    );
    return { hidden: false, observation: input.observation };
  }
  return { hidden: true, observation: input.observation };
}

export function appliedByFields(
  actor: TrackingLivenessActor,
  now: Date,
): Record<string, unknown> {
  return {
    tracking_liveness_applied_by_type: actor.type,
    tracking_liveness_applied_by_id: actor.id,
    tracking_liveness_applied_by_label: actor.label,
    tracking_liveness_applied_at: now,
  };
}
