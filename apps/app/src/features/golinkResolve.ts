/**
 * GoGoLink merchant resolution: turn a pasted product/store URL into the
 * matching live offer so the result dialog can show the REAL merchant + rate
 * and Shop Now can open a tracked, product-targeted affiliate link.
 *
 * Matching is host-based: short/regional marketplace domains (th.shp.ee,
 * s.lazada.co.th, vt.tiktok.com, …) map to a brand token via the alias table;
 * anything else falls back to the registrable second-level label. The token
 * then matches against offer names / lookup slugs from the public catalog.
 */

import { cutMoney2 } from "@gogocash/contracts";

import type { ProductTypeCashbackRow } from "@mobile/api/offerCashbackFormat";

export type GoLinkOfferLike = {
  _id?: string;
  offer_id?: number;
  merchant_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
  commission_store?: number | string;
  /**
   * #3129 — per-product member rates (percent rows and fixed amounts), read by
   * the shop page's headline rule so the result shows the shop page's rate.
   * On GET /offer list rows and the server's decision; never on an Xtra shop.
   */
  product_type?: readonly ProductTypeCashbackRow[] | null;
  logo?: string;
  logo_circle?: string;
  logo_mobile?: string;
  logo_desktop?: string;
  disabled?: boolean;
  status?: string;
  source?: "involve" | "optimise" | "manual" | "accesstrade" | "impact";
  /**
   * Involve Commission Xtra shop — the API stamps aff_sub on the shop's
   * pre-minted link, no mint. #3130: the link itself never reaches the app.
   */
  isXtra?: boolean;
  /** Exact Xtra row identity used by the server to resolve its shop link. */
  xtraShopId?: number;
};

/** Display-safe row from GET /explore/shops (Involve Shopee Xtra). */
export type GoLinkXtraShopRow = {
  shopId?: number;
  shopName?: string;
  cashbackRate?: number;
  offerId?: string | null;
  parentOfferName?: string;
};

// Short-link / regional domains that don't contain the brand token verbatim.
const HOST_BRAND_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["shp.ee", "shopee"],
  ["shopee", "shopee"],
  ["lazada", "lazada"],
  ["tiktok", "tiktok"],
  ["klook", "klook"],
  ["trip.com", "trip"],
  ["traveloka", "traveloka"],
  ["agoda", "agoda"],
  ["aliexpress", "aliexpress"],
  ["amazon", "amazon"],
  ["sephora", "sephora"],
  ["watsons", "watsons"],
];

/** True for bare IPv4 / IPv6 hostnames (mirrors API `isIP(...) !== 0` guard). */
function isIpHostname(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare)) {
    return true;
  }
  // Compact IPv6 detection: must contain a colon and only hex / colon / dot.
  return bare.includes(":") && /^[0-9a-f:.]+$/i.test(bare);
}

/**
 * Alias match aligned with API preview suffix rules:
 * - multi-label needles (`shp.ee`, `trip.com`) → exact or `.${needle}` suffix
 * - single-label brand tokens (`shopee`) → DNS label equality PLUS a short
 *   public-suffix-shaped tail so `shopee.co.th.evil.com` cannot match
 * Never `host.includes(needle)` — that over-matches `shopee-scam.example.com`.
 */
function hostMatchesAlias(host: string, needle: string): boolean {
  if (needle.includes(".")) {
    return host === needle || host.endsWith(`.${needle}`);
  }
  const labels = host.split(".");
  const brandIndex = labels.indexOf(needle);
  if (brandIndex === -1) {
    return false;
  }
  const after = labels.slice(brandIndex + 1);
  // Real marketplaces: brand + 1–2 TLD labels (`.com`, `.co.th`, `.com.my`).
  if (after.length < 1 || after.length > 2) {
    return false;
  }
  const tld = after[after.length - 1];
  if (!tld || !/^[a-z]{2,24}$/i.test(tld)) {
    return false;
  }
  // Reject attacker tails like `.evil.com` (first SLD label too long for co/com).
  if (after.length === 2 && after[0].length > 3) {
    return false;
  }
  return true;
}

function parseHost(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  for (const candidate of [trimmed, `https://${trimmed}`]) {
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
      if (!host || isIpHostname(host)) {
        return null;
      }
      if (host.includes(".")) {
        return host;
      }
    } catch {
      // Try the https-prefixed candidate before giving up.
    }
  }
  return null;
}

/** Brand token for a pasted URL (host parse + alias / registrable label). */
export function goLinkBrandTokenFromUrl(pastedUrl: string): string | null {
  const host = parseHost(pastedUrl);
  return host ? goLinkBrandToken(host) : null;
}

/**
 * Catalog query for live GoLink resolution.
 *
 * Staging TH has 121 country-filtered offers; Shopee sits on page 2 of
 * `limit=100`. An unscoped page-1 fetch falsely reports "unsupported".
 * Searching by brand token keeps the request small and hits the right rows.
 */
export function buildGoLinkCatalogQuery(options: {
  readonly brandToken: string;
  readonly region?: string | null;
}): URLSearchParams {
  const params = new URLSearchParams({
    limit: "50",
    page: "1",
    search: options.brandToken,
  });
  if (options.region) {
    params.set("country", options.region);
  }
  return params;
}

/** Brand token for a host: alias table first, else the registrable label. */
export function goLinkBrandToken(host: string): string | null {
  const normalized = host.replace(/^www\./i, "").toLowerCase();
  if (!normalized || isIpHostname(normalized)) {
    return null;
  }
  for (const [needle, token] of HOST_BRAND_ALIASES) {
    if (hostMatchesAlias(normalized, needle)) {
      return token;
    }
  }
  // "s.lazada.co.th" handled above; generic fallback: the label left of the
  // public suffix, approximated as the first label of the last 2–3 parts
  // ("www.konvy.com" -> "konvy", "store.example.co.th" -> "example").
  const labels = normalized.split(".").filter(Boolean);
  if (labels.length < 2) {
    return null;
  }
  const twoLetterTail =
    labels.length >= 3 &&
    labels[labels.length - 1].length === 2 &&
    labels[labels.length - 2].length <= 3;
  const registrable = twoLetterTail
    ? labels[labels.length - 3]
    : labels[labels.length - 2];
  return registrable && registrable.length >= 3 ? registrable : null;
}

function isCustomerVisible(offer: GoLinkOfferLike): boolean {
  const status = offer.status?.trim().toLowerCase();
  return (
    offer.disabled !== true &&
    status !== "pending_review" &&
    status !== "rejected"
  );
}

export function matchGoLinkOffer(
  pastedUrl: string,
  offers: readonly GoLinkOfferLike[],
): GoLinkOfferLike | null {
  const host = parseHost(pastedUrl);
  if (!host) {
    return null;
  }
  const token = goLinkBrandToken(host);
  if (!token) {
    return null;
  }

  const candidates = offers.filter((offer) => {
    if (!isCustomerVisible(offer)) {
      return false;
    }
    const haystack = [
      offer.offer_name_display,
      offer.offer_name,
      offer.lookup_value,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(token);
  });

  if (candidates.length === 0) {
    return null;
  }
  // Shortest display name wins: "Shopee" beats "Shopee Malaysia Campaign".
  return [...candidates].sort(
    (a, b) =>
      (a.offer_name_display ?? a.offer_name ?? "").length -
      (b.offer_name_display ?? b.offer_name ?? "").length,
  )[0];
}

/**
 * Sets the canonical destination hint on a provider tracking link.
 *
 * #1410: first-hop probes once suggested the provider ignored `url`, but a
 * physical Android click-through later reached the exact pasted Shopee short
 * link even though the mint had a resolved product available. A first-hop
 * `Location` cannot prove what a later provider hop consumes. Callers therefore
 * must pass the same resolved destination used by the mint, never the raw short
 * link, so the two destination signals cannot conflict.
 *
 * `set` is intentional: historical links can already carry `url`, and replacing
 * it avoids duplicate destination parameters while preserving affiliate ids.
 */
export function buildGoLinkTrackingUrl(
  trackingLink: string,
  destinationUrl: string,
): string {
  if (!trackingLink) {
    return trackingLink;
  }
  try {
    const url = new URL(trackingLink);
    url.searchParams.set("url", destinationUrl);
    return url.toString();
  } catch {
    const separator = trackingLink.includes("?") ? "&" : "?";
    return `${trackingLink}${separator}url=${encodeURIComponent(destinationUrl)}`;
  }
}

/** A pasted value as a URL, with or without its scheme; null when it does not parse. */
function parseLooseUrl(url: string): URL | null {
  for (const candidate of [url.trim(), `https://${url.trim()}`]) {
    try {
      return new URL(candidate);
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * #4951: a ShopeeFood link: the `spf.shopee.co.th` share host, or, on a
 * Shopee host, a `/now-food` page or a link tagged `utm_medium=affiliate_food`
 * (the `mmp.shopee.co.th/mmp/v1/uls_click` hop an spf link redirects to,
 * #2615). ShopeeFood is a separate affiliate programme from the Shopee
 * marketplace, so a Shopee marketplace link cannot track its orders, and
 * GoGoLink refuses these instead of minting one (#2615 step 2). Mirrors the
 * API's `isShopeeFoodUrl` (apps/api/src/golink/golink-resolve.util.ts).
 */
export function isShopeeFoodGoLinkUrl(url: string): boolean {
  const host = parseHost(url)?.replace(/\.$/, "");
  if (!host) {
    return false;
  }
  if (host === "spf.shopee.co.th") {
    return true;
  }
  const parsed = parseLooseUrl(url);
  if (!parsed || goLinkBrandToken(host) !== "shopee") {
    return false;
  }
  return (
    /^\/now-food(?:\/|$)/i.test(parsed.pathname) ||
    parsed.searchParams
      .getAll("utm_medium")
      .some((medium) => medium.trim().toLowerCase() === "affiliate_food")
  );
}

/**
 * Shopee product URLs embed `i.{shopId}.{itemId}`, `/product/{shopId}/{itemId}`,
 * or `/{username}/{shopId}/{itemId}`. That shopId is the Involve Xtra dedupe
 * key — short links have no id until expanded.
 *
 * #1410 — the third shape is what the preview walk expands short links to
 * (`s.shopee.co.th/3LPkLZg1iP` → `/opaanlp/33910323/46611519741`). Before it
 * was recognised here, the expanded product skipped both the Xtra lookup and
 * the coverage gate and minted through the parent campaign — the homepage.
 */
export function parseShopeeShopIdFromUrl(url: string): string | null {
  const host = parseHost(url);
  if (!host || goLinkBrandToken(host) !== "shopee") {
    return null;
  }
  const pathname = parseLooseUrl(url)?.pathname ?? "";
  if (!pathname) {
    return null;
  }
  const dotted = pathname.match(/(?:^|\/|-)i\.(\d+)\.(\d+)/i);
  if (dotted?.[1]) {
    return dotted[1];
  }
  const productPath = pathname.match(/\/product\/(\d+)\/(\d+)/i);
  if (productPath?.[1]) {
    return productPath[1];
  }
  // Exactly three segments with fully numeric shopId and itemId. Anything
  // longer or non-numeric is an unknown page shape and must stay out: a false
  // positive here withdraws cashback from a page the defect never touched.
  const usernamePath = pathname.match(/^\/[^/]+\/(\d+)\/(\d+)\/?$/);
  if (usernamePath?.[1]) {
    return usernamePath[1];
  }
  return null;
}

/**
 * Xtra inventory is Shopee Thailand only in v1 (`involve_shops.country = Thailand`).
 * Non-Shopee brands and other regions fall through to the parent catalog mint.
 */
export function shouldLookupGoLinkXtraShop(options: {
  readonly brandToken: string | null;
  readonly region?: string | null;
}): boolean {
  if (options.brandToken !== "shopee") {
    return false;
  }
  const code = (options.region ?? "TH").trim().toUpperCase();
  return code === "TH";
}

/**
 * True when tracking THIS link depends on Xtra shop coverage, so falling back
 * to the parent brand campaign would mis-sell it (#1410).
 *
 * The parent Shopee campaign deeplink does not preserve a product: the member
 * lands on the Shopee home feed. Confirmed on build 0.7.0 (73), which already
 * contains #1803's click-boundary re-resolution — both the short link and the
 * fully resolved canonical product URL opened HomeActivity, while a direct
 * Android VIEW intent on that same URL opened the product. So the destroyed
 * product identity is inside the affiliate hop, not in anything this app sends,
 * and no further client change can recover it.
 *
 * Given that, falling back to the parent offer is worse than refusing: it
 * advertises a cashback rate, drops the member on a home feed, and lets them shop
 * believing they are tracked. An explicit promise followed by silent non-payment
 * is the worst available outcome — strictly worse than saying so upfront.
 *
 * Scoped to PRODUCT urls on purpose. A Shopee shop or home link has no product to
 * preserve, so the parent campaign is the right answer there and keeps earning;
 * only a parsed `shopId` makes coverage load-bearing.
 *
 * `url` may be the pasted link OR its expanded destination: a redirect-only
 * share link has no shopId until the preview walk expands it, so callers must
 * judge the expanded form — judging the pasted form is how the reported short
 * link bypassed this gate.
 */
export function goLinkProductRequiresXtraCoverage(options: {
  readonly brandToken: string | null;
  readonly url: string;
  readonly region?: string | null;
}): boolean {
  if (!shouldLookupGoLinkXtraShop(options)) {
    return false;
  }
  return parseShopeeShopIdFromUrl(options.url) !== null;
}

/**
 * #2254 / GGC-332 Track A dogfood REVERTED after Android FAIL (5 Sep Seeker).
 *
 * Product pastes for Involve 5031/103877 still settled on Shopee HomeActivity_.
 * Keep this set empty so empty-Xtra product URLs stay fail-closed on the client
 * while the API blocks the same campaign via UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS.
 * Not a blanket parent-CPS policy. Do not invent rates.
 */
const GOGOLINK_PARENT_PRODUCT_MINT_DOGFOOD_SHOP_IDS: ReadonlySet<string> =
  new Set();

const GOGOLINK_PARENT_PRODUCT_MINT_DOGFOOD_OFFER_ID = 5031;
const GOGOLINK_PARENT_PRODUCT_MINT_DOGFOOD_MERCHANT_ID = 103877;

function isGoLinkParentProductMintDogfoodShop(
  shopId: string | null | undefined,
): boolean {
  return Boolean(
    shopId && GOGOLINK_PARENT_PRODUCT_MINT_DOGFOOD_SHOP_IDS.has(shopId),
  );
}

function isGoLinkParentProductMintDogfoodOffer(
  offer:
    | Pick<GoLinkOfferLike, "source" | "offer_id" | "merchant_id">
    | null
    | undefined,
): boolean {
  return (
    offer?.source === "involve" &&
    offer.offer_id === GOGOLINK_PARENT_PRODUCT_MINT_DOGFOOD_OFFER_ID &&
    offer.merchant_id === GOGOLINK_PARENT_PRODUCT_MINT_DOGFOOD_MERCHANT_ID
  );
}

export function allowsGoLinkParentProductMintDogfood(options: {
  readonly shopId: string | null | undefined;
  readonly offer:
    | Pick<GoLinkOfferLike, "source" | "offer_id" | "merchant_id">
    | null
    | undefined;
}): boolean {
  return (
    isGoLinkParentProductMintDogfoodShop(options.shopId) &&
    isGoLinkParentProductMintDogfoodOffer(options.offer)
  );
}

/** Exact shopId lookup against GET /explore/shops (Involve country label). */
export function buildGoLinkXtraShopQuery(options: {
  readonly shopId: string | number;
}): URLSearchParams {
  return new URLSearchParams({
    shopId: String(options.shopId),
    limit: "1",
    page: "1",
    country: "Thailand",
  });
}

/**
 * Map an Xtra shop row onto the GoLink offer shape.
 *
 * `cashbackRate` is a fraction (0.7147 → 71.47); catalog `commission_store` is
 * already percent-like (0.29 → "0.29%"), so we store the display percent number
 * for `goLinkCashbackLabel`. Parent catalog ids feed `registerXtraClick`.
 *
 * #3130 — the public row no longer carries `trackingLink`; coverage is the
 * row's shop identity, and the API loads the shop link when the click is
 * registered (a row it cannot open fails closed there).
 */
export function mapXtraShopToGoLinkOffer(
  row: GoLinkXtraShopRow,
  parentOffer?: GoLinkOfferLike | null,
): GoLinkOfferLike | null {
  const shopId = row.shopId;
  const shopName = row.shopName?.trim();
  const rate = row.cashbackRate;
  if (
    shopId == null ||
    !Number.isFinite(shopId) ||
    shopId <= 0 ||
    !shopName ||
    rate == null ||
    !Number.isFinite(rate) ||
    rate <= 0
  ) {
    return null;
  }
  // #3106: cut to 2 decimals, never rounded (mirrors the API decision).
  const commissionStore = cutMoney2(rate * 100);
  const mongoId =
    typeof row.offerId === "string" && row.offerId.trim()
      ? row.offerId.trim()
      : parentOffer?._id;
  return {
    _id: mongoId,
    offer_id: parentOffer?.offer_id,
    merchant_id: parentOffer?.merchant_id,
    offer_name: parentOffer?.offer_name ?? row.parentOfferName,
    offer_name_display: shopName,
    lookup_value: parentOffer?.lookup_value,
    commission_store: commissionStore,
    logo: parentOffer?.logo,
    logo_circle: parentOffer?.logo_circle,
    logo_mobile: parentOffer?.logo_mobile,
    logo_desktop: parentOffer?.logo_desktop,
    isXtra: true,
    xtraShopId: shopId,
  };
}
