import { describe, expect, it, vi } from "vitest";

import type { GoLinkProductPreview } from "@mobile/api/golinkPreview";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { resolvePublicOfferLogo } from "@mobile/api/offerLogo";
import { BRAND_LOGO_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import type { GoLinkResolutionState } from "@mobile/features/useGoLinkResolution";
import {
  deriveGoLinkResultV2,
  goLinkResultV2ShowsShopActions,
  type GoLinkResultV2Input,
} from "@mobile/screens/v2/golink/goLinkResultV2Model";

/*
 * The v2 link-preview model mirrors the legacy GoLinkResultDialog's
 * derivations. These cases pin each outcome, the precedence rules the legacy
 * dialog applies (preview before offer name, resolved URL before the pasted
 * one), and that the rate is the screen formatter's output, untouched.
 */

const API_URL = "https://api.example.test";
const PASTED = "https://s.shopee.co.th/3LPkLZg1iP";
const RESOLVED = "https://www.shopee.co.th/opaanlp/33910323/46611519741";

const OFFER: GoLinkOfferLike = {
  _id: "offer-1",
  commission_store: "8",
  logo_circle: "https://cdn.example.test/logos/shopee.png",
  offer_name: "shopee-th",
  offer_name_display: "Shopee",
};

const EMPTY_PREVIEW: GoLinkProductPreview = {
  description: null,
  imageUrl: null,
  price: null,
  resolvedUrl: null,
  title: null,
};

const FULL_PREVIEW: GoLinkProductPreview = {
  description: "A toner pad",
  imageUrl: "  https://cdn.example.test/p/pad.jpg  ",
  price: " 290 THB ",
  resolvedUrl: RESOLVED,
  title: "  Toner Pads 160ml  ",
};

function input(overrides: Partial<GoLinkResultV2Input> = {}): GoLinkResultV2Input {
  return {
    apiUrl: API_URL,
    formatCashbackLabel: () => "8%",
    href: PASTED,
    live: true,
    match: { offer: OFFER, status: "matched" },
    productPreview: EMPTY_PREVIEW,
    ...overrides,
  };
}

const NOTICE_STATUSES = [
  "unmatched",
  "product_not_covered",
  "coverage_check_failed",
  "link_unresolved",
] as const satisfies readonly GoLinkResolutionState["status"][];

describe("deriveGoLinkResultV2", () => {
  it("shows the skeleton while a live link is still resolving", () => {
    expect(deriveGoLinkResultV2(input({ match: { offer: null, status: "loading" } }))).toEqual({
      kind: "loading",
    });
  });

  it.each(NOTICE_STATUSES)("maps %s to its notice, with the source host and no rate", (status) => {
    const formatCashbackLabel = vi.fn(() => "8%");
    const result = deriveGoLinkResultV2(
      input({ formatCashbackLabel, match: { offer: null, status } }),
    );

    expect(result).toEqual({ kind: "notice", sourceHost: "s.shopee.co.th", status });
    expect(result).not.toHaveProperty("cashbackLabel");
    expect(formatCashbackLabel).not.toHaveBeenCalled();
    expect(goLinkResultV2ShowsShopActions(result)).toBe(false);
  });

  it("keeps a notice even if a stray offer rides along (the status decides, like legacy)", () => {
    const result = deriveGoLinkResultV2(input({ match: { offer: OFFER, status: "unmatched" } }));
    expect(result).toEqual({ kind: "notice", sourceHost: "s.shopee.co.th", status: "unmatched" });
  });

  it("shows the demo in fixtures mode whatever the match says, and never a rate", () => {
    const formatCashbackLabel = vi.fn(() => "8%");
    for (const status of ["loading", "matched", ...NOTICE_STATUSES] as const) {
      const result = deriveGoLinkResultV2(
        input({ formatCashbackLabel, live: false, match: { offer: OFFER, status } }),
      );
      expect(result).toEqual({ kind: "demo", sourceHost: "s.shopee.co.th" });
      expect(goLinkResultV2ShowsShopActions(result)).toBe(true);
    }
    expect(formatCashbackLabel).not.toHaveBeenCalled();
  });

  it("renders nothing but the close for a live match without an offer (legacy parity)", () => {
    const result = deriveGoLinkResultV2(input({ match: { offer: null, status: "matched" } }));
    expect(result).toEqual({ kind: "empty" });
    expect(goLinkResultV2ShowsShopActions(result)).toBe(false);
  });

  it("describes a match from the merchant when there is no product preview", () => {
    const result = deriveGoLinkResultV2(input());

    expect(result).toEqual({
      cashbackLabel: "8%",
      href: PASTED,
      kind: "matched",
      merchantLogoUri: resolveOfferMediaUrl(resolvePublicOfferLogo(OFFER), API_URL, {
        width: BRAND_LOGO_IMAGE_WIDTH,
      }),
      merchantName: "Shopee",
      productImageUri: undefined,
      productPriceLabel: null,
      productTitle: "Shopee",
      sourceHost: "s.shopee.co.th",
    });
    expect(result.kind === "matched" && result.merchantLogoUri).toBeTruthy();
    expect(goLinkResultV2ShowsShopActions(result)).toBe(true);
  });

  it("prefers the product preview's trimmed title, image and price when there is one", () => {
    const result = deriveGoLinkResultV2(input({ productPreview: FULL_PREVIEW }));

    expect(result).toMatchObject({
      kind: "matched",
      merchantName: "Shopee",
      productImageUri: "https://cdn.example.test/p/pad.jpg",
      productPriceLabel: "290 THB",
      productTitle: "Toner Pads 160ml",
    });
  });

  it("falls back to the offer name when the preview has an image but no title", () => {
    const result = deriveGoLinkResultV2(
      input({ productPreview: { ...EMPTY_PREVIEW, imageUrl: "https://cdn.example.test/p.jpg" } }),
    );
    expect(result).toMatchObject({
      productImageUri: "https://cdn.example.test/p.jpg",
      productPriceLabel: null,
      productTitle: "Shopee",
    });
  });

  it("uses the raw offer name when there is no display name, and has no logo without one", () => {
    const bare: GoLinkOfferLike = { commission_store: 4, offer_name: "lazada-th" };
    const result = deriveGoLinkResultV2(input({ match: { offer: bare, status: "matched" } }));

    expect(result).toMatchObject({
      kind: "matched",
      merchantLogoUri: undefined,
      merchantName: "lazada-th",
      productTitle: "lazada-th",
    });
  });

  it("takes the source host from the resolved URL before the pasted one", () => {
    const withResolved = deriveGoLinkResultV2(
      input({ productPreview: { ...EMPTY_PREVIEW, resolvedUrl: RESOLVED } }),
    );
    expect(withResolved).toMatchObject({ href: PASTED, sourceHost: "shopee.co.th" });

    const withoutResolved = deriveGoLinkResultV2(input());
    expect(withoutResolved).toMatchObject({ sourceHost: "s.shopee.co.th" });

    const noticeWithResolved = deriveGoLinkResultV2(
      input({
        match: { offer: null, status: "link_unresolved" },
        productPreview: { ...EMPTY_PREVIEW, resolvedUrl: RESOLVED },
      }),
    );
    expect(noticeWithResolved).toMatchObject({ sourceHost: "shopee.co.th" });
  });

  it("has an empty source host for a link it cannot parse", () => {
    const result = deriveGoLinkResultV2(
      input({ href: "not a link", match: { offer: null, status: "unmatched" } }),
    );
    expect(result).toMatchObject({ sourceHost: "" });
  });

  it("calls the screen's rate formatter once with the matched offer and shows its output verbatim", () => {
    const label = "  up-to 12.5 %  ";
    const formatCashbackLabel = vi.fn(() => label);
    const result = deriveGoLinkResultV2(input({ formatCashbackLabel }));

    expect(formatCashbackLabel).toHaveBeenCalledTimes(1);
    expect(formatCashbackLabel).toHaveBeenCalledWith(OFFER);
    expect(result).toMatchObject({ cashbackLabel: label, kind: "matched" });
  });

  it("carries a rate only on the matched kind", () => {
    const cases: GoLinkResultV2Input[] = [
      input({ match: { offer: null, status: "loading" } }),
      ...NOTICE_STATUSES.map((status) => input({ match: { offer: null, status } })),
      input({ live: false }),
      input({ match: { offer: null, status: "matched" } }),
    ];
    for (const item of cases) {
      const result = deriveGoLinkResultV2(item);
      expect(result.kind).not.toBe("matched");
      expect(Object.values(result).join(" ")).not.toContain("%");
    }
  });
});
