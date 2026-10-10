import { describe, expect, it } from "vitest";

import { authorizeAdminRequest } from "../src/admin/authorize.ts";
import { matrix, replayInput, roleGated, routeByIndex } from "./admin-authz-matrix-cases.ts";

/**
 * The golden authorization matrix (test/fixtures/admin-authz-matrix.json), recorded from Nest's
 * real guards by apps/api/src/admin/admin-authz-matrix.ts, replayed through authorizeAdminRequest.
 * Every case must get Nest's answer: the same status, body (key order included) and headers on a
 * refusal, the same request.user on a pass. Each op's metadata comes from route-manifest.json v2,
 * never from a hand table, so the replay also checks the harness's module wiring against the
 * role_service Nest's own container reported. admin-authz-mutations.spec.ts proves the replay
 * catches deliberate guard bugs.
 *
 * A mismatch is a bug in the port. Never edit the fixture: only Nest regenerates it.
 */

describe("admin authorization golden matrix (recorded from Nest, replayed through authorizeAdminRequest)", () => {
  it("given the fixture > then it covers exactly the 30 role-gated W1 ops, each with passes and refusals, under unique ids", () => {
    expect(matrix.schema).toBe("gogocash.admin-authz-matrix.v1");
    expect(roleGated).toHaveLength(30);
    expect(new Set(matrix.cases.map((entry) => entry.op.index))).toEqual(new Set(routeByIndex.keys()));
    expect(new Set(matrix.cases.map((entry) => entry.id)).size).toBe(matrix.cases.length);
    for (const route of roleGated) {
      const outcomes = new Set(matrix.cases.filter((entry) => entry.op.index === route.registration_index).map((entry) => entry.expect.outcome));
      expect(outcomes, route.op).toEqual(new Set(["allow", "deny"]));
    }
  });

  it("given the manifest > then every op runs only the guards the port models, and each case names its op's path and method (HEAD only on a GET)", () => {
    for (const route of roleGated) {
      expect(route.guards.slice(0, 2), route.op).toEqual(["AuthAdminGuard", "RolesGuard"]);
      expect(new Set(route.guards), route.op).toEqual(new Set(["AuthAdminGuard", "RolesGuard"]));
      expect(route.admin?.money_approval, route.op).toBeNull();
    }
    for (const entry of matrix.cases) {
      const route = routeByIndex.get(entry.op.index);
      // Express sends HEAD to a GET handler; no other method is replayed for a route.
      const method = entry.request.method === "HEAD" && entry.op.method === "GET" ? "GET" : entry.request.method;
      expect([route?.method, route?.path, method], entry.id).toEqual([entry.op.method, entry.op.path, entry.op.method]);
    }
  });

  for (const entry of matrix.cases) {
    it(entry.id, async () => {
      const actual = await authorizeAdminRequest(replayInput(entry));
      expect(actual).toStrictEqual(entry.expect);
      // The client receives the body's bytes: key order matters too.
      if (actual.outcome === "deny") expect(JSON.stringify(actual.body)).toBe(JSON.stringify(entry.expect.outcome === "deny" ? entry.expect.body : null));
    });
  }
});
