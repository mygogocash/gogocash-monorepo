import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/**
 * First-hop class for an Involve tracking URL.
 *
 * Feed membership is not click-liveness. Involve can still list a campaign
 * while the tracking hop renders "{offer} is not available - Special Offer
 * for You!" and never reaches the merchant (GGC-279). Identity remaps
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

const INVOLVE_TRACKING_HOSTS = new Set([
  'invl.me',
  'invl.app',
  'invol.co',
  'involve.asia',
]);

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
