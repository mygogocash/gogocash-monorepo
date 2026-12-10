import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockUsers } from "@/app/api/mock/data";
import { __resetMockAdminV2MembersQuestForTest } from "@/lib/mockAdminV2MembersQuest";
import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";

/**
 * Founder, 10 Dec 2026: GET /user?deletion=pending, the deletion requests
 * list. The mock answers as the API does: the same rows (a scheduled
 * deletion that is not done, no merged follower), soonest first, the
 * projection's fields only, `truncated`, and the same 400 for any other
 * `deletion` value. The API side (its filter, cap, cut rule, projection, sort
 * and message) is read from source, so a change or a rename fails here
 * instead of silently matching nothing (review r1 on #8892, L4).
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
/** A missing file reads as "", so the source checks below fail by name. */
const read = (path: string) => {
  const full = resolve(REPO_ROOT, path);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
};

const API_SERVICE = read("apps/api/src/user/user.service.ts");
const API_CONTROLLER = read("apps/api/src/user/user.controller.ts");

/** The keys of `PENDING_DELETION_PROJECTION`, as the API source lists them. */
function apiProjectionKeys(): string[] {
  const block =
    /export const PENDING_DELETION_PROJECTION = \{([^}]*)\}/.exec(
      API_SERVICE,
    )?.[1] ?? "";
  return [...block.matchAll(/(\w+):\s*1\b/g)].map((m) => m[1]).sort();
}

/** The clauses of `pendingDeletionFilter()`, one per line, as the API source lists them. */
function apiPendingFilterClauses(): string[] {
  const body =
    /function pendingDeletionFilter\(\)[^{]*\{\s*return \{([\s\S]*?)\};/.exec(
      API_SERVICE,
    )?.[1] ?? "";
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

const get = (params: Record<string, string>): Promise<MockApiResult> =>
  handleMockApiRequest({
    method: "GET",
    path: ["user"],
    searchParams: new URLSearchParams(params),
    body: undefined,
    role: "viewer",
  });

const scheduleDeletion = (userId: string): Promise<MockApiResult> =>
  handleMockApiRequest({
    method: "POST",
    path: ["withdraw", "delete-user-data"],
    searchParams: new URLSearchParams(),
    body: { userId },
    role: "super_admin",
  });

type Row = Record<string, unknown>;
type Page = { data: Row[]; truncated: boolean; pagination: Row };

const ids = (result: MockApiResult) =>
  (result.body as Page).data.map((row) => row._id);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-10T05:00:00.000Z"));
});

afterEach(() => {
  __resetMockAdminV2MembersQuestForTest();
  vi.useRealTimers();
});

describe("GET /user?deletion=pending: mock and API agree", () => {
  it("serves the seeded pending member, never the one already deleted", async () => {
    const result = await get({ deletion: "pending" });

    expect(result.status).toBe(200);
    expect(ids(result)).toEqual(["u3"]);
    expect((result.body as Page).truncated).toBe(false);
    expect((result.body as Page).pagination).toEqual({
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
  });

  it("lists the rows the API lists: a scheduled deletion not done, no merged follower", () => {
    // The mock's two checks are the first two clauses. It stamps only the
    // member it is asked to delete, so it has no follower to leave out.
    expect(apiPendingFilterClauses()).toEqual([
      "deletion_scheduled_for: { $ne: null },",
      "anonymized_at: null,",
      "deletion_follows_user_id: null,",
    ]);
    expect(API_SERVICE).toContain(
      "{ ...scopedQuery, ...pendingDeletionFilter() }",
    );
  });

  it("cuts where the API cuts: at most 500 rows, truncated past that", async () => {
    expect(API_SERVICE).toContain(
      "export const PENDING_DELETION_READ_CAP = 500;",
    );
    expect(API_SERVICE).toContain(
      "truncated: read.length > PENDING_DELETION_READ_CAP,",
    );
    for (const user of mockUsers) await scheduleDeletion(user._id);

    const result = (await get({ deletion: "pending" })).body as Page;

    expect(mockUsers.length).toBeGreaterThan(501);
    expect(result.truncated).toBe(true);
    expect(result.pagination.total).toBe(500);
  });

  it("sends the API projection's fields and no others", async () => {
    const keys = apiProjectionKeys();
    expect(keys).toEqual([
      "_id",
      "deletion_requested_at",
      "deletion_scheduled_for",
      "email",
      "market",
      "username",
    ]);

    const result = await get({ deletion: "pending" });

    for (const row of (result.body as Page).data) {
      expect(Object.keys(row).sort()).toEqual(keys);
    }
  });

  it("lists the soonest deletion first, as the API sorts", async () => {
    vi.setSystemTime(Date.parse("2026-12-01T05:00:00.000Z"));
    await scheduleDeletion("u7");
    vi.setSystemTime(Date.parse("2026-12-09T05:00:00.000Z"));
    await scheduleDeletion("u5");

    const result = await get({ deletion: "pending" });

    expect(API_SERVICE).toContain(".sort(bySoonestDeletion)");
    expect(ids(result)).toEqual(["u3", "u7", "u5"]);
  });

  it("narrows by search, never widens", async () => {
    await scheduleDeletion("u5");
    const u5 = (await get({ deletion: "pending" })).body as Page;
    const username = String(u5.data.find((row) => row._id === "u5")?.username);

    expect(ids(await get({ deletion: "pending", search: username }))).toEqual([
      "u5",
    ]);
    expect(
      ids(await get({ deletion: "pending", search: "no-such-member" })),
    ).toEqual([]);
  });

  it("refuses any other deletion value with the API's words", async () => {
    const message = 'deletion must be "pending".';
    expect(API_CONTROLLER).toContain(`'${message}'`);

    const result = await get({ deletion: "pendng" });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ message });
  });

  it("leaves the plain member list as it was", async () => {
    const result = await get({});

    expect(result.status).toBe(200);
    expect((result.body as Page).truncated).toBeUndefined();
    expect((result.body as Page).data.length).toBeGreaterThan(1);
  });
});
