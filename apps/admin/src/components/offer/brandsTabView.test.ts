import { describe, expect, it } from "vitest";

import { brandsTabView, keepLinksView } from "./brandsTabView";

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

// #2850 follow-up: the link list's own URL writes must not drop it back to
// the brands view.
describe("keepLinksView", () => {
  it("given a list URL left without its own filters > then view=links is added, so the list stays open", () => {
    expect(keepLinksView("/brands")).toBe("/brands?view=links");
    expect(keepLinksView("/brands?country=SG")).toBe(
      "/brands?country=SG&view=links",
    );
  });

  it("given a URL that already opens the list > then it is left as is", () => {
    expect(keepLinksView("/brands?view=links")).toBe("/brands?view=links");
    expect(keepLinksView("/brands?status=approved")).toBe(
      "/brands?status=approved",
    );
    expect(keepLinksView("/brands?market=TH&view=links")).toBe(
      "/brands?market=TH&view=links",
    );
  });

  it("given whatever the path > then it opens the list", () => {
    for (const path of ["/brands", "/brands?tab=brands", "/brands?page=2"]) {
      const qs = keepLinksView(path).split("?")[1] ?? "";
      expect(brandsTabView(new URLSearchParams(qs))).toBe("links");
    }
  });
});
