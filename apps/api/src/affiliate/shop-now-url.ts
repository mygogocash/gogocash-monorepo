import { isIP } from 'node:net';

import { goLinkHostRequiresResolution } from 'src/golink/golink-resolve.util';
import { isImpactAccountClickUrl } from 'src/impact/impact-tracking-link';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

import type { NetworkSource } from './affiliate-provider.interface';
import {
  belongsToAuthoritativeHost,
  merchantOwnedAliasHosts,
  reviewedMerchantAuthorities,
} from './merchant-authorities';
import { isUnverifiedProductDeeplinkRequest } from './product-deeplink-policy';
import {
  isAccesstradeTrackingLink,
  isTrustedImpactTrackingLink,
  isTrustedInvolveTrackingLink,
  isTrustedOptimiseTrackingLink,
} from './tracking-link-authority';

/**
 * #3054: the rules an offer's Shop now page must pass before it is saved.
 *
 * The page may be any page on the offer's reviewed merchant domains, on any
 * path. It must be an https link with no credentials and no port other than the
 * default, on a domain name rather than an IP address, with no aff_sub
 * parameters, and at most 2048 characters once stored. It must also be a link
 * that can be judged as written: not a partner tracking link on any network,
 * not a share or short link, not a link carrying partner click or attribution
 * parameters, and not a redirect wrapping another web link. A hash route is
 * refused only on the site root, where the page sits in the fragment. On a page
 * path the fragment is dropped with the rest. It is also refused on the #2254
 * device-blocked campaign when the link is a Shopee product page.
 *
 * Nothing here mints. The Shop now page is saved and checked here; the primary
 * partner's general mint re-checks it at every mint, behind
 * SHOP_NOW_PAGE_MINT_ENABLED.
 */

/** The mint request DTO caps a destination at the same length. */
export const SHOP_NOW_URL_MAX_LENGTH = 2048;

/** Stable API code when a saved Shop now page is refused. */
export const SHOP_NOW_PAGE_REFUSED_CODE = 'SHOP_NOW_PAGE_REFUSED';

/**
 * #3054: the switch that lets a general Shop now mint open the offer's Shop now
 * page. Fail-closed: only the literal `1` turns it on. It is read at each mint,
 * so turning it off stops new page mints on the next request.
 */
const SHOP_NOW_PAGE_MINT_ENABLED_ENV = 'SHOP_NOW_PAGE_MINT_ENABLED';

export function isShopNowPageMintEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[SHOP_NOW_PAGE_MINT_ENABLED_ENV] === '1';
}

const MINTING_SOURCES: readonly NetworkSource[] = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
];

export type ShopNowUrlOffer = {
  source?: string | null;
  offer_id?: number | null;
  merchant_id?: number | null;
  tracking_link?: string | null;
  merchant_domains?: unknown;
};

// Optional `undefined` members keep every field readable on the union: this
// workspace compiles without strictNullChecks, where `ok` does not narrow.
export type CheckedShopNowUrl =
  | { ok: true; url: string; reason?: undefined }
  | { ok: false; reason: string; url?: undefined };

function refuse(reason: string): CheckedShopNowUrl {
  return { ok: false, reason };
}

const NOT_A_LINK =
  'The Shop now page must be a full https:// link to a page on the merchant website.';

/** A literal IPv4 or IPv6 host. A reviewed domain can name an address, so the host rule alone is not enough. */
function isIpHost(url: URL): boolean {
  return isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0;
}

/**
 * A link a partner network mints or documents as its own redirect. Saved as a
 * Shop now page it would be sent back to the partner as the destination, so
 * every row refuses it. Each family keeps its host list beside its own
 * predicate, and this asks those predicates rather than copying them.
 */
function isPartnerTrackingLink(link: string, offer: ShopNowUrlOffer): boolean {
  return (
    isTrustedInvolveTrackingLink(link, offer.tracking_link) ||
    isAccesstradeTrackingLink(link) ||
    isTrustedImpactTrackingLink(link, offer.tracking_link) ||
    isImpactAccountClickUrl(link) ||
    isTrustedOptimiseTrackingLink(link, offer.tracking_link)
  );
}

/**
 * TikTok's two share hosts. Like the Shopee share hosts `goLinkHostRequiresResolution`
 * names, the path is an opaque token, so the destination cannot be judged until
 * it is followed (#1410).
 */
const TIKTOK_SHARE_HOSTS: ReadonlySet<string> = new Set([
  'vt.tiktok.com',
  'vm.tiktok.com',
]);

/**
 * A share or short-link host: the Shopee, TikTok and Lazada share hosts, and every
 * merchant-owned alias. A leading `www.` is ignored, so it cannot hide one.
 */
function isShareOrShortLinkHost(hostname: string): boolean {
  const host = hostname
    .replace(/\.$/, '')
    .toLowerCase()
    .replace(/^www\./, '');
  if (
    goLinkHostRequiresResolution(host) ||
    TIKTOK_SHARE_HOSTS.has(host) ||
    host.startsWith('s.lazada.') ||
    // Lazada's affiliate click host: a partner short link like the share hosts.
    host.startsWith('c.lazada.')
  ) {
    return true;
  }
  return merchantOwnedAliasHosts().some(
    (alias) => host === alias || host.endsWith(`.${alias}`),
  );
}

/** Parameters that only a partner's click carries: Impact's click id, Shopee's affiliate site id, Lazada's tracking tags. */
const PARTNER_ATTRIBUTION_PARAMS: ReadonlySet<string> = new Set([
  'irclickid',
  'af_siteid',
  'laz_trackid',
  'exlaz',
  'mkttid',
]);

/**
 * Click and attribution parameters another publisher's link carries. A page saved
 * with one would credit that publisher for every member's tap. No list of these
 * exists elsewhere in the API (#2835 stores no query at all), so the list lives here.
 */
function carriesPartnerAttribution(url: URL): boolean {
  return [...url.searchParams.entries()].some(([key, value]) => {
    const name = key.toLowerCase();
    if (PARTNER_ATTRIBUTION_PARAMS.has(name)) return true;
    if (name === 'utm_source') return /^an_/i.test(value);
    return name === 'pid' && value.toLowerCase() === 'affiliates';
  });
}

/** Extra decoding passes a query value gets, so a link encoded more than once is still seen. */
const NESTED_LINK_DECODE_PASSES = 3;

function isWebLink(value: string): boolean {
  // A protocol-relative value (`//host/...`) is followed as a full link too, and
  // browsers read a backslash there as a slash.
  if (/^[\\/]{2}/.test(value)) return true;
  try {
    const nested = new URL(value);
    return nested.protocol === 'http:' || nested.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Decodes only well-formed ASCII escapes (`%2F`, `%3A`, ...). One malformed escape
 * (`50%-off`) then cannot stop the rest of the text from being read.
 */
function decodeAsciiEscapes(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return code < 0x80 ? String.fromCharCode(code) : escape;
  });
}

/**
 * Runs `test` on the text and on each further decoding of it, so a link encoded
 * more than once is still seen.
 */
function matchesWhenDecoded(
  text: string,
  test: (value: string) => boolean,
): boolean {
  let current = text.trim();
  for (let pass = 0; pass <= NESTED_LINK_DECODE_PASSES; pass += 1) {
    if (test(current)) return true;
    const decoded = decodeAsciiEscapes(current).trim();
    if (decoded === current) return false;
    current = decoded;
  }
  return false;
}

/**
 * A path that carries another web link: a scheme followed by any slash or
 * backslash (browsers follow `https:/host` too), or a protocol-relative host.
 */
function pathCarriesWebLink(path: string): boolean {
  return (
    /https?:[\\/]/i.test(path) ||
    /[\\/]{2}[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(path)
  );
}

/** The fragment as a whole and as parameters, since page scripts can read either. */
function fragmentValues(url: URL): string[] {
  const fragment = url.hash.replace(/^#/, '');
  return fragment ? [fragment, ...new URLSearchParams(fragment).values()] : [];
}

/**
 * A query key or value, or the fragment, that is itself a web link, or a path
 * that carries one: a redirect wrapping another link, however it was encoded.
 */
function carriesNestedWebLink(url: URL): boolean {
  return (
    [
      ...url.searchParams.keys(),
      ...url.searchParams.values(),
      ...fragmentValues(url),
    ].some((value) => matchesWhenDecoded(value, isWebLink)) ||
    matchesWhenDecoded(url.pathname, pathCarriesWebLink)
  );
}

/** An Impact click path on any account, not only the GoGoCash account: `/c/{accountSid}/{adId}/{programId}`. */
const IMPACT_CLICK_PATH_ANY_ACCOUNT = /^\/c\/\d+\/\d+\/\d+(?:\/|$)/;

const SHARE_LINK_REFUSAL =
  'This share or short link cannot be checked as written. Paste the merchant page itself, not a share or short link.';
const NESTED_LINK_REFUSAL =
  'This link carries another web link in one of its parameters, so it cannot be checked as written. Paste the merchant page itself, without redirect parameters.';
const ATTRIBUTION_REFUSAL =
  'This link carries a partner click or attribution parameter. Paste the merchant page itself, without tracking parameters.';
const IMPACT_CLICK_PATH_REFUSAL =
  'This is an Impact click link, a partner tracking link. Paste the merchant page itself.';
const HASH_ROUTE_REFUSAL =
  "This page lives after the # in the link, which is not stored. Paste the page's own link.";

/** A route a hash router reads from the fragment: `/product/1` or `!/product/1`. */
function isHashRouteFragment(fragment: string): boolean {
  return /^!?\//.test(fragment);
}

/** Checks a pasted Shop now page and returns the stored (canonical) form. */
export function checkShopNowUrl(
  raw: string,
  offer: ShopNowUrlOffer,
): CheckedShopNowUrl {
  // Rows that predate `source` are Involve rows (see the Offer schema).
  const source = String(offer.source ?? 'involve') as NetworkSource;
  if (!MINTING_SOURCES.includes(source)) {
    return refuse(
      'A Shop now page only applies to an offer that mints through a partner network. A manual offer opens its own tracking link.',
    );
  }

  const value = String(raw ?? '').trim();
  if (value.length > SHOP_NOW_URL_MAX_LENGTH) {
    return refuse(
      `The Shop now page link is longer than ${SHOP_NOW_URL_MAX_LENGTH} characters.`,
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse(NOT_A_LINK);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return refuse(NOT_A_LINK);
  }
  // The default https port is dropped from the canonical form; any other is kept.
  if (url.port !== '') {
    return refuse(
      'The Shop now page must use the standard https port, so remove the port number from the link.',
    );
  }
  if (isIpHost(url)) {
    return refuse(
      'The Shop now page must use a domain name, not an IP address.',
    );
  }
  // A hash route on the site root (`https://brand.com/#/product/1`) keeps its
  // page in the fragment, which the stored form drops, so it would save as the
  // root. On a page path the page is in the path, and the fragment is dropped
  // with the rest. Read after decoding too, so an encoded route (`#%2Fproduct`)
  // is caught.
  if (
    (url.pathname === '/' || url.pathname === '') &&
    matchesWhenDecoded(url.hash.slice(1), isHashRouteFragment)
  ) {
    return refuse(HASH_ROUTE_REFUSAL);
  }
  // The stored form has no fragment: only scripts on the page read it, so it can
  // carry nothing the mint needs, and keeping it would keep any link or tag
  // hidden in it. `url` keeps the fragment so the checks below still see it.
  const stored = new URL(url.toString());
  stored.hash = '';
  const canonical = stored.toString();
  if (!safeTrackingUrlOrNull(canonical)) return refuse(NOT_A_LINK);
  // Checked on the stored form: percent-encoding can grow a pasted Thai slug
  // about nine times over, so the pasted length alone does not bound it.
  if (canonical.length > SHOP_NOW_URL_MAX_LENGTH) {
    return refuse(
      `The Shop now page link is longer than ${SHOP_NOW_URL_MAX_LENGTH} characters once it is stored.`,
    );
  }

  // The mint adds the member itself. A stored aff_sub would put one member's
  // id in catalogue data, or attribute every tap to them.
  if ([...url.searchParams.keys()].some((key) => /^aff_sub\d*$/i.test(key))) {
    return refuse(
      'Remove the aff_sub parameters from the link. GoGoCash adds the member when it mints.',
    );
  }
  if (isPartnerTrackingLink(canonical, offer)) {
    return refuse(
      "This is a partner tracking link. Paste a page on the merchant's own website instead.",
    );
  }
  if (isShareOrShortLinkHost(url.hostname)) return refuse(SHARE_LINK_REFUSAL);
  if (carriesPartnerAttribution(url)) return refuse(ATTRIBUTION_REFUSAL);
  if (carriesNestedWebLink(url)) return refuse(NESTED_LINK_REFUSAL);
  if (IMPACT_CLICK_PATH_ANY_ACCOUNT.test(url.pathname)) {
    return refuse(IMPACT_CLICK_PATH_REFUSAL);
  }

  const { authorities } = reviewedMerchantAuthorities(source, {
    merchant_domains: offer.merchant_domains as string[] | undefined,
    preview_url: undefined,
  });
  if (authorities.length === 0) {
    return refuse(
      'Add the merchant website domains first. The Shop now page must be on one of them.',
    );
  }
  if (!belongsToAuthoritativeHost(canonical, authorities)) {
    return refuse(
      `${url.hostname} is not in this offer's merchant website domains. Add it there first, or use a page on one of them.`,
    );
  }
  if (
    isUnverifiedProductDeeplinkRequest({
      source,
      offerId: Number(offer.offer_id),
      merchantId: Number(offer.merchant_id),
      targetUrl: canonical,
    })
  ) {
    return refuse(
      'Product links on this campaign failed device tests (#2254), so it cannot have a Shop now page yet.',
    );
  }
  return { ok: true, url: canonical };
}
