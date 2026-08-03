import { describe, expect, it } from "vitest";

import { sortClaimBrandOptionsLiveFirst } from "@mobile/account/useClaimBrandOptions";

/**
 * #1342 — the Missing Orders selector showed delisted brands mixed among live
 * ones, which read as broken. The fix is ORDER, not removal.
 *
 * A claim is filed against a PAST purchase, so a brand that has since gone dark
 * is still claimable. Filtering those out is exactly the regression #1093 fixed
 * when Shopee and Lazada vanished from this form, so the property that matters
 * here is that nothing is ever dropped.
 */
const option = (label: string, live: boolean) => ({ label, live, offerId: label });

describe("claim brand option order (#1342)", () => {
  it("puts live brands ahead of delisted ones", () => {
    const sorted = sortClaimBrandOptionsLiveFirst([
      option("Codashop", false),
      option("Agoda", true),
      option("TikTok Shop", false),
      option("Shopee", true),
    ]);

    expect(sorted.map((o) => o.label)).toEqual([
      "Agoda",
      "Shopee",
      "Codashop",
      "TikTok Shop",
    ]);
  });

  // The regression guard. If this ever becomes a filter, a shopper who bought
  // from a brand before it was delisted silently loses the ability to claim it.
  it("never drops a delisted brand — every input survives", () => {
    const input = [
      option("Codashop", false),
      option("Agoda", true),
      option("TikTok Shop", false),
    ];
    const sorted = sortClaimBrandOptionsLiveFirst(input);

    expect(sorted).toHaveLength(input.length);
    expect([...sorted].map((o) => o.label).sort()).toEqual(
      input.map((o) => o.label).sort(),
    );
    expect(sorted.some((o) => o.live === false)).toBe(true);
  });

  it("keeps the API's name order inside each group (stable sort)", () => {
    const sorted = sortClaimBrandOptionsLiveFirst([
      option("Agoda", true),
      option("Banana IT", true),
      option("Klook", true),
      option("Codashop", false),
      option("TikTok Shop", false),
    ]);

    expect(sorted.map((o) => o.label)).toEqual([
      "Agoda",
      "Banana IT",
      "Klook",
      "Codashop",
      "TikTok Shop",
    ]);
  });

  it("does not mutate the caller's array", () => {
    const input = [option("Codashop", false), option("Agoda", true)];
    sortClaimBrandOptionsLiveFirst(input);

    expect(input.map((o) => o.label)).toEqual(["Codashop", "Agoda"]);
  });

  it("handles empty and all-live inputs without reordering surprises", () => {
    expect(sortClaimBrandOptionsLiveFirst([])).toEqual([]);
    expect(
      sortClaimBrandOptionsLiveFirst([
        option("Agoda", true),
        option("Shopee", true),
      ]).map((o) => o.label),
    ).toEqual(["Agoda", "Shopee"]);
  });
});
