import { describe, expect, it } from "vitest";

import {
  API_SLOW_THRESHOLD_MS,
  toEndpointGroup,
} from "@mobile/analytics/endpointGroup";

describe("toEndpointGroup", () => {
  it("given static resource path > then keeps resource/action", () => {
    expect(toEndpointGroup("/withdraw/check")).toBe("withdraw/check");
    expect(toEndpointGroup("/user/profile")).toBe("user/profile");
    expect(toEndpointGroup("/gototrack/merchants")).toBe("gototrack/merchants");
  });

  it("given query or hash > then strips them", () => {
    expect(toEndpointGroup("/gototrack/merchants/search?q=shopee")).toBe(
      "gototrack/merchants/search",
    );
    expect(toEndpointGroup("/offer#panel")).toBe("offer");
  });

  it("given id-like segments > then replaces with :id", () => {
    expect(
      toEndpointGroup("/offer/favorite/550e8400-e29b-41d4-a716-446655440000"),
    ).toBe("offer/favorite/:id");
    expect(toEndpointGroup("/gototrack/screenshot/507f1f77bcf86cd799439011")).toBe(
      "gototrack/screenshot/:id",
    );
    expect(toEndpointGroup("/offer/favorite/42")).toBe("offer/favorite/:id");
    expect(toEndpointGroup("/offer/favorite/opaqueOfferToken99")).toBe(
      "offer/favorite/:id",
    );
  });

  it("given deep path > then caps at three segments", () => {
    expect(toEndpointGroup("/a/b/c/d/e")).toBe("a/b/c");
  });

  it("given camelCase action segment > then keeps it (not an id)", () => {
    expect(toEndpointGroup("/offer/saveMissingOrder")).toBe(
      "offer/saveMissingOrder",
    );
  });

  it("given empty or root > then unknown", () => {
    expect(toEndpointGroup("")).toBe("unknown");
    expect(toEndpointGroup("/")).toBe("unknown");
  });

  it("exports a stable slow threshold", () => {
    expect(API_SLOW_THRESHOLD_MS).toBe(3000);
  });
});
