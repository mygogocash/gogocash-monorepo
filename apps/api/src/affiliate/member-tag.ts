import { UnprocessableEntityException } from '@nestjs/common';
import { getDomain } from 'tldts';

import { isAccesstradeTrackingLink } from 'src/affiliate/tracking-link-authority';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/**
 * #3111 — stable code for "this partner cannot tag the link with the member,
 * so there is no link". Every partner follows the rule Involve sets: a link
 * that cannot carry the member's id is never handed out, because an order
 * made through it can never be credited to them.
 *
 * Answered as 422, like `PROVIDER_PROGRAM_UNAVAILABLE`: the app files any 422
 * from the mint as `offer_unavailable` (not retryable) and never falls back to
 * a raw partner link, so no app change is needed to fail closed.
 */
export const AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE =
  'AFFILIATE_MEMBER_TAG_UNAVAILABLE';

export function memberTagUnavailable(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message:
      'Cashback tracking is not available for this shop right now. Please try another shop.',
    code: AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
  });
}

/**
 * #3808: only an AccessTrade programme may hold an AccessTrade link. Any other
 * programme cannot put the member tag on it (AccessTrade ignores the tag), so an
 * order made through it could never be credited. Refused before any write.
 */
export function accesstradeLinkRefused(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
    message:
      'Only an AccessTrade programme can use an AccessTrade link. This programme cannot put the member tag on it, so orders through it could never be credited. Attach the AccessTrade programme instead.',
  });
}

/**
 * #3808: whether a programme can go live carrying its tracking link. An
 * AccessTrade link on a row that is not an AccessTrade programme cannot carry the
 * member tag, so it cannot. Pass the row as it will be after the write.
 */
export function goLiveLinkCanCarryMemberTag(row: {
  source?: unknown;
  tracking_link?: unknown;
}): boolean {
  return !(
    row.source !== 'accesstrade' && isAccesstradeTrackingLink(row.tracking_link)
  );
}

/**
 * #3808: a programme going live must be able to carry the member tag. An
 * AccessTrade link on a row that is not an AccessTrade programme cannot, so that
 * go-live is refused. Pass the row as it will be after the write.
 */
export function assertGoLiveLinkCarriesMemberTag(row: {
  source?: unknown;
  tracking_link?: unknown;
}): void {
  if (!goLiveLinkCanCarryMemberTag(row)) throw accesstradeLinkRefused();
}

/**
 * #3111 — whether a stored deeplink row holds an AccessTrade link WITHOUT the
 * member tag. A custom creative (the only AccessTrade link carrying the
 * member's uid) always stores the page it lands on; a row with no landing page
 * was minted through the quicklink, which carries no member tag. Such rows are
 * kept as tap history but their link must never be served again.
 */
export function isUntaggedAccesstradeRow(row: {
  source?: unknown;
  destination_url?: unknown;
}): boolean {
  if (row.source !== 'accesstrade') return false;
  return !safeTrackingUrlOrNull(row.destination_url);
}

/**
 * The shop's home page for a general click-out (no product page), as
 * `https://<domain>/`: the first reviewed merchant domain that is a registrable
 * domain (`lazada.co.th`, not `pages.lazada.co.th`), else the first one.
 * Stored domains carry no `www.` and the authority backfill sorts them, so list
 * order alone does not say which one is the storefront.
 *
 * Built only from `reviewedMerchantAuthorities` output, which is admin-reviewed
 * catalogue data that has already passed the domain character check, so the
 * landing page always belongs to the shop and never comes from the request
 * (no open redirect). `null` when the offer has no reviewed domain: the caller
 * must refuse rather than mint without a landing page.
 */
export function shopHomeLandingUrl(
  authorities: readonly string[],
): string | null {
  const hosts = authorities.flatMap((authority) => {
    const safe = safeTrackingUrlOrNull(authority);
    if (!safe) return [];
    const url = new URL(safe);
    return url.protocol === 'https:' ? [url.hostname] : [];
  });
  const home =
    hosts.find(
      (host) => getDomain(host, { allowPrivateDomains: true }) === host,
    ) ?? hosts[0];
  return home ? `https://${home}/` : null;
}
