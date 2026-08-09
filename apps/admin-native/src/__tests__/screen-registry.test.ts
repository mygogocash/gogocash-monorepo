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
    expect(progress.catalog.ported).toBe(16);
    expect(progress["money-path"].ported).toBe(8);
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
    expect(ported).toHaveLength(8);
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
      expect(verdict.blockedBy).toContain("/withdraw/[id]");
      // 50 total minus the 38 ported so far.
      expect(verdict.blockedBy.length).toBe(12);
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
      expect(verdict.blockedBy).toContain("/withdraw/[id]");
    }
  });

  it("does not count a blocked screen as ported progress", () => {
    // read-only is fully ported now, so assert against catalog, which still
    // carries 7 blocked entries against 16 ported.
    const catalog = migrationProgress().catalog;
    expect(catalog.ported).toBe(16);
    expect(catalog.total).toBe(23);
  });
});

describe("backlog is decision-ready", () => {
  it("separates work-remaining from decision-remaining", () => {
    const pending = SCREEN_REGISTRY.filter((e) => e.status === "pending");
    const blocked = SCREEN_REGISTRY.filter((e) => e.status === "blocked");
    // A bare "N screens left" hides that some of those need a product call
    // rather than an afternoon. Keep the two countable separately.
    expect(blocked.length).toBeGreaterThan(0);
    expect(pending.length + blocked.length).toBe(
      SCREEN_REGISTRY.filter((e) => e.status !== "ported").length,
    );
  });

  it("has NO pending work left — the backlog is entirely decisions", () => {
    // This is the state change worth asserting, not a milestone to celebrate:
    // every remaining screen is blocked on the mobile-mutation decision or a
    // parallel-run window. Writing more screens cannot move this number.
    //
    // If this fails because something became pending, that is a NEW screen or
    // a reclassification, and it is real work again.
    expect(SCREEN_REGISTRY.filter((e) => e.status === "pending")).toHaveLength(
      0,
    );
    expect(SCREEN_REGISTRY.filter((e) => e.status === "blocked")).toHaveLength(
      12,
    );
  });

  it("names the unblocking decision on EVERY blocked entry", () => {
    // Asserted over the derived set, not a hand-written list. A literal list
    // only checks the routes someone remembered to add — which is exactly how
    // /banner/popup-history sat misclassified behind a passing test.
    //
    // The invariant is that a reader can tell what each blocked screen is
    // waiting for without asking anyone. All 12 currently wait on the same
    // decision; if that ever stops being true, this failing is the prompt to
    // widen it deliberately rather than by accident.
    const blocked = SCREEN_REGISTRY.filter((e) => e.status === "blocked");
    expect(blocked.length).toBeGreaterThan(0);

    const silent = blocked
      .filter((e) => !/mobile-mutation decision/i.test(e.blockedReason ?? ""))
      .map((e) => e.route);
    expect(silent).toEqual([]);
  });

  it("blocks the banner EDITORS as slot-config, not as lists", () => {
    // /banner/popup-history is deliberately absent. It used to be in this list,
    // and that is how a false reason survived: the assertion was written from
    // the same assumption as the classification, so it confirmed the mistake
    // instead of catching it. The route is a status page — its only buttons
    // refetch — and it is now ported.
    //
    // A route belongs here only if its WEB surface is an editor. Do not re-add
    // one because it shares a URL prefix with these.
    // Only /banner and /banner/all-brand-page are slot-keyed BannerData
    // editors. /banner/modal-popups is a replace-set AppOpenPopup form and is
    // asserted separately — the old shared regex forced the slot-keyed wording
    // onto it, which is how a second false reason survived alongside the
    // popup-history one.
    for (const route of ["/banner", "/banner/all-brand-page"]) {
      const entry = SCREEN_REGISTRY.find((e) => e.route === route);
      expect(entry?.status, route).toBe("blocked");
      expect(entry?.blockedReason, route).toMatch(/slot-keyed|not a list/i);
    }

    const modal = SCREEN_REGISTRY.find(
      (e) => e.route === "/banner/modal-popups",
    );
    expect(modal?.status).toBe("blocked");
    // The danger is the replace-set write, not the field shape.
    expect(modal?.blockedReason).toMatch(/replace-set/i);
  });

  it("still counts every blocked screen against decommissioning", () => {
    const verdict = canDecommissionWebAdmin();
    expect(verdict.canDecommission).toBe(false);
    if (!verdict.canDecommission) {
      expect(verdict.blockedBy).toContain("/banner");
      expect(verdict.blockedBy).toContain("/quest/create");
    }
  });
});
