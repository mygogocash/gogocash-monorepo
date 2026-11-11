import mongoose from 'mongoose';
import { probeAccesstradeTrackingHop } from 'src/accesstrade/accesstrade-tracking-hop';
import { probeImpactTrackingHop } from 'src/impact/impact-tracking-hop';
import { probeOptimiseTrackingHop } from 'src/optimise/optimise-tracking-hop';

import {
  probeInvolveTrackingHop,
  type InvolveTrackingHopObservation,
} from './involve-tracking-hop';

/**
 * Partner sources whose tracking hops page 42 can classify (#4956).
 * Relink / Involve feed membership stay Involve-only.
 */
export const TRACKING_LIVENESS_SOURCES = [
  'involve',
  'accesstrade',
  'optimise',
  'impact',
] as const;

export type TrackingLivenessSource = (typeof TRACKING_LIVENESS_SOURCES)[number];

export function isTrackingLivenessSource(
  value: unknown,
): value is TrackingLivenessSource {
  return (
    typeof value === 'string' &&
    (TRACKING_LIVENESS_SOURCES as readonly string[]).includes(value)
  );
}

/**
 * Mongo filter for catalog cards that tracking liveness lists and probes.
 * Null source is the legacy Involve default on older rows.
 */
export function trackingLivenessSourceFilter(): Record<string, unknown> {
  return {
    source: mongoose.trusted({ $in: [...TRACKING_LIVENESS_SOURCES, null] }),
  };
}

type PartnerHopObservation = {
  class: 'merchant' | 'unknown';
  status: number | null;
  host: string | null;
  error: string | null;
};

/**
 * Map a non-Involve partner hop onto the Involve persist enum used by the four
 * frames and auto-hide.
 *
 * - `merchant` stays merchant (lands on the shop).
 * - An HTTP answer that did not leave the partner network is a paused
 *   interstitial for members — soft-200 and stay-on-network redirects — so the
 *   same hide path as Involve catches a dead click.
 * - Probe failures (timeout, network, wrong host) stay `unknown` and do not
 *   auto-hide.
 * - Identity remap stays Involve-only.
 */
export function mapPartnerHopToLiveness(
  hop: PartnerHopObservation,
): InvolveTrackingHopObservation {
  if (hop.class === 'merchant') {
    return {
      class: 'merchant',
      status: hop.status,
      host: hop.host,
      error: hop.error,
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    };
  }
  if (hop.error == null && hop.status != null) {
    return {
      class: 'paused_interstitial',
      status: hop.status,
      host: hop.host,
      error: null,
      remap_previous_offer_id: null,
      remap_next_offer_id: null,
    };
  }
  return {
    class: 'unknown',
    status: hop.status,
    host: hop.host,
    error: hop.error,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
  };
}

/**
 * Probe one catalog tracking URL for the offer's partner source (#4956).
 */
export async function probeTrackingLivenessHop(
  source: string | null | undefined,
  url: string,
): Promise<InvolveTrackingHopObservation> {
  const resolved = source ?? 'involve';
  if (resolved === 'involve') {
    return probeInvolveTrackingHop(url);
  }
  if (resolved === 'optimise') {
    return mapPartnerHopToLiveness(await probeOptimiseTrackingHop(url));
  }
  if (resolved === 'accesstrade') {
    return mapPartnerHopToLiveness(await probeAccesstradeTrackingHop(url));
  }
  if (resolved === 'impact') {
    return mapPartnerHopToLiveness(await probeImpactTrackingHop(url));
  }
  return {
    class: 'unknown',
    status: null,
    host: null,
    error: 'unsupported_source',
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
  };
}
