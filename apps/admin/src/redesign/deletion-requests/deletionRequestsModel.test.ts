import { describe, expect, it } from "vitest";

import {
  memberName,
  requestCount,
  reviewHref,
  timeLeft,
} from "./deletionRequestsModel";

const NOW = Date.parse("2026-12-10T05:00:00.000Z");

describe("reviewHref", () => {
  it("opens the member's deletion on both member pages and names this list as the origin", () => {
    const href = new URL(reviewHref("u3"), "https://admin.example");

    expect(href.pathname).toBe("/withdraw/u3");
    expect(href.searchParams.get("tab")).toBe("deleteData");
    expect(href.searchParams.get("section")).toBe("delete");
    expect(href.searchParams.get("from")).toBe("deletion-requests");
  });

  it("keeps an odd ID inside its own path segment", () => {
    expect(reviewHref("a/b?c")).toMatch(/^\/withdraw\/a%2Fb%3Fc\?/);
  });
});

describe("memberName", () => {
  it("names a member by username, then email, then ID", () => {
    expect(memberName({ _id: "u1", username: " ann ", email: "a@x.co" })).toBe(
      "ann",
    );
    expect(memberName({ _id: "u1", username: "  ", email: "a@x.co" })).toBe(
      "a@x.co",
    );
    expect(memberName({ _id: "u1", username: null, email: null })).toBe(
      "Member u1",
    );
  });
});

describe("timeLeft", () => {
  it("counts whole days up, so a deletion tomorrow morning reads 1 day left", () => {
    expect(timeLeft("2026-12-11T03:00:00.000Z", NOW)).toEqual({
      label: "1 day left",
      tone: "warning",
    });
  });

  it("reads a week or less as a warning and more as neutral", () => {
    expect(timeLeft("2026-12-17T05:00:00.000Z", NOW)).toEqual({
      label: "7 days left",
      tone: "warning",
    });
    expect(timeLeft("2026-12-17T05:00:01.000Z", NOW)).toEqual({
      label: "8 days left",
      tone: "neutral",
    });
  });

  it("reads a passed date as due now, never as negative days", () => {
    expect(timeLeft("2026-11-27T05:00:00.000Z", NOW)).toEqual({
      label: "Due now",
      tone: "danger",
    });
    expect(timeLeft("2026-12-10T05:00:00.000Z", NOW)?.label).toBe("Due now");
  });

  it("answers null for no date or an unreadable one", () => {
    expect(timeLeft(null, NOW)).toBeNull();
    expect(timeLeft(undefined, NOW)).toBeNull();
    expect(timeLeft("not a date", NOW)).toBeNull();
  });
});

describe("requestCount", () => {
  it("says how many, with a plus when the list was cut", () => {
    expect(requestCount(1, false)).toBe("1 request");
    expect(requestCount(12, false)).toBe("12 requests");
    expect(requestCount(500, true)).toBe("500+ requests");
  });
});
