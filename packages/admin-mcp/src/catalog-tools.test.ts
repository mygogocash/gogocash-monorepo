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

  it("keeps reads that can single out one member's score or cashback out", () => {
    const listed = new Set(
      ADMIN_ROUTE_CATALOG.map((route) => `${route.method} ${route.path}`),
    );
    for (const key of [
      "GET /admin/credit-scores",
      "GET /admin/credit-scores/summary",
      "GET /admin/:id",
      "GET /admin/list-mycashback-users",
      "GET /admin/get-mycashback-user/:id",
    ]) {
      assert.equal(listed.has(key), false, key);
    }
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
      assert.equal(
        isSensitiveRoute(route),
        true,
        `${route.method} ${route.path}`,
      );
    }
    assert.ok(sensitiveActionKeys().includes("withdraw_approve"));
  });

  it("names path parameters in order", () => {
    assert.deepEqual(
      pathParamNames("/admin/brand-pages/:brandId/:country/order"),
      ["brandId", "country"],
    );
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
      routes: Array<{ route: string; kind: string; section: string }>;
    };
    const expected = ADMIN_ROUTE_CATALOG.filter(
      (route) =>
        route.kind === "write" &&
        `${route.id} ${route.path} ${route.section} ${route.summary}`
          .toLowerCase()
          .includes("flash"),
    ).map((route) => route.id);
    assert.ok(expected.length > 0);
    assert.ok(
      expected.length <
        ADMIN_ROUTE_CATALOG.filter((r) => r.kind === "write").length,
    );
    assert.deepEqual(
      body.routes.map((route) => route.route),
      expected,
    );
    assert.equal(calls.length, 0);
  });

  it("filters by section alone", async () => {
    const { client } = recorder();
    const result = await runAdminMcpTool(
      "admin_catalog",
      { client, writesEnabled: false },
      { section: "flash-sales" },
    );
    const body = JSON.parse(text(result)) as {
      total: number;
      routes: Array<{ section: string }>;
    };
    assert.equal(
      body.total,
      ADMIN_ROUTE_CATALOG.filter((route) => route.section === "flash-sales")
        .length,
    );
    assert.ok(body.total > 0);
    for (const route of body.routes) assert.equal(route.section, "flash-sales");
  });

  it("takes a whole-number page and refuses other JSON types", async () => {
    const { client } = recorder();
    const ok = await runAdminMcpTool(
      "admin_catalog",
      { client, writesEnabled: false },
      { page: 2 },
    );
    assert.equal(ok.isError, undefined, text(ok));
    for (const page of [true, "2", 1.5, 0]) {
      const result = await runAdminMcpTool(
        "admin_catalog",
        { client, writesEnabled: false },
        { page },
      );
      assert.equal(result.isError, true, JSON.stringify(page));
    }
  });
});

describe("admin_read", () => {
  it("fills path params and query, then scrubs personal data", async () => {
    const { client, calls } = recorder({
      data: [
        {
          _id: "w1",
          user_id: "u1",
          email: "a@b.co",
          amount: 10,
          currency: "THB",
        },
      ],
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
      { route: "get_wallets_userid", path_params: { userId: ".." } },
      { route: "get_wallets_userid", path_params: { userId: "." } },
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

  it("measures the body in UTF-8 bytes", async () => {
    const { client, calls } = recorder({ ok: true });
    const result = await runAdminMcpTool(
      "admin_write",
      { client, writesEnabled: true },
      {
        route: "put_flash_sales_id",
        path_params: { id: "fs1" },
        body: { title: "ก".repeat(6_000) },
        confirm: true,
      },
    );
    assert.equal(result.isError, true);
    assert.equal(calls.length, 0);
  });

  it("keeps done and route when a large write response is cut", async () => {
    const { client } = recorder({ data: { title: "ก".repeat(30_000) } });
    const result = await runAdminMcpTool(
      "admin_write",
      { client, writesEnabled: true },
      {
        route: "put_flash_sales_id",
        path_params: { id: "fs1" },
        body: { title: "x" },
        confirm: true,
      },
    );
    const output = text(result);
    assert.ok(new TextEncoder().encode(output).length <= 60_000);
    const body = JSON.parse(output) as Record<string, unknown>;
    assert.equal(body.done, true);
    assert.equal(body.route, "put_flash_sales_id");
    assert.equal(body.truncated, true);
  });

  it("returns only the status of a missing-order claim it changed", async () => {
    const { client } = recorder({
      _id: "m1",
      status: "under_review",
      remarks: "call me 0812345678",
      evidence: ["x"],
    });
    const result = await runAdminMcpTool(
      "admin_write",
      { client, writesEnabled: true },
      {
        route: "post_missing_orders_id_notes",
        path_params: { id: "m1" },
        body: { text: "checked" },
        confirm: true,
      },
    );
    assert.deepEqual(JSON.parse(text(result)), {
      route: "post_missing_orders_id_notes",
      done: true,
      status: "under_review",
    });
  });

  it("returns only the status of a support thread it linked", async () => {
    const { client } = recorder({
      id: "t1",
      status: "open",
      messages: [{ body: "call me 0812345678" }],
    });
    const result = await runAdminMcpTool(
      "admin_write",
      { client, writesEnabled: true },
      {
        route: "post_customer_inbox_threadid_link",
        path_params: { threadId: "t1" },
        body: {},
        confirm: true,
      },
    );
    assert.deepEqual(JSON.parse(text(result)), {
      route: "post_customer_inbox_threadid_link",
      done: true,
      status: "open",
    });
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
      assert.match(text(result), /admin_action_prepare/, route.id);
      assert.equal(calls.length, 0, route.id);
    }
  });
});
