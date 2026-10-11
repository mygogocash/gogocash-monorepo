import { DISCOVER_SAMPLES, withLiveShops, type DiscoverProduct } from "@mobile/screens/guide/discover/discoverGuideModel";
import type { ShopsGuideStore } from "@mobile/screens/guide/shops/ShopsGuide";

export type SavedTab = "brands" | "shops" | "products";

/**
 * รายการโปรด, layout A (owner picked 2026-10-11): one tab per kind, in the owner's order
 * (brand > shop > product). "Products" already reads ผลิตภัณฑ์, so the tab says "Items"
 * (สินค้า); the count words are today's ("98 brands", "4,369 shops", "16 products").
 */
export const SAVED_TABS: readonly { label: string; unit: string; value: SavedTab }[] = [
  { label: "Brands", unit: "brands", value: "brands" },
  { label: "Shops", unit: "shops", value: "shops" },
  { label: "Items", unit: "products", value: "products" },
];

/** Saved product ids (newest first) as Discover cards; an unknown id or a shop not live today is left out. */
export function savedProducts(refs: readonly string[], stores: readonly ShopsGuideStore[]): DiscoverProduct[] {
  const byId = new Map(DISCOVER_SAMPLES.map((sample) => [sample.id, sample]));
  const samples = refs.flatMap((ref) => {
    const sample = byId.get(ref);
    return sample ? [sample] : [];
  });
  return withLiveShops(samples, stores);
}

const needleOf = (query: string) => query.trim().toLowerCase();

/** The saved brands or shops whose name holds the search, any case. */
export function filterSavedStores<T extends ShopsGuideStore>(stores: readonly T[], query: string): T[] {
  const needle = needleOf(query);
  return needle ? stores.filter((store) => store.brand.toLowerCase().includes(needle)) : [...stores];
}

/** The saved products whose Thai or English name, or shop, holds the search. */
export function filterSavedProducts(products: readonly DiscoverProduct[], query: string): DiscoverProduct[] {
  const needle = needleOf(query);
  if (!needle) return [...products];
  return products.filter((product) =>
    [product.name.th, product.name.en, product.shop].some((words) => words.toLowerCase().includes(needle)),
  );
}
