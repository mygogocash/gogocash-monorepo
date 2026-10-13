// Golden replay of one admin read (W1 S2): what the real Nest app answered,
// booted locally against mongod 8.0.28 with a frozen clock
// (packages/api-contract-golden), replayed through createAdminApp with the
// op's own route over the same documents written the bridge's way, behind a
// bridge that applied a group just now. Each scenario gets a fresh database.
// Every exchange must match status, headers (transport headers aside) and
// body bytes. A mismatch is a bug in the port; never edit a fixture, re-record it.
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
} from "../../../../packages/api-contract-golden/src/index.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import { createAdminApp } from "../../src/app.ts";
import type { AdminBindings } from "../../src/env.ts";
import { TEST_CLIENT_IP } from "./admin-kit.ts";
import { adminDatabase } from "./database.ts";

/** A scenario loads the D1 draft and its documents into a fresh PGlite: generous, for a loaded machine. */
const SCENARIO_TIMEOUT_MS = 120_000;

export type GoldenEntry = {
  /** The suite module's default export. */
  readonly suite: GoldenSuite;
  /** The committed recording, e.g. new URL("./golden/countries.golden.json", import.meta.url). */
  readonly fixture: URL;
};

/** Replays each entry's recording through createAdminApp({ now, routes }). */
export function describeGoldenReplay(entries: readonly GoldenEntry[], routes: readonly Route<AdminBindings>[]): void {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  for (const { suite, fixture: file } of entries) {
    const fixture = parseGoldenFixture(JSON.parse(readFileSync(file, "utf8")));
    describe(`${fixture.op}: golden replay of ${file.pathname.split("/").pop()}`, () => {
      it("is the recording of its suite as the suite stands", () => {
        assertRecordedFrom(fixture, suite);
      });
      for (const scenario of fixture.scenarios) {
        it(
          scenario.name,
          async () => {
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const database = await adminDatabase();
            try {
              const query = async (text: string, params?: readonly unknown[]) => {
                const result = await database.db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
                return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
              };
              await loadScenario({ query: query as never }, scenario);
              await database.bridgeGroup(0);
              const nowMs = Date.parse(scenario.now);
              const app = createAdminApp({ now: () => new Date(nowMs), routes });
              for (const [index, exchange] of scenario.exchanges.entries()) {
                const response = await app.request(goldenRequest(exchange.request, nowMs), undefined, {
                  ...fixture.env,
                  JWT_ADMIN_SECRET: GOLDEN_ADMIN_SECRET,
                  sql: database.sql,
                  clientIp: TEST_CLIENT_IP,
                });
                expect(
                  diffResponse(exchange.response, await goldenResponse(response)),
                  `exchange ${index}: ${exchange.request.method} ${exchange.request.path}`,
                ).toEqual([]);
              }
            } finally {
              await database.close();
            }
          },
          SCENARIO_TIMEOUT_MS,
        );
      }
    });
  }
}
