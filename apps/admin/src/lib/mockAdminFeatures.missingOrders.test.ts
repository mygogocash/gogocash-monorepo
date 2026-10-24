import { describe, expect, it } from "vitest";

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
});
