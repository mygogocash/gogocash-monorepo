export type CatalogShop = {
  id: string;
  brand: string;
  cashback: string;
  category: string;
  href: string;
};

export type CatalogSearchQuery = {
  query?: string;
  category?: string;
  sort?: "highest_cashback" | "lowest_cashback";
};

export type CatalogSearchPort = {
  search(query: CatalogSearchQuery): Promise<readonly CatalogShop[]>;
};

export type MatchOk = {
  ok: true;
  shopId: string;
  brand: string;
  cashback: string;
  category: string;
  href: string;
};

export type MatchFail = { ok: false; reason: string };
export type MatchResult = MatchOk | MatchFail;

const REFUSE_MATCH =
  "No confident shop match. Ask which brand rather than guessing.";

function cashbackPercent(cashback: string): number {
  return Number.parseFloat(cashback.replace("%", "")) || 0;
}

export function directoryStoreToCatalogShop(store: {
  id: string;
  brand: string;
  cashback: string;
  category: string;
  href: string;
}): CatalogShop {
  return {
    id: store.id,
    brand: store.brand,
    cashback: store.cashback,
    category: store.category,
    href: store.href,
  };
}

export function catalogShopToToolCard(shop: CatalogShop) {
  return {
    shopId: shop.id,
    brand: shop.brand,
    cashback: shop.cashback,
    category: shop.category,
    href: shop.href,
  };
}

function scoreShopHint(shop: CatalogShop, hint: string): number {
  const needle = hint.trim().toLowerCase();
  if (needle.length < 4) return 0;
  const name = shop.brand.toLowerCase();
  const id = shop.id.toLowerCase();
  if (name === needle || id === needle) return 1;
  if (
    needle.length >= 5 &&
    (name.startsWith(needle) || id.startsWith(needle))
  ) {
    return 0.9;
  }
  if (name.includes(needle) || id.includes(needle)) return 0.5;
  return 0;
}

export function matchShop(
  shops: readonly CatalogShop[],
  input: { shopId?: string; shopHint?: string },
): MatchResult {
  if (input.shopId) {
    const hit = shops.find((shop) => shop.id === input.shopId);
    if (!hit) {
      return { ok: false, reason: REFUSE_MATCH };
    }
    return toMatchOk(hit);
  }

  const hint = input.shopHint?.trim() ?? "";
  if (hint.length < 4) {
    return { ok: false, reason: REFUSE_MATCH };
  }

  const ranked = shops
    .map((shop) => ({ shop, score: scoreShopHint(shop, hint) }))
    .filter((row) => row.score >= 0.8)
    .sort((a, b) => b.score - a.score);

  // An exact brand/id hit wins even when a sibling prefixes the same stem
  // (Shopee vs Shopee Mall). Prefix-only ties still refuse.
  const exact = ranked.filter((row) => row.score === 1);
  if (exact.length === 1 && exact[0]) {
    return toMatchOk(exact[0].shop);
  }

  if (ranked.length !== 1 || !ranked[0]) {
    return { ok: false, reason: REFUSE_MATCH };
  }
  return toMatchOk(ranked[0].shop);
}

export function filterCatalogShops(
  shops: readonly CatalogShop[],
  query: CatalogSearchQuery = {},
): CatalogShop[] {
  const needle = query.query?.trim().toLowerCase() ?? "";
  const category = query.category?.trim().toLowerCase() ?? "";
  const activeCategory = category && category !== "all";

  const filtered = shops.filter((shop) => {
    const matchesCategory =
      !activeCategory || shop.category.toLowerCase() === category;
    const matchesQuery =
      !needle ||
      [shop.brand, shop.cashback, shop.category, shop.id].some((value) =>
        value.toLowerCase().includes(needle),
      );
    return matchesCategory && matchesQuery;
  });

  const sorted = [...filtered].sort((a, b) => {
    const delta = cashbackPercent(b.cashback) - cashbackPercent(a.cashback);
    if (query.sort === "lowest_cashback") return -delta;
    return delta;
  });
  return sorted;
}

function toMatchOk(shop: CatalogShop): MatchOk {
  return {
    ok: true,
    shopId: shop.id,
    brand: shop.brand,
    cashback: shop.cashback,
    category: shop.category,
    href: shop.href.startsWith("/") ? shop.href : `/shop/${shop.id}`,
  };
}
