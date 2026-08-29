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

/**
 * Involve-owned redirect authorities evidenced by the Involve catalogue and
 * help centre. Both the mint trust check (`isTrustedInvolveTrackingLink`) and
 * the tracking-hop classifier (`involve/involve-tracking-hop.ts`) read this one
 * set, so a host that one accepts the other can never refuse. `invol.co` is the
 * documented tracking domain; `invl.me` and `invl.app` are the shortened redirect
 * forms in GoGoCash's approved inventory; `involve.asia` is the network root.
 *
 * `INVOLVE_TRACKING_HOSTS` is an ops escape hatch layered on top of this set for
 * the mint check; it is not required for the catalogue hosts to be trusted.
 */
export const INVOLVE_TRUSTED_TRACKING_HOSTS = [
  'invol.co',
  'invl.me',
  'invl.app',
  'involve.asia',
] as const;

/** Involve-owned redirect authorities used by API mints and cached Xtra rows. */
export function isTrustedInvolveTrackingLink(
  deeplink: string,
  offerTrackingLink?: unknown,
): boolean {
  return belongsToTrustedTrackingAuthority(deeplink, [
    offerTrackingLink,
    ...INVOLVE_TRUSTED_TRACKING_HOSTS,
    ...configuredTrackingAuthorities(process.env.INVOLVE_TRACKING_HOSTS),
  ]);
}
