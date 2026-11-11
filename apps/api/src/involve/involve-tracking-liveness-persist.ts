import mongoose from 'mongoose';
import type { Model, Types } from 'mongoose';

import { unavailableAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import {
  auditCatalogueVisibility,
  partnerHiddenFields,
  type CatalogueActivityWriter,
} from 'src/affiliate/catalogue-visibility';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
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
  /** #3112 S1: this probe hid a row that was not hidden before. */
  newlyHidden?: boolean;
  observation: InvolveTrackingHopObservation;
};

function hideMatched(result: { matchedCount?: number; n?: number }): boolean {
  return (result.matchedCount ?? result.n ?? 0) > 0;
}

/**
 * Persist hop fields. Hide only on paused_interstitial when skip_auto_hide is
 * not set — the hide predicate, not a JS check, so an override racing the
 * GET still wins.
 *
 * #3112 S1: the hide saves why (`link_paused`), who and when, but only on a
 * row that was not hidden already, so an older hide keeps its own reason and
 * date. That is the first write; a row already hidden falls through to the
 * hide exactly as before. A system probe that hides a row also appends one
 * audit row (`activity`); an admin probe is audited by its caller.
 *
 * #4108 N1: the first write hides only a row that is customer-live when it
 * lands (`ACTIVE_OFFER_FILTER`) and marks it `partner_hidden_was_live: true`.
 * A row still listed but not live gets the second write, marked `false`. The
 * caller does not say whether the row was live: the write decides, so a draft
 * probed by the catalog job is never marked live.
 */
export async function persistHopObservationAndMaybeHide(input: {
  offerModel: Model<Offer>;
  offerId: Types.ObjectId;
  observation: InvolveTrackingHopObservation;
  actor: TrackingLivenessActor;
  now?: Date;
  activity?: CatalogueActivityWriter;
  /** The programme's name, for the audit summary. */
  label?: string;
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

  const hideSet = {
    ...unavailableAffiliateSyncPatch(now),
    ...hopFields,
    tracking_liveness_applied_by_type: input.actor.type,
    tracking_liveness_applied_by_id: input.actor.id,
    tracking_liveness_applied_by_label: input.actor.label,
    tracking_liveness_applied_at: now,
  };
  const liveHide = await input.offerModel.updateOne(
    {
      _id: input.offerId,
      tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
      ...ACTIVE_OFFER_FILTER,
    },
    {
      $set: {
        ...hideSet,
        ...partnerHiddenFields('link_paused', input.actor, now, true),
      },
    },
  );
  const wasLive = hideMatched(liveHide);
  const fresh = wasLive
    ? liveHide
    : await input.offerModel.updateOne(
        {
          _id: input.offerId,
          tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
          partner_availability: mongoose.trusted({ $ne: 'unavailable' }),
        },
        {
          $set: {
            ...hideSet,
            ...partnerHiddenFields('link_paused', input.actor, now, false),
          },
        },
      );
  if (hideMatched(fresh)) {
    if (input.actor.type === 'system') {
      await auditCatalogueVisibility(input.activity, {
        kind: 'hidden',
        reason: 'link_paused',
        actor: input.actor,
        rows: [
          {
            _id: input.offerId,
            name: input.label?.trim() || String(input.offerId),
            live: wasLive,
          },
        ],
        now,
      });
    }
    return {
      hidden: true,
      newlyHidden: true,
      observation: input.observation,
    };
  }

  const hide = await input.offerModel.updateOne(
    {
      _id: input.offerId,
      tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
    },
    { $set: hideSet },
  );
  if (!hideMatched(hide)) {
    await input.offerModel.updateOne(
      { _id: input.offerId },
      { $set: hopFields },
    );
    return { hidden: false, observation: input.observation };
  }
  return { hidden: true, newlyHidden: false, observation: input.observation };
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
