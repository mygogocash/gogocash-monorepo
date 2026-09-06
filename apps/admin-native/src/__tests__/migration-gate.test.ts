import { describe, expect, it } from "vitest";

import {
  resolveMigrationGate,
  routePatternFromSegments,
  webAdminUrl,
} from "@admin/migration/migrationGate";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

/** Segments exactly as expo-router's useSegments() reports them for a pattern. */
const segmentsOf = (route: string) => route.split("/").filter(Boolean);

describe("routePatternFromSegments", () => {
  it("round-trips EVERY registry route", () => {
    // Kills the whole class of pattern-mapping drift, not just the known
    // dynamic routes: if a registry key cannot be reconstructed from its own
    // segments, the gate would misfile it as "not in the migration registry"
    // and fall to web — a wrong answer disguised as a safe one.
    for (const entry of SCREEN_REGISTRY) {
      expect(routePatternFromSegments(segmentsOf(entry.route))).toBe(
        entry.route,
      );
    }
  });

  it("keeps bracket segments intact for dynamic routes", () => {
    const dynamic = SCREEN_REGISTRY.filter((e) => e.route.includes("["));
    expect(dynamic.length).toBeGreaterThanOrEqual(5);
    for (const entry of dynamic) {
      expect(routePatternFromSegments(segmentsOf(entry.route))).toContain("[");
    }
  });

  it("maps the root to /", () => {
    expect(routePatternFromSegments([])).toBe("/");
  });

  it("strips (group) segments", () => {
    expect(routePatternFromSegments(["(admin)", "dashboard"])).toBe(
      "/dashboard",
    );
  });
});

describe("resolveMigrationGate", () => {
  it("lets the public routes through untouched", () => {
    expect(resolveMigrationGate([])).toEqual({ kind: "native" });
    expect(resolveMigrationGate(["sign-in"])).toEqual({ kind: "native" });
  });

  it("serves every ported non-money-path route natively", () => {
    for (const entry of SCREEN_REGISTRY.filter(
      (e) => e.status === "ported" && e.band !== "money-path",
    )) {
      expect(
        resolveMigrationGate(segmentsOf(entry.route)),
        entry.route,
      ).toEqual({ kind: "native" });
    }
  });

  it("sends every parity-ready money-path route to web while approvals are empty", () => {
    // No second argument: this is the exact call shape the root layout uses.
    // It pins that the default consumes approvedRoutes(), because an
    // options-less resolveScreenTarget() ignores the approvals file entirely.
    for (const entry of SCREEN_REGISTRY.filter(
      (e) => e.band === "money-path" && e.status === "ported",
    )) {
      expect(
        resolveMigrationGate(segmentsOf(entry.route)),
        entry.route,
      ).toEqual({
        kind: "web",
        pattern: entry.route,
        reason: "money-path screens require an explicit parallel-run approval",
      });
    }
  });

  it("keeps every parity-blocked route on web for the parity reason", () => {
    for (const entry of SCREEN_REGISTRY.filter(
      (candidate) => candidate.status === "blocked",
    )) {
      expect(
        resolveMigrationGate(segmentsOf(entry.route)),
        entry.route,
      ).toEqual({
        kind: "web",
        pattern: entry.route,
        reason: "screen is not parity-ready for native serving",
      });
    }
  });

  it("consumes an injected approval — the only proof an approval has runtime effect through the gate", () => {
    expect(
      resolveMigrationGate(segmentsOf("/withdraw"), new Set(["/withdraw"])),
    ).toEqual({ kind: "native" });
    // Per-route, no prefix inheritance: /withdraw does not free /withdraw/[id].
    expect(
      resolveMigrationGate(segmentsOf("/withdraw/[id]"), new Set(["/withdraw"]))
        .kind,
    ).toBe("web");
  });

  it("fails closed on a route outside the registry, with the reason visible", () => {
    expect(resolveMigrationGate(["definitely-not-a-route"])).toEqual({
      kind: "web",
      pattern: "/definitely-not-a-route",
      reason: "route is not in the migration registry",
    });
  });
});

describe("webAdminUrl", () => {
  it("joins the configured environment origin with the resolved path", () => {
    expect(webAdminUrl("/withdraw/abc123")).toBe(
      "https://admin-staging.gogocash.co/withdraw/abc123",
    );
    expect(
      webAdminUrl("/withdraw/abc123", "https://admin-preview.gogocash.co///"),
    ).toBe("https://admin-preview.gogocash.co/withdraw/abc123");
  });

  it("maps the root path to the bare origin", () => {
    expect(webAdminUrl("/")).toBe("https://admin-staging.gogocash.co");
  });

  it("normalizes missing and duplicate leading slashes", () => {
    expect(webAdminUrl("withdraw")).toBe(
      "https://admin-staging.gogocash.co/withdraw",
    );
    expect(webAdminUrl("//withdraw")).toBe(
      "https://admin-staging.gogocash.co/withdraw",
    );
  });

  it("never emits the legacy beta origin", () => {
    // contracts forbids generating *-beta origins anywhere.
    expect(webAdminUrl("/withdraw")).not.toContain("beta");
  });
});
