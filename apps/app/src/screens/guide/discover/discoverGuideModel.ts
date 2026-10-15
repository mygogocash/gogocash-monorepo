import type { WebProductDiscoverySort } from "@mobile/design/webDesignParity";
import type { ShopsGuideStore } from "@mobile/screens/guide/shops/ShopsGuide";

/** The phosphor glyph a sample's picture draws (the drawing's duotone icons). */
export type DiscoverIcon =
  | "Backpack"
  | "Bicycle"
  | "Book"
  | "Camera"
  | "Coffee"
  | "CookingPot"
  | "Dress"
  | "Drop"
  | "Eyeglasses"
  | "GameController"
  | "Headphones"
  | "Laptop"
  | "SneakerMove"
  | "SuitcaseRolling"
  | "Television"
  | "Watch";

/**
 * One sample product, as drawn on the canvas (owner picked layout 1,
 * 2026-10-11). The system has no product data yet, so the name, picture and
 * prices are samples; the shop is real and lends the card its live rate.
 */
export type DiscoverSample = {
  id: string;
  name: { en: string; th: string };
  icon: DiscoverIcon;
  shop: string;
  /** Satang. */
  price: number;
  /** Satang; only a real old price shows the "-N%" tag. */
  oldPrice: number | null;
  tint: string;
  /** A directory category, as today's chips name it. */
  category: string;
  /** For "Latest". */
  addedAt: string;
};

export type DiscoverProduct = DiscoverSample & {
  /** The shop's live rate, "4.4%". */
  cashback: string;
  href: string;
  shopId: string;
  logoUri: string;
  shopTint: string;
};

function sample(
  id: string,
  en: string,
  th: string,
  icon: DiscoverIcon,
  shop: string,
  [price, oldPrice]: readonly [number, number | null],
  tint: string,
  category: string,
  addedAt: string,
): DiscoverSample {
  return { addedAt, category, icon, id, name: { en, th }, oldPrice: oldPrice === null ? null : oldPrice * 100, price: price * 100, shop, tint };
}

/** In today's "Popular" order (the drawing's grid reads earbuds, runner, watch, backpack). */
export const DISCOVER_SAMPLES: readonly DiscoverSample[] = [
  sample("earbuds", "Noise-cancelling wireless earbuds", "หูฟังไร้สาย ตัดเสียงรบกวน", "Headphones", "AliExpress", [1290, 1590], "#EAF1FB", "Electronics", "2026-09-02"),
  sample("runner", "Lightweight running shoes", "รองเท้าวิ่ง น้ำหนักเบา", "SneakerMove", "Supersports", [2390, 3190], "#FDEFE6", "Fashion", "2026-09-05"),
  sample("watch", "Smartwatch with heart-rate tracking", "สมาร์ตวอทช์ วัดชีพจร", "Watch", "Power Buy", [3990, null], "#EEEAFB", "Electronics", "2026-09-08"),
  sample("pack", "Laptop backpack", "กระเป๋าเป้ใส่โน้ตบุ๊ก", "Backpack", "Shein", [459, 599], "#E6FAF5", "Fashion", "2026-09-11"),
  sample("case", "24-inch suitcase", "กระเป๋าเดินทาง 24 นิ้ว", "SuitcaseRolling", "Shopee", [1890, 2490], "#FFF5D9", "Travel", "2026-09-01"),
  sample("pot", "1.8-litre rice cooker", "หม้อหุงข้าว 1.8 ลิตร", "CookingPot", "Lotus's", [990, null], "#F4F6F5", "Home & Living", "2026-09-04"),
  sample("laptop", "14-inch laptop", "โน้ตบุ๊ก 14 นิ้ว", "Laptop", "Power Buy", [18990, 21990], "#EAF1FB", "Electronics", "2026-09-07"),
  sample("dress", "Floral dress", "ชุดเดรสลายดอก", "Dress", "Shein", [389, null], "#FBEAF0", "Fashion", "2026-09-10"),
  sample("serum", "Face serum, 30 ml", "เซรั่มบำรุงผิว 30 มล.", "Drop", "Sephora", [1450, 1690], "#FBEAF0", "Health & Beauty", "2026-10-09"),
  sample("book", "Translated novel, paperback", "นิยายแปล ปกอ่อน", "Book", "Kinokuniya", [395, null], "#FFF5D9", "Education", "2026-10-03"),
  sample("pad", "Wireless game controller", "จอยเกมไร้สาย", "GameController", "AliExpress", [690, 890], "#EEEAFB", "Electronics", "2026-10-07"),
  sample("shades", "Clear-frame sunglasses", "แว่นกันแดด กรอบใส", "Eyeglasses", "Shein", [259, null], "#E6FAF5", "Fashion", "2026-09-14"),
  sample("tv", "55-inch smart TV", "สมาร์ททีวี 55 นิ้ว", "Television", "Power Buy", [15990, 18990], "#EAF1FB", "Electronics", "2026-09-17"),
  sample("camera", "Mirrorless camera", "กล้องมิเรอร์เลส", "Camera", "Power Buy", [24900, null], "#F4F6F5", "Electronics", "2026-09-20"),
  sample("bike", "20-inch folding bike", "จักรยานพับ 20 นิ้ว", "Bicycle", "Supersports", [8900, 10900], "#FDEFE6", "Others", "2026-09-23"),
  sample("coffee", "Drip coffee, 10 sachets", "กาแฟดริป 10 ซอง", "Coffee", "Lotus's", [159, null], "#FDEFE6", "Food & Grocery", "2026-10-05"),
];

/** Keeps the samples whose shop is in today's list, each with that shop's rate and page. */
export function withLiveShops(samples: readonly DiscoverSample[], stores: readonly ShopsGuideStore[]): DiscoverProduct[] {
  const byName = new Map(stores.map((store) => [store.brand.trim().toLowerCase(), store]));
  return samples.flatMap((item) => {
    const store = byName.get(item.shop.toLowerCase());
    return store
      ? [{ ...item, cashback: store.cashback, href: store.href, logoUri: store.logoUri, shopId: store.id, shopTint: store.tint }]
      : [];
  });
}

function rateOf(product: DiscoverProduct): number {
  return Number.parseFloat(product.cashback) || 0;
}

export function discoverResults({
  category,
  products,
  query,
  sort,
}: {
  category: string;
  products: readonly DiscoverProduct[];
  query: string;
  sort: WebProductDiscoverySort;
}): DiscoverProduct[] {
  const words = query.trim().toLowerCase();
  const shown = products.filter(
    (product) =>
      (category === "All" || product.category === category) &&
      (!words || [product.name.en, product.name.th, product.shop].some((value) => value.toLowerCase().includes(words))),
  );
  // Array sort is stable, so ties keep the "Popular" order.
  if (sort === "newest") return [...shown].sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  if (sort === "highCashback") return [...shown].sort((a, b) => rateOf(b) - rateOf(a));
  return shown;
}

/** The "-N%" tag: the saving cut down to a whole percent (never rounded up). */
export function discountPercent(price: number, oldPrice: number | null): number | null {
  if (oldPrice === null || oldPrice <= price) return null;
  return Math.floor(((oldPrice - price) * 100) / oldPrice);
}

/** "฿1,290", or "฿12,345.05" when there are satang (stored whole, so nothing is rounded). */
export function formatSatang(satang: number): string {
  const baht = String(Math.floor(satang / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const rest = satang % 100;
  return rest ? `฿${baht}.${String(rest).padStart(2, "0")}` : `฿${baht}`;
}
