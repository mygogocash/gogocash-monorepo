import { describe, expect, it } from "vitest";

import { brandsTabView } from "./brandsTabView";

describe("brandsTabView", () => {
  it("given no view > then the Brands tab opens the brands-by-country view", () => {
    expect(brandsTabView(new URLSearchParams())).toBe("brands");
  });

  it("given ?view=links > then the full list of tracking links shows, as before", () => {
    expect(brandsTabView(new URLSearchParams("view=links"))).toBe("links");
  });

  it("given a country deep link > then it stays on the brands view", () => {
    expect(brandsTabView(new URLSearchParams("country=SG"))).toBe("brands");
  });

  it("given the alert email's link with a status filter > then the list of tracking links opens, filtered as before", () => {
    expect(brandsTabView(new URLSearchParams("status=pending_review"))).toBe(
      "links",
    );
  });

  it("given a link with a market filter > then the list of tracking links opens, filtered as before", () => {
    expect(brandsTabView(new URLSearchParams("market=TH"))).toBe("links");
  });
});
