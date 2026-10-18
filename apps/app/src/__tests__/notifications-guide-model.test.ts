import { describe, expect, it } from "vitest";

import { groupByDay, notificationDay, notificationTime, openablePath } from "@mobile/screens/guide/notifications/notificationsGuideModel";

/* Notifications in the design guide (owner, 2026-10-18): rows sit under the member's Bangkok day, newest first. */
const NOW = Date.parse("2026-10-18T05:00:00.000Z"); // 12:00 in Bangkok

describe("notifications guide · days and times", () => {
  it("time > given a UTC time > the Bangkok clock", () => {
    expect(notificationTime("2026-10-18T07:05:00.000Z")).toBe("14:05");
    expect(notificationTime("not a date")).toBe("");
  });

  it("day > given times around Bangkok midnight > today, yesterday or a date by the member's day", () => {
    expect(notificationDay("2026-10-17T17:00:00.000Z", NOW).kind).toBe("today"); // 00:00 on the 18th
    expect(notificationDay("2026-10-17T16:59:00.000Z", NOW).kind).toBe("yesterday"); // 23:59 on the 17th
    expect(notificationDay("2026-10-16T16:59:00.000Z", NOW).kind).toBe("date");
  });

  it("group > given rows across days > newest day first, each day keeps the feed's order", () => {
    const rows = [
      { at: "2026-10-18T04:00:00.000Z", id: "a" },
      { at: "2026-10-18T01:00:00.000Z", id: "b" },
      { at: "2026-10-17T03:00:00.000Z", id: "c" },
      { at: "2026-10-12T03:00:00.000Z", id: "d" },
    ];
    const groups = groupByDay(rows, (row) => row.at, NOW);
    expect(groups.map((group) => [group.day.kind, group.items.map((row) => row.id)])).toEqual([
      ["today", ["a", "b"]],
      ["yesterday", ["c"]],
      ["date", ["d"]],
    ]);
  });

  it("path > given what a row may open > same-app paths only", () => {
    expect(openablePath("/wallet")).toBe("/wallet");
    expect(openablePath("//evil.example")).toBeNull();
    expect(openablePath("https://example.com")).toBeNull();
    expect(openablePath(null)).toBeNull();
  });
});
