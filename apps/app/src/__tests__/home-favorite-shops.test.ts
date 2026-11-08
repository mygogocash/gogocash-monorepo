import { describe, expect, it } from "vitest";

import type { TopBrandCard } from "@mobile/account/topBrandResource";
import type { CatalogBrand } from "@mobile/api/catalogMapper";
import { favoriteShopsOverflow, HOME_FAVORITE_SHOPS_FIT, resolveFavoriteShopChips } from "@mobile/screens/home/homeFavoriteShopsModel";

const card = (id: string, brand: string): TopBrandCard => ({
  brand,
  cashback: "5%",
  href: `/brand/${id}`,
  id,
  label: "",
  logoUri: `https://logo.test/${id}.png`,
  showGrabCoupon: false,
  tint: "#00AA80",
});

const saved = (id: string): CatalogBrand => ({
  cashback: "5%",
  category: "Shopping",
  expireInDays: null,
  href: `/brand/${id}`,
  id,
  isPlatform: false,
  isTopBrand: false,
  logo: `https://logo.test/${id}.png`,
  name: id,
  showGrabCoupon: false,
  tint: "#00AA80",
});

describe("resolveFavoriteShopChips", () => {
  it("given no server list > when the member hearted a Top Brand > then that shop is in the row", () => {
    const chips = resolveFavoriteShopChips(null, ["shopee"], [card("shopee", "Shopee"), card("lazada", "Lazada")]);
    expect(chips.map((chip) => chip.name)).toEqual(["Shopee"]);
    expect(chips[0]?.logoUri).toBe("https://logo.test/shopee.png");
  });

  it("given nothing saved > then the row is empty", () => {
    expect(resolveFavoriteShopChips(null, [], [card("shopee", "Shopee")])).toEqual([]);
  });

  // Founder report, 2026-11-08: Home showed at most four favourites and the row could not swipe.
  // The row now scrolls sideways, so the model keeps every saved shop, in the member's order.
  it("given the server list has seven shops > then the row keeps all seven, in order", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const chips = resolveFavoriteShopChips(ids.map(saved), [], []);
    expect(chips.map((chip) => chip.id)).toEqual(ids);
  });

  it("given no server list > when the member hearted six Top Brands > then all six are in the row, in Top Brands order", () => {
    const cards = ["a", "b", "c", "d", "e", "f", "g"].map((id) => card(id, id.toUpperCase()));
    const chips = resolveFavoriteShopChips(null, ["f", "a", "c", "b", "e", "d"], cards);
    expect(chips.map((chip) => chip.id)).toEqual(["a", "b", "c", "d", "e", "f"]);
  });
});

describe("favoriteShopsOverflow", () => {
  // Four logos plus Add fill a phone's width as drawn; a fifth shop no longer fits, so the row scrolls.
  it("given four or fewer shops > then the row keeps its drawn spread; given five or more > then it scrolls sideways", () => {
    expect(HOME_FAVORITE_SHOPS_FIT).toBe(4);
    expect([0, 1, 3, 4].map(favoriteShopsOverflow)).toEqual([false, false, false, false]);
    expect([5, 7, 30].map(favoriteShopsOverflow)).toEqual([true, true, true]);
  });
});
