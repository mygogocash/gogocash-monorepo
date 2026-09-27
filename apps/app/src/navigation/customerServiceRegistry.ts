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

// Filter these using the SAME country, binary, platform and product-access
// policy as Profile. Relocating a service must never make it newly eligible.
export const gatedCustomerServices: readonly CustomerServiceEntry[] = [
  entry("membership", "GoGoPass", "/membership", true),
  entry("gototrack", "GoGoTrack", "/gototrack", true),
  entry("spend", "GoGoSpend", "/spend", true),
  entry("credit-score", "My Rating Score", "/credit-score", true),
];

export function resolveCustomerServices(input: {
  chrome: ResolvedAppChrome;
  goLinkMode: "hidden" | "comingSoon" | "enabled";
  allowedProfileHrefs: readonly string[];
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
    ...gatedCustomerServices.filter((service) =>
      input.allowedProfileHrefs.includes(service.href),
    ),
  );
  if (input.chrome.features.referral === "live")
    items.push(entry("referral", "Invite Friends", "/referral", true));
  return items;
}

/** Home grid: up to seven services, then More (Gojek's 4x2 launcher). */
export const HOME_SERVICE_SLOTS = 7;

// GoGoPass has its own Home entry (the membership strip under the grid), so it
// never also takes a tile.
const HOME_GRID_EXCLUDED = new Set(["membership"]);

export function resolveHomeCustomerServices(
  services: readonly CustomerServiceEntry[],
): readonly CustomerServiceEntry[] {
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
