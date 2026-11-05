import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { tryMockAdminFeaturesRequest } from "./mockAdminFeatures";

/**
 * #5535: the mock refuses a save that turns Off the tier RevenueCat maps (its
 * GoGoPass Plus), in the API's words and before any write, as the API does
 * (founder, 4 Nov 2026, batch 4 item 8). Every other save goes through. The
 * classic tier list has no reset hook, so a test that writes puts it back.
 */
const PLUS = "tier_plus";
const BASIC = "tier_basic";

type Tier = { id: string; name: string; isActive: boolean };

function save(id: string, body: Record<string, unknown>) {
  return tryMockAdminFeaturesRequest({
    method: "PUT",
    path: ["admin", "membership", "tiers", id],
    searchParams: new URLSearchParams(),
    body,
  });
}

function tier(id: string): Tier {
  const result = tryMockAdminFeaturesRequest({
    method: "GET",
    path: ["admin", "membership", "tiers"],
    searchParams: new URLSearchParams(),
    body: undefined,
  });
  if (!result) throw new Error("no answer for the tiers");
  const found = (result.body as { data: Tier[] }).data.find(
    (row) => row.id === id,
  );
  if (!found) throw new Error(`no tier ${id}`);
  return found;
}

describe("the classic tier mock and the tier RevenueCat maps (#5535)", () => {
  // The API turns any present is_active but true into false; the classic page
  // sends isActive, which the mock reads too.
  it.each([
    [{ is_active: false }],
    [{ is_active: "false" }],
    [{ is_active: null }],
    [{ isActive: false }],
  ])(
    "refuses %j on GoGoPass Plus in the API's words, and writes nothing",
    (off) => {
      const before = tier(PLUS);

      const result = save(PLUS, { ...off, name: "Renamed" });

      expect(result?.status).toBe(409);
      expect(result?.body).toMatchObject({
        statusCode: 409,
        code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
        message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
        path: "/admin/membership/tiers/tier_plus",
      });
      expect(Object.keys(result?.body as object).sort()).toEqual([
        "code",
        "message",
        "path",
        "statusCode",
        "timestamp",
      ]);
      expect(tier(PLUS)).toEqual(before);
    },
  );

  it.each([
    [{ isActive: true, is_active: true }],
    [{ is_active: "true" }],
    [{ isActive: true }],
  ])("lets %j through on GoGoPass Plus, as the API does", (on) => {
    const result = save(PLUS, on);

    expect(result?.status).toBe(200);
    expect(tier(PLUS).isActive).toBe(true);
  });

  it("still turns another tier Off", () => {
    try {
      const result = save(BASIC, { isActive: false });

      expect(result?.status).toBe(200);
      expect(tier(BASIC).isActive).toBe(false);
    } finally {
      save(BASIC, { isActive: true });
    }
  });
});
