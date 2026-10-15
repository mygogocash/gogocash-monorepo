import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseRouteManifest } from "../../../packages/api-contract/src/manifest.ts";
import { createRouteMatcher } from "../../../packages/api-contract/src/matcher.ts";
import routeManifest from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import { assertRecordedFrom, parseGoldenFixture, type GoldenExchange } from "../../../packages/api-contract-golden/src/index.ts";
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
