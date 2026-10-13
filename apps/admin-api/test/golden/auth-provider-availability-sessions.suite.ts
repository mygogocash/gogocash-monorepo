// What the golden recording of GET /admin/auth-provider-availability asks Nest when the native and MCP
// sessions are on and maintenance is on (W1 S2 op 5; README §7.2, D8). Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/auth-provider-availability-sessions.suite.ts --out apps/admin-api/test/golden/auth-provider-availability-sessions.golden.json
import { ObjectId } from "mongodb";

import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, SESSION_AND_MAINTENANCE_ENV, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const AT = new Date(NOW);
const PATH = "/admin/auth-provider-availability";

const HQ = "64f0c0ffee0000000000a001";
const TH = "64f0c0ffee0000000000a006";
/** An HQ superadmin, whose MCP session is refused (R07). */
const R07 = "64f0c0ffee0000000000a037";

/** The boot region, as admin_regions holds it after Nest's boot seeder. */
const SEA_BOOT = ejson({ _id: new ObjectId("66f0000000000000000000a1"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] });

/** A decision as the Nest writer stores it; the id is the plan's label written out (see auth-provider-availability.suite.ts). */
function cell(n: number, fields: Record<string, unknown>): Record<string, unknown> {
  return ejson({ _id: new ObjectId(`66f00000${String(n).padStart(16, "0")}`), ...fields, updated_at: AT, updated_by: "admin-1" });
}

/** D1: the base, a TH overlay and a VN overlay, as in the web suite. */
const D1 = (): Record<string, unknown>[] => [
  cell(1, { platform: "web", provider: "line", market: "TH", enabled: true }),
  cell(2, { platform: "ios", provider: "apple", enabled: true }),
  cell(3, { platform: "ios", provider: "google", market: null, enabled: true }),
  cell(4, { platform: "android", provider: "google", enabled: true }),
  cell(5, { platform: "ios", provider: "line", market: "TH", enabled: true }),
  cell(6, { platform: "ios", provider: "google", market: "TH", enabled: false }),
  cell(7, { platform: "ios", provider: "apple", market: "VN", enabled: false }),
];

const suite: GoldenSuite = {
  op: "GET /admin/auth-provider-availability",
  env: SESSION_AND_MAINTENANCE_ENV,
  scenarios: [
    {
      name: "D1 with R_BOOT, native and MCP sessions on and maintenance on: the MCP refusal, the native read, HQ on a market",
      now: NOW,
      collections: {
        useradmins: [
          adminDocument(HQ, { role: "viewer", scope: { kind: "hq" } }),
          adminDocument(TH, { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }),
          adminDocument(R07, { role: "superadmin", scope: { kind: "hq" } }),
        ],
        admin_regions: [SEA_BOOT],
        auth_provider_availability: D1(),
      },
      requests: [
        { method: "GET", path: PATH, auth: signedAs(R07, { session_channel: "mcp", session_generation: "mcp-gen-1" }) }, // R07
        { method: "GET", path: PATH, auth: signedAs(TH, { session_channel: "native", session_generation: "native-gen-1" }) }, // R08
        { method: "GET", path: `${PATH}?market=th`, auth: signedAs(HQ) }, // R11
      ],
    },
  ],
};

export default suite;
