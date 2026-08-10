import { describe, expect, it } from "vitest";

import {
  type ScreenEntry,
  SCREEN_REGISTRY,
  allRoutesHaveNativeEntrypoints,
  canDecommissionWebAdmin,
  migrationProgress,
  resolveScreenTarget,
  screensInBand,
} from "@admin/migration/screenRegistry";

function allMoneyPathApprovals(
  registry: readonly ScreenEntry[] = SCREEN_REGISTRY,
): ReadonlySet<string> {
  return new Set(
    registry
      .filter((entry) => entry.band === "money-path")
      .map((entry) => entry.route),
  );
}

describe("registry integrity", () => {
  it("covers all 50 enumerated product screens", () => {
    expect(SCREEN_REGISTRY).toHaveLength(50);
  });

  it("has no duplicate routes", () => {
    const routes = SCREEN_REGISTRY.map((entry) => entry.route);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it("bands match the enumerated inventory", () => {
    expect(screensInBand("read-only")).toHaveLength(14);
    expect(screensInBand("money-path")).toHaveLength(13);
    expect(screensInBand("catalog")).toHaveLength(23);
  });
});

describe("parity progress", () => {
  it("does not count the two revision-workflow fallbacks as ported", () => {
    const progress = migrationProgress();
    expect(progress["read-only"]).toEqual({ ported: 14, total: 14 });
    expect(progress.catalog).toEqual({ ported: 21, total: 23 });
    expect(progress["money-path"]).toEqual({ ported: 11, total: 13 });

    for (const route of ["/quest/create", "/quest/[questId]/edit"]) {
      const entry = SCREEN_REGISTRY.find(
        (candidate) => candidate.route === route,
      );
      expect(entry?.status, route).toBe("blocked");
      expect(entry?.blockedReason, route).toMatch(/revision/i);
      expect(resolveScreenTarget(route), route).toMatchObject({
        target: "web",
      });
    }
  });

  it("keeps the money-path write screens blocked on the native-write approval gate", () => {
    for (const route of ["/points", "/withdraw/[id]"]) {
      const entry = SCREEN_REGISTRY.find(
        (candidate) => candidate.route === route,
      );
      expect(entry?.status, route).toBe("blocked");
      // Both contracts landed 2026-08-10. A reason still claiming the route is
      // missing would send the next reader to build an endpoint that exists,
      // and would hide the control that is actually holding these screens.
      expect(entry?.blockedReason, route).not.toMatch(/does not exist/i);
      // What actually blocks them is server-side: a native session's write is
      // refused with ADMIN_NATIVE_WRITE_NOT_APPROVED until the capability is
      // reviewed into ADMIN_NATIVE_WRITE_APPROVALS and enabled for the
      // environment. The parallel run is the precondition for that approval.
      expect(entry?.blockedReason, route).toMatch(/approv/i);
      expect(entry?.blockedReason, route).toMatch(/parallel run/i);
      expect(resolveScreenTarget(route), route).toMatchObject({
        target: "web",
      });
    }
  });

  it("requires every blocked entry to state how parity can be restored", () => {
    for (const entry of SCREEN_REGISTRY.filter(
      (candidate) => candidate.status === "blocked",
    )) {
      expect(entry.blockedReason, entry.route).toMatch(/unblock by/i);
    }
  });
});

describe("native entrypoint inventory", () => {
  it("uses a truthful entrypoint helper instead of calling it decommission", () => {
    const entrypoints = new Set(SCREEN_REGISTRY.map((entry) => entry.route));
    expect(allRoutesHaveNativeEntrypoints(SCREEN_REGISTRY, entrypoints)).toBe(
      true,
    );
  });

  it("fails when even one native router entrypoint is absent", () => {
    const entrypoints = new Set(SCREEN_REGISTRY.map((entry) => entry.route));
    entrypoints.delete("/dashboard");
    expect(allRoutesHaveNativeEntrypoints(SCREEN_REGISTRY, entrypoints)).toBe(
      false,
    );
  });
});

describe("runtime screen target", () => {
  it("serves a parity-ready read-only screen natively", () => {
    expect(resolveScreenTarget("/partners")).toEqual({ target: "native" });
  });

  it("falls back to web for unknown and not-parity-ready screens", () => {
    expect(resolveScreenTarget("/not-a-real-route")).toMatchObject({
      target: "web",
    });
    expect(resolveScreenTarget("/quest/create")).toMatchObject({
      target: "web",
    });
    expect(resolveScreenTarget("/quest/quest-123/edit")).toMatchObject({
      target: "web",
    });
  });

  it("matches a concrete dynamic path to its registry pattern", () => {
    expect(resolveScreenTarget("/partners/accesstrade")).toEqual({
      target: "native",
    });
  });

  it("prefers an exact static route over an earlier dynamic pattern", () => {
    const registry: readonly ScreenEntry[] = [
      {
        route: "/brands/[id]",
        band: "catalog",
        status: "blocked",
        blockedReason: "Unblock by completing dynamic brand parity.",
      },
      {
        route: "/brands/create-brand",
        band: "catalog",
        status: "ported",
      },
    ];

    expect(resolveScreenTarget("/brands/create-brand", { registry })).toEqual({
      target: "native",
    });
  });

  it("does not let an approval override a dynamic route's parity blocker", () => {
    expect(
      resolveScreenTarget("/withdraw/withdrawal-123", {
        parallelRunApproved: new Set(["/withdraw/[id]"]),
      }),
    ).toMatchObject({ target: "web" });
  });

  it("refuses every money-path route, including concrete deep links, without approvals", () => {
    for (const entry of SCREEN_REGISTRY.filter(
      (candidate) => candidate.band === "money-path",
    )) {
      const concrete = entry.route.replace(/\[[^/]+\]/g, "concrete-id");
      expect(resolveScreenTarget(concrete), concrete).toMatchObject({
        target: "web",
      });
    }
  });

  it("does not let one approval unlock a sibling money-path route", () => {
    expect(
      resolveScreenTarget("/withdraw/withdrawal-123", {
        parallelRunApproved: new Set(["/withdraw"]),
      }),
    ).toMatchObject({ target: "web" });
  });
});

describe("web-admin decommission gate", () => {
  it("fails closed today on quest parity and every missing money approval", () => {
    const verdict = canDecommissionWebAdmin();
    expect(verdict.canDecommission).toBe(false);
    if (verdict.canDecommission) throw new Error("expected blockers");

    expect(verdict.blockedBy).toEqual(
      expect.arrayContaining([
        {
          route: "/quest/create",
          reason: "screen-not-parity-ready",
        },
        {
          route: "/quest/[questId]/edit",
          reason: "screen-not-parity-ready",
        },
        {
          route: "/withdraw",
          reason: "money-path-approval-missing",
        },
        {
          route: "/withdraw/[id]",
          reason: "screen-not-parity-ready",
        },
        {
          route: "/points",
          reason: "screen-not-parity-ready",
        },
      ]),
    );
  });

  it("still fails when every screen is marked ported but one money approval is missing", () => {
    const allPorted = SCREEN_REGISTRY.map((entry) => ({
      ...entry,
      status: "ported" as const,
      blockedReason: undefined,
    }));
    const approvals = new Set(allMoneyPathApprovals(allPorted));
    approvals.delete("/fee");

    expect(canDecommissionWebAdmin(allPorted, approvals)).toEqual({
      canDecommission: false,
      blockedBy: [{ route: "/fee", reason: "money-path-approval-missing" }],
    });
  });

  it("still fails with complete approvals when one screen lacks parity", () => {
    const oneLeft = SCREEN_REGISTRY.map((entry) =>
      entry.route === "/dashboard"
        ? { ...entry, status: "pending" as const }
        : { ...entry, status: "ported" as const, blockedReason: undefined },
    );

    expect(
      canDecommissionWebAdmin(oneLeft, allMoneyPathApprovals(oneLeft)),
    ).toEqual({
      canDecommission: false,
      blockedBy: [{ route: "/dashboard", reason: "screen-not-parity-ready" }],
    });
  });

  it("allows decommission only when parity and every money approval are complete", () => {
    const allPorted = SCREEN_REGISTRY.map((entry) => ({
      ...entry,
      status: "ported" as const,
      blockedReason: undefined,
    }));

    expect(
      canDecommissionWebAdmin(allPorted, allMoneyPathApprovals(allPorted)),
    ).toEqual({ canDecommission: true });
  });
});
