// What the golden recording of GET /admin/countries asks Nest with the native
// and MCP sessions on and maintenance mode on (W1 S2 op 15; op-15 plan §J.5,
// README D8): the cases whose answer depends on the environment, which one
// suite cannot set per case. Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/countries-sessions.suite.ts --out apps/admin-api/test/golden/countries-sessions.golden.json
import { ObjectId } from "mongodb";

import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, SESSION_AND_MAINTENANCE_ENV, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const at = new Date(NOW);
const PATH = "/admin/countries";
/** The viewer (identity 01) and the superadmin (identity 04), as in countries.suite.ts. */
const VIEWER = "64f0c0ffee0000000000a001";
const SUPERADMIN = "64f0c0ffee0000000000a004";
const hex = (n: number) => n.toString(16).padStart(24, "0");

/** D1, the launch four, as countries.suite.ts holds it: the body the viewer's 200s must equal. */
const LAUNCH_FOUR: Record<string, unknown>[] = [
  ejson({ _id: new ObjectId(hex(0xa4)), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok", locale_ids: ["en", "th"], payout_rails: ["bank", "promptpay", "crypto"], fee_lane: "THB", updated_at: at, updated_by: "seed:countries", __v: 0 }),
  ejson({ _id: new ObjectId(hex(0xa3)), iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh", locale_ids: ["en", "vi"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: at, updated_by: "seed:countries", __v: 0 }),
  ejson({ _id: new ObjectId(hex(0xa2)), iso2: "LA", name: "Laos", timezone: "Asia/Vientiane", locale_ids: ["en", "lo"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: new Date("1969-12-31T23:59:59.999Z"), updated_by: "seed:countries", __v: 0 }),
  ejson({ _id: new ObjectId(hex(0xa1)), iso2: "PH", name: "Philippines", timezone: "Asia/Manila", locale_ids: ["en", "fil"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: at, updated_by: VIEWER, __v: 0 }),
];

const suite: GoldenSuite = {
  op: "GET /admin/countries",
  env: SESSION_AND_MAINTENANCE_ENV,
  scenarios: [
    {
      name: "D1 launch four with sessions and maintenance on: native viewer, MCP superadmin, maintenance, no token (E1, E3, E5, E6)",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" }), adminDocument(SUPERADMIN, { role: "superadmin" })],
        countries: LAUNCH_FOUR,
      },
      requests: [
        { method: "GET", path: PATH, auth: signedAs(VIEWER, { session_channel: "native", session_generation: "native-gen-1" }) }, // E1 native, sessions on
        { method: "GET", path: PATH, auth: signedAs(SUPERADMIN, { session_channel: "mcp", session_generation: "mcp-gen-1" }) }, // E3 mcp superadmin
        { method: "GET", path: PATH, auth: signedAs(VIEWER) }, // E5 viewer, maintenance on
        { method: "GET", path: PATH }, // E6 no token, maintenance on
      ],
    },
  ],
};

export default suite;
