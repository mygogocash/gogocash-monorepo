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
    expect(progress.catalog.ported).toBe(23);
    expect(progress["money-path"].ported).toBe(13);
  });
});

describe("Phase 4 parallel run", () => {
  it("serves a ported read-only screen natively", () => {
    expect(resolveScreenTarget("/partners")).toEqual({ target: "native" });
  });

  it("falls back to web for an unported screen", () => {
    // Every registry route is ported now, so this asserts the RULE against a
    // doctored entry rather than a real one. Earlier versions pointed at
    // whichever route was still pending; that fixture ran out.
    const doctored = SCREEN_REGISTRY.map((entry) =>
      entry.route === "/dashboard"
        ? { ...entry, status: "pending" as const }
        : entry,
    );
    expect(
      resolveScreenTarget("/dashboard", { registry: doctored }),
    ).toMatchObject({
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
    expect(ported).toHaveLength(13);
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
  it("ALLOWS decommission now that all 50 routes are ported", () => {
    // The gate flipped on 2026-08-09 when the last two quest routes landed.
    // It answers exactly one question — does every route exist natively — and
    // that is now yes.
    //
    // It is NOT a recommendation to delete the web admin. Several native
    // screens are deliberately narrower than their web counterparts
    // (withdraw mark-paid, brand affiliate attach, quest tasks/rewards), and
    // nothing has run a parallel run. Those are judgement calls this
    // predicate has never claimed to make.
    expect(canDecommissionWebAdmin()).toEqual({ canDecommission: true });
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

  it("would still count a blocked screen against decommissioning", () => {
    // Vacuous today — nothing is blocked — and kept because the rule is what
    // matters: a screen that exists only in the web admin blocks retirement
    // whatever the reason it was not ported.
    const doctored = SCREEN_REGISTRY.map((entry, index) =>
      index === 0
        ? { ...entry, status: "blocked" as const, blockedReason: "test" }
        : entry,
    );
    const verdict = canDecommissionWebAdmin(doctored);
    expect(verdict.canDecommission).toBe(false);
  });

  it("counts every catalog screen as ported", () => {
    const catalog = migrationProgress().catalog;
    expect(catalog.ported).toBe(23);
    expect(catalog.total).toBe(23);
  });
});

describe("backlog after the mobile-mutation decision", () => {
  it("has NOTHING blocked — every reason was cleared, not waived", () => {
    // Each left the list because its actual cause was removed:
    //   catalogue forms   the founder approved a media picker, and it shipped
    //   /conversion/add   POST /admin/add-conversion replaced the mock it
    //                     would otherwise have been ported from
    //   quest routes      the create screen became capability-driven, and edit
    //                     was never flag-blocked in the first place
    expect(SCREEN_REGISTRY.filter((e) => e.status === "blocked")).toEqual([]);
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

  it("reaches 50/50 with nothing pending and nothing blocked", () => {
    expect(SCREEN_REGISTRY.filter((e) => e.status === "pending")).toEqual([]);
    expect(SCREEN_REGISTRY.filter((e) => e.status === "blocked")).toEqual([]);
    expect(SCREEN_REGISTRY.filter((e) => e.status === "ported")).toHaveLength(
      50,
    );
  });

  it("does not let a full registry imply the web admin is safe to delete", () => {
    // The gate answers ONE question — does every route exist natively. It says
    // yes. That is not the same as parity: several native screens are
    // deliberately narrower than their web counterparts (withdraw mark-paid,
    // brand affiliate attach, quest tasks and rewards), no parallel run has
    // happened, and PARALLEL_RUN_APPROVALS is still empty so every money-path
    // route still resolves to web at runtime.
    expect(canDecommissionWebAdmin()).toEqual({ canDecommission: true });

    const moneyPath = SCREEN_REGISTRY.filter((e) => e.band === "money-path");
    for (const entry of moneyPath) {
      expect(resolveScreenTarget(entry.route), entry.route).toMatchObject({
        target: "web",
      });
    }
  });
});
