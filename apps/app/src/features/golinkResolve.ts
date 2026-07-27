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

export type GoLinkOfferLike = {
  _id?: string;
  offer_id?: number;
  merchant_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
  tracking_link?: string;
  commission_store?: number | string;
  logo?: string;
  logo_circle?: string;
  logo_mobile?: string;
  logo_desktop?: string;
  disabled?: boolean;
  status?: string;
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
    labels.length >= 3 && labels[labels.length - 1].length === 2 && labels[labels.length - 2].length <= 3;
  const registrable = twoLetterTail ? labels[labels.length - 3] : labels[labels.length - 2];
  return registrable && registrable.length >= 3 ? registrable : null;
}

function isCustomerVisible(offer: GoLinkOfferLike): boolean {
  const status = offer.status?.trim().toLowerCase();
  return offer.disabled !== true && status !== "pending_review" && status !== "rejected";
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
    const haystack = [offer.offer_name_display, offer.offer_name, offer.lookup_value]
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
 * Product-targeted tracking link: Involve `aff_m` links accept a `url` query
 * param carrying the destination page, so the shopper lands on the exact
 * product they pasted while the click still attributes through the link.
 */
export function buildGoLinkTrackingUrl(trackingLink: string, pastedUrl: string): string {
  if (!trackingLink) {
    return trackingLink;
  }
  const separator = trackingLink.includes("?") ? "&" : "?";
  return `${trackingLink}${separator}url=${encodeURIComponent(pastedUrl)}`;
}
