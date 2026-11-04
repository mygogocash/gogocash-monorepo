import { describe, expect, it } from "vitest";

import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";

/**
 * #4069 — mock mode has no billing ledger. The benefits page must get the
 * API's empty page, not "endpoint not found", and never an invented payment.
 */
describe("member billing mock (#4069)", () => {
  it("GET /admin/members/:userId/billing is an empty ledger", () => {
    const result = tryMockAdminFeaturesRequest({
      method: "GET",
      path: ["admin", "members", "u1", "billing"],
      searchParams: new URLSearchParams("page=1&limit=100"),
      body: undefined,
    });
    expect(result?.status).toBe(200);
    expect(result?.body).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 100, totalPages: 0 },
      trial: { status: "unknown", first_event_at: null },
      recording: false,
    });
  });
});
