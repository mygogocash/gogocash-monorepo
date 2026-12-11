import { beforeEach, describe, expect, it } from "vitest";

import { __resetMockAdminV2ConversionsPartnersForTest } from "@/lib/mockAdminV2ConversionsPartners";
import { handleMockApiRequest } from "@/lib/mockApiCore";

type UnclaimedClaim = { claim_id: string; order_number: string };
type UnclaimedRow = { order_numbers: string[]; claims: UnclaimedClaim[] };

function get(path: string[], role = "super_admin") {
  return handleMockApiRequest({
    method: "GET",
    path,
    searchParams: new URLSearchParams(),
    body: undefined,
    role,
  });
}

describe("mock unclaimed orders", () => {
  beforeEach(() => {
    __resetMockAdminV2ConversionsPartnersForTest();
  });

  it("links only to claims the missing-orders mock can open", async () => {
    const list = await get(["admin", "money-operations", "unclaimed"]);
    expect(list.status).toBe(200);
    const rows = (list.body as { rows: UnclaimedRow[] }).rows;
    const claims = rows.flatMap((row) =>
      row.claims.map((claim) => ({ row, claim })),
    );
    expect(claims.length).toBeGreaterThan(0);

    for (const { row, claim } of claims) {
      expect(claim.claim_id).toMatch(/^[0-9a-f]{24}$/);
      expect(row.order_numbers).toContain(claim.order_number);
      const detail = await get(["admin", "missing-orders", claim.claim_id]);
      expect(detail.status).toBe(200);
      expect((detail.body as { orderId: string }).orderId).toBe(
        claim.order_number,
      );
    }
  });
});
