import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AdminMcpClient } from "./client.js";
import {
  ADMIN_ROUTE_CATALOG,
  findAdminRoute,
  isSensitiveRoute,
  pathParamNames,
  sensitiveActionKeys,
} from "./route-catalog.js";
import { runAdminMcpTool } from "./tools.js";

function recorder(body: unknown = { data: [] }) {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const client: AdminMcpClient = {
    request: (async (path: string, init?: RequestInit) => {
      calls.push({ path, init });
      return body;
    }) as AdminMcpClient["request"],
  };
  return { client, calls };
}

function text(result: { content: Array<{ text: string }> }): string {
  return result.content[0]?.text ?? "";
}

describe("route catalog", () => {
  it("has unique ids, methods and paths, and actions only on sensitive routes", () => {
    const ids = new Set<string>();
    const keys = new Set<string>();
    for (const route of ADMIN_ROUTE_CATALOG) {
      assert.match(route.id, /^[a-z0-9_]{1,64}$/, route.id);
      assert.equal(ids.has(route.id), false, `duplicate id ${route.id}`);
      ids.add(route.id);
      const key = `${route.method} ${route.path}`;
      assert.equal(keys.has(key), false, `duplicate route ${key}`);
      keys.add(key);
      assert.match(route.path, /^\/[A-Za-z0-9:/_.-]*$/, route.path);
      if (route.kind === "read") assert.equal(route.method, "GET", route.id);
      assert.equal(Boolean(route.action), isSensitiveRoute(route), route.id);
    }
  });

  it("keeps sign-in, uploads, exports, erasure and mutating GETs out", () => {
    for (const route of ADMIN_ROUTE_CATALOG) {
      assert.doesNotMatch(
        route.path,
        /^\/(?:auth|tasks|involve|google-drive)\b|\/session\/|export|\.csv$|delete-user-data|member-merges$|stored-media|\/purge$/,
        route.path,
      );
    }
    assert.equal(findAdminRoute("get_point_save_points"), undefined);
  });

  it("files every withdrawal, wallet, fee and admin-access change as sensitive", () => {
    const sensitive = ADMIN_ROUTE_CATALOG.filter(
      (route) =>
        route.method !== "GET" &&
        /withdraw|wallets|fee-rate|\/roles|^\/admin\/(?:invite|:id)?$|access-requests|credentials|add-conversion|update-conversion|rewards|point-grants/.test(
          route.path,
        ),
    );
    assert.ok(sensitive.length > 10);
    for (const route of sensitive) {
      assert.equal(isSensitiveRoute(route), true, `${route.method} ${route.path}`);
    }
    assert.ok(sensitiveActionKeys().includes("withdraw_approve"));
  });

  it("names path parameters in order", () => {
    assert.deepEqual(pathParamNames("/admin/brand-pages/:brandId/:country/order"), [
      "brandId",
      "country",
    ]);
  });
});

describe("admin_catalog", () => {
  it("filters by kind, section and words, without calling the API", async () => {
    const { client, calls } = recorder();
    const result = await runAdminMcpTool(
      "admin_catalog",
      { client, writesEnabled: false },
      { kind: "write", search: "flash" },
    );
    const body = JSON.parse(text(result)) as {
      routes: Array<{ route: string; kind: string }>;
    };
    assert.ok(body.routes.length > 0);
    for (const route of body.routes) assert.equal(route.kind, "write");
    assert.equal(calls.length, 0);
  });
});

describe("admin_read", () => {
  it("fills path params and query, then scrubs personal data", async () => {
    const { client, calls } = recorder({
      data: [{ _id: "w1", user_id: "u1", email: "a@b.co", amount: 10, currency: "THB" }],
    });
    const result = await runAdminMcpTool(
      "admin_read",
      { client, writesEnabled: false },
      {
        route: "get_wallets_userid_adjustments",
        path_params: { userId: "507f1f77bcf86cd799439011" },
        query: { page: 2, limit: 20 },
      },
    );
    assert.equal(result.isError, undefined, text(result));
    assert.equal(
      calls[0]?.path,
      "/admin/wallets/507f1f77bcf86cd799439011/adjustments?page=2&limit=20",
    );
    const body = JSON.parse(text(result)) as {
      removed_fields: number;
      data: { data: Array<Record<string, unknown>> };
    };
    assert.equal(body.removed_fields, 1);
    assert.equal(body.data.data[0]?.email, undefined);
    assert.equal(body.data.data[0]?.amount, 10);
  });

  it("refuses unknown routes, write routes, bad ids and stray params before the API", async () => {
    for (const input of [
      { route: "nope" },
      { route: "post_flash_sales" },
      { route: "patch_withdraw_id_approve" },
      { route: "get_wallets_userid", path_params: { userId: "../../admin" } },
      { route: "get_wallets_userid", path_params: {} },
      { route: "get_wallets", path_params: { extra: "x" } },
      { route: "get_wallets", query: { "bad key": "x" } },
      { route: "get_wallets", unexpected: true },
    ]) {
      const { client, calls } = recorder();
      const result = await runAdminMcpTool(
        "admin_read",
        { client, writesEnabled: false },
        input,
      );
      assert.equal(result.isError, true, JSON.stringify(input));
      assert.equal(calls.length, 0, JSON.stringify(input));
    }
  });
});

describe("admin_write", () => {
  it("is off unless writes are enabled, and needs confirm: true", async () => {
    const { client, calls } = recorder();
    const off = await runAdminMcpTool(
      "admin_write",
      { client, writesEnabled: false },
      { route: "post_flash_sales", body: {}, confirm: true },
    );
    assert.equal(off.isError, true);
    const unconfirmed = await runAdminMcpTool(
      "admin_write",
      { client, writesEnabled: true },
      { route: "post_flash_sales", body: {} },
    );
    assert.equal(unconfirmed.isError, true);
    assert.equal(calls.length, 0);
  });

  it("sends the route's method and body", async () => {
    const { client, calls } = recorder({ ok: true });
    const result = await runAdminMcpTool(
      "admin_write",
      { client, writesEnabled: true },
      {
        route: "put_flash_sales_id",
        path_params: { id: "fs1" },
        body: { title: "12.12" },
        confirm: true,
      },
    );
    assert.equal(result.isError, undefined, text(result));
    assert.equal(calls[0]?.path, "/admin/flash-sales/fs1");
    assert.equal(calls[0]?.init?.method, "PUT");
    assert.equal(calls[0]?.init?.body, JSON.stringify({ title: "12.12" }));
  });

  it("never reaches a money, access or outreach route", async () => {
    for (const route of ADMIN_ROUTE_CATALOG.filter(isSensitiveRoute)) {
      const { client, calls } = recorder();
      const params = Object.fromEntries(
        pathParamNames(route.path).map((name) => [name, "x1"]),
      );
      const result = await runAdminMcpTool(
        "admin_write",
        { client, writesEnabled: true },
        { route: route.id, path_params: params, body: {}, confirm: true },
      );
      assert.equal(result.isError, true, route.id);
      assert.match(text(result), /approve/, route.id);
      assert.equal(calls.length, 0, route.id);
    }
  });
});
