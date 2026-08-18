import { describe, expect, it } from "vitest";

import {
  MYCASHBACK_LIST_BAN_FILTERS,
  MYCASHBACK_LIST_SORTS,
  MYCASHBACK_LIST_STATUSES,
  parseMyCashbackListBanFilter,
  parseMyCashbackListSort,
  parseMyCashbackListStatus,
} from "@/lib/api/myCashbackUsersApi";

/**
 * These lists mirror the API DTO's `@IsIn` values. The drift they exist to stop
 * has already happened once: the UI shipped `linked`/`unlinked` while the DTO
 * accepted only `active`/`banned`, and neither local review nor a green CI
 * noticed, because the admin mock does not validate request bodies.
 *
 * The union types make that a compile error. These cases cover the runtime half
 * — a `<select>` hands back a bare string, so anything unrecognised must
 * collapse to "no filter" rather than travel to the API and 400.
 */
describe("MyCashback list filter parsing", () => {
  it("keeps every value the API accepts", () => {
    for (const sort of MYCASHBACK_LIST_SORTS) {
      expect(parseMyCashbackListSort(sort)).toBe(sort);
    }
    for (const status of MYCASHBACK_LIST_STATUSES) {
      expect(parseMyCashbackListStatus(status)).toBe(status);
    }
    for (const banned of MYCASHBACK_LIST_BAN_FILTERS) {
      expect(parseMyCashbackListBanFilter(banned)).toBe(banned);
    }
  });

  it("pins the exact allowed values, so widening the UI without the DTO fails here", () => {
    expect([...MYCASHBACK_LIST_SORTS]).toEqual(["newest", "name", "balance"]);
    expect([...MYCASHBACK_LIST_STATUSES]).toEqual([
      "linked",
      "unlinked",
      "active",
      "banned",
    ]);
    expect([...MYCASHBACK_LIST_BAN_FILTERS]).toEqual(["active", "banned"]);
  });

  it.each(["", undefined, "LINKED", "link", "nonsense", "true"])(
    "collapses unrecognised status %s to no filter",
    (value) => {
      expect(parseMyCashbackListStatus(value as string | undefined)).toBe("");
    },
  );

  /** `linked` is a valid status but NOT a valid ban filter — the two lists differ. */
  it("does not let a status value through the ban filter", () => {
    expect(parseMyCashbackListBanFilter("linked")).toBe("");
    expect(parseMyCashbackListBanFilter("unlinked")).toBe("");
  });

  it.each(["balance", "name"])("accepts sort %s", (value) => {
    expect(parseMyCashbackListSort(value)).toBe(value);
  });

  it("collapses an unrecognised sort", () => {
    expect(parseMyCashbackListSort("oldest")).toBe("");
  });
});
