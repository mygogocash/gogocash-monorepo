import { describe, expect, it } from "vitest";

import {
  ACTIVATION_DETAIL_PAYLOAD_KEYS,
  BANGKOK_ACTIVATION_UTC_OFFSET_MINUTES,
  activationDetailProperties,
  bangkokActivationTime,
  destinationHostFromUrl,
  destinationKindFromUrl,
} from "../activation-detail";

describe("bangkokActivationTime", () => {
  it("given 2026-07-31T17:00Z > then it is 2026-08-01 00:00 Saturday in Bangkok", () => {
    const facets = bangkokActivationTime(new Date("2026-07-31T17:00:00.000Z"));
    expect(facets).toEqual({
      occurred_local_date: "2026-08-01",
      occurred_local_hour: 0,
      occurred_local_dow: 6,
    });
  });

  it("given 2026-07-31T16:59:59.999Z > then it is still Friday 23:59 Bangkok", () => {
    const facets = bangkokActivationTime(
      new Date("2026-07-31T16:59:59.999Z"),
    );
    expect(facets.occurred_local_date).toBe("2026-07-31");
    expect(facets.occurred_local_hour).toBe(23);
    expect(facets.occurred_local_dow).toBe(5);
  });

  it("pins the offset at UTC+07:00", () => {
    expect(BANGKOK_ACTIVATION_UTC_OFFSET_MINUTES).toBe(420);
  });
});

describe("destinationHostFromUrl / destinationKindFromUrl", () => {
  it("given a Shopee product path > then it reports the host without www and kind product", () => {
    const url = "https://www.shopee.co.th/opaanlp/33910323/46611519741?utm=x";
    expect(destinationHostFromUrl(url)).toBe("shopee.co.th");
    expect(destinationKindFromUrl(url)).toBe("product");
  });

  it("given a Lazada product URL > then kind is product", () => {
    expect(
      destinationKindFromUrl(
        "https://www.lazada.co.th/products/pdp-i4970961305.html",
      ),
    ).toBe("product");
  });

  it("given a shop path > then kind is shop", () => {
    expect(
      destinationKindFromUrl("https://shopee.co.th/shop/12345"),
    ).toBe("shop");
  });

  it("given a junk string > then host and kind are undefined", () => {
    expect(destinationHostFromUrl("not a url")).toBeUndefined();
    expect(destinationKindFromUrl("not a url")).toBeUndefined();
  });
});

describe("activationDetailProperties", () => {
  const now = new Date("2026-07-31T17:00:00.000Z");

  it("always stamps Bangkok time and never returns the destination URL", () => {
    const props = activationDetailProperties({
      brandName: "Shopee",
      inventoryKind: "golink",
      destinationUrl:
        "https://shopee.co.th/opaanlp/33910323/46611519741?user=secret",
      productTitle: "Air Fryer 5L",
      now,
    });
    expect(props.occurred_local_date).toBe("2026-08-01");
    expect(props.occurred_local_hour).toBe(0);
    expect(props.brand_name).toBe("Shopee");
    expect(props.inventory_kind).toBe("golink");
    expect(props.destination_host).toBe("shopee.co.th");
    expect(props.destination_kind).toBe("product");
    expect(props.product_title).toBe("Air Fryer 5L");
    expect(JSON.stringify(props)).not.toContain("user=secret");
    expect(JSON.stringify(props)).not.toContain("opaanlp/33910323");
  });

  it("stringifies shop_id and drops empty identity fields", () => {
    const props = activationDetailProperties({
      shopId: 9988,
      shopName: "  ",
      brandName: "",
      now,
    });
    expect(props.shop_id).toBe("9988");
    expect(props.shop_name).toBeUndefined();
    expect(props.brand_name).toBeUndefined();
  });

  it("lists every payload key the projector must allow", () => {
    expect([...ACTIVATION_DETAIL_PAYLOAD_KEYS]).toEqual([
      "occurred_local_date",
      "occurred_local_hour",
      "occurred_local_dow",
      "brand_name",
      "inventory_kind",
      "shop_id",
      "shop_name",
      "destination_host",
      "destination_kind",
      "product_title",
    ]);
  });
});
