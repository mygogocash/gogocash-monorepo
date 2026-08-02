import { describe, expect, it } from "vitest";
import type {
  AdminNotificationInboxResponse,
  AdminNotificationItem,
} from "@gogocash/contracts";

import {
  applyOptimisticRead,
  formatUnreadBadge,
  partitionByKind,
} from "./adminNotificationQueries";

function item(
  overrides: Partial<AdminNotificationItem> & { key: string },
): AdminNotificationItem {
  return {
    kind: "withdrawal_pending",
    entityId: overrides.key.slice(2),
    title: "New withdrawal request",
    primary: "alice",
    secondary: "1,500 THB",
    occurredAt: "2026-07-29T10:00:00.000Z",
    href: "/withdraw",
    read: false,
    ...overrides,
  };
}

function inbox(
  items: AdminNotificationItem[],
  hasMore = false,
): AdminNotificationInboxResponse {
  return {
    items,
    unreadCount: items.filter((i) => !i.read).length,
    hasMore,
  };
}

describe("formatUnreadBadge", () => {
  it("is empty when nothing is unread, so no badge renders", () => {
    expect(formatUnreadBadge(0, false)).toBe("");
    expect(formatUnreadBadge(0, true)).toBe("");
  });

  it("shows the exact count when the window is complete", () => {
    expect(formatUnreadBadge(7, false)).toBe("7");
  });

  it("appends + when the server window saturated, rather than stating a number it cannot know", () => {
    // The API caps each bucket at 50; claiming an exact "50" when the real total
    // may be 300 is the same category of lie as the copy this feature replaced.
    expect(formatUnreadBadge(50, true)).toBe("50+");
  });
});

describe("partitionByKind", () => {
  it("splits the merged feed into the two rendered sections", () => {
    const result = partitionByKind([
      item({ key: "w:1" }),
      item({ key: "o:2", kind: "offer_pending_review" }),
      item({ key: "w:3" }),
    ]);

    expect(result.withdrawals.map((i) => i.key)).toEqual(["w:1", "w:3"]);
    expect(result.offers.map((i) => i.key)).toEqual(["o:2"]);
  });

  it("returns empty arrays rather than undefined for an empty feed", () => {
    expect(partitionByKind([])).toEqual({ withdrawals: [], offers: [] });
  });
});

describe("applyOptimisticRead", () => {
  it("drops the marked item from the unread view and decrements the count", () => {
    const before = inbox([item({ key: "w:1" }), item({ key: "w:2" })]);

    const after = applyOptimisticRead(before, ["w:1"], "unread");

    expect(after.items.map((i) => i.key)).toEqual(["w:2"]);
    expect(after.unreadCount).toBe(1);
  });

  it("keeps the item visible but flagged read in the all view", () => {
    const before = inbox([item({ key: "w:1" }), item({ key: "w:2" })]);

    const after = applyOptimisticRead(before, ["w:1"], "all");

    expect(after.items).toHaveLength(2);
    expect(after.items.find((i) => i.key === "w:1")?.read).toBe(true);
    expect(after.unreadCount).toBe(1);
  });

  it("ignores keys that are not in the current window", () => {
    const before = inbox([item({ key: "w:1" })]);

    const after = applyOptimisticRead(before, ["w:999"], "unread");

    expect(after.items.map((i) => i.key)).toEqual(["w:1"]);
    expect(after.unreadCount).toBe(1);
  });

  it("is idempotent, so a double click cannot drive the count negative", () => {
    const before = inbox([item({ key: "w:1" })]);

    const once = applyOptimisticRead(before, ["w:1"], "all");
    const twice = applyOptimisticRead(once, ["w:1"], "all");

    expect(twice.unreadCount).toBe(0);
  });

  it("preserves hasMore, which only the server can determine", () => {
    const before = inbox([item({ key: "w:1" })], true);

    expect(applyOptimisticRead(before, ["w:1"], "all").hasMore).toBe(true);
  });
});
