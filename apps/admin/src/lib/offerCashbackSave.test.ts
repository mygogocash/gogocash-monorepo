import { describe, expect, it } from "vitest";
import { appendCashbackPatchFields } from "./offerCashbackSave";

describe("appendCashbackPatchFields", () => {
  it("given manual commission and max cap > then appends numeric cashback fields", () => {
    const fd = new FormData();
    appendCashbackPatchFields(fd, {
      commission_store: 7,
      max_cap: 500,
      all_product_types: true,
      product_types: [],
      competitor_rates: [],
    });

    expect(fd.get("commission_store")).toBe("7");
    expect(fd.get("max_cap")).toBe("500");
    expect(fd.get("all_product_types")).toBe("true");
    expect(fd.get("product_types")).toBe("[]");
    expect(fd.get("competitor_rates")).toBe("[]");
  });

  it("given a Shopback rate > then appends competitor_rates JSON", () => {
    const fd = new FormData();
    appendCashbackPatchFields(fd, {
      commission_store: 7,
      max_cap: 500,
      all_product_types: true,
      product_types: [],
      competitor_rates: [
        {
          platform: "shopback",
          net_rate_percent: 8,
          as_of: "2026-08-31",
          caveat: "in_app_only",
        },
      ],
    });

    expect(fd.get("competitor_rates")).toBe(
      JSON.stringify([
        {
          platform: "shopback",
          net_rate_percent: 8,
          as_of: "2026-08-31",
          caveat: "in_app_only",
        },
      ]),
    );
  });

  it("given null commission > then omits commission_store", () => {
    const fd = new FormData();
    appendCashbackPatchFields(fd, {
      commission_store: null,
      max_cap: null,
      all_product_types: false,
      product_types: [],
      competitor_rates: [],
    });

    expect(fd.get("commission_store")).toBeNull();
    expect(fd.get("all_product_types")).toBe("false");
  });

  it("given Max cap switched Off (null) > then it sends an empty max_cap, so the server stores no cap instead of keeping the old one (#2837)", () => {
    const fd = new FormData();
    appendCashbackPatchFields(fd, {
      commission_store: 5,
      max_cap: null,
      all_product_types: true,
      product_types: [],
      competitor_rates: [],
    });

    expect(fd.get("max_cap")).toBe("");
  });

  it("given Max cap On with an amount > then it sends that amount", () => {
    const fd = new FormData();
    appendCashbackPatchFields(fd, {
      commission_store: 5,
      max_cap: 50,
      all_product_types: true,
      product_types: [],
      competitor_rates: [],
    });

    expect(fd.get("max_cap")).toBe("50");
  });
});
