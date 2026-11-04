import { describe, expect, it, vi } from "vitest";

import { mockUsers } from "@/app/api/mock/data";
import { tryMockAdminFeaturesRequest } from "./mockAdminFeatures";

/**
 * #3481 — the member page reads one member's claims by `userId` and a status
 * list. Asserted through the mock's real entry point, so these are the same
 * answers the screen gets in mock mode.
 */

type Claim = { id: string; userId: string; status: string };

function list(params: Record<string, string>): Claim[] {
  const result = tryMockAdminFeaturesRequest({
    method: "GET",
    path: ["admin", "missing-orders"],
    searchParams: new URLSearchParams({ page: "1", limit: "100", ...params }),
    body: undefined,
  });
  expect(result?.status).toBe(200);
  const body = result?.body as { data: Claim[] } | undefined;
  return body?.data ?? [];
}

describe("mock missing-orders list (#3481)", () => {
  it("filters by userId", () => {
    const userId = mockUsers[1]._id;

    const rows = list({ userId });

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.userId === userId)).toBe(true);
  });

  it("filters by a comma list of statuses", () => {
    const rows = list({ status: "approved,rejected" });

    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.status))).toEqual(
      new Set(["approved", "rejected"]),
    );
  });

  it("combines the member and the status list", () => {
    const userId = mockUsers[0]._id;

    const rows = list({ userId, status: "pending,under_review" });

    expect(rows.map((row) => row.status)).toEqual(["pending"]);
    expect(list({ userId, status: "approved,rejected" })).toEqual([]);
  });

  it("filters by partner and by frame (#3502)", () => {
    expect(list({ partner: "involve" }).length).toBeGreaterThan(0);
    expect(list({ partner: "impact" })).toEqual([]);
    expect(
      list({ stage: "to_send" }).every((row) => row.status === "pending"),
    ).toBe(true);
    expect(list({ stage: "paid" })).toEqual([]);
  });

  it("submit moves a New claim to Submitted once, then refuses with 409 (#3503)", () => {
    const userId = mockUsers[3]._id;
    const [claim] = list({ userId, status: "pending" });
    const submit = () =>
      tryMockAdminFeaturesRequest({
        method: "PUT",
        path: ["admin", "missing-orders", claim.id, "submit"],
        searchParams: new URLSearchParams(),
        body: {},
      });

    expect(submit()?.status).toBe(200);
    expect(list({ userId }).map((row) => row.status)).toEqual(["under_review"]);
    expect(submit()?.status).toBe(409);
  });

  /*
   * #3115 (D27): the no_answer frame lists the Submitted claims sent to the
   * partner 30 or more days ago, and the stats count the same claims.
   */
  it("#3115 > the no_answer frame lists Submitted claims sent 30 or more days ago, and the stats count them", () => {
    const userId = mockUsers[6]._id;
    const [claim] = list({ userId, status: "pending" });
    const submit = tryMockAdminFeaturesRequest({
      method: "PUT",
      path: ["admin", "missing-orders", claim.id, "submit"],
      searchParams: new URLSearchParams(),
      body: {},
    });
    expect(submit?.status).toBe(200);

    // Just sent, so not yet 30 days old: not in the no-answer frame.
    expect(list({ stage: "no_answer" }).map((row) => row.id)).not.toContain(
      claim.id,
    );

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(Date.now() + 30 * 86_400_000 + 60_000));
      const rows = list({ stage: "no_answer" });
      expect(rows.map((row) => row.id)).toContain(claim.id);
      expect(rows.every((row) => row.status === "under_review")).toBe(true);

      const stats = tryMockAdminFeaturesRequest({
        method: "GET",
        path: ["admin", "missing-orders", "stats"],
        searchParams: new URLSearchParams(),
        body: undefined,
      });
      const body = stats?.body as { byStage: { noAnswer: number } } | undefined;
      expect(body?.byStage.noAnswer).toBe(rows.length);
    } finally {
      vi.useRealTimers();
    }
  });
});
