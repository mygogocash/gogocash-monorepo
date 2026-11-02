import { PARTNER_TRACKING_HOSTS } from '@gogocash/contracts';
import { getDomain } from 'tldts';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/**
 * The host in the one form both sides of the authority check compare: lower
 * case, no `www.`, and no trailing dot (`atth.me.` names `atth.me`).
 */
function comparableHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

function trustedAuthorityHost(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const candidate = value.includes('://') ? value.trim() : `https://${value}`;
  const safe = safeTrackingUrlOrNull(candidate);
  if (!safe) return null;
  const host = comparableHost(new URL(safe).hostname);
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
  const candidateHost = comparableHost(new URL(safe).hostname);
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
 * #4938: the hosts an ops `*_TRACKING_HOSTS` setting adds, in the form the
 * check compares (lower case, no `www.`). A full URL in the setting gives only
 * its host, so the partner-link audit can print them without a path or query.
 */
export function configuredTrackingHosts(value: unknown): string[] {
  return configuredTrackingAuthorities(value).flatMap((item) => {
    const host = trustedAuthorityHost(item);
    return host ? [host] : [];
  });
}

/**
 * Catalogue-evidenced Involve redirect hosts (#2155 / #2149), kept in
 * `PARTNER_TRACKING_HOSTS` (@gogocash/contracts) so the admin reads the same
 * list and every free-text admin link field refuses them (#4938). Mint and hop
 * classification MUST read this same list so a host trusted in one file cannot
 * be rejected in the other.
 *
 * `INVOLVE_TRACKING_HOSTS` remains an ops escape hatch for a host that
 * appears before the next release. Do not add inferred hosts.
 */
export const INVOLVE_TRUSTED_TRACKING_HOSTS =
  PARTNER_TRACKING_HOSTS.involve_asia;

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

/**
 * AccessTrade redirect hosts AccessTrade documents, kept in
 * `PARTNER_TRACKING_HOSTS` (@gogocash/contracts, #4938). Do not add a host
 * AccessTrade does not document.
 */
export const ACCESSTRADE_TRUSTED_TRACKING_HOSTS =
  PARTNER_TRACKING_HOSTS.accesstrade;

/**
 * #4956 AccessTrade link probe: every AccessTrade-owned redirect host this
 * environment trusts (documented defaults plus ACCESSTRADE_TRACKING_HOSTS).
 */
export function accesstradeTrustedTrackingHosts(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  return [
    ...ACCESSTRADE_TRUSTED_TRACKING_HOSTS,
    ...configuredTrackingAuthorities(env.ACCESSTRADE_TRACKING_HOSTS),
  ];
}

/**
 * Whether a link is an AccessTrade redirect (a documented host, or one listed in
 * the ops `ACCESSTRADE_TRACKING_HOSTS`). A non-string is never one (#3808).
 */
export function isAccesstradeTrackingLink(link: unknown): boolean {
  if (typeof link !== 'string') return false;
  return belongsToTrustedTrackingAuthority(link, [
    ...accesstradeTrustedTrackingHosts(),
  ]);
}

/**
 * Impact-owned redirect authorities used by tracking links and deeplinks, kept
 * in `PARTNER_TRACKING_HOSTS` (@gogocash/contracts, #4938).
 */
export const IMPACT_TRUSTED_TRACKING_HOSTS = PARTNER_TRACKING_HOSTS.impact;

/**
 * #4956 Impact link probe: every Impact-owned redirect host this environment
 * trusts (documented defaults plus IMPACT_TRACKING_HOSTS).
 */
export function impactTrustedTrackingHosts(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  return [
    ...IMPACT_TRUSTED_TRACKING_HOSTS,
    ...configuredTrackingAuthorities(env.IMPACT_TRACKING_HOSTS),
  ];
}

/** Impact-owned redirect authorities check. */
export function isTrustedImpactTrackingLink(
  deeplink: string,
  offerTrackingLink?: unknown,
): boolean {
  return belongsToTrustedTrackingAuthority(deeplink, [
    offerTrackingLink,
    ...impactTrustedTrackingHosts(),
  ]);
}

/**
 * Optimise documents network tracking and shortened-link domains that can
 * differ from the campaign URL stored in our catalogue, kept in
 * `PARTNER_TRACKING_HOSTS` (@gogocash/contracts, #4938). Read by the Optimise
 * provider's trust check and by the Shop now page refusal (#3054).
 */
const OPTIMISE_TRUSTED_TRACKING_HOSTS = PARTNER_TRACKING_HOSTS.optimise;

/**
 * #3112 Optimise link probe: every Optimise-owned redirect host this
 * environment trusts (documented defaults plus OPTIMISE_TRACKING_HOSTS).
 */
export function optimiseTrustedTrackingHosts(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  return [
    ...OPTIMISE_TRUSTED_TRACKING_HOSTS,
    ...configuredTrackingAuthorities(env.OPTIMISE_TRACKING_HOSTS),
  ];
}

/** Optimise-owned redirect authorities check. */
export function isTrustedOptimiseTrackingLink(
  deeplink: string,
  offerTrackingLink?: unknown,
): boolean {
  return belongsToTrustedTrackingAuthority(deeplink, [
    offerTrackingLink,
    ...optimiseTrustedTrackingHosts(),
  ]);
}
