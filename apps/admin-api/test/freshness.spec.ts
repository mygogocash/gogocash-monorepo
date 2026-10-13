import { describe, expect, it } from "vitest";

import { ADMIN_SESSION_UNAVAILABLE } from "../../../packages/workers-kernel/src/index.ts";
import { ADMIN_FRESHNESS_MS, assertBridgeFresh } from "../src/admin/freshness.ts";

// The gate alone (W1 Gate-1 Q5): N = 5 s, fail-closed on anything else.
describe("assertBridgeFresh", () => {
  it("passes a STREAMING bridge up to and including the bound", () => {
    expect(ADMIN_FRESHNESS_MS).toBe(5_000);
    for (const lagMs of [-1_000, 0, 4_999, 5_000]) expect(() => assertBridgeFresh({ state: "STREAMING", lagMs }), String(lagMs)).not.toThrow();
  });

  it("refuses a lag more than 1 s below zero: a group stamped ahead of the database clock must not hold the gate open", () => {
    for (const lagMs of [-1_001, -5_000, -3_600_000, Number.MIN_SAFE_INTEGER, Number.NEGATIVE_INFINITY]) {
      expect(() => assertBridgeFresh({ state: "STREAMING", lagMs }), String(lagMs)).toThrow(ADMIN_SESSION_UNAVAILABLE);
    }
    // Clock skew of up to 1 s between the Mongo primary and Postgres still passes.
    for (const lagMs of [-1_000, -1]) expect(() => assertBridgeFresh({ state: "STREAMING", lagMs }), String(lagMs)).not.toThrow();
  });

  it("refuses with AuthAdminGuard's 503 past the bound, without a group, for any other state, and for a lag that is not a number", () => {
    const refusals = [
      { state: "STREAMING", lagMs: 5_001 },
      { state: "STREAMING", lagMs: null },
      { state: "STREAMING", lagMs: Number.NaN },
      { state: "HALTED", lagMs: 0 },
      { state: "RESEED_REQUIRED", lagMs: 0 },
      { state: null, lagMs: 0 },
    ];
    for (const bridge of refusals) {
      expect(() => assertBridgeFresh(bridge), JSON.stringify(bridge)).toThrow(ADMIN_SESSION_UNAVAILABLE);
      try {
        assertBridgeFresh(bridge);
      } catch (error) {
        expect((error as { getStatus(): number }).getStatus()).toBe(503);
      }
    }
  });
});
