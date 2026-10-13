// What the golden recording of GET /admin/app-open-popups asks Nest for the
// native and MCP channels, and for a read under maintenance mode (W1 S2 op 7;
// the plan's §3.3 cases #70–#73 and #107). Nest's session and maintenance
// settings are the env below (kit.ts). Edit this file only together with a
// fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/app-open-popups-sessions.suite.ts --out apps/admin-api/test/golden/app-open-popups-sessions.golden.json
import { ObjectId } from "mongodb";

import type { GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, SESSION_AND_MAINTENANCE_ENV, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const PATH = "/admin/app-open-popups";
const VIEWER = "64f0c0ffee0000000000a001";
const setId = (n: number) => new ObjectId(`64f0c0ffee0000000000b0${String(n).padStart(2, "0")}`);

/** A stored popup: live, with artwork, as Mongoose writes one (snake_case). */
const P = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  popup_id: id,
  order: 1,
  image_desktop: `https://cdn.gogocash.co/app-open-popups/${id}-desktop.webp`,
  image_mobile: `https://cdn.gogocash.co/app-open-popups/${id}-mobile.webp`,
  link: "https://app.gogocash.co/quest",
  duration: "5",
  start_date: "",
  end_forever: true,
  end_date: "",
  enabled: true,
  ...overrides,
});

/** The std seed's sets (as in app-open-popups.suite.ts), so the channel answers are the same data. */
const SETS = [
  { _id: setId(1), key: "default", popups: [P("legacy-a", { order: 1 }), P("legacy-b", { order: 2 })] },
  {
    _id: setId(2),
    key: "TH",
    market: "TH",
    popups: [
      P("th-c", { order: 3 }),
      P("th-a", { order: 1 }),
      P("th-off", { order: 2, enabled: false }),
      P("th-b", { order: 2 }),
      P("th-ended", { order: 4, end_forever: false, end_date: "2020-01-01" }),
      P("th-noart", { order: 5, image_desktop: "", image_mobile: "" }),
      P("th-future", { order: 6, start_date: "2099-01-01" }),
    ],
  },
  { _id: setId(3), key: "VN", market: "VN", popups: [P("vn-1")] },
];

const native = signedAs(VIEWER, { role: "viewer", session_channel: "native", session_generation: "native-gen-1" });
const mcp = signedAs(VIEWER, { role: "viewer", session_channel: "mcp", session_generation: "mcp-gen-1" });
const web = signedAs(VIEWER, { role: "viewer" });

const requests: GoldenSuiteRequest[] = [
  { method: "GET", path: PATH, auth: native }, // #70, native, no query
  { method: "GET", path: `${PATH}?market=VN`, auth: native }, // #71, native, VN
  { method: "GET", path: PATH, auth: mcp }, // #72, MCP, no query: refused as not allowlisted
  { method: "GET", path: `${PATH}?market=ZZ`, auth: mcp }, // #73, MCP, ZZ: the same refusal, before validation
  { method: "GET", path: PATH, auth: web }, // #107, the web viewer under maintenance mode
];

const suite: GoldenSuite = {
  op: "GET /admin/app-open-popups",
  env: SESSION_AND_MAINTENANCE_ENV,
  scenarios: [
    {
      name: "std, with the native and MCP sessions on and maintenance mode on",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
        app_open_popup_sets: SETS.map(ejson),
      },
      requests,
    },
  ],
};

export default suite;
