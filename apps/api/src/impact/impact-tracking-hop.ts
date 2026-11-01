import axios from 'axios';
import { impactTrustedTrackingHosts } from 'src/affiliate/tracking-link-authority';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/**
 * #4956: first-hop class for an Impact tracking URL.
 *
 * Same job as Involve / Optimise hop probes: the partner catalogue alone is not
 * click-liveness. A redirect that leaves Impact's own hosts reaches the shop;
 * anything else (a soft-200 interstitial, a stay-on-network hop, a timeout)
 * does not. Impact has no Involve-style `previous_offer_id` remap class.
 */

export type ImpactTrackingHopClass = 'merchant' | 'unknown';

export type ImpactTrackingHopInput = {
  status: number;
  location?: string | null;
  finalUrl?: string | null;
};

export type ImpactTrackingHopObservation = {
  class: ImpactTrackingHopClass;
  status: number | null;
  host: string | null;
  error: string | null;
  /** Always null: Impact has no Involve-style remap hop. */
  remap_previous_offer_id: null;
  remap_next_offer_id: null;
};

const TRACKING_HOP_PROBE_TIMEOUT_MS = 12_000;

const HOP_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function hostnameOf(value: unknown): string | null {
  const safe = safeTrackingUrlOrNull(value);
  if (!safe) return null;
  try {
    return new URL(safe).hostname.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

function isImpactTrackingHost(host: string | null): boolean {
  if (!host) return false;
  const roots = impactTrustedTrackingHosts();
  if (roots.includes(host)) return true;
  return roots.some((root) => host.endsWith(`.${root}`));
}

export function isImpactTrackingUrl(value: unknown): boolean {
  return isImpactTrackingHost(hostnameOf(value));
}

export function classifyImpactTrackingHop(
  input: ImpactTrackingHopInput,
): ImpactTrackingHopClass {
  if (input.status >= 300 && input.status < 400) {
    const hopUrl = input.location?.trim() || input.finalUrl?.trim() || null;
    const hopHost = hostnameOf(hopUrl);
    if (hopHost && !isImpactTrackingHost(hopHost)) {
      return 'merchant';
    }
  }
  return 'unknown';
}

function observationFromHopInput(
  input: ImpactTrackingHopInput,
): ImpactTrackingHopObservation {
  const hopUrl = input.location?.trim() || input.finalUrl?.trim() || null;
  return {
    class: classifyImpactTrackingHop(input),
    status: Number.isFinite(input.status) ? input.status : null,
    host: hostnameOf(hopUrl),
    error: null,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
  };
}

function unknownObservation(
  error: string,
  status: number | null = null,
): ImpactTrackingHopObservation {
  return {
    class: 'unknown',
    status,
    host: null,
    error,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
  };
}

function headerString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) {
    return value[0].trim();
  }
  return null;
}

export async function probeImpactTrackingHop(
  url: string,
): Promise<ImpactTrackingHopObservation> {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return unknownObservation('unsafe_url');
  if (!isImpactTrackingUrl(safe)) {
    return unknownObservation('not_impact_host');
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
        });
      }
      return unknownObservation('network');
    }
    return unknownObservation('network');
  }
}
