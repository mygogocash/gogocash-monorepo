/**
 * Per-market customer home composer.
 *
 * One document per market. The ordered `modules[]` array is a replace-set
 * (same class as app-open popup sets): the posted list IS the layout.
 * Admin can reorder, show, and hide. Admin cannot invent a module id, and
 * cannot drop a catalog member — hide it instead.
 *
 * An empty collection is today's Thailand home order of the closed library.
 * Desktop GoLink and mobile BrowseShortcuts are chrome, not composer modules.
 * `quest_promo` is the Daily Bonus rewarded-ad card. Android mounts it when
 * `EXPO_PUBLIC_ENABLE_REWARDED_ADS` is on; web and iOS unmount. Hide the slot
 * to keep home unchanged.
 */

export const HOME_LAYOUT_MODULE_IDS = [
  "hero_banners",
  "top_brands",
  "categories",
  "landing_rails",
  "quest_promo",
] as const;
export type HomeLayoutModuleId = (typeof HOME_LAYOUT_MODULE_IDS)[number];

export const HOME_LAYOUT_MODULE_STATES = ["hidden", "live"] as const;
export type HomeLayoutModuleState = (typeof HOME_LAYOUT_MODULE_STATES)[number];

export type HomeLayoutModule = {
  id: HomeLayoutModuleId;
  state: HomeLayoutModuleState;
};

export type HomeLayoutModuleLike = {
  id?: unknown;
  state?: unknown;
};

/**
 * Today's Thailand home order of the closed library.
 *
 * HomeHeroBanners → TopBrandSection → BrandCategorySection → PromoSection
 * (landing rails). `quest_promo` is live in the compiled default so the Daily
 * Bonus card can appear without a new admin save; hide it per market to drop
 * the card.
 */
export const COMPILED_DEFAULT_HOME_LAYOUT: readonly HomeLayoutModule[] = [
  { id: "hero_banners", state: "live" },
  { id: "top_brands", state: "live" },
  { id: "categories", state: "live" },
  { id: "landing_rails", state: "live" },
  { id: "quest_promo", state: "live" },
];

export const HOME_LAYOUT_MODULE_LABELS: Record<HomeLayoutModuleId, string> = {
  hero_banners: "Hero banners",
  top_brands: "Top brands",
  categories: "Categories",
  landing_rails: "Landing rails",
  quest_promo: "Quest promo",
};

export const HOME_LAYOUT_MUST_NAME_EVERY_MODULE_MESSAGE =
  "Home layout must name every catalog module once. Admin can hide a module, not delete it from the catalog.";

export const HOME_LAYOUT_UNKNOWN_MODULE_MESSAGE =
  "Unknown home module. Admin cannot invent a module id.";

export function isHomeLayoutModuleId(
  value: unknown,
): value is HomeLayoutModuleId {
  return (
    typeof value === "string" &&
    (HOME_LAYOUT_MODULE_IDS as readonly string[]).includes(value)
  );
}

export function isHomeLayoutModuleState(
  value: unknown,
): value is HomeLayoutModuleState {
  return (
    typeof value === "string" &&
    (HOME_LAYOUT_MODULE_STATES as readonly string[]).includes(value)
  );
}

export function isCompleteHomeLayout(
  modules: readonly HomeLayoutModuleLike[],
): modules is HomeLayoutModule[] {
  if (modules.length !== HOME_LAYOUT_MODULE_IDS.length) return false;
  const seen = new Set<HomeLayoutModuleId>();
  for (const row of modules) {
    if (!isHomeLayoutModuleId(row.id) || !isHomeLayoutModuleState(row.state)) {
      return false;
    }
    if (seen.has(row.id)) return false;
    seen.add(row.id);
  }
  for (const id of HOME_LAYOUT_MODULE_IDS) {
    if (!seen.has(id)) return false;
  }
  return true;
}

/**
 * Turn stored (or untrusted public) rows into a closed layout.
 *
 * Unknown ids are dropped. Duplicates keep the first. An empty result is
 * the compiled Thailand order — never "hide everything". Missing catalog
 * members are appended in compiled-default order so a truncated payload
 * cannot delete a module, only reorder the ones it named.
 */
export function resolveHomeLayout(
  stored: readonly HomeLayoutModuleLike[] | null | undefined,
): HomeLayoutModule[] {
  const sanitized: HomeLayoutModule[] = [];
  const seen = new Set<HomeLayoutModuleId>();
  for (const row of stored ?? []) {
    if (!isHomeLayoutModuleId(row.id) || !isHomeLayoutModuleState(row.state)) {
      continue;
    }
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    sanitized.push({ id: row.id, state: row.state });
  }
  if (sanitized.length === 0) {
    return COMPILED_DEFAULT_HOME_LAYOUT.map((module) => ({ ...module }));
  }
  for (const fallback of COMPILED_DEFAULT_HOME_LAYOUT) {
    if (!seen.has(fallback.id)) {
      sanitized.push({ ...fallback });
    }
  }
  return sanitized;
}

export function liveHomeLayoutModuleIds(
  modules: readonly HomeLayoutModule[],
): HomeLayoutModuleId[] {
  return modules
    .filter((module) => module.state === "live")
    .map((module) => module.id);
}
