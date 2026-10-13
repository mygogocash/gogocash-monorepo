// What the golden recording of GET /admin/home-layout asks Nest with the native
// and MCP sessions and maintenance mode on (W1 S2 op 1, D8): the recorded
// scenario's documents, and the four cases that need that environment. Edit
// this file only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/home-layout-sessions.suite.ts --out apps/admin-api/test/golden/home-layout-sessions.golden.json
import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import * as F from "../support/home-layout-fixtures.ts";
import { ejson, SESSION_AND_MAINTENANCE_ENV, signedAs } from "./kit.ts";

const native = { session_channel: "native" as const, session_generation: "native-gen-1" };
const mcp = { session_channel: "mcp" as const, session_generation: "mcp-gen-1" };

const suite: GoldenSuite = {
  op: "GET /admin/home-layout",
  env: SESSION_AND_MAINTENANCE_ENV,
  scenarios: [
    {
      name: "native and MCP sessions, and maintenance on a read: the recorded scenario's documents",
      now: F.NOW,
      collections: {
        market_home_layout: F.HL_MAIN_DOCUMENTS.map((document) => ejson(document)),
        useradmins: F.IDENTITY_DOCUMENTS.map((document) => ejson(document)),
        admin_roles: [ejson(F.CUSTOM_ROLE_DOCUMENT)],
      },
      requests: [
        { method: "GET", path: "/admin/home-layout?market=TH", auth: signedAs(F.identityId(1), native) }, // A18 native viewer
        { method: "GET", path: "/admin/home-layout?market=TH", auth: signedAs(F.identityId(4), mcp) }, // A19 MCP superadmin
        { method: "GET", path: "/admin/home-layout?market=TH", auth: signedAs(F.identityId(1)) }, // A24 viewer, maintenance on
        { method: "GET", path: "/admin/home-layout", auth: signedAs(F.identityId(4), mcp) }, // C42 MCP, no query
      ],
    },
  ],
};

export default suite;
