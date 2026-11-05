import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { tryMockAdminFeaturesRequest } from "./mockAdminFeatures";

/**
 * #5535: the mock refuses a save that turns Off the tier RevenueCat maps (its
 * GoGoPass Plus), in the API's words and before any write, as the API does
 * (founder, 4 Nov 2026, batch 4 item 8). Every other save goes through.
 * #5547: before that, as the API's pipe does, it refuses any body key the
 * API's tier DTOs do not declare, so the classic page's old camelCase body is
 * a 400 here too (#5535 review Low 6). The classic tier list has no reset
 * hook, so a test that changes a tier puts it back.
 */
const PLUS = "tier_plus";
const BASIC = "tier_basic";

type Tier = { id: string; name: string } & Record<string, unknown>;

function send(method: string, path: string[], body: unknown) {
  return tryMockAdminFeaturesRequest({
    method,
    path: ["admin", "membership", "tiers", ...path],
    searchParams: new URLSearchParams(),
    body,
  });
}

function save(id: string, body: Record<string, unknown>) {
  return send("PUT", [id], body);
}

function tiers(): Tier[] {
  const result = send("GET", [], undefined);
  if (!result) throw new Error("no answer for the tiers");
  return (result.body as { data: Tier[] }).data;
}

function tier(id: string): Tier {
  const found = tiers().find((row) => row.id === id);
  if (!found) throw new Error(`no tier ${id}`);
  return found;
}

describe("the classic tier mock and the tier RevenueCat maps (#5535)", () => {
  // The API turns any present is_active but true into false.
  it.each([
    [{ is_active: false }],
    [{ is_active: "false" }],
    [{ is_active: null }],
    [{ is_active: 0 }],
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

  // GoGoPass Plus is On, so these leave it On.
  it.each([[{ is_active: true }], [{ is_active: "true" }]])(
    "lets %j through on GoGoPass Plus, as the API does",
    (on) => {
      const result = save(PLUS, on);

      expect(result?.status).toBe(200);
      expect(result?.body).toMatchObject({ id: PLUS, ...on });
    },
  );

  it("still turns another tier Off", () => {
    try {
      const result = save(BASIC, { is_active: false });

      expect(result?.status).toBe(200);
      expect(tier(BASIC).is_active).toBe(false);
    } finally {
      save(BASIC, { is_active: true });
    }
  });
});

describe("the classic tier mock refuses a body key the API's DTOs do not declare (#5547)", () => {
  it("saves and adds the API's fields, which the reads find next to its own", () => {
    const created = send("POST", [], {
      name: "Gold",
      price: 99.99,
      currency: "THB",
      benefits: ["Gold cashback"],
      cashback_bonus_percent: 7.25,
      is_active: true,
      sort_order: 2,
    });
    if (!created) throw new Error("no answer for the add");
    expect(created.status).toBe(200);
    const id = (created.body as Tier).id;
    try {
      expect(tier(id)).toMatchObject({
        name: "Gold",
        price: 99.99,
        currency: "THB",
        benefits: ["Gold cashback"],
        cashback_bonus_percent: 7.25,
        is_active: true,
        sort_order: 2,
        memberCount: 0,
      });

      const saved = save(id, { price: 109.5, cashback_bonus_percent: 8 });
      expect(saved?.status).toBe(200);
      expect(tier(id)).toMatchObject({
        price: 109.5,
        cashback_bonus_percent: 8,
      });
    } finally {
      send("DELETE", [id], undefined);
    }
  });

  it.each([
    [
      "isActive with is_active false on GoGoPass Plus, before the Off refusal",
      PLUS,
      { is_active: false, isActive: false },
      "property isActive should not exist",
    ],
    [
      "the classic page's old save body",
      BASIC,
      {
        name: "Basic",
        description: "Starter cashback",
        monthlyPrice: 0,
        annualPrice: 0,
        color: "#64748b",
        icon: "star",
        benefits: [],
        cashbackRate: 5,
        maxCashbackPerMonth: 5000,
        isActive: true,
      },
      "property description should not exist, property monthlyPrice should not exist, property annualPrice should not exist, property color should not exist, property icon should not exist, property cashbackRate should not exist, property maxCashbackPerMonth should not exist, property isActive should not exist",
    ],
  ])(
    "answers %s with the pipe's 400, and writes nothing",
    (_label, id, body, words) => {
      const before = tier(id);

      const result = save(id, body);

      expect(result?.status).toBe(400);
      expect(result?.body).toEqual({
        statusCode: 400,
        message: words,
        timestamp: expect.any(String),
        path: `/admin/membership/tiers/${id}`,
      });
      expect(tier(id)).toEqual(before);
    },
  );

  it("answers the classic page's old add, with its member count, with the pipe's 400, and adds nothing", () => {
    const before = tiers().length;

    const result = send("POST", [], {
      name: "Gold",
      monthlyPrice: 99,
      isActive: true,
      memberCount: 0,
    });

    expect(result?.status).toBe(400);
    expect(result?.body).toEqual({
      statusCode: 400,
      message:
        "property monthlyPrice should not exist, property isActive should not exist, property memberCount should not exist",
      timestamp: expect.any(String),
      path: "/admin/membership/tiers",
    });
    expect(tiers()).toHaveLength(before);
  });
});
