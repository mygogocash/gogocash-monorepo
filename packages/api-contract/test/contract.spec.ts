import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  parseRouteManifest,
  parseRouteManifestV2,
  ROUTE_GUARD_NAMES,
  ROUTE_MANIFEST_SCHEMA,
  ROUTE_MANIFEST_SCHEMA_V1,
  RouteManifestError,
  type RouteManifest,
} from "../src/manifest.ts";
import { createRouteMatcher } from "../src/matcher.ts";
import { NEST_ONLY_LANES, OwnersError, parseOwners, resolveOwner } from "../src/owners.ts";

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

const committed = parseRouteManifest(readJson("route-manifest.json"));

function row(index: number, method: string, path: string, overrides: Record<string, unknown> = {}) {
  return {
    op: `${method} ${path}`,
    method,
    path,
    registration_index: index,
    controller: "C",
    handler: `h${index}`,
    classification: "public",
    guards: [],
    roles: [],
    rate_limit: null,
    raw_body: false,
    maintenance: "allow",
    ...overrides,
  };
}

const manifestOf = (...routes: unknown[]) => ({ schema: ROUTE_MANIFEST_SCHEMA_V1, routes });

/** A v2 row: the v1 facts plus default status, inputs and admin metadata. */
function rowV2(index: number, method: string, path: string, overrides: Record<string, unknown> = {}) {
  return row(index, method, path, {
    default_status: method === "POST" ? 201 : 200,
    body: [],
    query: [],
    admin: null,
    ...overrides,
  });
}

const manifestV2Of = (...routes: unknown[]) => ({ schema: ROUTE_MANIFEST_SCHEMA, routes });

const adminFacts = (overrides: Record<string, unknown> = {}) => ({
  permissions: [],
  mcp_read: false,
  mcp_write: false,
  read_operation: false,
  write_operation: false,
  native_write_capability: null,
  money_approval: null,
  role_service: true,
  ...overrides,
});

const adminRow = (overrides: Record<string, unknown> = {}) =>
  rowV2(0, "PUT", "/admin/x", { guards: ["AuthAdminGuard", "RolesGuard"], roles: ["support"], ...overrides });

describe("route manifest", () => {
  it("parses the committed manifest: every row in registration order, unique ops", () => {
    expect(committed.routes.length).toBeGreaterThan(600);
    expect(committed.routes.map((route) => route.registration_index)).toEqual(
      committed.routes.map((_, index) => index),
    );
    for (const route of committed.routes) {
      expect(route.rate_limit !== null).toBe(route.guards.includes("RateLimitGuard"));
    }
  });

  it("parses the committed manifest as v2: every row carries its status, inputs and admin facts", () => {
    const v2 = parseRouteManifestV2(readJson("route-manifest.json"));
    expect(v2.schema).toBe(ROUTE_MANIFEST_SCHEMA);
    for (const route of v2.routes) {
      expect(Number.isInteger(route.default_status)).toBe(true);
      expect(Array.isArray(route.body) && Array.isArray(route.query)).toBe(true);
      expect(route.admin !== null).toBe(route.guards.includes("AuthAdminGuard"));
    }
    const op = (name: string) => v2.routes.find((route) => route.op === name);
    expect(op("PUT /admin/flash-sales/{id}")).toMatchObject({
      default_status: 200,
      body: [{ key: null, type: "FlashSaleCampaignDto", pipes: [] }],
      admin: { permissions: ["banner:manage"], role_service: true, native_write_capability: null },
    });
    expect(op("POST /admin/countries")).toMatchObject({
      default_status: 201,
      admin: { permissions: [], role_service: false, native_write_capability: "market.country_create" },
    });
  });

  it("still parses a v1 manifest, without the v2 facts, and only parseRouteManifestV2 refuses it", () => {
    const v1 = parseRouteManifest(manifestOf(row(0, "GET", "/a", { default_status: 418 })));
    expect(v1.schema).toBe(ROUTE_MANIFEST_SCHEMA_V1);
    expect(v1.routes[0]).not.toHaveProperty("default_status");
    expect(v1.routes[0]).not.toHaveProperty("admin");
    expect(() => parseRouteManifestV2(manifestOf(row(0, "GET", "/a")))).toThrow(RouteManifestError);
  });

  it("keeps the v2 facts of a valid row", () => {
    const facts = {
      default_status: 204,
      body: [
        {
          key: null,
          type: "Dto",
          pipes: [{ name: "ValidationPipe", options: { transform: true, whitelist: true, groups: ["a"] } }],
        },
      ],
      query: [{ key: "page", type: "Number", pipes: [{ name: "ParseIntPipe", options: null }] }],
      admin: adminFacts({ permissions: ["banner:manage"], money_approval: "handler", mcp_write: true }),
    };
    const parsed = parseRouteManifestV2(manifestV2Of(adminRow({ ...facts, classification: "role-gated", maintenance: "refuse" })));
    expect(parsed.routes[0]).toMatchObject(facts);
    const publicAdmin = rowV2(0, "GET", "/admin/p", { guards: ["AuthAdminGuard"], admin: adminFacts({ role_service: null }) });
    expect(parseRouteManifestV2(manifestV2Of(publicAdmin)).routes[0].admin).toMatchObject({ role_service: null });
  });

  it("refuses v2 rows that would mislead a Workers port", () => {
    const cases: [string, unknown][] = [
      ["no default status", manifestV2Of(rowV2(0, "GET", "/a", { default_status: undefined }))],
      ["status out of range", manifestV2Of(rowV2(0, "GET", "/a", { default_status: 99 }))],
      ["body not an array", manifestV2Of(rowV2(0, "GET", "/a", { body: null }))],
      ["query missing", manifestV2Of(rowV2(0, "GET", "/a", { query: undefined }))],
      ["input key", manifestV2Of(rowV2(0, "GET", "/a", { query: [{ key: 1, type: null, pipes: [] }] }))],
      ["input type", manifestV2Of(rowV2(0, "GET", "/a", { body: [{ key: null, type: "", pipes: [] }] }))],
      ["input pipes", manifestV2Of(rowV2(0, "GET", "/a", { body: [{ key: null, type: null }] }))],
      ["pipe name", manifestV2Of(rowV2(0, "GET", "/a", { body: [{ key: null, type: null, pipes: [{ name: "", options: null }] }] }))],
      ["pipe options", manifestV2Of(rowV2(0, "GET", "/a", { body: [{ key: null, type: null, pipes: [{ name: "P", options: [1] }] }] }))],
      ["admin facts without AuthAdminGuard", manifestV2Of(rowV2(0, "GET", "/a", { admin: adminFacts({ role_service: null }) }))],
      ["AuthAdminGuard without admin facts", manifestV2Of(adminRow({ admin: null }))],
      ["role service unknown under RolesGuard", manifestV2Of(adminRow({ admin: adminFacts({ role_service: null }) }))],
      ["role service without RolesGuard", manifestV2Of(rowV2(0, "GET", "/a", { guards: ["AuthAdminGuard"], admin: adminFacts() }))],
      ["permission blank", manifestV2Of(adminRow({ admin: adminFacts({ permissions: [""] }) }))],
      ["permission repeated", manifestV2Of(adminRow({ admin: adminFacts({ permissions: ["a", "a"] }) }))],
      ["mcp flag", manifestV2Of(adminRow({ admin: adminFacts({ mcp_read: "true" }) }))],
      ["write flag missing", manifestV2Of(adminRow({ admin: adminFacts({ write_operation: undefined }) }))],
      ["native capability", manifestV2Of(adminRow({ admin: adminFacts({ native_write_capability: "" }) }))],
      ["money approval", manifestV2Of(adminRow({ admin: adminFacts({ money_approval: "always" }) }))],
    ];
    for (const [name, value] of cases) {
      expect(() => parseRouteManifest(value), name).toThrow(RouteManifestError);
    }
  });

  it("refuses v2 rows whose roles, guards or maintenance contradict each other, as the generator refuses them", () => {
    // A role-gated row with its roles, guards and admin facts: the valid control for each case below.
    const gated = (overrides: Record<string, unknown> = {}) =>
      adminRow({ classification: "role-gated", admin: adminFacts(), maintenance: "refuse", ...overrides });
    expect(() => parseRouteManifest(manifestV2Of(gated()))).not.toThrow();
    expect(() => parseRouteManifest(manifestV2Of(rowV2(0, "PUT", "/a", { maintenance: "refuse" })))).not.toThrow();
    expect(() => parseRouteManifest(manifestV2Of(rowV2(0, "GET", "/a", { maintenance: "refuse" })))).not.toThrow();

    const cases: [string, unknown][] = [
      ["role outside the API vocabulary", gated({ roles: ["root"] })],
      ["role repeated", gated({ roles: ["support", "support"] })],
      ["role without the guards that check it", rowV2(0, "PUT", "/a", { classification: "role-gated", roles: ["support"] })],
      ["role on an authenticated route", gated({ classification: "authenticated" })],
      ["role-gated without a role", gated({ roles: [] })],
      ["admin guard, not public, without a role", gated({ classification: "authenticated", roles: [] })],
      ["role on a public route", gated({ classification: "public" })],
      ["RolesGuard without AuthAdminGuard", rowV2(0, "GET", "/a", { classification: "authenticated", guards: ["RolesGuard"] })],
      ["guard the generator does not know", gated({ guards: ["AuthAdminGuard", "RolesGuard", "MysteryGuard"] })],
      ["write allowed in maintenance", rowV2(0, "PUT", "/a", { maintenance: "allow" })],
      [
        "admin write allowed in maintenance on GET",
        gated({ method: "GET", op: "GET /admin/x", maintenance: "allow", admin: adminFacts({ write_operation: true }) }),
      ],
      ["blank permission", gated({ admin: adminFacts({ permissions: [" "] }) })],
    ];
    for (const [name, route] of cases) {
      expect(() => parseRouteManifest(manifestV2Of(route)), name).toThrow(RouteManifestError);
    }
  });

  it("knows exactly the guard names the route inventory generator knows", () => {
    const source = readFileSync(new URL("../../../apps/api/src/audit/api-route-inventory.ts", import.meta.url), "utf8");
    const table = /const GUARD_NAMES = new Map<[^>]+>\(\[([\s\S]*?)\]\);/.exec(source)?.[1] ?? "";
    const generated = [...table.matchAll(/\[\w+, '(\w+)'\]/g)].map((match) => match[1]).sort();
    expect(generated.length).toBeGreaterThan(0);
    expect([...ROUTE_GUARD_NAMES].sort()).toEqual(generated);
  });

  it("refuses rows that would mislead the gateway", () => {
    const cases: [string, unknown][] = [
      ["schema", { schema: "v0", routes: [row(0, "GET", "/a")] }],
      ["empty", manifestOf()],
      ["order", manifestOf(row(1, "GET", "/a"))],
      ["op", manifestOf({ ...row(0, "GET", "/a"), op: "GET /b" })],
      ["wildcard", manifestOf(row(0, "GET", "/a/*"))],
      ["optional", manifestOf(row(0, "GET", "/a/{id}?"))],
      ["trailing slash", manifestOf(row(0, "GET", "/a/"))],
      ["method", manifestOf(row(0, "get", "/a"))],
      ["duplicate", manifestOf(row(0, "GET", "/a"), row(1, "GET", "/a"))],
      ["rate limit without guard", manifestOf(row(0, "GET", "/a", { rate_limit: { window_ms: 1, max: 1, bucket: null, max_per_client: null } }))],
      ["guard without rate limit", manifestOf(row(0, "GET", "/a", { guards: ["RateLimitGuard"] }))],
      ["maintenance", manifestOf(row(0, "GET", "/a", { maintenance: "block" }))],
    ];
    for (const [name, value] of cases) {
      expect(() => parseRouteManifest(value), name).toThrow(RouteManifestError);
    }
  });
});

describe("matcher", () => {
  const manifest: RouteManifest = parseRouteManifest(
    manifestOf(
      row(0, "GET", "/offer/search"),
      row(1, "GET", "/offer/{id}"),
      row(2, "POST", "/offer/{id}"),
      row(3, "GET", "/"),
    ),
  );
  const match = createRouteMatcher(manifest);

  it("takes the first route in registration order", () => {
    expect(match("GET", "/offer/search")).toMatchObject({ kind: "op", route: { op: "GET /offer/search" } });
    expect(match("GET", "/offer/42")).toMatchObject({ kind: "op", route: { op: "GET /offer/{id}" }, params: { id: "42" } });
  });

  it("follows Express on case, trailing slashes, HEAD and decoding", () => {
    expect(match("GET", "/OFFER/Search/")).toMatchObject({ route: { op: "GET /offer/search" } });
    expect(match("GET", "/offer/search//").kind).toBe("none");
    expect(match("HEAD", "/offer/42")).toMatchObject({ route: { op: "GET /offer/{id}" } });
    expect(match("POST", "/offer/a%2Fb")).toMatchObject({ params: { id: "a/b" } });
    expect(match("GET", "/%6Fffer/search").kind).toBe("none");
    expect(match("GET", "//")).toMatchObject({ route: { op: "GET /" } });
    expect(match("PUT", "/offer/42").kind).toBe("none");
  });

  it("answers bad-request when a matching path has an undecodable parameter, whatever the method", () => {
    expect(match("GET", "/offer/%E0%A4%A").kind).toBe("bad-request");
    expect(match("PUT", "/offer/%E0%A4%A").kind).toBe("bad-request");
  });
});

describe("owners", () => {
  it("parses the committed owners file: every op on Nest everywhere for now", () => {
    const owners = parseOwners(readJson("owners.json"), committed);
    for (const environment of ["preview", "staging", "production"] as const) {
      for (const route of committed.routes) expect(resolveOwner(owners, environment, route.op)).toBe("nest");
    }
  });

  const base = () => ({
    schema: "gogocash.api-owners.v1",
    environments: {
      preview: { default: "nest", ops: {} as Record<string, string> },
      staging: { default: "nest", ops: {} as Record<string, string> },
      production: { default: "nest", ops: {} as Record<string, string> },
    },
  });

  it("moves one op at a time on preview", () => {
    const file = base();
    const op = committed.routes[0].op;
    file.environments.preview.ops[op] = "workers";
    const owners = parseOwners(file, committed);
    expect(resolveOwner(owners, "preview", op)).toBe("workers");
    expect(resolveOwner(owners, "preview", committed.routes[1].op)).toBe("nest");
    expect(resolveOwner(owners, "production", op)).toBe("nest");
  });

  it("refuses unknown ops, unknown owners, redundant entries and a non-Nest verification lane", () => {
    const op = committed.routes[0].op;
    const broken: [string, (file: ReturnType<typeof base>) => void][] = [
      ["unknown op", (file) => (file.environments.preview.ops["GET /does-not-exist"] = "workers")],
      ["unknown owner", (file) => (file.environments.preview.ops[op] = "lambda")],
      ["repeats default", (file) => (file.environments.preview.ops[op] = "nest")],
      ["lane op", (file) => (file.environments.staging.ops[op] = "workers")],
      ["lane default", (file) => (file.environments.staging.default = "workers")],
      ["missing env", (file) => delete (file.environments as Partial<typeof file.environments>).production],
    ];
    for (const [name, change] of broken) {
      const file = base();
      change(file);
      expect(() => parseOwners(file, committed), name).toThrow(OwnersError);
    }
    expect(NEST_ONLY_LANES).toEqual(["staging"]);
  });
});
