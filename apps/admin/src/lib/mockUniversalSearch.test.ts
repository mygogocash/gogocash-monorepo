import { describe, expect, it } from "vitest";
import {
  mockUniversalSearch,
  type MockUniversalSearchConversion,
} from "@/lib/mockUniversalSearch";

const SAMPLE: MockUniversalSearchConversion[] = [
  {
    conversion_id: 5001,
    offer_name: "Lazada TH",
    conversion_status: "approved",
    aff_sub1: "member-th-1",
    adv_sub2: "order_0001",
    adv_sub3: "TH",
  },
  {
    conversion_id: 5002,
    offer_name: "Shopee TH",
    conversion_status: "pending",
    aff_sub1: "member-th-1",
    adv_sub2: "ORDER_0002",
    adv_sub3: "TH",
  },
  {
    conversion_id: 9001,
    offer_name: "Shopee VN",
    conversion_status: "pending",
    aff_sub1: "member-vn-1",
    adv_sub2: "vn-777",
    adv_sub3: "VN",
  },
];

describe("mockUniversalSearch (#3132)", () => {
  it("refuses an empty or over-long query the way the API does", () => {
    expect(mockUniversalSearch("", SAMPLE).status).toBe(400);
    expect(mockUniversalSearch("   ", SAMPLE).status).toBe(400);
    expect(mockUniversalSearch("x".repeat(121), SAMPLE).status).toBe(400);
  });

  it("finds a partner record by conversion id and always returns compensations", () => {
    const res = mockUniversalSearch("5001", SAMPLE);
    expect(res.status).toBe(200);
    const body = res.body as {
      searched_as: string[];
      chains: Array<{
        matched_by: string[];
        conversions: Array<{ conversion_id: string }>;
        claims: unknown[];
        taps: unknown[];
        payouts: unknown[];
        compensations: Array<{ _id: string; order_number?: string }>;
      }>;
    };
    // A numeric id is also an order-number shape (same as the API classifier).
    expect(body.searched_as).toEqual(
      expect.arrayContaining(["partner_record"]),
    );
    expect(body.chains).toHaveLength(1);
    expect(body.chains[0].matched_by).toContain("partner_record");
    expect(body.chains[0].conversions[0].conversion_id).toBe("5001");
    expect(body.chains[0].claims).toEqual([]);
    expect(body.chains[0].taps).toEqual([]);
    expect(body.chains[0].payouts).toEqual([]);
    expect(body.chains[0].compensations.length).toBeGreaterThanOrEqual(1);
    expect(body.chains[0].compensations[0]).toMatchObject({
      order_number: "ORDER_0001",
      currency: "THB",
    });
    expect(body.chains[0].compensations[0]).not.toHaveProperty("reason");
    expect(body.chains[0].compensations[0]).not.toHaveProperty("admin_id");
  });

  it("finds a partner record by its order-number key, not by scanning free text", () => {
    const byKey = mockUniversalSearch("order_0001", SAMPLE);
    expect(byKey.status).toBe(200);
    const body = byKey.body as {
      searched_as: string[];
      chains: Array<{
        matched_by: string[];
        conversions: Array<{ conversion_id: string; order_number?: string }>;
        compensations: unknown[];
      }>;
      order_key_unavailable?: true;
    };
    expect(body.searched_as).toContain("order_number");
    expect(body.order_key_unavailable).toBeUndefined();
    expect(body.chains[0].matched_by).toContain("order_key");
    expect(body.chains[0].conversions[0].conversion_id).toBe("5001");
    expect(body.chains[0].conversions[0].order_number).toBe("ORDER_0001");
    expect(body.chains[0].compensations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ order_number: "ORDER_0001" }),
      ]),
    );

    const freeText = mockUniversalSearch("Lazada", SAMPLE);
    expect(freeText.status).toBe(200);
    expect((freeText.body as { chains: unknown[] }).chains).toEqual([]);
  });

  it("matches order-number keys case-blind, the way the API normalises them", () => {
    const res = mockUniversalSearch("Order_0002", SAMPLE);
    expect(res.status).toBe(200);
    const body = res.body as {
      chains: Array<{ conversions: Array<{ conversion_id: string }> }>;
    };
    expect(body.chains[0].conversions[0].conversion_id).toBe("5002");
  });

  it("returns no chains for a partner record id that is not in the mock catalog", () => {
    const res = mockUniversalSearch("999999", SAMPLE);
    expect(res.status).toBe(200);
    expect((res.body as { chains: unknown[] }).chains).toEqual([]);
  });
});
