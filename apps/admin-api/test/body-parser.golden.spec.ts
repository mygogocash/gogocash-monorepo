import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseRouteManifest } from "../../../packages/api-contract/src/manifest.ts";
import { createRouteMatcher } from "../../../packages/api-contract/src/matcher.ts";
import routeManifest from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import {
  assertRecordedFrom,
  diffResponse,
  GOLDEN_ADMIN_SECRET,
  goldenRequest,
  goldenResponse,
  parseGoldenFixture,
  type GoldenExchange,
} from "../../../packages/api-contract-golden/src/index.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";
import { createAdminApp } from "../src/app.ts";
import bodyParserSuite from "./golden/body-parser.suite.ts";

// Nest's answers to invalid request bodies (design S2b): what the real Nest app
// answered, recorded before any Worker port exists (D10). The suite it was
// recorded from must still be this suite. The manifest guards below derive from
// the recording, so a route change that would turn a refusal row into a routed
// answer fails here, not in a replay. Never edit the fixture: re-record it.

const fixture = parseGoldenFixture(
  JSON.parse(readFileSync(new URL("./golden/body-parser.golden.json", import.meta.url), "utf8")),
);
const exchanges: readonly GoldenExchange[] = fixture.scenarios.flatMap((scenario) => scenario.exchanges);
const matchRoute = createRouteMatcher(parseRouteManifest(routeManifest));

/** The path a recorded request was sent to, without its query string. */
function pathOf(exchange: GoldenExchange): string {
  return exchange.request.path.split("?")[0] ?? "";
}

/** The filter's `message` for a refusal the recording holds as JSON text, else undefined. */
function refusalMessage(exchange: GoldenExchange): string | undefined {
  const body = exchange.response.body;
  if (!("text" in body) || !body.text.startsWith("{")) return undefined;
  const message = (JSON.parse(body.text) as { message?: unknown }).message;
  return typeof message === "string" ? message : undefined;
}

describe(`${fixture.op}: Nest's answers to invalid request bodies`, () => {
  it("is the recording of its suite as the suite stands", () => {
    assertRecordedFrom(fixture, bodyParserSuite);
  });

  it("answers 404 only for a request that no manifest op matches, for its method", () => {
    const notFound = exchanges.filter((exchange) => exchange.response.status === 404);
    expect(notFound.length).toBeGreaterThan(0);
    for (const exchange of notFound) {
      expect(
        matchRoute(exchange.request.method, pathOf(exchange)),
        `${exchange.request.method} ${pathOf(exchange)}`,
      ).toEqual({ kind: "none" });
    }
  });

  it("answers 'Failed to decode param' only for a path whose parameter does not decode", () => {
    const undecodable = exchanges.filter((exchange) => refusalMessage(exchange)?.startsWith("Failed to decode param") === true);
    expect(undecodable.length).toBeGreaterThan(0);
    for (const exchange of undecodable) {
      expect(
        matchRoute(exchange.request.method, pathOf(exchange)),
        `${exchange.request.method} ${pathOf(exchange)}`,
      ).toEqual({ kind: "bad-request" });
    }
  });
});

// The replay (S5): the admin Worker, with its real routes, answers every recorded
// exchange as Nest did. A body refusal, a preflight and an unrouted path are all
// answered before any guard or query, so the SQL stub records no statement.
describe(`${fixture.op}: replay of Nest's answers through the admin Worker`, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const scenario of fixture.scenarios) {
    it(scenario.name, async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const statements: string[] = [];
      const sql: SqlClient = {
        query: async (text: string) => {
          statements.push(text);
          throw new Error("body-parser golden: no statement may run");
        },
      };
      const nowMs = Date.parse(scenario.now);
      const app = createAdminApp({ now: () => new Date(nowMs) });
      for (const [index, exchange] of scenario.exchanges.entries()) {
        const response = await app.request(goldenRequest(exchange.request, nowMs), undefined, {
          ...fixture.env,
          JWT_ADMIN_SECRET: GOLDEN_ADMIN_SECRET,
          sql,
          clientIp: "203.0.113.7",
        });
        expect(
          diffResponse(exchange.response, await goldenResponse(response)),
          `exchange ${index}: ${exchange.request.method} ${exchange.request.path}`,
        ).toEqual([]);
      }
      expect(statements).toEqual([]);
    });
  }
});
