import type { ResolvedAppChrome } from "@gogocash/contracts";

export type CustomerServiceEntry = {
  id: string;
  label: string;
  href: string;
  requiresAuth: boolean;
  state: "available" | "comingSoon";
};
const entry = (
  id: string,
  label: string,
  href: string,
  requiresAuth = false,
): CustomerServiceEntry => ({
  id,
  label,
  href,
  requiresAuth,
  state: "available",
});

const GOGOPASS_HREF = "/membership";

// Filter these using the SAME country, binary, platform and product-access
// policy as Profile. Relocating a service must never make it newly eligible.
export const gatedCustomerServices: readonly CustomerServiceEntry[] = [
  entry("membership", "GoGoPass", GOGOPASS_HREF, true),
  entry("gototrack", "GoGoTrack", "/gototrack", true),
  entry("spend", "GoGoSpend", "/spend", true),
  entry("credit-score", "My Rating Score", "/credit-score", true),
];

/**
 * GoGoPass is not offered inside the LINE MINI App until LINE's payment
 * policy is checked (owner decision 2026-09-27; brief section 4). One rule for
 * every GoGoPass entry this app builds: the More tile, the Me card and the Me
 * row. Outside LINE the list is returned unchanged.
 */
export function withoutGoGoPassInLineMiniApp<T extends { readonly href: string }>(
  items: readonly T[],
  inLineMiniApp: boolean,
): readonly T[] {
  return inLineMiniApp ? items.filter((item) => item.href !== GOGOPASS_HREF) : items;
}

export function resolveCustomerServices(input: {
  chrome: ResolvedAppChrome;
  goLinkMode: "hidden" | "comingSoon" | "enabled";
  allowedProfileHrefs: readonly string[];
  /** Running inside the LINE MINI App, where GoGoPass is not offered. */
  inLineMiniApp?: boolean;
}): readonly CustomerServiceEntry[] {
  const items = [
    entry("shop", "Shop", "/shops"),
    entry("travel", "Travel", "/category/Travel"),
    entry("deals", "Promos", "/coupons"),
  ];
  if (input.chrome.features.quest === "live")
    items.push(entry("quest", "Quests", "/quest"));
  items.push(entry("favorite", "Favorites", "/favorite", true));
  if (input.goLinkMode !== "hidden")
    items.push({
      ...entry("golink", "GoLink", "/golink"),
      state: input.goLinkMode === "comingSoon" ? "comingSoon" : "available",
    });
  items.push(
    ...withoutGoGoPassInLineMiniApp(
      gatedCustomerServices.filter((service) =>
        input.allowedProfileHrefs.includes(service.href),
      ),
      input.inLineMiniApp === true,
    ),
  );
  if (input.chrome.features.referral === "live")
    items.push(entry("referral", "Invite Friends", "/referral", true));
  return items;
}

/** Home grid: up to seven services, then More (Gojek's 4x2 launcher). */
export const HOME_SERVICE_SLOTS = 7;

// GoGoPass has no Home entry: the owner dropped the Home strip on 2026-09-27
// (a5e28339b) and kept it reachable from More (the `membership` tile, which
// /membership turns into the paywall or the manage view) and the Me card.
// It therefore never fills a Home grid slot either.
const HOME_GRID_EXCLUDED = new Set(["membership"]);

/** A service a member may pin to Home: never GoGoPass, never More itself. */
export function isHomePinnableService(id: string): boolean {
  return id !== "more" && !HOME_GRID_EXCLUDED.has(id);
}

/**
 * Home grid for a member's saved order ("Your services" on All services).
 *
 * Takes the saved ids IN ORDER that `services` still contains — `services` is
 * resolveCustomerServices' output, so country, platform, product-access and
 * flag policy already hold and a saved id can never make a hidden service
 * visible — skips GoGoPass, More, unknown ids and duplicates, and stops at
 * HOME_SERVICE_SLOTS. More is always appended last. With no saved order, or
 * one where nothing is still eligible, Home keeps today's default grid.
 */
export function resolveHomeCustomerServices(
  services: readonly CustomerServiceEntry[],
  preference?: readonly string[] | null,
): readonly CustomerServiceEntry[] {
  if (preference && preference.length > 0) {
    const byId = new Map(services.map((service) => [service.id, service]));
    const picked: CustomerServiceEntry[] = [];
    const seen = new Set<string>();
    for (const id of preference) {
      if (picked.length >= HOME_SERVICE_SLOTS) break;
      const service = byId.get(id);
      if (!service || seen.has(id) || !isHomePinnableService(id)) continue;
      seen.add(id);
      picked.push(service);
    }
    if (picked.length > 0) return [...picked, entry("more", "More", "/services")];
  }
  const primary = new Set([
    "shop",
    "travel",
    "deals",
    "quest",
    "favorite",
    "golink",
  ]);
  // Empty slots fill only from services this member is ALREADY eligible for:
  // `services` is resolveCustomerServices' output, so hidden stays hidden and
  // nothing is invented to complete a row. A short row stays short.
  const fill = services.filter(
    (service) => !primary.has(service.id) && !HOME_GRID_EXCLUDED.has(service.id),
  );
  return [
    ...[...services.filter((service) => primary.has(service.id)), ...fill].slice(
      0,
      HOME_SERVICE_SLOTS,
    ),
    entry("more", "More", "/services"),
  ];
}
