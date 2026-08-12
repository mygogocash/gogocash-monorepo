import { describe, expect, it } from "vitest";

import {
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  projectEventPayload,
} from "../index";

describe("brand_detail_opened analytics contract (#1500)", () => {
  it("is an active, client-owned, PostHog-only product event", () => {
    expect(EVENT_ROUTING_POLICY.brand_detail_opened).toEqual(["PH"]);
    expect(EVENT_METADATA.brand_detail_opened).toMatchObject({
      source: "client",
      destinations: ["PH"],
      lifecycle: "active",
      pii: "none",
      consent_purpose: "product_analytics",
    });
  });

  it("keeps the historical browse events catalogued but without active producers", () => {
    expect(EVENT_METADATA.shop_click.lifecycle).toBe("planned");
    expect(EVENT_METADATA.brand_viewed.lifecycle).toBe("planned");
  });

  it("projects only the internal offer id, fixed source, and journey id", () => {
    expect(
      projectEventPayload(
        "brand_detail_opened",
        {
          brand_id: "offer-abc",
          source_section: "xtra",
          journey_id: "j_abc",
          brand_name: "Must never leave the app",
          href: "/shop/offer-abc?xtraShopId=9988",
          query_string: "xtraShopId=9988",
          search_term: "private query",
          tracking_link: "https://tracking.example/secret",
          deeplink_url: "https://merchant.example/product/1",
          xtra_shop_id: "9988",
        },
        { side: "client" },
      ),
    ).toEqual({
      brand_id: "offer-abc",
      source_section: "xtra",
      journey_id: "j_abc",
    });
  });
});
