import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertRecordedFrom,
  diffResponse,
  goldenRequest,
  goldenResponse,
  loadScenario,
  parseGoldenFixture,
  type GoldenSuite,
} from "../../../packages/api-contract-golden/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createApp } from "../src/app.ts";
import countries from "./golden/countries.suite.ts";
import homeLayout from "./golden/home-layout.suite.ts";

// Golden HTTP replay (W1 S2): each fixture holds what the real Nest app
// answered, booted locally against mongod 8.0.28 with a frozen clock
// (packages/api-contract-golden). The Worker must answer every recorded
// request with the same status, headers (transport headers aside) and body
// bytes, reading the same documents written the bridge's way into PGlite.
// A mismatch is a bug in the port. Never edit a fixture: re-record it.

const GOLDEN: readonly { readonly suite: GoldenSuite; readonly file: string }[] = [
  { suite: countries, file: "./golden/countries.golden.json" },
  { suite: homeLayout, file: "./golden/home-layout.golden.json" },
];

afterEach(() => {
  vi.restoreAllMocks();
});

for (const { suite, file } of GOLDEN) {
  const fixture = parseGoldenFixture(JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")));

  describe(`${fixture.op}: golden replay`, () => {
    it("is the recording of its suite as the suite stands", () => {
      assertRecordedFrom(fixture, suite);
    });

    for (const scenario of fixture.scenarios) {
      it(scenario.name, async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const db = new PGlite({ extensions: { pg_trgm } });
        try {
          await applyD1Draft(db);
          const query = async (text: string, params?: readonly unknown[]) => {
            const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
            return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
          };
          await loadScenario({ query: query as never }, scenario);
          const nowMs = Date.parse(scenario.now);
          const app = createApp({ now: () => new Date(nowMs) });
          for (const [index, exchange] of scenario.exchanges.entries()) {
            const response = await app.request(goldenRequest(exchange.request, nowMs), undefined, { sql: { query } } as never);
            expect(diffResponse(exchange.response, await goldenResponse(response)), `exchange ${index}: ${exchange.request.method} ${exchange.request.path}`).toEqual([]);
          }
        } finally {
          await db.close();
        }
      });
    }
  });
}
