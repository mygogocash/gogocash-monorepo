import { describe, expect, it } from "vitest";

import { FIXTURE_PRODUCTS_1A } from "./productFixtures";
import {
  DUPLICATE_SKU_MESSAGE,
  availableUnits,
  draftFromProduct,
  draftToSavePayload,
  emptyProductDraft,
  emptySizeDraft,
  filterProducts,
  findDuplicateSku,
  formatSatangMoney,
  paginateProducts,
  productNameSub,
  productStatusWord,
  productTieBreak,
  satangToThbInput,
  thbToSatang,
} from "./productModel";

describe("store products model", () => {
  it("tells products with one title apart by the SKU, else the slug (review round 1, L1)", () => {
    expect(
      productTieBreak({ default_sku: " GH-EAR-001 ", slug: "earbuds" }),
    ).toBe("SKU GH-EAR-001");
    expect(productTieBreak({ default_sku: "  ", slug: "earbuds" })).toBe(
      "earbuds",
    );
    expect(productTieBreak({ slug: "earbuds" })).toBe("earbuds");
  });

  it("maps status words Live, Draft, Archived", () => {
    expect(productStatusWord("published")).toBe("Live");
    expect(productStatusWord("draft")).toBe("Draft");
    expect(productStatusWord("archived")).toBe("Archived");
  });

  it("cuts satang to THB with two decimals, never rounded", () => {
    expect(formatSatangMoney(129_099)).toBe("1,290.99 THB");
    expect(formatSatangMoney(129_000.9)).toBe("1,290.00 THB");
    expect(formatSatangMoney(149_000)).toBe("1,490.00 THB");
    expect(thbToSatang("1,290.999")).toBe(129_099);
    expect(thbToSatang("12.3")).toBe(1230);
    expect(satangToThbInput(12_345)).toBe("123.45");
  });

  it("names the SKU or the size count under the product name", () => {
    expect(productNameSub(FIXTURE_PRODUCTS_1A[0]!)).toBe("GH-EAR-001");
    expect(productNameSub(FIXTURE_PRODUCTS_1A[1]!)).toBe("2 sizes");
    expect(productNameSub(FIXTURE_PRODUCTS_1A[2]!)).toBe("SM-TOTE-002");
  });

  it("counts available units as stock minus reserved", () => {
    expect(availableUnits(FIXTURE_PRODUCTS_1A[0]!)).toBe(39);
    expect(availableUnits(FIXTURE_PRODUCTS_1A[2]!)).toBe(0);
  });

  it("filters by name, SKU, status and shop", () => {
    expect(
      filterProducts(FIXTURE_PRODUCTS_1A, {
        search: "CASE",
        status: "",
        shop: "",
      }).map((row) => row._id),
    ).toEqual(["665f0c0ffee00000000000e3"]);
    expect(
      filterProducts(FIXTURE_PRODUCTS_1A, {
        search: "",
        status: "draft",
        shop: "",
      }).map((row) => row.title),
    ).toEqual(["Cotton tote bag"]);
    expect(
      filterProducts(FIXTURE_PRODUCTS_1A, {
        search: "",
        status: "",
        shop: "stylemart",
      }).map((row) => row.title),
    ).toEqual(["Cotton tote bag"]);
  });

  it("pages twenty at a time", () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      ...FIXTURE_PRODUCTS_1A[0]!,
      _id: `p${index}`,
      title: `Product ${index}`,
    }));
    const page2 = paginateProducts(many, 2, 20);
    expect(page2.page).toBe(2);
    expect(page2.total).toBe(25);
    expect(page2.rows).toHaveLength(5);
  });

  it("flags duplicate size SKUs for board 1E", () => {
    const sizes = [
      { ...emptySizeDraft(), sku: "GH-EAR-001" },
      { ...emptySizeDraft(), sku: "gh-ear-001" },
    ];
    expect(findDuplicateSku(sizes)).toBe("gh-ear-001");
    const draft = emptyProductDraft({
      brandId: "cs1",
      shopSlug: "gadgethub",
    });
    draft.title = "Dup";
    draft.sizes = sizes;
    const built = draftToSavePayload(draft);
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.error).toBe(DUPLICATE_SKU_MESSAGE);
  });

  it("builds a save payload and round-trips a list row", () => {
    const draft = draftFromProduct(FIXTURE_PRODUCTS_1A[0]!);
    expect(draft.title).toBe("Wireless earbuds");
    expect(draft.live).toBe(true);
    expect(draft.priceThb).toBe("1490.00");
    expect(draft.priceBeforeThb).toBe("");
    draft.title = "  Wireless earbuds pro  ";
    const built = draftToSavePayload(draft);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.payload.title).toBe("Wireless earbuds pro");
    expect(built.payload.status).toBe("published");
    expect(built.payload.price_amount).toBe(149_000);
    expect(built.payload.variants[0]?.sku).toBe("GH-EAR-001");
  });
});
