import { describe, expect, it } from "vitest";

import { ADMIN_SESSION_UNAVAILABLE } from "../../../packages/workers-kernel/src/index.ts";
import {
  ADMIN_CLOCK_SKEW_MS,
  ADMIN_DB_CLOCK_SKEW_MS,
  ADMIN_FRESHNESS_MS,
  assertBridgeFresh,
  type BridgeFreshness,
} from "../src/admin/freshness.ts";

// The gate alone (W1 Gate-1 Q5; snapshot v2, W1 S4a): a STREAMING bridge,
// no auth collection withheld from the mirror, a caught-up heartbeat at most
// 5 s old on the database clock, and a database clock inside the Worker's
// clock reads around the query. Anything else is AuthAdminGuard's 503.

const AT = 1_790_000_000_000;

/** A bridge that passes; each case changes one field, typed or not, as a snapshot could carry it. */
function bridge(change: Readonly<Record<string, unknown>> = {}): BridgeFreshness {
  return { state: "STREAMING", heartbeatAgeMs: 0, withheld: [], dbNowMs: AT, sentAtMs: AT, receivedAtMs: AT, ...change } as BridgeFreshness;
}

function expectRefused(changes: readonly Readonly<Record<string, unknown>>[]) {
  for (const change of changes) {
    const label = JSON.stringify(change, (_key, value: unknown) => (typeof value === "number" && !Number.isFinite(value) ? String(value) : value));
    let refusal: unknown;
    try {
      assertBridgeFresh(bridge(change));
    } catch (error) {
      refusal = error;
    }
    expect(refusal, label).toBeInstanceOf(Error);
    expect((refusal as Error).message, label).toBe(ADMIN_SESSION_UNAVAILABLE);
    expect((refusal as { getStatus(): number }).getStatus(), label).toBe(503);
  }
}

function expectPassed(changes: readonly Readonly<Record<string, unknown>>[]) {
  for (const change of changes) expect(() => assertBridgeFresh(bridge(change)), JSON.stringify(change)).not.toThrow();
}

describe("assertBridgeFresh", () => {
  it("fixes its bounds as constants: N = 5 s, 1 s of heartbeat skew, 2 s of database clock skew", () => {
    expect([ADMIN_FRESHNESS_MS, ADMIN_CLOCK_SKEW_MS, ADMIN_DB_CLOCK_SKEW_MS]).toEqual([5_000, 1_000, 2_000]);
  });

  it("passes a STREAMING bridge with nothing withheld whose heartbeat is from 1 s ahead to 5 s old on the database clock", () => {
    expectPassed([-1_000, -1, 0, 1, 4_999, 5_000].map((heartbeatAgeMs) => ({ heartbeatAgeMs })));
  });

  it("refuses a heartbeat more than 5 s old, as a stopped or crashed bridge's only grows, and one never written", () => {
    expectRefused(
      [5_001, 6_000, 60_000, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY, Number.NaN, null, undefined, "0"].map((heartbeatAgeMs) => ({ heartbeatAgeMs })),
    );
  });

  it("refuses a heartbeat stamped more than 1 s ahead of the database clock", () => {
    expectRefused([-1_001, -5_000, -3_600_000, Number.MIN_SAFE_INTEGER, Number.NEGATIVE_INFINITY].map((heartbeatAgeMs) => ({ heartbeatAgeMs })));
  });

  it("refuses every state but STREAMING: a halt, a re-seed, a bridge never initialised", () => {
    expectRefused(["HALTED", "RESEED_REQUIRED", null, undefined, "streaming", ""].map((state) => ({ state })));
  });

  it("refuses while any auth collection has a forward pause or an ownership row, or the list is not a list (gap 7)", () => {
    expectRefused(
      [["useradmins"], ["admin_roles"], ["admin_regions"], ["admin_regions", "admin_roles", "useradmins"], [""], null, undefined, "", {}].map((withheld) => ({
        withheld,
      })),
    );
  });

  it("passes a database clock up to 2 s outside the Worker's clock reads before the query and after its answer", () => {
    const window = { sentAtMs: AT, receivedAtMs: AT + 300 };
    expectPassed([AT - 2_000, AT, AT + 150, AT + 300, AT + 2_300].map((dbNowMs) => ({ ...window, dbNowMs })));
  });

  it("refuses a database clock further off, as a cached or replayed snapshot carries its old one (gap 6)", () => {
    const window = { sentAtMs: AT, receivedAtMs: AT + 300 };
    // 75 s: Hyperdrive's default max_age plus stale_while_revalidate.
    expectRefused([AT - 2_001, AT + 2_301, AT - 10_000, AT + 10_000, AT - 75_000].map((dbNowMs) => ({ ...window, dbNowMs })));
  });

  it("refuses a bracket that is not one, and any clock that is not a finite number", () => {
    expectRefused([
      { sentAtMs: AT + 1, receivedAtMs: AT },
      { dbNowMs: Number.NaN },
      { dbNowMs: Number.POSITIVE_INFINITY },
      { dbNowMs: null },
      { dbNowMs: String(AT) },
      { sentAtMs: Number.NaN },
      { sentAtMs: Number.NEGATIVE_INFINITY },
      { receivedAtMs: Number.NaN },
      { receivedAtMs: Number.POSITIVE_INFINITY },
      { receivedAtMs: undefined },
    ]);
  });

  it("takes a narrower bound when given one, and fails closed on a bound that is not a number", () => {
    expect(() => assertBridgeFresh(bridge({ heartbeatAgeMs: 2_000 }), 2_000)).not.toThrow();
    expect(() => assertBridgeFresh(bridge({ heartbeatAgeMs: 2_001 }), 2_000)).toThrow(ADMIN_SESSION_UNAVAILABLE);
    expect(() => assertBridgeFresh(bridge({ heartbeatAgeMs: 0 }), Number.NaN)).toThrow(ADMIN_SESSION_UNAVAILABLE);
  });
});
