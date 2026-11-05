import { describe, expect, it } from "vitest";

import type { Subscription } from "@/types/adminModules";

import { memberSubscriptionOf } from "./memberSubscription";

/*
 * #5514: the member pages show one subscription per member. The list reads
 * newest first, so the first row can be a cancelled one while an older
 * subscription is still active.
 */

const row = (over: Partial<Subscription> & Pick<Subscription, "id">) =>
  ({
    userId: "u1",
    userName: "somchai.p",
    planId: "p1",
    planName: "Monthly",
    billingCycle: "monthly",
    amount: 49,
    currency: "THB",
    startDate: "2026-10-01",
    nextBillingDate: "2026-11-01",
    pausedAt: null,
    cancelledAt: null,
    status: "active",
    ...over,
  }) satisfies Subscription;

describe("memberSubscriptionOf", () => {
  it("prefers the member's active subscription over a newer one in another status", () => {
    const rows = [
      row({ id: "newer", status: "cancelled" }),
      row({ id: "older", status: "active" }),
    ];
    expect(memberSubscriptionOf(rows, "u1")?.id).toBe("older");
  });

  it("with none active, prefers a paused subscription over a newer one in another status, so Resume stays in reach", () => {
    const rows = [
      row({ id: "newer", status: "cancelled" }),
      row({ id: "paused", status: "paused" }),
      row({ id: "oldest", status: "expired" }),
    ];
    expect(memberSubscriptionOf(rows, "u1")?.id).toBe("paused");
  });

  it("an active subscription still wins over a paused one", () => {
    const rows = [
      row({ id: "paused", status: "paused" }),
      row({ id: "active", status: "active" }),
    ];
    expect(memberSubscriptionOf(rows, "u1")?.id).toBe("active");
  });

  it("with none active, takes the newest (the list's first row)", () => {
    const rows = [
      row({ id: "newer", status: "expired" }),
      row({ id: "older", status: "cancelled" }),
    ];
    expect(memberSubscriptionOf(rows, "u1")?.id).toBe("newer");
  });

  it("keeps the member's own rows only, and says null when there are none", () => {
    const rows = [row({ id: "other", userId: "u2", status: "active" })];
    expect(memberSubscriptionOf(rows, "u1")).toBeNull();
    expect(memberSubscriptionOf([], "u1")).toBeNull();
    expect(memberSubscriptionOf(undefined, "u1")).toBeNull();
  });
});
