import { getDomain } from 'tldts';

import { reviewedMerchantAuthorities } from 'src/affiliate/merchant-authorities';
import { isShopeeProductDestination } from 'src/affiliate/product-deeplink-policy';
import { isCashbackAllowedOffer } from 'src/offer/cashback-allowed';
import type { CreateTrackingLinkDto } from 'src/affiliate/dto/create-tracking-link.dto';

import {
  isWorldwideLink,
  linkCountries,
  type ProgrammeOffer,
} from '../brand-pages/brand-page.util';

/**
 * #2835 — the rules a shop link must pass before it is saved.
 *
 * A shop link opens one shop inside Shopee or Lazada, so an order placed there
 * is reported as `ORDERED_IN_SAME_SHOP` and earns the direct commission. The
 * rules below keep a saved link mintable through the existing Shop Now path:
 *
 * - the link is the shop's own page on the marketplace's site for the shop's
 *   country (a Thai shop lives on shopee.co.th, never shopee.sg);
 * - it is not a product page (Shopee product links on 5031 open the home page
 *   on Android, #1410 / #2254) and not a short or share link, which carries no
 *   durable shop identity;
 * - the programme it goes through covers the shop's country, and its reviewed
 *   `merchant_domains` include the shop's site, because the mint refuses any
 *   custom destination whose host is not listed there;
 * - the programme's partner allows cashback (`cashback_allowed`, #2874), since
 *   the mint's liveness rule refuses a programme that does not.
 *
 * Nothing here mints, and nothing here changes brand or offer attribution.
 */

export const SHOP_MARKETPLACES = ['shopee', 'lazada'] as const;
export type ShopMarketplace = (typeof SHOP_MARKETPLACES)[number];

const MARKETPLACE_LABEL: Record<ShopMarketplace, string> = {
  shopee: 'Shopee',
  lazada: 'Lazada',
};

const MARKETPLACE_HOSTS: Record<ShopMarketplace, Record<string, string>> = {
  shopee: {
    TH: 'shopee.co.th',
    SG: 'shopee.sg',
    MY: 'shopee.com.my',
    ID: 'shopee.co.id',
    PH: 'shopee.ph',
    VN: 'shopee.vn',
  },
  lazada: {
    TH: 'lazada.co.th',
    SG: 'lazada.sg',
    MY: 'lazada.com.my',
    ID: 'lazada.co.id',
    PH: 'lazada.com.ph',
    VN: 'lazada.vn',
  },
};

function marketplaceLabel(marketplace: ShopMarketplace): string {
  return MARKETPLACE_LABEL[marketplace];
}

/** The marketplace's own site for one country, or null when it has none. */
export function marketplaceHost(
  marketplace: ShopMarketplace,
  country: string,
): string | null {
  return MARKETPLACE_HOSTS[marketplace]?.[country] ?? null;
}

/**
 * Single path segments on Shopee that are site pages, not shop usernames.
 * A link to one of these would open the marketplace, not a shop.
 */
const SHOPEE_RESERVED = new Set([
  'buyer',
  'campaign',
  'cart',
  'checkout',
  'daily_discover',
  'event',
  'events',
  'flash_sale',
  'm',
  'mall',
  'me',
  'product',
  'promo',
  'search',
  'seller',
  'shop',
  'universal-link',
  'user',
  'verify',
]);

const SHOPEE_USERNAME = /^[a-z0-9._-]{2,64}$/i;
const SHOPEE_SHOP_ID = /^\d{1,20}$/;
const LAZADA_SLUG = /^[a-z0-9._-]{1,100}$/i;

// Optional `undefined` members keep every field readable on the union: this
// workspace compiles without strictNullChecks, where `ok` does not narrow.
export type ParsedShopUrl =
  | { ok: true; url: string; key: string; host: string; reason?: undefined }
  | {
      ok: false;
      reason: string;
      url?: undefined;
      key?: undefined;
      host?: undefined;
    };

export type ProgrammeCheck =
  { ok: true; reason?: undefined } | { ok: false; reason: string };

function refuse(reason: string): ParsedShopUrl {
  return { ok: false, reason };
}

/**
 * Checks a pasted shop link and returns the stored form: https, the host as
 * given (lower case), the shop path without a trailing slash, and no query or
 * fragment (those carry share and tracking parameters, never the shop).
 * `key` is the duplicate check: host without `www.` plus the lower-cased path.
 */
export function parseShopUrl(
  raw: string,
  shop: { marketplace: ShopMarketplace; country: string },
): ParsedShopUrl {
  const label = marketplaceLabel(shop.marketplace);
  const site = marketplaceHost(shop.marketplace, shop.country);
  if (!site) return refuse(`${label} has no site for ${shop.country}.`);

  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    return refuse(`Paste the full link to the shop, e.g. https://${site}/…`);
  }
  if (url.username || url.password) {
    return refuse(`Paste the full link to the shop, e.g. https://${site}/…`);
  }
  if (url.protocol !== 'https:') {
    return refuse('The shop link must start with https://');
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host !== site && host !== `www.${site}`) {
    return refuse(
      `A ${label} ${shop.country} shop link must be on ${site}. Use the shop's page on ${site}, not a short or share link.`,
    );
  }

  const path = url.pathname.replace(/\/+$/, '');
  const segments = path.split('/').filter(Boolean);
  const productMessage = `This is a product page. Use the shop's own page on ${site}; product links are not supported yet.`;
  const shopPageMessage = `Use the shop's own page on ${site}, e.g. ${
    shop.marketplace === 'shopee'
      ? `https://${site}/shopname`
      : `https://www.${site}/shop/shopname`
  }`;

  if (shop.marketplace === 'shopee') {
    if (isShopeeProductDestination(`https://${host}${path}`)) {
      return refuse(productMessage);
    }
    const isUsername =
      segments.length === 1 &&
      SHOPEE_USERNAME.test(segments[0]) &&
      !SHOPEE_RESERVED.has(segments[0].toLowerCase());
    const isShopId =
      segments.length === 2 &&
      segments[0].toLowerCase() === 'shop' &&
      SHOPEE_SHOP_ID.test(segments[1]);
    if (!isUsername && !isShopId) return refuse(shopPageMessage);
  } else {
    if (segments[0]?.toLowerCase() === 'products') {
      return refuse(productMessage);
    }
    const isShop =
      segments.length === 2 &&
      segments[0].toLowerCase() === 'shop' &&
      LAZADA_SLUG.test(segments[1]);
    if (!isShop) return refuse(shopPageMessage);
  }

  const cleanPath = `/${segments.join('/')}`;
  return {
    ok: true,
    url: `https://${host}${cleanPath}`,
    key: `${site}${cleanPath.toLowerCase()}`,
    host,
  };
}

export type ProgrammeForShop = ProgrammeOffer & {
  offer_name?: string | null;
  source?: string | null;
  merchant_domains?: unknown;
  cashback_allowed?: unknown;
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * True when the programme's reviewed merchant domains authorize `shopHost`
 * the way the mint does (same host or a subdomain), and on the same
 * registrable domain, so a bare suffix such as `co.th` authorizes nothing.
 */
function domainsAuthorize(programme: ProgrammeForShop, shopHost: string) {
  const host = shopHost.toLowerCase().replace(/^www\./, '');
  const registrable = getDomain(host, { allowPrivateDomains: true });
  if (!registrable) return false;
  const { authorities } = reviewedMerchantAuthorities(
    (programme.source ?? 'involve') as CreateTrackingLinkDto['source'],
    {
      merchant_domains: programme.merchant_domains as string[] | undefined,
      preview_url: undefined,
    } as Parameters<typeof reviewedMerchantAuthorities>[1],
  );
  return authorities.some((authority) => {
    const authorityHost = hostOf(authority);
    if (!authorityHost) return false;
    if (getDomain(authorityHost, { allowPrivateDomains: true }) !== registrable)
      return false;
    return host === authorityHost || host.endsWith(`.${authorityHost}`);
  });
}

/** The programme the shop link goes through must cover the shop. */
export function programmeCoversShop(
  programme: ProgrammeForShop,
  country: string,
  shopHost: string,
): ProgrammeCheck {
  const name = String(programme.offer_name ?? '').trim() || 'This programme';
  if (!isCashbackAllowedOffer(programme)) {
    return {
      ok: false,
      reason: `${name} does not allow cashback under the partner's terms, so shops cannot go through it.`,
    };
  }
  const covers =
    isWorldwideLink(programme) || linkCountries(programme).includes(country);
  if (!covers) {
    return {
      ok: false,
      reason: `${name} does not cover ${country}. Pick a programme for ${country}.`,
    };
  }
  if (!domainsAuthorize(programme, shopHost)) {
    const site = shopHost.replace(/^www\./, '');
    return {
      ok: false,
      reason: `Add ${site} to the merchant domains of ${name} first; without it the app cannot open this shop link.`,
    };
  }
  return { ok: true };
}

/** Xtra dates are optional; when both are set the end is not before the start. */
export function validateXtraWindow(
  from: Date | null | undefined,
  until: Date | null | undefined,
): string | null {
  if (from && until && until.getTime() < from.getTime()) {
    return 'The Xtra end date must be on or after the start date.';
  }
  return null;
}
