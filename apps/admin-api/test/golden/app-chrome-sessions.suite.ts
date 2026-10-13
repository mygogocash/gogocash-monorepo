// What the golden recording of GET /admin/app-chrome asks Nest with the native
// and MCP sessions on and maintenance mode on (W1 S2 op 3; README D8). Edit it
// only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/app-chrome-sessions.suite.ts --out apps/admin-api/test/golden/app-chrome-sessions.golden.json
// The data is the F3 set of app-chrome.suite.ts, written out again here: a
// suite imports only mongodb, ./kit.ts and types.
import { ObjectId } from "mongodb";

import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, SESSION_AND_MAINTENANCE_ENV, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
/** The default viewer, the identity every channel request signs as. */
const VIEWER = "64f0c0ffee0000000000a001";

const T0 = new Date("2026-09-01T00:00:00.000Z");
const T1 = new Date("2026-09-28T00:00:00.000Z");
const T2 = new Date(NOW);
/** What a row gets for updated_at and updated_by when it sets neither. */
const STAMP = { updated_at: T2, updated_by: VIEWER };

const hex4 = (i: number): string => i.toString(16).padStart(4, "0");

/** A countries document as the seed writes one. */
function countryDoc(i: number, iso2: unknown, name: string, timezone: string): Record<string, unknown> {
  return {
    _id: new ObjectId(`66f0c0de00000000000c${hex4(i)}`),
    iso2,
    name,
    timezone,
    locale_ids: ["en"],
    payout_rails: [],
    fee_lane: "USD",
    updated_at: T0,
    updated_by: "seed:countries",
  };
}

/** A market_app_chrome row. */
function chromeDoc(i: number, market: unknown, slot: unknown, destination: unknown, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { _id: new ObjectId(`66f0c0de00000000000a${hex4(i)}`), market, slot, destination, ...fields };
}

const suite: GoldenSuite = {
  op: "GET /admin/app-chrome",
  env: SESSION_AND_MAINTENANCE_ENV,
  scenarios: [
    {
      name: "F3 over the native and MCP sessions and maintenance mode: MCP is refused, native and maintenance answer the view",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
        countries: [
          ejson(countryDoc(1, "VN", "Vietnam", "Asia/Ho_Chi_Minh")),
          ejson(countryDoc(2, "TH", "Thailand", "Asia/Bangkok")),
          ejson(countryDoc(3, "PH", "Philippines", "Asia/Manila")),
          ejson(countryDoc(4, "LA", "Laos", "Asia/Vientiane")),
          ejson(countryDoc(5, "SG", "Singapore", "Asia/Singapore")),
        ],
        market_app_chrome: [
          ejson(chromeDoc(1, "VN", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" })),
          ejson(chromeDoc(2, "PH", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" })),
          ejson(chromeDoc(3, "TH", "feature.spend", "live", { badge: "beta", ...STAMP })),
          ejson(chromeDoc(4, "TH", "mobile.density", "3", { badge: "none", ...STAMP })),
          ejson(chromeDoc(5, "TH", "customer.shell", "v2", { badge: "none", ...STAMP })),
          ejson(chromeDoc(6, "VN", "feature.quest", "hidden", { badge: "none", ...STAMP })),
          ejson(chromeDoc(7, "SG", "feature.golink", "coming_soon", { badge: "beta", ...STAMP })),
          ejson(chromeDoc(8, "JP", "bottom_nav_4", "hidden", { badge: "none", ...STAMP })),
        ],
      },
      requests: [
        {
          method: "GET",
          path: "/admin/app-chrome",
          auth: signedAs(VIEWER, { session_channel: "mcp", session_generation: "mcp-gen-1" }),
        }, // A13: an MCP token is refused (not allowlisted)
        {
          method: "GET",
          path: "/admin/app-chrome",
          auth: signedAs(VIEWER, { session_channel: "native", session_generation: "native-gen-1" }),
        }, // A14: a native token answers the view
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(VIEWER, { role: "viewer" }) }, // A15: maintenance mode, a GET passes it
      ],
    },
  ],
};

export default suite;
