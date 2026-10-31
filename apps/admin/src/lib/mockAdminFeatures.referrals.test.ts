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

/*
 * #3484 S2b (L6): without a state, the console shows every mock bonus as waiting,
 * next to a paid date. The fixture must say where each bonus stands, with a waiting
 * and a voided one among the paid, so mock mode shows what the screens show.
 */
describe("the referral payout and receipt fixtures (#3484 S2b L6)", () => {
  function payoutRows(): {
    state?: string;
    friend: { _id: string };
  }[] {
    const result = tryMockAdminFeaturesRequest({
      method: "GET",
      path: ["admin", "referral-payouts"],
      searchParams: new URLSearchParams({ page: "1", limit: "1000" }),
      body: undefined,
    });
    expect(result?.status).toBe(200);
    const body = result?.body as {
      data: { state?: string; friend: { _id: string } }[];
    };
    return body.data;
  }

  it("given the payout ledger > then every row says where its bonus stands, with waiting and voided ones among the paid", () => {
    const rows = payoutRows();

    expect(rows.every((row) => row.state !== undefined)).toBe(true);
    expect(new Set(rows.map((row) => row.state))).toEqual(
      new Set(["paid", "pending", "voided"]),
    );
  });

  /*
   * #4361: the API names each row's bonus currency, and the ledger prints it.
   * Every mock bonus is THB, as production's would be; the ledger's own tests
   * draw the other cases.
   */
  it("given the payout ledger > then every row names the currency its bonus was credited in", () => {
    const result = tryMockAdminFeaturesRequest({
      method: "GET",
      path: ["admin", "referral-payouts"],
      searchParams: new URLSearchParams({ page: "1", limit: "1000" }),
      body: undefined,
    });
    const body = result?.body as { data: { bonus_currency?: unknown }[] };
    const rows = body.data;

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.bonus_currency === "THB")).toBe(true);
  });

  it("given a friend's receipt > then every line says where its bonus stands, and the totals carry the slots", () => {
    const friendId = payoutRows()[0]!.friend._id;
    const result = tryMockAdminFeaturesRequest({
      method: "GET",
      path: ["admin", "referrals", friendId, "receipt"],
      searchParams: new URLSearchParams(),
      body: undefined,
    });
    expect(result?.status).toBe(200);
    const body = result?.body as {
      lines: { state?: string }[];
      totals: { slots?: number };
    };

    expect(body.lines.length).toBeGreaterThan(0);
    expect(body.lines.every((line) => line.state !== undefined)).toBe(true);
    expect(body.totals.slots).toBe(body.lines.length);
  });
});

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
    items: {
      id: string;
      action: string;
      reverts: string | null;
      from_inviter_name?: string;
      to_inviter_name?: string;
    }[];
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

  it("history > names each inviter beside the id, as the API does (#4067)", () => {
    const items = repairs("fixture-d");
    expect(items.map((r) => [r.from_inviter_name, r.to_inviter_name])).toEqual([
      ["", "Suda Rattana"],
      ["Suda Rattana", ""],
      ["", "Mali Thongdee"],
    ]);
  });
});

describe("the Referrals tab filters (#4067)", () => {
  const withParams = (userId: string, params: Record<string, string>) => {
    const result = tryMockAdminFeaturesRequest({
      method: "GET",
      path: ["admin", "referrals", "user", userId],
      searchParams: new URLSearchParams({ page: "1", limit: "100", ...params }),
      body: undefined,
    });
    expect(result?.status).toBe(200);
    return result?.body as Summary;
  };
  const longest = () =>
    REVIEWABLE.map((u) => summaryFor(u._id)).sort(
      (a, b) => b.totals.friends - a.totals.friends,
    )[0];

  it("conversions > each band keeps only its own counts, and the tiles stay whole", () => {
    let reachedAnywhere = 0;
    let noneAnywhere = 0;
    for (const u of REVIEWABLE) {
      const all = withParams(u._id, {});
      const reached = withParams(u._id, { conversions: "at_limit" });
      const nothing = withParams(u._id, { conversions: "none" });
      const under = withParams(u._id, { conversions: "under_limit" });
      expect(reached.data.every((r) => r.conversions >= 10)).toBe(true);
      expect(nothing.data.every((r) => r.conversions === 0)).toBe(true);
      expect(
        under.data.every((r) => r.conversions > 0 && r.conversions < 10),
      ).toBe(true);
      expect(reached.meta.total + nothing.meta.total + under.meta.total).toBe(
        all.meta.total,
      );
      expect(reached.totals).toEqual(all.totals);
      reachedAnywhere += reached.meta.total;
      noneAnywhere += nothing.meta.total;
    }
    expect(reachedAnywhere).toBeGreaterThan(0);
    expect(noneAnywhere).toBeGreaterThan(0);
  });

  it("joined > only friends who joined on or after that Bangkok day", () => {
    // Mock friends join 5, 10, 15 ... days ago; a window from 12 days ago keeps two.
    const from = new Date(Date.now() + 7 * 3_600_000 - 12 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(
      withParams(longest().user._id, { joined_from: from }).meta.total,
    ).toBe(2);
  });

  it("search > a whole friend id finds that friend", () => {
    const member = longest().user._id;
    const target = withParams(member, {}).data[3];
    expect(
      withParams(member, { search: target._id }).data.map((r) => r._id),
    ).toEqual([target._id]);
  });
});
