import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseRouteManifest, RouteManifestError, type RouteManifest } from "../src/manifest.ts";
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

const manifestOf = (...routes: unknown[]) => ({ schema: "gogocash.api-route-manifest.v1", routes });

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
