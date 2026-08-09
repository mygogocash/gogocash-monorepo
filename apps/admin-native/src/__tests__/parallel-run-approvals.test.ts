import { describe, expect, it } from "vitest";

import {
  PARALLEL_RUN_APPROVALS,
  type ParallelRunApproval,
  approvedRoutes,
} from "@admin/migration/parallelRunApprovals";
import {
  SCREEN_REGISTRY,
  resolveScreenTarget,
} from "@admin/migration/screenRegistry";

const complete: ParallelRunApproval = {
  route: "/withdraw",
  approvedOn: "2026-08-11",
  approvedBy: "founder",
  evidence: "12 withdrawals reconciled against the web screen, staging",
};

describe("current state", () => {
  it("has NO approvals — no parallel run has happened", () => {
    // Deliberately asserted. If this list ever gains an entry, that must be a
    // reviewed diff, and this test failing is the prompt to look at it.
    expect(PARALLEL_RUN_APPROVALS).toHaveLength(0);
  });

  it("leaves every money-path screen served from web", () => {
    for (const entry of SCREEN_REGISTRY.filter(
      (e) => e.band === "money-path",
    )) {
      expect(
        resolveScreenTarget(entry.route, {
          parallelRunApproved: approvedRoutes(),
        }),
        entry.route,
      ).toMatchObject({ target: "web" });
    }
  });
});

describe("approvedRoutes", () => {
  it("admits a complete approval", () => {
    expect(approvedRoutes([complete]).has("/withdraw")).toBe(true);
  });

  it("REJECTS an approval missing any field", () => {
    // A partial approval is an unapproved screen with extra ceremony. Each
    // field carries a distinct part of the record: what, when, who, and on
    // what evidence.
    for (const field of [
      "route",
      "approvedOn",
      "approvedBy",
      "evidence",
    ] as const) {
      const partial = { ...complete, [field]: "" };
      expect(approvedRoutes([partial]).size, field).toBe(0);
    }
  });

  it("rejects whitespace-only evidence", () => {
    // "  " is how a required field gets satisfied without being answered.
    expect(approvedRoutes([{ ...complete, evidence: "   " }]).size).toBe(0);
  });

  it("only unlocks the exact route named", () => {
    const set = approvedRoutes([complete]);
    expect(set.has("/withdraw")).toBe(true);
    // Approving /withdraw must not imply /withdraw/[id] — they show different
    // data and one is a detail view of a single payout.
    expect(set.has("/withdraw/[id]")).toBe(false);
  });

  it("still refuses a route that is approved but not ported", () => {
    // Approval is necessary, not sufficient. /quest/create has no native
    // screen, so an approval entry for it must not make it servable — an
    // approval cannot conjure a screen that does not exist. (/points, /fee and
    // /conversion/add each stood here until they were ported; the route
    // changes, the property does not.)
    const approvedButUnbuilt = approvedRoutes([
      { ...complete, route: "/quest/create" },
    ]);
    expect(
      resolveScreenTarget("/quest/create", {
        parallelRunApproved: approvedButUnbuilt,
      }),
    ).toMatchObject({ target: "web", reason: "screen is not ported yet" });
  });

  it("serves a ported money-path screen once approved", () => {
    // The other half of the same rule: /withdraw IS ported now, so a complete
    // approval is what stands between it and being served natively. This is
    // the exact effect a founder authorises by adding an entry — asserted so
    // that authority is visible in a test, not just in a comment.
    expect(
      resolveScreenTarget("/withdraw", {
        parallelRunApproved: approvedRoutes([complete]),
      }),
    ).toEqual({ target: "native" });
  });
});
