import { describe, expect, it } from "vitest";

import {
  getGoGoV2Domain,
  getGoGoV2Domains,
} from "@mobile/v2/navigation/productDomains";

describe("GoGoCash 2.0 product domains", () => {
  it("keeps five stable native destinations", () => {
    expect(getGoGoV2Domains("native").map((item) => item.id)).toEqual([
      "home",
      "shop",
      "earn",
      "wallet",
      "me",
    ]);
  });

  it("keeps the mini-app shell lighter", () => {
    expect(getGoGoV2Domains("mini").map((item) => item.id)).toEqual([
      "home",
      "shop",
      "wallet",
      "me",
    ]);
  });

  it("maps the new domains onto stable existing routes during migration", () => {
    expect(getGoGoV2Domain("shop")?.href).toBe("/discover");
    expect(getGoGoV2Domain("earn")?.href).toBe("/quest");
    expect(getGoGoV2Domain("wallet")?.href).toBe("/wallet");
    expect(getGoGoV2Domain("me")?.href).toBe("/profile");
  });
});
