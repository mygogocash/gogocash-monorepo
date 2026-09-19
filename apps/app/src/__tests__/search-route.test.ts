import { describe, expect, it } from "vitest";

import {
  SEARCH_QUERY_PARAM_KEY,
  SEARCH_ROUTE_PATHNAME,
  buildSearchRouteHref,
  parseSearchRouteQuery,
} from "@mobile/search/searchRoute";

/**
 * UX-03 — one route/query contract for search continuity: deep links,
 * submit-sync and the desktop redirect all speak the same param.
 */
describe("parseSearchRouteQuery (UX-03-AC04)", () => {
  it("passes a plain term through normalized", () => {
    expect(parseSearchRouteQuery("Traveloka")).toBe("Traveloka");
    expect(parseSearchRouteQuery("  Shopee  ")).toBe("Shopee");
  });

  it("keeps Thai terms and punctuation intact", () => {
    expect(parseSearchRouteQuery("ช้อปปี้")).toBe("ช้อปปี้");
    expect(parseSearchRouteQuery("Nike Air Max 90")).toBe("Nike Air Max 90");
  });

  it("takes the first value of a repeated param", () => {
    expect(parseSearchRouteQuery(["Shopee", "Lazada"])).toBe("Shopee");
  });

  it("maps empty, missing and malformed values to no query", () => {
    expect(parseSearchRouteQuery("")).toBe("");
    expect(parseSearchRouteQuery("   ")).toBe("");
    expect(parseSearchRouteQuery([])).toBe("");
    expect(parseSearchRouteQuery(undefined)).toBe("");
    expect(parseSearchRouteQuery(null)).toBe("");
    expect(parseSearchRouteQuery(42)).toBe("");
    expect(parseSearchRouteQuery({ q: "x" })).toBe("");
  });
});

describe("buildSearchRouteHref (UX-03-AC01/AC06)", () => {
  it("round-trips terms with spaces and Thai through the href", () => {
    expect(buildSearchRouteHref("Nike Air Max 90")).toBe(
      "/search?q=Nike%20Air%20Max%2090",
    );
    const thai = buildSearchRouteHref("ช้อปปี้");
    expect(thai.startsWith("/search?q=")).toBe(true);
    expect(parseSearchRouteQuery(decodeURIComponent(thai.slice("/search?q=".length)))).toBe(
      "ช้อปปี้",
    );
  });

  it("drops the param for an empty query", () => {
    expect(buildSearchRouteHref("")).toBe("/search");
    expect(buildSearchRouteHref("   ")).toBe("/search");
  });

  it("pins the route contract", () => {
    expect(SEARCH_ROUTE_PATHNAME).toBe("/search");
    expect(SEARCH_QUERY_PARAM_KEY).toBe("q");
  });
});
