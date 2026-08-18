import { describe, it, expect } from "vitest";
import {
  filterMyCashbackByBanned,
  filterMyCashbackByStatus,
  sortMyCashback,
} from "./myCashbackList";

type U = {
  id: string;
  banned?: boolean;
  createdAt?: string | Date;
  firstName?: string;
  lastName?: string;
  email?: string;
  balance?: { amount: number }[];
};

const ids = (rows: U[]) => rows.map((u) => u.id);

describe("filterMyCashbackByStatus", () => {
  const users: U[] = [
    { id: "active1", banned: false },
    { id: "banned1", banned: true },
    { id: "active2", banned: false },
  ];

  it("given active > returns only non-banned users", () => {
    expect(ids(filterMyCashbackByStatus(users, "active"))).toEqual([
      "active1",
      "active2",
    ]);
  });

  it("given banned > returns only banned users", () => {
    expect(ids(filterMyCashbackByStatus(users, "banned"))).toEqual(["banned1"]);
  });

  it("given empty status > returns every user", () => {
    expect(ids(filterMyCashbackByStatus(users, ""))).toEqual(ids(users));
  });
});

describe("sortMyCashback", () => {
  it("given newest > orders by createdAt descending", () => {
    const rows: U[] = [
      { id: "old", createdAt: new Date("2023-01-01") },
      { id: "new", createdAt: new Date("2025-01-01") },
      { id: "mid", createdAt: new Date("2024-06-01") },
    ];
    expect(ids(sortMyCashback(rows, "newest"))).toEqual(["new", "mid", "old"]);
  });

  it("given name > orders by full name A–Z, case-insensitively", () => {
    const rows: U[] = [
      { id: "1", firstName: "Bob", lastName: "Zed" },
      { id: "2", firstName: "alice", lastName: "Smith" },
      { id: "3", firstName: "Carol", lastName: "Jones" },
    ];
    expect(ids(sortMyCashback(rows, "name"))).toEqual(["2", "1", "3"]);
  });

  it("given balance > orders by summed balance amounts descending", () => {
    const rows: U[] = [
      { id: "low", balance: [{ amount: 100 }] },
      { id: "high", balance: [{ amount: 900 }] },
      { id: "multi", balance: [{ amount: 400 }, { amount: 400 }] },
      { id: "none", balance: [] },
    ];
    expect(ids(sortMyCashback(rows, "balance"))).toEqual([
      "high",
      "multi",
      "low",
      "none",
    ]);
  });

  it("given no sort argument > defaults to newest", () => {
    const rows: U[] = [
      { id: "old", createdAt: new Date("2023-01-01") },
      { id: "new", createdAt: new Date("2025-01-01") },
    ];
    expect(ids(sortMyCashback(rows))).toEqual(["new", "old"]);
  });

  it("given any sort > does not mutate the input array", () => {
    const rows: U[] = [
      { id: "old", createdAt: new Date("2023-01-01") },
      { id: "new", createdAt: new Date("2025-01-01") },
    ];
    sortMyCashback(rows, "newest");
    expect(ids(rows)).toEqual(["old", "new"]);
  });
});

/**
 * Link filtering mirrors the API's `$in` / `$nin` against
 * `users.mycashback_linked_ids`.
 */
describe("filterMyCashbackByStatus > linked / unlinked", () => {
  const rows = [
    { email: "linked@example.com", hasLinkedGoGoCashUser: true },
    { email: "unlinked@example.com", hasLinkedGoGoCashUser: false },
    { email: "unknown@example.com" },
    {
      email: "banned-linked@example.com",
      hasLinkedGoGoCashUser: true,
      banned: true,
    },
  ];

  it("linked returns only rows a GoGoCash user links to", () => {
    expect(
      filterMyCashbackByStatus(rows, "linked").map((r) => r.email),
    ).toEqual(["linked@example.com", "banned-linked@example.com"]);
  });

  /** Ban state and link state are independent, exactly as the API treats them. */
  it("unlinked includes banned accounts that hold no link", () => {
    const banned = { email: "banned@example.com", banned: true };
    expect(
      filterMyCashbackByStatus([...rows, banned], "unlinked").map(
        (r) => r.email,
      ),
    ).toEqual([
      "unlinked@example.com",
      "unknown@example.com",
      "banned@example.com",
    ]);
  });

  /** A missing flag must never read as a link. */
  it("treats an absent flag as unlinked", () => {
    // `banned` is present only to anchor generic inference; the point of the
    // case is that `hasLinkedGoGoCashUser` is genuinely absent.
    const noFlag = [{ email: "x", banned: false }];
    expect(filterMyCashbackByStatus(noFlag, "linked")).toEqual([]);
    expect(
      filterMyCashbackByStatus(noFlag, "unlinked").map((r) => r.email),
    ).toEqual(["x"]);
  });

  it("does not mutate the input", () => {
    const input = [...rows];
    filterMyCashbackByStatus(input, "linked");
    expect(input).toHaveLength(rows.length);
  });
});

/**
 * Ban state filters independently of link state; the mock composes both so a
 * break in either is reproducible locally.
 */
describe("filterMyCashbackByBanned", () => {
  const rows = [
    { email: "ok@example.com", banned: false, hasLinkedGoGoCashUser: true },
    { email: "gone@example.com", banned: true, hasLinkedGoGoCashUser: false },
    { email: "legacy@example.com", hasLinkedGoGoCashUser: false },
  ];

  it("active excludes banned rows and keeps rows with no flag", () => {
    expect(
      filterMyCashbackByBanned(rows, "active").map((r) => r.email),
    ).toEqual(["ok@example.com", "legacy@example.com"]);
  });

  it("banned returns only banned rows", () => {
    expect(
      filterMyCashbackByBanned(rows, "banned").map((r) => r.email),
    ).toEqual(["gone@example.com"]);
  });

  it.each(["", "linked", "nonsense"])("applies no filter for %s", (value) => {
    expect(filterMyCashbackByBanned(rows, value)).toHaveLength(rows.length);
  });

  /** The pair must compose, since the UI exposes them as two controls. */
  it("composes with the status filter to give unlinked AND banned", () => {
    const result = filterMyCashbackByBanned(
      filterMyCashbackByStatus(rows, "unlinked"),
      "banned",
    );
    expect(result.map((r) => r.email)).toEqual(["gone@example.com"]);
  });

  it("does not mutate the input", () => {
    const input = [...rows];
    filterMyCashbackByBanned(input, "banned");
    expect(input).toHaveLength(rows.length);
  });
});
