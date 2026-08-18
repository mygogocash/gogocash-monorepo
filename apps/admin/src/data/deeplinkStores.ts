/** Advertiser / campaign-style targets for tracking links (admin-selectable; `store=` query param). */
export const DEEPLINK_STORE_OPTIONS: { id: string; label: string }[] = [
  { id: "global", label: "Default / other" },
  { id: "banana_it_th", label: "Banana IT (TH)" },
  { id: "adidas_th", label: "Adidas TH" },
  { id: "airasia_travel", label: "AirAsia Travel" },
  { id: "shopee_cps", label: "Shopee CPS" },
  { id: "shopee_cps_new", label: "Shopee CPS New" },
  { id: "lazada_cps", label: "Lazada CPS" },
  { id: "agoda_cps", label: "Agoda CPS" },
  { id: "grab_cps", label: "GrabFood CPS" },
];

export function isValidDeeplinkStoreId(id: string): boolean {
  return DEEPLINK_STORE_OPTIONS.some((s) => s.id === id);
}

/**
 * Shape check for a store id that is NOT in the curated list above.
 *
 * `deeplink_store_id` is written straight through as the `store=` query param by
 * `buildSuggestedAppDeeplink` — it is not an enum that selects a URL template —
 * and the real API does not validate it. So any slug-shaped advertiser id from
 * the network is legitimate; this only keeps out values that would corrupt the
 * query string (whitespace, `&`, `=`, `?`, `#`).
 */
export function isPlausibleDeeplinkStoreId(id: string): boolean {
  return /^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(id.trim());
}

/**
 * `store=` ids actually in use across our Involve brand rows.
 *
 * The curated list above is a hand-maintained snapshot, so any advertiser added
 * on the network was invisible in the picker (and `resolveDeeplinkStoreId` then
 * keyword-guessed, silently landing on `global`). Each brand row carries the
 * generated `appDeeplink`, whose `store=` param is the advertiser id we already
 * use for that brand — so the live set can be read back out of data the form has
 * already fetched, with no new endpoint.
 */
export function extractDeeplinkStoreIds(
  appDeeplinks: readonly (string | null | undefined)[],
): string[] {
  const ids = new Set<string>();
  for (const raw of appDeeplinks) {
    const value = raw?.trim();
    if (!value) continue;
    let store: string | null = null;
    try {
      store = new URL(value).searchParams.get("store");
    } catch {
      continue; // not a URL — nothing to read
    }
    const id = store?.trim();
    if (id && isPlausibleDeeplinkStoreId(id)) {
      ids.add(id);
    }
  }
  return [...ids].sort();
}

export type DeeplinkStoreOption = { id: string; label: string };

/**
 * Curated options first (they carry human labels), then any id discovered in our
 * own brand deeplinks, then the currently-saved value.
 *
 * Including `currentId` matters: without it a brand already pointing at an
 * advertiser missing from the curated list renders as "Default / other", which
 * reads as though no advertiser were set at all.
 */
export function mergeDeeplinkStoreOptions(options: {
  currentId?: string | null;
  derivedIds?: readonly string[];
}): DeeplinkStoreOption[] {
  const merged: DeeplinkStoreOption[] = [...DEEPLINK_STORE_OPTIONS];
  const seen = new Set(merged.map((o) => o.id));

  const add = (rawId: string | null | undefined, suffix: string) => {
    const id = rawId?.trim();
    if (!id || seen.has(id) || !isPlausibleDeeplinkStoreId(id)) return;
    seen.add(id);
    merged.push({ id, label: `${id}${suffix}` });
  };

  for (const id of options.derivedIds ?? []) add(id, " (in use)");
  add(options.currentId, " (saved)");

  return merged;
}

/**
 * Default advertiser id from saved admin value, else inferred from offer name / lookup (affiliate CPS rows).
 */
export function resolveDeeplinkStoreId(offer: {
  countries?: string;
  deeplink_store_id?: string | null;
  offer_name?: string;
  offer_name_display?: string;
  lookup_value?: string;
}): string {
  const saved = offer.deeplink_store_id?.trim();
  if (saved && isValidDeeplinkStoreId(saved)) return saved;
  const hay =
    `${offer.lookup_value ?? ""} ${offer.offer_name ?? ""} ${offer.offer_name_display ?? ""}`.toLowerCase();
  if (hay.includes("banana")) return "banana_it_th";
  if (hay.includes("adidas")) return "adidas_th";
  if (hay.includes("airasia")) return "airasia_travel";
  if (hay.includes("shopee") && /cps\s*new|shopee_cps_new|cpi\s*new/i.test(hay))
    return "shopee_cps_new";
  if (hay.includes("shopee")) return "shopee_cps";
  if (hay.includes("lazada")) return "lazada_cps";
  if (hay.includes("agoda")) return "agoda_cps";
  if (hay.includes("grab")) return "grab_cps";
  return "global";
}
