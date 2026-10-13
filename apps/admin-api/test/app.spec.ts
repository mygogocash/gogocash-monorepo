import { afterEach, describe, expect, it, vi } from "vitest";

import type { Route } from "../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";
import { adminRoute } from "../src/admin/pipeline.ts";
import { createAdminApp } from "../src/app.ts";
import type { AdminBindings } from "../src/env.ts";

// createAdminApp serves only routes that adminRoute built. The kernel's router
// answers whatever route it is given, so a plain Route on an admin op would be
// served with no guard at all: GET /admin/home-layout answered 200 without an
// Authorization header.

const OP = "GET /admin/home-layout";
const unguarded: Route<AdminBindings>["handle"] = async () => ({ served: "without the guard pipeline" });
const noStatements: SqlClient = {
  query: async () => {
    throw new Error("app.spec: no statement may run");
  },
};
const BINDINGS = { JWT_ADMIN_SECRET: "test-admin-secret-do-not-use", sql: noStatements, clientIp: "203.0.113.7" };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createAdminApp", () => {
  it("refuses, when it is built, any route that adminRoute did not build", () => {
    const refused: [string, Route<AdminBindings>[]][] = [
      ["a plain Route", [{ op: OP, handle: unguarded }]],
      ["an adminRoute copy whose handle was swapped", [{ ...adminRoute(OP, unguarded), handle: unguarded }]],
      ["a spread copy of an adminRoute", [{ ...adminRoute(OP, unguarded) }]],
      ["a plain Route listed after an adminRoute", [adminRoute("GET /admin/flash-sales", unguarded), { op: OP, handle: unguarded }]],
    ];
    for (const [name, routes] of refused) {
      expect(() => createAdminApp({ routes }), name).toThrow(`${OP} was not built by adminRoute`);
    }
  });

  it("serves an adminRoute behind its guards: without a token, AuthAdminGuard's 401 and no statement", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = createAdminApp({ routes: [adminRoute(OP, unguarded)] });
    const response = await app.request("/admin/home-layout", undefined, BINDINGS);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ statusCode: 401, path: "/admin/home-layout" });
  });
});
