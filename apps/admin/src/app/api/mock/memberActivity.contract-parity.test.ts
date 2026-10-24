import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { MEMBER_ACTIVITY_TYPES } from "@/types/memberActivity";
import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";

/**
 * #3477 — mock mode must serve `GET /admin/members/:userId/activity` in the
 * API's exact shape, so the member page looks the same locally as in
 * production. The API's declared types are parsed from source (`apps/admin`
 * does not depend on `apps/api`); the sanity checks make a rename fail here
 * instead of silently matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const API_TYPES_PATH =
  "apps/api/src/admin/member-activity/member-activity.types.ts";

function apiSource(): string {
  return readFileSync(resolve(REPO_ROOT, API_TYPES_PATH), "utf8");
}

function apiTypeList(): string[] {
  const block = apiSource().match(
    /export const MEMBER_ACTIVITY_TYPES = \[([\s\S]*?)\] as const;/,
  );
  expect(block, "MEMBER_ACTIVITY_TYPES not found in the API").toBeTruthy();
  return [...block![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

function apiEventFields(): string[] {
  const block = apiSource().match(
    /export type MemberActivityEvent = \{([\s\S]*?)\n\};/,
  );
  expect(block, "MemberActivityEvent not found in the API").toBeTruthy();
  return [...block![1].matchAll(/^\s{2}([a-z_]+):/gm)].map((m) => m[1]).sort();
}

function mockPage(query: Record<string, string> = {}) {
  const result = tryMockAdminFeaturesRequest({
    method: "GET",
    path: ["admin", "members", "665f0c0ffee0000000000001", "activity"],
    searchParams: new URLSearchParams(query),
    body: undefined,
  });
  expect(result?.status).toBe(200);
  return result!.body as {
    data: Record<string, unknown>[];
    meta: Record<string, number>;
  };
}

describe("member activity mock matches the API contract (#3477)", () => {
  it("parses the API's type list and event fields", () => {
    expect(apiTypeList().length).toBeGreaterThanOrEqual(10);
    expect(apiEventFields()).toContain("occurred_at");
  });

  it("the admin client knows exactly the API's event types", () => {
    expect([...MEMBER_ACTIVITY_TYPES]).toEqual(apiTypeList());
  });

  it("every mock event has exactly the API's fields and a known type", () => {
    const page = mockPage({ limit: "100" });
    expect(page.data.length).toBeGreaterThan(0);
    const known = new Set(apiTypeList());
    for (const event of page.data) {
      expect(Object.keys(event).sort()).toEqual(apiEventFields());
      expect(known.has(String(event.type))).toBe(true);
    }
    expect(Object.keys(page.meta).sort()).toEqual(
      ["limit", "page", "total", "totalPages"].sort(),
    );
  });

  it("filters and pages like the API: newest first, type, day range, total", () => {
    const all = mockPage({ limit: "100" });
    const times = all.data.map((e) => Date.parse(String(e.occurred_at)));
    expect(times).toEqual([...times].sort((a, b) => b - a));

    const paid = mockPage({ type: "withdrawal_paid,reward", limit: "1" });
    expect(paid.meta.total).toBe(
      all.data.filter((e) =>
        ["withdrawal_paid", "reward"].includes(String(e.type)),
      ).length,
    );
    expect(paid.data).toHaveLength(1);
    expect(paid.meta.totalPages).toBe(paid.meta.total);

    // Bangkok days, inclusive: 05:00Z on 16 Sep is noon on the 16th there.
    expect(
      mockPage({ from: "2026-09-10", to: "2026-09-16" }).data.map(
        (e) => e.type,
      ),
    ).toEqual(["invite_reward", "reward", "cashback_tracked"]);

    expect(mockPage({ limit: "500" }).meta.limit).toBe(100);
  });
});
