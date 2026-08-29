import axios from 'axios';
import { INVOLVE_TRUSTED_TRACKING_HOSTS } from 'src/affiliate/tracking-link-authority';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/**
 * First-hop class for an Involve tracking URL.
 *
 * Feed membership is not click-liveness. Involve can still list a campaign
 * while the tracking hop renders "{offer} is not available - Special Offer
 * for You!" and never reaches the merchant. Identity remaps
 * (`previous_offer_id`) are a different class — those stay on the brand card.
 */

export type InvolveTrackingHopClass =
  'merchant' | 'paused_interstitial' | 'identity_remap' | 'unknown';

export type InvolveTrackingHopInput = {
  status: number;
  location?: string | null;
  finalUrl?: string | null;
  body?: string | null;
};

const INVOLVE_TRACKING_HOSTS = new Set<string>(INVOLVE_TRUSTED_TRACKING_HOSTS);

const PAUSED_INTERSTITIAL = /is not available\s*-\s*special offer for you/i;

function hostnameOf(value: unknown): string | null {
  const safe = safeTrackingUrlOrNull(value);
  if (!safe) return null;
  try {
    return new URL(safe).hostname.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

function isInvolveTrackingHost(host: string | null): boolean {
  if (!host) return false;
  if (INVOLVE_TRACKING_HOSTS.has(host)) return true;
  return [...INVOLVE_TRACKING_HOSTS].some((root) => host.endsWith(`.${root}`));
}

function titleText(body: string): string {
  const match = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}

function hasPreviousOfferId(value: unknown): boolean {
  const safe = safeTrackingUrlOrNull(value);
  if (!safe) return false;
  try {
    return new URL(safe).searchParams.has('previous_offer_id');
  } catch {
    return false;
  }
}

export function classifyInvolveTrackingHop(
  input: InvolveTrackingHopInput,
): InvolveTrackingHopClass {
  const location = input.location?.trim() || null;
  const finalUrl = input.finalUrl?.trim() || null;
  const hopUrl = location || finalUrl;
  const hopHost = hostnameOf(hopUrl);

  if (input.status >= 300 && input.status < 400) {
    if (hasPreviousOfferId(hopUrl) && isInvolveTrackingHost(hopHost)) {
      return 'identity_remap';
    }
    if (hopHost && !isInvolveTrackingHost(hopHost)) {
      return 'merchant';
    }
    return 'unknown';
  }

  if (input.status === 200) {
    const body = typeof input.body === 'string' ? input.body : '';
    const sample = `${titleText(body)}\n${body.slice(0, 8000)}`;
    if (PAUSED_INTERSTITIAL.test(sample)) {
      return 'paused_interstitial';
    }
  }

  return 'unknown';
}

export type InvolveTrackingHopObservation = {
  class: InvolveTrackingHopClass;
  status: number | null;
  host: string | null;
  error: string | null;
  remap_previous_offer_id: number | null;
  remap_next_offer_id: number | null;
};

const TRACKING_HOP_PROBE_TIMEOUT_MS = 12_000;
export const TRACKING_HOP_PROBE_CONCURRENCY = 6;

const HOP_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export function isInvolveTrackingUrl(value: unknown): boolean {
  return isInvolveTrackingHost(hostnameOf(value));
}

function finitePositiveId(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function headerString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) {
    return value[0].trim();
  }
  return null;
}

export function remapIdsFromHopUrl(value: unknown): {
  previous: number | null;
  next: number | null;
} {
  const safe = safeTrackingUrlOrNull(value);
  if (!safe) return { previous: null, next: null };
  try {
    const params = new URL(safe).searchParams;
    return {
      previous: finitePositiveId(params.get('previous_offer_id')),
      next: finitePositiveId(params.get('offer_id')),
    };
  } catch {
    return { previous: null, next: null };
  }
}

function observationFromHopInput(
  input: InvolveTrackingHopInput,
): InvolveTrackingHopObservation {
  const hopClass = classifyInvolveTrackingHop(input);
  const hopUrl = input.location?.trim() || input.finalUrl?.trim() || null;
  const remap = remapIdsFromHopUrl(hopUrl);
  return {
    class: hopClass,
    status: Number.isFinite(input.status) ? input.status : null,
    host: hostnameOf(hopUrl),
    error: null,
    remap_previous_offer_id:
      hopClass === 'identity_remap' ? remap.previous : null,
    remap_next_offer_id: hopClass === 'identity_remap' ? remap.next : null,
  };
}

export function trackingHopPersistFields(
  observation: InvolveTrackingHopObservation,
  now = new Date(),
): Record<string, unknown> {
  return {
    tracking_hop_class: observation.class,
    tracking_hop_probed_at: now,
    tracking_hop_status: observation.status,
    tracking_hop_host: observation.host,
    tracking_hop_error: observation.error,
    tracking_hop_remap_previous_offer_id: observation.remap_previous_offer_id,
    tracking_hop_remap_next_offer_id: observation.remap_next_offer_id,
  };
}

function unknownObservation(
  error: string,
  status: number | null = null,
): InvolveTrackingHopObservation {
  return {
    class: 'unknown',
    status,
    host: null,
    error,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
  };
}

export async function probeInvolveTrackingHop(
  url: string,
): Promise<InvolveTrackingHopObservation> {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return unknownObservation('unsafe_url');
  if (!isInvolveTrackingUrl(safe)) {
    return unknownObservation('not_involve_host');
  }
  try {
    const res = await axios.get(safe, {
      timeout: TRACKING_HOP_PROBE_TIMEOUT_MS,
      maxRedirects: 0,
      validateStatus: () => true,
      maxContentLength: 200_000,
      responseType: 'text',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': HOP_USER_AGENT,
      },
    });
    return observationFromHopInput({
      status: res.status,
      location: headerString(res.headers?.location),
      body: typeof res.data === 'string' ? res.data : null,
    });
  } catch (error: unknown) {
    if (axios.isAxiosError(error)) {
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        return unknownObservation('timeout');
      }
      const response = error.response;
      if (response) {
        return observationFromHopInput({
          status: response.status,
          location: headerString(response.headers?.location),
          body: typeof response.data === 'string' ? response.data : null,
        });
      }
      return unknownObservation('network');
    }
    return unknownObservation('network');
  }
}

export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await mapper(items[index]);
      }
    }),
  );
  return results;
}
