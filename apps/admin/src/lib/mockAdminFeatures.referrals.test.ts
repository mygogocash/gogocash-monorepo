import { describe, expect, it } from "vitest";

import { mockUsers } from "@/app/api/mock/data";
import { tryMockAdminFeaturesRequest } from "./mockAdminFeatures";

/**
 * The fixture behind the Referrals tab on a member's own page.
 *
 * Asserted through the mock's real entry point rather than by reading the
 * arrays, so these are the same answers the screen gets.
 *
 * WHY A TEST ON FIXTURE DATA. The owner reviews this work on the mock, and a
 * member with no friends renders a page with nothing on it (2026-09-13). A
 * quiet edit to the counts would put that blank page back without failing
 * anything, and it would only be found by someone opening the tab.
 */

type Summary = {
  user: { _id: string; username: string; referral_code: string };
  invited_by: { _id: string; username: string } | null;
  totals: { friends: number; conversions: number; earned: number };
  data: { _id: string; conversions: number; earned: number }[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};

function summaryFor(userId: string, page = 1): Summary {
  const result = tryMockAdminFeaturesRequest({
    method: "GET",
    path: ["admin", "referrals", "user", userId],
    searchParams: new URLSearchParams({ page: String(page), limit: "10" }),
    body: undefined,
  });
  expect(result?.status).toBe(200);
  return result?.body as Summary;
}

/** The members an operator can actually open from the mock users list. */
const REVIEWABLE = mockUsers.slice(0, 25);

describe("the Referrals tab fixture", () => {
  it("given any member an operator can open > then the tab has friends to show", () => {
    const empty = REVIEWABLE.filter(
      (u) => summaryFor(u._id).totals.friends === 0,
    ).map((u) => u._id);

    expect(empty).toEqual([]);
  });

  /*
   * The pagination bar only appears past one page, and it is part of the
   * layout being reviewed. Without a member who overflows, it could break and
   * nobody would see it.
   */
  it("given the fixture > then at least one member overflows a single page", () => {
    const overflowing = REVIEWABLE.filter(
      (u) => summaryFor(u._id).meta.totalPages > 1,
    );

    expect(overflowing.length).toBeGreaterThan(0);
  });

  /*
   * The tiles are the whole relationship. Reading them off page one would be
   * invisible on a short list and wrong on a long one, so the check walks
   * every page of the longest member and adds the rows up.
   */
  it("given a member with several pages > then the tiles equal every row", () => {
    const longest = REVIEWABLE.map((u) => summaryFor(u._id)).sort(
      (a, b) => b.totals.friends - a.totals.friends,
    )[0];

    let conversions = 0;
    let earned = 0;
    let seen = 0;
    for (let page = 1; page <= longest.meta.totalPages; page += 1) {
      for (const row of summaryFor(longest.user._id, page).data) {
        conversions += row.conversions;
        earned += row.earned;
        seen += 1;
      }
    }

    expect(seen).toBe(longest.totals.friends);
    expect(conversions).toBe(longest.totals.conversions);
    expect(earned).toBe(longest.totals.earned);
  });

  /*
   * The receipt pop-up is fetched by friend id from both screens. A friend on
   * this tab sharing an id with a row on the main table would make the two
   * screens two different answers about one person.
   */
  it("given a friend on the tab > then its id belongs to no main-table row", () => {
    const mainTable = tryMockAdminFeaturesRequest({
      method: "GET",
      path: ["admin", "referrals"],
      searchParams: new URLSearchParams({ page: "1", limit: "100" }),
      body: undefined,
    })?.body as { data: { _id: string }[] };
    const mainIds = new Set(mainTable.data.map((r) => r._id));

    const collisions = REVIEWABLE.flatMap((u) =>
      summaryFor(u._id).data.map((r) => r._id),
    ).filter((id) => mainIds.has(id));

    expect(collisions).toEqual([]);
  });

  it("given a friend row > then its earnings match its conversions", () => {
    const rows = REVIEWABLE.flatMap((u) => summaryFor(u._id).data);

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.earned).toBe(row.conversions * 32);
    }
  });
});

describe("the Repair history fixture (#2608)", () => {
  const call = (method: string, path: string[], body?: unknown) =>
    tryMockAdminFeaturesRequest({
      method,
      path,
      searchParams: new URLSearchParams(),
      body,
    });
  type Repairs = {
    items: { id: string; action: string; reverts: string | null }[];
  };
  const repairs = (friendId: string) => {
    const result = call("GET", [
      "admin",
      "referrals",
      friendId,
      "attribution-repairs",
    ]);
    expect(result?.status).toBe(200);
    return (result?.body as Repairs | undefined)?.items ?? [];
  };

  it("each member > one repair undone and one still in place, so both states show", () => {
    const items = repairs("fixture-a");
    expect(items.map((r) => r.action)).toEqual(["set", "undo", "set"]);
    expect(items[1]?.reverts).toBe(items[0]?.id);
  });

  it("undo > refuses a short reason, then takes the repair back once", () => {
    const [, , inPlace] = repairs("fixture-b");
    const undo = (reason: string) =>
      call(
        "POST",
        ["admin", "referral-attribution-repairs", inPlace?.id ?? "", "undo"],
        { reason },
      );
    expect(undo("no")?.status).toBe(400);
    expect(undo("code belonged to another member")?.body).toEqual({
      status: "undone",
    });
    expect(undo("code belonged to another member")?.body).toEqual({
      status: "already_undone",
    });
  });

  it("preview > refused while a repaired inviter is in place", () => {
    const result = call(
      "POST",
      ["admin", "referrals", "fixture-c", "attribution-repairs", "preview"],
      { inviter: "M8XK2P" },
    )?.body as { allowed: boolean };
    expect(result.allowed).toBe(false);
  });
});
