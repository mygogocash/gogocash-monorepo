import { isTrustedImpactTrackingLink } from 'src/affiliate/tracking-link-authority';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/** GOGO HOLDING partner id baked into every My Brands tracking URL. */
export const IMPACT_PARTNER_ACCOUNT_SID = '6999675';

/**
 * Impact click path prefix: `/c/{accountSid}/{adId}/{programId}`.
 * Portal links may carry trailing path segments and/or query params after the
 * campaign id — those are allowed; only the three-id click shape is required.
 */
const IMPACT_CLICK_PATH_PREFIX = new RegExp(
  `^/c/${IMPACT_PARTNER_ACCOUNT_SID}/(\\d+)/(\\d+)(?:/|$)`,
);

/**
 * Impact click URLs are `/c/{accountSid}/{adId}/{programId}` on either a
 * shared hop host or a brand vanity domain (zlvv.net, envato.market, CNAMEs).
 * Portal CSV rows for this account carry that path; trusting it does not
 * widen mint to arbitrary hosts.
 */
export function isImpactAccountClickUrl(url: string): boolean {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return false;
  try {
    const parsed = new URL(safe);
    return IMPACT_CLICK_PATH_PREFIX.test(parsed.pathname);
  } catch {
    return false;
  }
}

/** True when the URL is a trusted Impact hop host or our account click path. */
export function isValidImpactTrackingLink(url: string): boolean {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return false;
  return isTrustedImpactTrackingLink(safe) || isImpactAccountClickUrl(safe);
}

export type ImpactClickPathIds = {
  accountSid: string;
  adId: number;
  programId: number;
};

/**
 * Parse `/c/{accountSid}/{adId}/{programId}` from an Impact tracking URL.
 * Trailing path segments / query strings after the program id are ignored.
 * Returns null when the path is not our account's click shape.
 */
export function parseImpactClickPath(url: string): ImpactClickPathIds | null {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    const match = parsed.pathname.match(IMPACT_CLICK_PATH_PREFIX);
    if (!match) return null;
    const adId = Number.parseInt(match[1]!, 10);
    const programId = Number.parseInt(match[2]!, 10);
    if (!Number.isFinite(adId) || !Number.isFinite(programId)) return null;
    if (adId <= 0 || programId <= 0) return null;
    return {
      accountSid: IMPACT_PARTNER_ACCOUNT_SID,
      adId,
      programId,
    };
  } catch {
    return null;
  }
}
