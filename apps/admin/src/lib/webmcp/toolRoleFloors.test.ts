/**
 * #5706 S14: the WebMCP tools an operator is offered are the ones the API
 * would let their role call. The floor table is copied from the API, so the
 * second block reads the API and Admin MCP sources and pins each row: the
 * route the tool's handler requests, and that route's `@Roles(...)`. If a
 * test there fails, the API rule moved: move the row with it.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ADMIN_WEB_READ_TOOLS } from "@gogocash/admin-mcp/browser";
import { describe, expect, it } from "vitest";

import type { ApiRoleFloor } from "@/lib/rbac/roles";

import { WEBMCP_CALLS_PER_TOOL_PER_MINUTE } from "./callBudget";
import { WEBMCP_TOOL_ROLE_FLOORS, webMcpToolsForRole } from "./toolRoleFloors";

describe("webMcpToolsForRole", () => {
  it("gives every read tool a floor, and names no other tool", () => {
    expect(Object.keys(WEBMCP_TOOL_ROLE_FLOORS).sort()).toEqual(
      [...ADMIN_WEB_READ_TOOLS].sort(),
    );
  });

  it("offers a viewer every viewer tool, in catalog order", () => {
    expect(webMcpToolsForRole("viewer")).toEqual([...ADMIN_WEB_READ_TOOLS]);
  });

  it("offers a viewer no tool above viewer", () => {
    const floors = {
      ...WEBMCP_TOOL_ROLE_FLOORS,
      list_withdrawals: "approver",
      get_fee_rate: "superadmin",
    } as const;

    const offered = webMcpToolsForRole("viewer", floors);

    expect(offered).not.toContain("list_withdrawals");
    expect(offered).not.toContain("get_fee_rate");
    expect(offered).toContain("admin_whoami");
    expect(offered).toHaveLength(ADMIN_WEB_READ_TOOLS.length - 2);
  });

  it("ranks both role vocabularies the way the API does", () => {
    const floors = {
      ...WEBMCP_TOOL_ROLE_FLOORS,
      list_withdrawals: "approver",
    } as const;

    for (const role of ["approver", "admin", "superadmin", "super_admin"]) {
      expect(webMcpToolsForRole(role, floors), role).toContain(
        "list_withdrawals",
      );
    }
    for (const role of ["support", "editor", "accountant", "viewer"]) {
      expect(webMcpToolsForRole(role, floors), role).not.toContain(
        "list_withdrawals",
      );
    }
  });

  it("counts a session with no role as a viewer, as the API does", () => {
    expect(webMcpToolsForRole(undefined)).toEqual([...ADMIN_WEB_READ_TOOLS]);
    expect(
      webMcpToolsForRole(undefined, {
        ...WEBMCP_TOOL_ROLE_FLOORS,
        list_activity: "support",
      }),
    ).not.toContain("list_activity");
  });

  it("offers a custom role nothing: no backing route takes a permission", () => {
    expect(webMcpToolsForRole("marketing_ops")).toEqual([]);
  });

  it("never offers a tool the table leaves out", () => {
    const floors: Record<string, ApiRoleFloor> = {
      ...WEBMCP_TOOL_ROLE_FLOORS,
    };
    delete floors.search_users;

    expect(webMcpToolsForRole("superadmin", floors)).not.toContain(
      "search_users",
    );
  });

  it("reads only the table's own entries, not inherited keys", () => {
    const floors = Object.create({ search_users: "viewer" }) as Record<
      string,
      ApiRoleFloor
    >;

    expect(webMcpToolsForRole("superadmin", floors)).toEqual([]);
  });
});

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");
const TOOLS = read("packages/admin-mcp/src/tools.ts");

/** Where each tool's handler reads, and the API route that serves it. */
const BACKING_ROUTES: Record<
  string,
  { request: string; file: string; controller: string; get: string }
> = {
  admin_whoami: {
    request: '"/admin/profile"',
    file: "admin/admin.controller.ts",
    controller: "@Controller('admin')",
    get: "@Get('profile')",
  },
  list_offers: {
    request: "`/offer/admin?",
    file: "offer/offer.controller.ts",
    controller: "@Controller('offer')",
    get: "@Get('admin')",
  },
  get_offer: {
    request: "`/offer/admin/${",
    file: "offer/offer.controller.ts",
    controller: "@Controller('offer')",
    get: "@Get('admin/:id')",
  },
  search_users: {
    request: "`/user?",
    file: "user/user.controller.ts",
    controller: "@Controller('user')",
    get: "@Get()",
  },
  list_conversions: {
    request: "`/admin/conversion-all?",
    file: "admin/admin.controller.ts",
    controller: "@Controller('admin')",
    get: "@Get('conversion-all')",
  },
  list_withdrawals: {
    request: "`/admin/withdraw-all?",
    file: "admin/admin.controller.ts",
    controller: "@Controller('admin')",
    get: "@Get('withdraw-all')",
  },
  list_missing_orders: {
    request: '"/admin/missing-orders"',
    file: "admin/missing-orders/missing-orders.controller.ts",
    controller: "@Controller('admin/missing-orders')",
    get: "@Get()",
  },
  list_banners: {
    request: '"/admin/banner-home"',
    file: "admin/admin.controller.ts",
    controller: "@Controller('admin')",
    get: "@Get('banner-home')",
  },
  list_quests: {
    request: '"/point/admin-get-quest"',
    file: "point/point.controller.ts",
    controller: "@Controller('point')",
    get: "@Get('admin-get-quest')",
  },
  list_markets: {
    request: '"/admin/market-availability"',
    file: "market-availability/admin-market-availability.controller.ts",
    controller: "@Controller('admin/market-availability')",
    get: "@Get()",
  },
  get_fee_rate: {
    request: '"/admin/get-fee-rate"',
    file: "admin/admin.controller.ts",
    controller: "@Controller('admin')",
    get: "@Get('get-fee-rate')",
  },
  list_activity: {
    request: "`/admin/activity?",
    file: "admin/activity/admin-activity.controller.ts",
    controller: "@Controller('admin/activity')",
    get: "@Get()",
  },
};

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** A tool's handler in the Admin MCP catalog, up to the next handler. */
function handler(name: string): string {
  const signature = `\n  ${name}: async`;
  expect(count(TOOLS, signature), signature).toBe(1);
  const from = TOOLS.indexOf(signature) + 1;
  const next = TOOLS.slice(from + signature.length).search(/\n {2}\w+: async/);
  expect(next, `${name} is followed by another handler`).toBeGreaterThan(0);
  return TOOLS.slice(from, from + signature.length + next);
}

/**
 * The decorators on the one route `get` names: the member's lines from the
 * end of the one before it to its own header, comments dropped.
 */
function routeDecorators(source: string, get: string): string[] {
  const lines = source.split("\n");
  const at = lines.flatMap((line, index) =>
    line === `  ${get}` ? [index] : [],
  );
  expect(at, get).toHaveLength(1);

  let first = at[0];
  while (first > 0) {
    const above = lines[first - 1];
    const ends =
      above.trim() === "" ||
      above === "  }" ||
      above.trimEnd().endsWith("{}") ||
      /^\S/.test(above);
    if (ends) break;
    first -= 1;
  }
  let last = at[0];
  while (last < lines.length && !/^ {2}(async )?\w+\(/.test(lines[last])) {
    last += 1;
  }
  expect(last, `${get} has a handler`).toBeLessThan(lines.length);

  return lines
    .slice(first, last)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("@"));
}

describe("WebMCP tool floors match the API", () => {
  it("names a backing route for every read tool", () => {
    expect(Object.keys(BACKING_ROUTES).sort()).toEqual(
      [...ADMIN_WEB_READ_TOOLS].sort(),
    );
  });

  it.each(Object.entries(BACKING_ROUTES))(
    "%s reads the route whose @Roles is its floor",
    (name, route) => {
      expect(handler(name)).toContain(route.request);

      const source = read(`apps/api/src/${route.file}`);
      expect(count(source, `\n${route.controller}\n`)).toBe(1);
      const decorators = routeDecorators(source, route.get);
      expect(decorators).toContain(route.get);
      expect(decorators.filter((line) => line.startsWith("@Roles("))).toEqual([
        `@Roles('${WEBMCP_TOOL_ROLE_FLOORS[name]}')`,
      ]);
    },
  );
});

/**
 * #5706 S15: the agent's per-tool budget is at most half of its route's API
 * rate limit. The agent and the operator's page share that limit's bucket
 * (one browser, one client address through the proxy), so the page keeps at
 * least as many calls a minute as the agent can spend, and agent load alone
 * never answers the page with a 429. A route with no `@RateLimit` has no
 * bucket to share. A budget written any other way (a shared `key`, a
 * per-admin bucket, several lines) fails here until someone checks it.
 */
describe("the WebMCP call budget leaves the page at least half of each route's rate limit (#5706 S15)", () => {
  const PLAIN_LIMIT = /^@RateLimit\(\{ windowMs: ([\d_]+), max: (\d+) \}\)$/;

  function routeLimitPerMinute(name: string): number | null {
    const route = BACKING_ROUTES[name];
    const source = read(`apps/api/src/${route.file}`);
    expect(
      source.split("\n").filter((line) => line.startsWith("@RateLimit")),
      `${route.file} has no controller-wide budget`,
    ).toEqual([]);
    const limits = routeDecorators(source, route.get).filter((line) =>
      line.startsWith("@RateLimit"),
    );
    expect(limits.length, `${name} has at most one budget`).toBeLessThan(2);
    if (limits.length === 0) return null;
    const match = limits[0].match(PLAIN_LIMIT);
    expect(match, `${name}: ${limits[0]}`).toBeTruthy();
    const windowMs = Number(match![1].replaceAll("_", ""));
    return (Number(match![2]) * 60_000) / windowMs;
  }

  it.each(Object.keys(BACKING_ROUTES))("%s", (name) => {
    const perMinute = routeLimitPerMinute(name);
    if (perMinute === null) return;
    expect(WEBMCP_CALLS_PER_TOOL_PER_MINUTE * 2).toBeLessThanOrEqual(perMinute);
  });

  it("reads the routes that have a rate limit today: 60 a minute each", () => {
    const limited = Object.fromEntries(
      Object.keys(BACKING_ROUTES).flatMap((name) => {
        const perMinute = routeLimitPerMinute(name);
        return perMinute === null ? [] : [[name, perMinute]];
      }),
    );
    expect(limited).toEqual({
      search_users: 60,
      list_withdrawals: 60,
      list_missing_orders: 60,
    });
  });
});
