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
import {
  RECENT_PROBLEMS_TOOL,
  WEBMCP_BROWSER_TOOLS,
  WEBMCP_TOOL_ROLE_FLOORS,
  webMcpToolsForRole,
} from "./toolRoleFloors";

/**
 * Every tool the panel can offer: the catalog's API reads, then the tools that
 * read this tab and have no API route (#5710 E6).
 */
const ALL_TOOLS = [...ADMIN_WEB_READ_TOOLS, ...WEBMCP_BROWSER_TOOLS];

describe("webMcpToolsForRole", () => {
  it("gives every read tool a floor, and names no other tool", () => {
    expect(Object.keys(WEBMCP_TOOL_ROLE_FLOORS).sort()).toEqual(
      [...ALL_TOOLS].sort(),
    );
  });

  it("offers a viewer every viewer tool, the catalog's in catalog order and then the browser-only ones", () => {
    expect(webMcpToolsForRole("viewer")).toEqual(ALL_TOOLS);
  });

  it("keeps the browser-only tools out of the Admin MCP catalog, which holds only API reads", () => {
    expect(WEBMCP_BROWSER_TOOLS).toEqual(["admin_recent_problems"]);
    for (const name of WEBMCP_BROWSER_TOOLS) {
      expect(ADMIN_WEB_READ_TOOLS, name).not.toContain(name);
    }
  });

  it("offers admin_recent_problems to every built-in role and to no custom role", () => {
    for (const role of [
      "viewer",
      "support",
      "editor",
      "accountant",
      "approver",
      "admin",
      "superadmin",
      "super_admin",
    ]) {
      expect(webMcpToolsForRole(role), role).toContain(RECENT_PROBLEMS_TOOL);
    }
    for (const role of ["marketing_ops", "finance_lead"]) {
      expect(webMcpToolsForRole(role), role).toEqual([]);
    }
  });

  it("refuses admin_recent_problems to a role below its floor", () => {
    const floors = {
      ...WEBMCP_TOOL_ROLE_FLOORS,
      [RECENT_PROBLEMS_TOOL]: "approver",
    } as const;

    for (const role of ["viewer", "support", "editor", "accountant"]) {
      expect(webMcpToolsForRole(role, floors), role).not.toContain(
        RECENT_PROBLEMS_TOOL,
      );
    }
    for (const role of ["approver", "admin", "superadmin"]) {
      expect(webMcpToolsForRole(role, floors), role).toContain(
        RECENT_PROBLEMS_TOOL,
      );
    }
    expect(webMcpToolsForRole(undefined, floors)).not.toContain(
      RECENT_PROBLEMS_TOOL,
    );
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
    expect(offered).toHaveLength(ALL_TOOLS.length - 2);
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
    expect(webMcpToolsForRole(undefined)).toEqual(ALL_TOOLS);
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
    request: "`/admin/missing-orders?",
    file: "admin/missing-orders/missing-orders.controller.ts",
    controller: "@Controller('admin/missing-orders')",
    get: "@Get()",
  },
  list_banners: {
    request: "`/admin/banner-home${",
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
  // #5708 S18 slice 1.
  get_dashboard_numbers: {
    request: "`/admin/dashboard/numbers?",
    file: "admin/dashboard/dashboard.controller.ts",
    controller: "@Controller('admin/dashboard')",
    get: "@Get('numbers')",
  },
  // #5708 S18 slice 2.
  get_withdrawal_detail: {
    request: "`/admin/withdrawals/${",
    file: "admin/withdrawal-detail/withdrawal-detail.controller.ts",
    controller: "@Controller('admin/withdrawals')",
    get: "@Get(':id')",
  },
  // #5708 S18 slice 3.
  get_member_summary: {
    request: "`/admin/members/${",
    file: "admin/member-summary/member-summary.controller.ts",
    controller: "@Controller('admin/members')",
    get: "@Get(':id/summary')",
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

/** A source line that is only a comment. */
function isComment(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*")
  );
}

/**
 * The lines of the one route `get` names: the member's lines from the end of
 * the one before it to its own header, trimmed, comments dropped. A decorator
 * written over several lines keeps all of them.
 */
function routeLines(source: string, get: string): string[] {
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
    .filter((line) => !isComment(line))
    .map((line) => line.trim());
}

/** The decorators on the one route `get` names (see `routeLines`). */
function routeDecorators(source: string, get: string): string[] {
  return routeLines(source, get).filter((line) => line.startsWith("@"));
}

/**
 * The controller class's own decorators, from the first one above
 * `@Controller(` to `export class`, comments dropped.
 */
function classDecoratorLines(source: string): string[] {
  const lines = source.split("\n");
  const at = lines.flatMap((line, index) =>
    line.startsWith("@Controller(") ? [index] : [],
  );
  expect(at, "one controller class").toHaveLength(1);

  let first = at[0];
  while (first > 0) {
    const above = lines[first - 1];
    if (!isComment(above)) {
      const trimmed = above.trim();
      if (trimmed === "" || trimmed.endsWith(";") || trimmed.endsWith("}")) {
        break;
      }
    }
    first -= 1;
  }
  let last = at[0];
  while (
    last < lines.length &&
    !/^export (default )?class /.test(lines[last])
  ) {
    last += 1;
  }
  expect(last, "the controller has a class").toBeLessThan(lines.length);

  return lines
    .slice(first, last)
    .filter((line) => !isComment(line))
    .map((line) => line.trim());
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

  // #5710 E6: `admin_recent_problems` reads this tab, so no route backs it and
  // no `@Roles(...)` can pin it. Its floor is the one the API gives the same
  // redacted report when an admin sends it (`POST /admin/problem-reports`), so
  // an agent never reads what the admin may not send. If the API raises that
  // route's floor, raise the tool's with it.
  it("admin_recent_problems holds the floor of the route that sends the same report", () => {
    const source = read(
      "apps/api/src/problem-report/admin-problem-reports.controller.ts",
    );
    expect(count(source, "\n@Controller('admin/problem-reports')\n")).toBe(1);

    const decorators = routeDecorators(source, "@Post()");

    expect(decorators.filter((line) => line.startsWith("@Roles("))).toEqual([
      `@Roles('${WEBMCP_TOOL_ROLE_FLOORS[RECENT_PROBLEMS_TOOL]}')`,
    ]);
  });

  it("admin_recent_problems has no backing route, so the budget rows below never name it", () => {
    expect(Object.keys(BACKING_ROUTES)).not.toContain(RECENT_PROBLEMS_TOOL);
  });
});

/**
 * #5706 L1: the calls a minute per tool the API's `WebMcpBudgetGuard` allows
 * one admin's agents across tabs, read from the API so the two cannot drift.
 */
function apiWebMcpBudget(): number {
  const match = read("apps/api/src/auth/webmcp-budget.guard.ts").match(
    /\nexport const WEBMCP_CALLS_PER_TOOL_PER_MINUTE = (\d+);\n/,
  );
  expect(match, "the API's WEBMCP_CALLS_PER_TOOL_PER_MINUTE").toBeTruthy();
  return Number(match![1]);
}

/**
 * #5706 S15: the agent's per-tool budget is at most half of its route's API
 * rate limit. The agent and the operator's page share that limit's bucket
 * (one browser, one client address through the proxy), so the page keeps at
 * least as many calls a minute as the agent can spend, and agent load alone
 * never answers the page with a 429. A route no `RateLimitGuard` covers has
 * no bucket to share. The guard with no `@RateLimit` applies its default of
 * 20 a minute, which the budget alone would use up, so such a route fails
 * here. A budget written any other way (a shared `key`, a
 * per-admin bucket, several lines) fails here until someone checks it.
 */
describe("the WebMCP call budget leaves the page at least half of each route's rate limit (#5706 S15)", () => {
  const PLAIN_LIMIT = /^@RateLimit\(\{ windowMs: ([\d_]+), max: (\d+) \}\)$/;

  function perMinute(windowMs: string, max: string): number {
    return (Number(max) * 60_000) / Number(windowMs.replaceAll("_", ""));
  }

  /**
   * What `RateLimitGuard` applies to a route that has the guard but no
   * `@RateLimit`, read from the API so the two cannot drift
   * (#5706 review r1 L3).
   */
  const GUARD_DEFAULT_PER_MINUTE = (() => {
    const match = read("apps/api/src/auth/rate-limit.guard.ts").match(
      /\nconst DEFAULTS: RateLimitOptions = \{ windowMs: ([\d_]+), max: (\d+) \};\n/,
    );
    expect(match, "RateLimitGuard's DEFAULTS").toBeTruthy();
    return perMinute(match![1], match![2]);
  })();

  /**
   * The calls a minute the route `get` in `source` allows, or null when no
   * `RateLimitGuard` covers it. The guard on the route or on its controller
   * class with no `@RateLimit` still limits the route, at its default.
   */
  function limitPerMinute(
    source: string,
    get: string,
    name: string,
  ): number | null {
    expect(
      source.split("\n").filter((line) => line.startsWith("@RateLimit")),
      `${name}: no controller-wide budget`,
    ).toEqual([]);
    const route = routeLines(source, get);
    const limits = route.filter((line) => line.startsWith("@RateLimit"));
    expect(limits.length, `${name} has at most one budget`).toBeLessThan(2);
    if (limits.length === 0) {
      const guarded = [...route, ...classDecoratorLines(source)].some((line) =>
        /\bRateLimitGuard\b/.test(line),
      );
      return guarded ? GUARD_DEFAULT_PER_MINUTE : null;
    }
    const match = limits[0].match(PLAIN_LIMIT);
    expect(match, `${name}: ${limits[0]}`).toBeTruthy();
    return perMinute(match![1], match![2]);
  }

  function routeLimitPerMinute(name: string): number | null {
    const route = BACKING_ROUTES[name];
    return limitPerMinute(read(`apps/api/src/${route.file}`), route.get, name);
  }

  it("counts RateLimitGuard with no @RateLimit as the guard's default, 20 a minute (#5706 review r1 L3)", () => {
    const source = [
      "@UseGuards(AuthAdminGuard, RolesGuard)",
      "@Controller('admin')",
      "export class AdminController {",
      "  @Get('profile')",
      "  @UseGuards(RateLimitGuard)",
      "  @Roles('viewer')",
      "  getProfile() {}",
      "  @Get('banner-home')",
      "  @UseGuards(",
      "    AdminForwarderGuard,",
      "    RateLimitGuard,",
      "  )",
      "  getBanners() {}",
      "  @Get('get-fee-rate')",
      "  // Not RateLimitGuard: a comment never counts.",
      "  getFeeRate() {}",
      "}",
    ].join("\n");

    expect(limitPerMinute(source, "@Get('profile')", "profile")).toBe(20);
    expect(limitPerMinute(source, "@Get('banner-home')", "banners")).toBe(20);
    expect(limitPerMinute(source, "@Get('get-fee-rate')", "fee")).toBeNull();
    expect(
      limitPerMinute(
        source.replace(
          "@UseGuards(AuthAdminGuard, RolesGuard)",
          "@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)",
        ),
        "@Get('get-fee-rate')",
        "fee",
      ),
    ).toBe(20);
    expect(
      limitPerMinute(
        source.replace(
          "  @UseGuards(RateLimitGuard)\n",
          "  @UseGuards(RateLimitGuard)\n  @RateLimit({ windowMs: 60_000, max: 60 })\n",
        ),
        "@Get('profile')",
        "profile",
      ),
    ).toBe(60);
  });

  it.each(Object.keys(BACKING_ROUTES))("%s", (name) => {
    const perMinute = routeLimitPerMinute(name);
    if (perMinute === null) return;
    expect(WEBMCP_CALLS_PER_TOOL_PER_MINUTE * 2).toBeLessThanOrEqual(perMinute);
  });

  // #5706 L1 and review r1 L3: across tabs the agent can spend the API's
  // budget, which is a little over the page's, so that figure must also
  // leave the page half of the route's limit.
  it.each(Object.keys(BACKING_ROUTES))(
    "%s: the API's budget across tabs leaves the page at least half too",
    (name) => {
      const perMinute = routeLimitPerMinute(name);
      if (perMinute === null) return;
      expect(apiWebMcpBudget() * 2).toBeLessThanOrEqual(perMinute);
    },
  );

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
      // #5708 S18 slice 1.
      get_dashboard_numbers: 60,
      // #5708 S18 slice 2.
      get_withdrawal_detail: 60,
      // #5708 S18 slice 3.
      get_member_summary: 60,
    });
  });
});

/**
 * #5706 L1: the in-page budget lives in one page load of one tab, so the API
 * holds a budget per admin across tabs (`WebMcpBudgetGuard`). Its figure is
 * this page's plus at most 2 calls of headroom: the page counts a call when
 * it sends it and the API when it arrives, so with equal figures a call that
 * arrived late could still sit in the API's minute when the page's next call
 * lands, and one tab that kept the page's budget got a 429 (#5706 review r1
 * L3). Every backing route carries the guard; the API's
 * `webmcp-budget.routes.spec.ts` pins where it runs among the route's guards.
 */
describe("the API holds the WebMCP budget across tabs (#5706 L1)", () => {
  it("allows the page's calls a minute per tool, plus 1 or 2 calls of headroom for calls that arrive late", () => {
    expect(apiWebMcpBudget()).toBeGreaterThan(WEBMCP_CALLS_PER_TOOL_PER_MINUTE);
    expect(apiWebMcpBudget()).toBeLessThanOrEqual(
      WEBMCP_CALLS_PER_TOOL_PER_MINUTE + 2,
    );
  });

  it.each(Object.keys(BACKING_ROUTES))("%s's route spends it", (name) => {
    const route = BACKING_ROUTES[name];
    const source = read(`apps/api/src/${route.file}`);
    const guarded = [
      ...routeLines(source, route.get),
      ...classDecoratorLines(source),
    ].some((line) => /\bWebMcpBudgetGuard\b/.test(line));
    expect(guarded).toBe(true);
  });
});
