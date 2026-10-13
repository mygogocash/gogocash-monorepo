import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertRecordedFrom,
  diffResponse,
  GOLDEN_ADMIN_SECRET,
  goldenRequest,
  goldenResponse,
  loadScenario,
  parseGoldenFixture,
  type GoldenSuite,
} from "../../../packages/api-contract-golden/src/index.ts";
import { adminRoute } from "../src/admin/pipeline.ts";
import { createAdminApp } from "../src/app.ts";
import homeLayoutDeny from "./golden/home-layout-deny.suite.ts";
import { adminDatabase } from "./support/database.ts";

// Golden HTTP replay of admin refusals (W1 S2): what the real Nest app
// answered, booted locally against mongod 8.0.28 with a frozen clock
// (packages/api-contract-golden), to requests it refuses before the handler.
// The admin-api pipeline must answer every one with the same status, headers
// (transport headers aside) and body bytes, reading the same documents written
// the bridge's way, behind a bridge that applied a group just now. The route's
// handler throws: a refusal that reaches it is a bug in the port. Never edit a
// fixture: re-record it.

const GOLDEN: readonly { readonly suite: GoldenSuite; readonly file: string }[] = [
  { suite: homeLayoutDeny, file: "./golden/home-layout-deny.golden.json" },
];

/** The staff member's IP the gateway passes (a documentation address). */
const CLIENT_IP = "203.0.113.7";

afterEach(() => {
  vi.restoreAllMocks();
});

for (const { suite, file } of GOLDEN) {
  const fixture = parseGoldenFixture(JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")));

  describe(`${fixture.op}: golden replay of Nest's refusals`, () => {
    it("is the recording of its suite as the suite stands", () => {
      assertRecordedFrom(fixture, suite);
    });

    for (const scenario of fixture.scenarios) {
      it(scenario.name, async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const database = await adminDatabase();
        try {
          const query = async (text: string, params?: readonly unknown[]) => {
            const result = await database.db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
            return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
          };
          await loadScenario({ query: query as never }, scenario);
          await database.bridgeGroup(0);
          const nowMs = Date.parse(scenario.now);
          const app = createAdminApp({
            now: () => new Date(nowMs),
            routes: [
              adminRoute(fixture.op, async () => {
                throw new Error("golden: a refusal reached the handler");
              }),
            ],
          });
          for (const [index, exchange] of scenario.exchanges.entries()) {
            const response = await app.request(goldenRequest(exchange.request, nowMs), undefined, {
              ...fixture.env,
              JWT_ADMIN_SECRET: GOLDEN_ADMIN_SECRET,
              sql: database.sql,
              clientIp: CLIENT_IP,
            });
            expect(
              diffResponse(exchange.response, await goldenResponse(response)),
              `exchange ${index}: ${exchange.request.method} ${exchange.request.path}`,
            ).toEqual([]);
          }
        } finally {
          await database.close();
        }
      });
    }
  });
}
