import { afterEach, describe, expect, it, vi } from "vitest";

import manifestJson from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import { parseRouteManifestV2 } from "../../../packages/api-contract/src/manifest.ts";
import { GOLDEN_ADMIN_SECRET } from "../../../packages/api-contract-golden/src/index.ts";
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
