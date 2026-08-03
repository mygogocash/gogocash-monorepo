/**
 * Where an admin-placed banner sends a member.
 *
 * #1412 — the back office only offered "paste a URL", so a banner aimed at our
 * own content (the GoGoQuest promo) opened `app.gogocash.co` in the phone's
 * browser: the member left the app to look at a page the app already has, with
 * the web nav and no session feel.
 *
 * Shared by admin (the destination picker), the API (DTO validation + schema
 * enum) and the customer app (route resolution). The API keeps a runtime copy in
 * `apps/api/src/offer/banner-destination.contract.ts` because its SWC-built
 * runtime cannot load this source package — parity is enforced by
 * `apps/api/src/offer/banner-destination.contract-parity.spec.ts`, the same
 * arrangement `category-icon-keys` uses.
 *
 * KEYS, NOT PATHS. Admins pick from this list rather than typing a route, so a
 * typo cannot produce a banner that dead-ends. It also means a route can be
 * renamed in one place without invalidating saved banners.
 */

/** How a banner slot's destination should be interpreted. */
export const BANNER_LINK_KINDS = ["external", "app"] as const;
export type BannerLinkKind = (typeof BANNER_LINK_KINDS)[number];

/**
 * The default for any slot that predates #1412 or omits the discriminator.
 *
 * Every banner in production today stores a URL in `link_N`, so absent MUST mean
 * `external` — reading a stored URL as a destination key would send members
 * nowhere.
 */
export const DEFAULT_BANNER_LINK_KIND: BannerLinkKind = "external";

/**
 * In-app destinations that take no parameter.
 *
 * `path` is the expo-router route. `label` is what the admin picker shows.
 */
export const BANNER_APP_DESTINATIONS = [
  { key: "home", path: "/", label: "Home" },
  { key: "golink", path: "/golink", label: "GoGoLink" },
  { key: "quest", path: "/quest", label: "Quest" },
  { key: "wallet", path: "/wallet", label: "Wallet" },
  { key: "profile", path: "/profile", label: "Profile" },
  { key: "brands", path: "/brand", label: "All Brands" },
  { key: "search", path: "/search", label: "Search" },
  { key: "favorites", path: "/favorite", label: "Favorite Brands" },
  { key: "referral", path: "/referral", label: "Invite Friends" },
  { key: "membership", path: "/membership", label: "GoGoPass" },
  { key: "missingOrders", path: "/missing-orders", label: "Missing Orders" },
  { key: "creditScore", path: "/credit-score", label: "My Rating Score" },
] as const;

export type BannerAppDestinationKey =
  (typeof BANNER_APP_DESTINATIONS)[number]["key"];

/**
 * Destinations that need an id — a specific brand, a specific quest round.
 *
 * Stored as `key:id` (e.g. `shop:6512ab…`). Kept separate from the fixed list
 * because these are the ones that can DANGLE: the brand may be retired, the
 * round may end. #1412 asks that such a banner fail visibly in the back office
 * rather than silently sending members nowhere, so the admin resolves and
 * validates the id at save time — this contract only defines the shape.
 */
export const BANNER_APP_PARAM_DESTINATIONS = [
  {
    key: "shop",
    label: "Specific brand",
    /** `/shop/{id}` — id is an offer `_id`. */
    toPath: (id: string) => `/shop/${encodeURIComponent(id)}`,
  },
  {
    key: "category",
    label: "Specific category",
    /** `/category/{name}` — id is the category name. */
    toPath: (id: string) => `/category/${encodeURIComponent(id)}`,
  },
  {
    key: "questRound",
    label: "Specific quest round",
    /** Quest history for one round; the hub itself is the `quest` fixed key. */
    toPath: (id: string) => `/quest/history?round=${encodeURIComponent(id)}`,
  },
] as const;

export type BannerAppParamDestinationKey =
  (typeof BANNER_APP_PARAM_DESTINATIONS)[number]["key"];

const FIXED_BY_KEY = new Map<string, string>(
  BANNER_APP_DESTINATIONS.map((entry) => [entry.key, entry.path]),
);
const PARAM_BY_KEY = new Map<
  string,
  { readonly toPath: (id: string) => string }
>(BANNER_APP_PARAM_DESTINATIONS.map((entry) => [entry.key, entry]));

/** Options for the admin picker, fixed destinations first. */
export const BANNER_APP_DESTINATION_OPTIONS: ReadonlyArray<{
  key: string;
  label: string;
  needsId: boolean;
}> = [
  ...BANNER_APP_DESTINATIONS.map((entry) => ({
    key: entry.key,
    label: entry.label,
    needsId: false,
  })),
  ...BANNER_APP_PARAM_DESTINATIONS.map((entry) => ({
    key: entry.key,
    label: entry.label,
    needsId: true,
  })),
];

export function isBannerLinkKind(value: unknown): value is BannerLinkKind {
  return (
    typeof value === "string" &&
    (BANNER_LINK_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Is `value` a destination this app can actually route to?
 *
 * Accepts a fixed key (`quest`) or a parameterised one (`shop:abc123`). Used by
 * the API DTO so a banner can never be saved pointing at a destination the app
 * does not know — the failure belongs at save time, in front of the admin, not
 * at tap time in front of a member.
 */
export function isBannerAppDestination(value: unknown): value is string {
  return resolveBannerAppDestinationPath(value) !== null;
}

/**
 * Destination key -> expo-router path, or null when the key is unknown or a
 * parameterised key is missing its id.
 *
 * Null is the caller's signal to fall back rather than navigate: the customer
 * app treats it as "no destination" and renders the banner unlinked instead of
 * pushing a member to a route that does not exist.
 */
export function resolveBannerAppDestinationPath(
  value: unknown,
): string | null {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }

  const trimmed = value.trim();
  const fixed = FIXED_BY_KEY.get(trimmed);
  if (fixed) {
    return fixed;
  }

  const separator = trimmed.indexOf(":");
  if (separator <= 0) {
    return null;
  }

  const param = PARAM_BY_KEY.get(trimmed.slice(0, separator));
  const id = trimmed.slice(separator + 1).trim();
  if (!param || id === "") {
    return null;
  }

  return param.toPath(id);
}
