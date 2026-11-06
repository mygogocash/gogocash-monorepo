import { describe, expect, it, vi } from "vitest";

import {
  fetchGoLinkServerResolution,
  parseGoLinkServerDecision,
} from "@mobile/api/golinkPreview";

/*
 * #2587 slice 1 — the wire client for the server's GoGoLink decision. Every
 * failure must come back as null so the hook falls back to the client
 * resolver; nothing half-parsed may reach the result dialog.
 */

const DECISION = {
  status: "matched",
  reason: "catalog_match",
  brand_token: "shopee",
  was_short_link: false,
  offer: {
    _id: "offer-shopee",
    offer_id: 5031,
    merchant_id: 103877,
    source: "involve",
    offer_name: "Shopee",
    offer_name_display: "Shopee",
    commission_store: 0.29,
    logo: "shopee.png",
    isXtra: false,
  },
};

function respond(body: unknown, status = 201) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  ) as unknown as typeof fetch;
}

describe("fetchGoLinkServerResolution", () => {
  it("posts resolve + country to /golink/preview and returns preview and decision", async () => {
    const fetchImpl = respond({
      title: "Serum",
      imageUrl: null,
      description: null,
      price: "199 THB",
      resolvedUrl: "https://shopee.co.th/",
      decision: DECISION,
    });

    const result = await fetchGoLinkServerResolution({
      apiUrl: "https://api.example/",
      country: "th",
      fetchImpl,
      url: " https://shopee.co.th/ ",
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/golink/preview",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ url: "https://shopee.co.th/", resolve: true, country: "TH" }),
      }),
    );
    expect(result).toEqual({
      preview: {
        title: "Serum",
        imageUrl: null,
        description: null,
        price: "199 THB",
        resolvedUrl: "https://shopee.co.th/",
      },
      decision: {
        status: "matched",
        reason: "catalog_match",
        brandToken: "shopee",
        wasShortLink: false,
        offer: expect.objectContaining({
          _id: "offer-shopee",
          offer_id: 5031,
          merchant_id: 103877,
          source: "involve",
          commission_store: 0.29,
          isXtra: false,
        }),
      },
    });
  });

  it("omits a country that is not ISO-2", async () => {
    const fetchImpl = respond({ decision: DECISION });
    await fetchGoLinkServerResolution({
      apiUrl: "https://api.example",
      country: "Thailand",
      fetchImpl,
      url: "https://shopee.co.th/",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ url: "https://shopee.co.th/", resolve: true }),
      }),
    );
  });

  it.each([
    ["a 400 from an API that predates resolve", respond({ message: "bad" }, 400)],
    ["a 429 rate limit", respond({}, 429)],
    ["decision: null (server resolver failed)", respond({ title: null, decision: null })],
    ["no decision field", respond({ title: null })],
    [
      "a transport failure",
      vi.fn(async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    ],
  ])("returns null on %s", async (_label, fetchImpl) => {
    await expect(
      fetchGoLinkServerResolution({
        apiUrl: "https://api.example",
        fetchImpl,
        url: "https://shopee.co.th/",
      }),
    ).resolves.toBeNull();
  });
});

describe("parseGoLinkServerDecision", () => {
  it.each([
    ["an unknown status", { ...DECISION, status: "maybe" }],
    ["an unknown reason", { ...DECISION, reason: "vibes" }],
    ["matched without an offer", { ...DECISION, offer: null }],
    ["an offer on a non-matched status", { ...DECISION, status: "unmatched", reason: "no_catalog_match" }],
    ["a non-object", "matched"],
  ])("rejects %s", (_label, value) => {
    expect(parseGoLinkServerDecision(value)).toBeNull();
  });

  // #4951: without this the server's refusal is dropped and the client
  // fallback decides instead.
  it("accepts the server's ShopeeFood refusal", () => {
    expect(
      parseGoLinkServerDecision({
        ...DECISION,
        status: "unmatched",
        reason: "shopee_food_not_supported",
        offer: null,
      }),
    ).toEqual({
      status: "unmatched",
      reason: "shopee_food_not_supported",
      brandToken: "shopee",
      wasShortLink: false,
      offer: null,
    });
  });

  it("drops untyped offer fields and unknown sources instead of trusting them", () => {
    const decision = parseGoLinkServerDecision({
      ...DECISION,
      offer: { ...DECISION.offer, source: "evil", offer_id: "5031", isXtra: "yes" },
    });
    expect(decision?.offer).toEqual(
      expect.objectContaining({ source: undefined, offer_id: undefined, isXtra: false }),
    );
  });

  // #3130 — the click-out needs only the shop identity; the server loads the
  // shop link itself. An older API still sends `tracking_link`; drop it.
  it("keeps an Xtra offer's shop identity and never its raw tracking link", () => {
    const decision = parseGoLinkServerDecision({
      ...DECISION,
      reason: "xtra_shop_match",
      offer: {
        ...DECISION.offer,
        isXtra: true,
        xtraShopId: 12700335,
        tracking_link: "https://invol.co/aff_x",
        commission_store: 71.47,
      },
    });
    expect(decision?.offer).toEqual(
      expect.objectContaining({
        isXtra: true,
        xtraShopId: 12700335,
        commission_store: 71.47,
      }),
    );
    expect(decision?.offer).not.toHaveProperty("tracking_link");
    expect(JSON.stringify(decision)).not.toContain("invol.co");
  });

  // #3129 — the result dialog picks the member rate with the shop page's rule,
  // which reads product-type rows (percent rows, fixed amounts). Only the
  // fields that rule reads survive, and only as plain values.
  it("keeps the product-type fields the shop page's rate rule reads, and nothing else", () => {
    const decision = parseGoLinkServerDecision({
      ...DECISION,
      offer: {
        ...DECISION.offer,
        commission_store: 0,
        product_type: [
          { name: "Team plans", commission_info: "14.7", is_tagline: false },
          {
            name: "12-month plan",
            pay_in: "cash",
            amount: 17.64,
            currency: "USD",
            tracking_link: "https://invol.co/aff_row",
            partner: { rate: 25.2 },
          },
          "not a row",
          { tracking_link: "https://invol.co/aff_only" },
        ],
      },
    });
    expect(decision?.offer?.product_type).toEqual([
      { name: "Team plans", commission_info: "14.7", is_tagline: false },
      { name: "12-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
    ]);
    expect(JSON.stringify(decision)).not.toContain("invol.co");
    expect(JSON.stringify(decision)).not.toContain("25.2");
  });

  it("leaves product_type out when the server sends no usable rows", () => {
    for (const product_type of [undefined, null, "rows", [], [{ tracking_link: "x" }]]) {
      const decision = parseGoLinkServerDecision({
        ...DECISION,
        offer: { ...DECISION.offer, product_type },
      });
      expect(decision?.offer?.product_type).toBeUndefined();
    }
  });
});
