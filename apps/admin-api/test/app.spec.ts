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
const OTHER_OP = "GET /admin/flash-sales";
const handler: Route<AdminBindings>["handle"] = async () => ({ served: "behind the guard pipeline" });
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

// A plain route with each symbol-keyed own property of `built` copied onto it,
// set to the plain route's own handle.
function plainRouteCopyingSymbolsOf(built: Route<AdminBindings>): Route<AdminBindings> {
  const forged: Route<AdminBindings> = { op: built.op, handle: unguarded };
  for (const key of Object.getOwnPropertySymbols(built)) Object.defineProperty(forged, key, { value: unguarded });
  return forged;
}

describe("createAdminApp", () => {
  const refused: [string, Route<AdminBindings>[]][] = [
    ["a plain Route", [{ op: OP, handle: unguarded }]],
    ["a plain Route with no handle", [{ op: OP } as unknown as Route<AdminBindings>]],
    ["a plain Route whose handle is undefined", [{ op: OP, handle: undefined } as unknown as Route<AdminBindings>]],
    ["a plain Route copying the symbol-keyed properties of an adminRoute", [plainRouteCopyingSymbolsOf(adminRoute(OP, handler))]],
    ["a plain Route reusing an adminRoute's handle", [{ op: OP, handle: adminRoute(OP, handler).handle }]],
    ["an adminRoute copy whose handle was swapped", [{ ...adminRoute(OP, handler), handle: unguarded }]],
    ["an Object.create copy of an adminRoute whose handle was swapped", [Object.create(adminRoute(OP, handler), { handle: { value: unguarded, enumerable: true } })]],
    ["an Object.create copy of an adminRoute whose op was swapped", [Object.create(adminRoute(OTHER_OP, handler), { op: { value: OP, enumerable: true } })]],
    ["a spread copy of an adminRoute", [{ ...adminRoute(OP, handler) }]],
    ["a plain Route listed after an adminRoute", [adminRoute(OTHER_OP, handler), { op: OP, handle: unguarded }]],
  ];

  it.each(refused)("refuses, when it is built, %s", (name, routes) => {
    expect(() => createAdminApp({ routes }), name).toThrow(`${OP} was not built by adminRoute`);
  });

  it("serves an adminRoute behind its guards: without a token, AuthAdminGuard's 401 and no statement", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = createAdminApp({ routes: [adminRoute(OP, unguarded)] });
    const response = await app.request("/admin/home-layout", undefined, BINDINGS);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ statusCode: 401, path: "/admin/home-layout" });
  });

  it("answers a malformed body on a path no op serves with the body's 400, not 404 (the body step runs before routing)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = createAdminApp({ routes: [adminRoute(OP, unguarded)] });
    const response = await app.request("/admin/countries", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }, BINDINGS);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ statusCode: 400, message: "Malformed request body.", path: "/admin/countries" });
  });
});
