import { afterEach, describe, expect, it, vi } from "vitest";

import manifestJson from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import { parseRouteManifestV2 } from "../../../packages/api-contract/src/manifest.ts";
import { GOLDEN_ADMIN_SECRET } from "../../../packages/api-contract-golden/src/index.ts";
import ownersJson from "../../../packages/api-contract/owners.json" with { type: "json" };
import { type OwnerWorker, workerFor } from "../../../packages/api-contract/src/owner-workers.ts";
import {
  ENVIRONMENTS,
  type Environment,
  OWNERS_SCHEMA,
  type OwnersFile,
  parseOwners,
  resolveOwner,
} from "../../../packages/api-contract/src/owners.ts";
import { createAdminApp, ROUTES } from "../src/app.ts";
import { TEST_CLIENT_IP } from "./support/admin-kit.ts";

// The ops the Worker serves (W1 S2): the eight W1a reads, registered in Nest's
// order, each behind the admin pipeline. Each op's own specs and golden
// replay prove its answers; this pins the list the Worker ships.

const MANIFEST = parseRouteManifestV2(manifestJson);

/** The W1 S2 reads, in Nest's registration order, with a concrete path for each. */
const S2_READS: readonly (readonly [op: string, path: string])[] = [
  ["GET /admin/countries", "/admin/countries"],
  ["GET /admin/app-open-popups", "/admin/app-open-popups"],
  ["GET /admin/auth-provider-availability", "/admin/auth-provider-availability"],
  ["GET /admin/app-chrome", "/admin/app-chrome"],
  ["GET /admin/home-layout", "/admin/home-layout"],
  ["GET /admin/landing-rails", "/admin/landing-rails"],
  ["GET /admin/flash-sales", "/admin/flash-sales"],
  ["GET /admin/floating-widget/{market}", "/admin/floating-widget/TH"],
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the admin API's routes", () => {
  it("serves exactly the eight W1 S2 reads, in Nest's registration order", () => {
    expect(ROUTES.map((route) => route.op)).toEqual(S2_READS.map(([op]) => op));
    const indexes = ROUTES.map((route) => MANIFEST.routes.find((row) => row.op === route.op)?.registration_index);
    expect(indexes).toEqual([78, 279, 282, 285, 288, 307, 583, 589]);
  });

  it("puts each one behind the admin pipeline: without a token, AuthAdminGuard's 401 and no statement", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const statements: string[] = [];
    const sql = {
      async query(text: string): Promise<never> {
        statements.push(text);
        throw new Error("routes.spec: no statement may run before a valid token");
      },
    };
    const app = createAdminApp({ now: () => new Date("2026-10-01T03:04:05.678Z") });
    for (const [, path] of S2_READS) {
      const response = await app.request(path, undefined, { JWT_ADMIN_SECRET: GOLDEN_ADMIN_SECRET, sql, clientIp: TEST_CLIENT_IP });
      expect(response.status, path).toBe(401);
      expect(JSON.parse(await response.text()), path).toMatchObject({ statusCode: 401, message: "token not found", path });
    }
    expect(statements).toEqual([]);
  });
});

/** The ops owners.json routes to a Worker in a lane, that workerFor assigns to that Worker. */
function routedTo(owners: OwnersFile, lane: Environment, worker: OwnerWorker): string[] {
  return MANIFEST.routes
    .filter((route) => resolveOwner(owners, lane, route.op) === "workers" && workerFor(route) === worker)
    .map((route) => route.op);
}

/** An owners file that routes the given ops to workers in preview, and every other op to nest. */
function ownersWithPreview(ops: Record<string, "nest" | "workers">): unknown {
  return {
    schema: OWNERS_SCHEMA,
    environments: {
      preview: { default: "nest", ops },
      staging: { default: "nest", ops: {} },
      production: { default: "nest", ops: {} },
    },
  };
}

// Owner routing (GR2): an op owners.json gives to the admin Worker must be one the Worker serves,
// or the gateway would answer the Worker's 404 envelope for it.
describe("the ops owners.json gives to the admin Worker", () => {
  it("are all in ROUTES, in every lane (owners.json routes none to it yet)", () => {
    const owners = parseOwners(ownersJson, MANIFEST);
    const served = new Set(ROUTES.map((route) => route.op));
    for (const lane of ENVIRONMENTS) {
      expect(routedTo(owners, lane, "admin-api").filter((op) => !served.has(op)), lane).toEqual([]);
    }
  });

  it("name an op that owners.json routes here but ROUTES does not serve", () => {
    const owners = parseOwners(ownersWithPreview({ "GET /admin/banner-home": "workers" }), MANIFEST);
    const served = new Set(ROUTES.map((route) => route.op));
    expect(routedTo(owners, "preview", "admin-api").filter((op) => !served.has(op))).toEqual(["GET /admin/banner-home"]);
  });
});
