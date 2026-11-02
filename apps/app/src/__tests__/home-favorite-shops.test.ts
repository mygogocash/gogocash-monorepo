import { describe, expect, it } from "vitest";

import type { TopBrandCard } from "@mobile/account/topBrandResource";
import type { CatalogBrand } from "@mobile/api/catalogMapper";
import { resolveFavoriteShopChips } from "@mobile/screens/home/homeFavoriteShopsModel";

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

  it("given the server list has six shops > then the row shows the first four", () => {
    const chips = resolveFavoriteShopChips(["a", "b", "c", "d", "e", "f"].map(saved), [], []);
    expect(chips.map((chip) => chip.id)).toEqual(["a", "b", "c", "d"]);
  });
});
