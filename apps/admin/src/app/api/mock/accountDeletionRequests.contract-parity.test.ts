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
 * instead of silently matching nothing (review r1 on #8892, L4). The read's
 * extra row, its total and the sort's own lines are pinned too (review r2 on
 * #8892, L4).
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
const API_MARKET = read("apps/api/src/utils/market.ts");

/** `UserService.findPendingDeletions`, from its name to its closing brace. */
const API_PENDING_READ =
  /\n {2}async findPendingDeletions\([\s\S]*?\n {2}\}\n/.exec(
    API_SERVICE,
  )?.[0] ?? "";

/**
 * `UserService.adminMemberListQuery`, the filter the pending read shares
 * with the member list: its search and market lines are checked here, not
 * anywhere in the file (review r2 on #8892, L2).
 */
const API_MEMBER_LIST_QUERY =
  /\n {2}private adminMemberListQuery\([\s\S]*?\n {2}\}\n/.exec(
    API_SERVICE,
  )?.[0] ?? "";

/** A top-level API function's body, one trimmed line each; [] when missing. */
function apiFunctionBody(name: string): string[] {
  const body =
    new RegExp(
      `\\nfunction ${name}\\([\\s\\S]*?\\)[^{]*\\{\\n([\\s\\S]*?)\\n\\}\\n`,
    ).exec(API_SERVICE)?.[1] ?? "";
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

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
    expect(API_PENDING_READ).toContain(
      "{ ...scopedQuery, ...pendingDeletionFilter() }",
    );
  });

  it("cuts where the API cuts: at most 500 rows, truncated past that", async () => {
    expect(API_SERVICE).toContain(
      "export const PENDING_DELETION_READ_CAP = 500;",
    );
    // One row past the cap is read, so a cut list can be told apart; the
    // total counts the rows kept, not the rows read.
    for (const line of [
      "PENDING_DELETION_READ_CAP + 1,",
      ".slice(0, PENDING_DELETION_READ_CAP);",
      "total: rows.length,",
      "totalPages: Math.ceil(rows.length / limit),",
      "truncated: read.length > PENDING_DELETION_READ_CAP,",
    ]) {
      expect(API_PENDING_READ).toContain(line);
    }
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

    // The API's sort, line by line: the deletion date, soonest first, a row
    // with no date last, then by id. The mock's rows all have a date.
    expect(API_PENDING_READ).toContain(".sort(bySoonestDeletion)");
    expect(apiFunctionBody("deletionDueTime")).toEqual([
      "const due = row.deletion_scheduled_for;",
      "if (due instanceof Date) return due.getTime();",
      "return typeof due === 'string' ? Date.parse(due) : Number.NaN;",
    ]);
    expect(apiFunctionBody("bySoonestDeletion")).toEqual([
      "const left = deletionDueTime(a);",
      "const right = deletionDueTime(b);",
      "const leftKnown = Number.isFinite(left);",
      "const rightKnown = Number.isFinite(right);",
      "if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;",
      "if (leftKnown && left !== right) return left - right;",
      "const leftId = String(a._id);",
      "const rightId = String(b._id);",
      "if (leftId === rightId) return 0;",
      "return leftId < rightId ? -1 : 1;",
    ]);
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

  it("hands search and market from the controller to the shared member filter, as the API does", () => {
    // Review r2 on #8892, L2: the two tests below read lines of the shared
    // filter; this pins that the pending read reaches it with both values.
    expect(API_CONTROLLER).toMatch(
      /this\.userService\.findPendingDeletions\(\s*page,\s*limit,\s*search,\s*market,\s*access,\s*\)/,
    );
    expect(API_PENDING_READ).toContain(
      "const scopedQuery = this.adminMemberListQuery(search, market, access);",
    );
  });

  it("searches the fields the API searches: username, email, address and mobile", async () => {
    // CodeRabbit on #8892: the mock searched username and email only.
    for (const field of ["username", "email", "address", "mobile"]) {
      expect(API_MEMBER_LIST_QUERY).toContain(
        `{ ${field}: { $regex: escapedSearch, $options: 'i' } },`,
      );
    }
    const u3 = mockUsers.find((user) => user._id === "u3");

    expect(
      ids(await get({ deletion: "pending", search: String(u3?.mobile) })),
    ).toEqual(["u3"]);
    expect(
      ids(await get({ deletion: "pending", search: String(u3?.address) })),
    ).toEqual(["u3"]);
  });

  it("filters by market as the API does: Thailand holds members with no market, any other market only its own", async () => {
    // CodeRabbit on #8892: the mock ignored `market`. Mock members carry no
    // market, so only Thailand's list, or no market at all, holds them.
    expect(API_MEMBER_LIST_QUERY).toContain(
      "const marketFilter = parseMarketListFilter(requestedMarket);",
    );
    expect(API_MEMBER_LIST_QUERY).toContain(
      "query.market = marketListFilterMatch(marketFilter);",
    );
    // Thailand's own rule, read from the API (review r2 on #8892, L2).
    expect(API_MARKET).toContain("export const DEFAULT_MARKET: Market = 'TH';");
    expect(API_MARKET).toContain(
      "return market === DEFAULT_MARKET ? { $in: [DEFAULT_MARKET, null] } : market;",
    );

    expect(ids(await get({ deletion: "pending", market: "VN" }))).toEqual([]);
    // A second code, so a mock that empties VN alone fails (review r2, L3).
    expect(ids(await get({ deletion: "pending", market: "SG" }))).toEqual([]);
    expect(ids(await get({ deletion: "pending", market: "TH" }))).toEqual([
      "u3",
    ]);
    expect(ids(await get({ deletion: "pending", market: "th" }))).toEqual([
      "u3",
    ]);
    // Not a two-letter code: the API drops the clause, so the whole list.
    expect(ids(await get({ deletion: "pending", market: "Thailand" }))).toEqual(
      ["u3"],
    );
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
