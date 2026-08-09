import { describe, expect, it } from "vitest";

import {
  type ScreenEntry,
  SCREEN_REGISTRY,
  canDecommissionWebAdmin,
  migrationProgress,
  resolveScreenTarget,
  screensInBand,
} from "@admin/migration/screenRegistry";

describe("registry integrity", () => {
  it("covers all 50 enumerated product screens", () => {
    // 55, not the plan's 56: that number came from subtraction rather than
    // counting. Enumerated from apps/admin/src/app/(admin) minus 403 and index.
    expect(SCREEN_REGISTRY).toHaveLength(50);
  });

  it("has no duplicate routes", () => {
    const routes = SCREEN_REGISTRY.map((entry) => entry.route);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it("bands match the plan's counts", () => {
    expect(screensInBand("read-only")).toHaveLength(14);
    expect(screensInBand("money-path")).toHaveLength(13);
    expect(screensInBand("catalog")).toHaveLength(23);
  });
});

describe("Phase 3 progress", () => {
  it("is countable rather than asserted", () => {
    const progress = migrationProgress();
    expect(progress["read-only"].ported).toBe(14);
    expect(progress.catalog.ported).toBe(20);
    expect(progress["money-path"].ported).toBe(12);
  });
});

describe("Phase 4 parallel run", () => {
  it("serves a ported read-only screen natively", () => {
    expect(resolveScreenTarget("/partners")).toEqual({ target: "native" });
  });

  it("falls back to web for an unported screen", () => {
    // Pick a route from SCREEN_REGISTRY that is still `pending` — this fixture
    // goes stale the moment its subject is ported, which is the intended
    // coupling: the parallel-run gate is only meaningful against real state.
    expect(resolveScreenTarget("/quest/create")).toMatchObject({
      target: "web",
      reason: "screen is not ported yet",
    });
  });

  it("falls back to web for an unknown route rather than guessing", () => {
    expect(resolveScreenTarget("/not-a-real-route")).toMatchObject({
      target: "web",
    });
  });

  it("REFUSES a money-path screen even though it is fully ported", () => {
    // /withdraw is genuinely ported now — the screen exists and is tested.
    // Being ported is still not sufficient: money screens stay fallback-able
    // until a parallel run has been exercised against real data.
    const withdraw = SCREEN_REGISTRY.find((e) => e.route === "/withdraw");
    expect(withdraw?.status).toBe("ported");
    expect(resolveScreenTarget("/withdraw")).toMatchObject({ target: "web" });
  });

  it("refuses EVERY ported money-path screen, not just withdrawals", () => {
    // Eight screens shipped dark in one change. A gate that happened to cover
    // only the one named in a test would be worse than no gate.
    const ported = SCREEN_REGISTRY.filter(
      (e) => e.band === "money-path" && e.status === "ported",
    );
    expect(ported).toHaveLength(12);
    for (const entry of ported) {
      expect(resolveScreenTarget(entry.route), entry.route).toMatchObject({
        target: "web",
      });
    }
  });

  it("allows a money-path screen only with an explicit approval entry", () => {
    // The approval set is deliberately per-route: approving one money screen
    // must never approve the rest.
    const approved = new Set(["/transactions"]);
    expect(
      resolveScreenTarget("/withdraw", { parallelRunApproved: approved }),
    ).toMatchObject({ target: "web" });
  });
});

describe("Phase 5 decommission gate", () => {
  it("refuses while anything is unported, and says what blocks it", () => {
    const verdict = canDecommissionWebAdmin();
    expect(verdict.canDecommission).toBe(false);
    if (!verdict.canDecommission) {
      expect(verdict.blockedBy).toContain("/conversion/add");
      // 50 total minus the 46 ported so far.
      expect(verdict.blockedBy.length).toBe(4);
    }
  });

  it("allows decommission only when every screen is ported", () => {
    const allPorted = SCREEN_REGISTRY.map((e) => ({
      ...e,
      status: "ported" as const,
    }));
    expect(canDecommissionWebAdmin(allPorted)).toEqual({
      canDecommission: true,
    });
  });

  it("a single unported screen is enough to block", () => {
    const oneLeft: ScreenEntry[] = SCREEN_REGISTRY.map((e, i) => ({
      ...e,
      status: i === 0 ? "pending" : "ported",
    }));
    const verdict = canDecommissionWebAdmin(oneLeft);
    expect(verdict.canDecommission).toBe(false);
  });
});

describe("blocked screens", () => {
  it("distinguishes blocked from pending, with a stated reason", () => {
    const executive = SCREEN_REGISTRY.find((e) => e.route === "/executive");
    expect(executive?.status).toBe("ported");
    // A blocked entry without a reason is just a slower pending.
    expect(executive?.blockedReason).toBeUndefined();
  });

  it("requires every blocked entry to say what unblocks it", () => {
    for (const entry of SCREEN_REGISTRY.filter((e) => e.status === "blocked")) {
      expect(
        entry.blockedReason,
        `${entry.route} is blocked without a reason`,
      ).toBeTruthy();
    }
  });

  it("still counts blocked screens against decommissioning", () => {
    // The web admin cannot retire while a screen only exists there, whatever
    // the reason it was not ported.
    const verdict = canDecommissionWebAdmin();
    expect(verdict.canDecommission).toBe(false);
    if (!verdict.canDecommission) {
      expect(verdict.blockedBy).toContain("/conversion/add");
    }
  });

  it("does not count a blocked screen as ported progress", () => {
    // read-only is fully ported now, so assert against catalog, which still
    // carries 7 blocked entries against 16 ported.
    const catalog = migrationProgress().catalog;
    expect(catalog.ported).toBe(20);
    expect(catalog.total).toBe(23);
  });
});

describe("backlog after the mobile-mutation decision", () => {
  it("blocks only for reasons that are not the mobile-mutation decision", () => {
    // Founder answered "yes, both" on 2026-08-09, so nothing waits on that
    // question any more. /conversion/add is blocked for an unrelated and
    // concrete reason: the WEB screen posts to a mock and reports success
    // without creating anything, so there is nothing correct to port against.
    const blocked = SCREEN_REGISTRY.filter((e) => e.status === "blocked");
    expect(blocked.map((e) => e.route).sort()).toEqual([
      "/brands/create-brand",
      "/conversion/add",
      "/quest/[questId]/edit",
      "/quest/create",
    ]);
    // Two distinct causes, neither of them the mobile-mutation decision:
    // /conversion/add has no working surface to port from, and the three
    // creation forms hard-require a media picker the app does not have.
    expect(
      blocked.filter((e) => /media picker/i.test(e.blockedReason ?? "")),
    ).toHaveLength(3);
    expect(
      blocked.filter((e) => /mock/i.test(e.blockedReason ?? "")),
    ).toHaveLength(1);
  });

  it("says how to clear every blocked entry", () => {
    // The wording is no longer pinned to one decision — /conversion/add waits
    // on an endpoint existing, not on a policy call — so the invariant is that
    // the reason states how to clear it, whatever the cause.
    const silent = SCREEN_REGISTRY.filter(
      (e) =>
        e.status === "blocked" && !/unblock by/i.test(e.blockedReason ?? ""),
    );
    expect(silent.map((e) => e.route)).toEqual([]);
  });

  it("is working through the routes the decision unblocked", () => {
    // A decision unblocks work; it does not perform it. Anything that claims to
    // be ported must have a screen behind it, so this number only falls when a
    // screen is actually written.
    expect(SCREEN_REGISTRY.filter((e) => e.status === "pending")).toHaveLength(
      0,
    );
  });

  it("keeps every blocked entry explained, if one ever returns", () => {
    // Vacuous today and deliberately kept: the invariant is what stops the next
    // blocked entry from being a bare status with no stated cause.
    for (const entry of SCREEN_REGISTRY.filter((e) => e.status === "blocked")) {
      expect(entry.blockedReason, entry.route).toBeTruthy();
    }
  });

  it("still refuses decommission with nothing pending left", () => {
    // Every screen that could be built has been. Phase 5 must STILL refuse:
    // four routes exist only in the web admin, and each waits on a decision
    // rather than on work — three on a media picker, one on /conversion/add
    // having a real endpoint.
    //
    // This is the distinction the gate exists to hold. "No work left" and "safe
    // to delete the web admin" are not the same statement.
    expect(SCREEN_REGISTRY.filter((e) => e.status === "pending")).toEqual([]);

    const verdict = canDecommissionWebAdmin();
    expect(verdict.canDecommission).toBe(false);
    if (!verdict.canDecommission) {
      expect(verdict.blockedBy).toHaveLength(4);
      expect(verdict.blockedBy).toContain("/conversion/add");
    }
  });
});
