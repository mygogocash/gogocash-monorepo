import { getDomain } from 'tldts';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

function trustedAuthorityHost(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const candidate = value.includes('://') ? value.trim() : `https://${value}`;
  const safe = safeTrackingUrlOrNull(candidate);
  if (!safe) return null;
  const host = new URL(safe).hostname.toLowerCase().replace(/^www\./, '');
  return getDomain(host, { allowPrivateDomains: true }) ? host : null;
}

/**
 * Validate a provider-minted URL against a reviewed provider authority list.
 * Authorities may be full URLs (for the catalog-owned tracking link) or host
 * names (for documented/configured provider redirect domains).
 */
export function belongsToTrustedTrackingAuthority(
  deeplink: string,
  authorities: readonly unknown[],
): boolean {
  const safe = safeTrackingUrlOrNull(deeplink);
  if (!safe) return false;
  const candidateHost = new URL(safe).hostname
    .toLowerCase()
    .replace(/^www\./, '');
  return authorities.some((value) => {
    const authorityHost = trustedAuthorityHost(value);
    return Boolean(
      authorityHost &&
      (candidateHost === authorityHost ||
        candidateHost.endsWith(`.${authorityHost}`)),
    );
  });
}

/** Parse an optional comma-separated ops allowlist without widening on junk. */
export function configuredTrackingAuthorities(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => trustedAuthorityHost(item) !== null);
}

/** Involve-owned redirect authorities used by API mints and cached Xtra rows. */
export function isTrustedInvolveTrackingLink(
  deeplink: string,
  offerTrackingLink?: unknown,
): boolean {
  return belongsToTrustedTrackingAuthority(deeplink, [
    offerTrackingLink,
    // Involve's public help centre documents invol.co tracking links. invl.me
    // is the shortened form already used by GoGoCash's approved inventory.
    'invol.co',
    'invl.me',
    ...configuredTrackingAuthorities(process.env.INVOLVE_TRACKING_HOSTS),
  ]);
}
