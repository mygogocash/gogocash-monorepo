// What the golden recording of GET /admin/home-layout's refusals asks Nest
// (packages/api-contract-golden, README "Recording"). Every request is
// answered before the handler: by cors (the preflight), AuthAdminGuard (401)
// or RolesGuard (403), so the fixture holds no layout and needs no port of the
// handler. Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/home-layout-deny.suite.ts --out apps/admin-api/test/golden/home-layout-deny.golden.json
import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";

const NOW = "2026-09-21T13:33:20.000Z";
/** A viewer at session_version 3, written as Mongoose writes a useradmins row. */
const VIEWER = "64f0c0ffee0000000000a001";
/** No useradmins row has this id. */
const NO_ROW = "64f0c0ffee0000000000a002";
/** A row whose role is neither a system role nor a custom one. */
const GHOST = "64f0c0ffee0000000000a003";
/** Always in the API's CORS allowlist (apps/api/src/common/cors-origins.ts API_PREVIEW_CORS_ORIGINS). */
const ADMIN_ORIGIN = "https://admin-preview.gogocash.co";

const suite: GoldenSuite = {
  op: "GET /admin/home-layout",
  scenarios: [
    {
      name: "AuthAdminGuard's and RolesGuard's refusals before the handler, with cors on each",
      now: NOW,
      collections: {
        useradmins: [
          {
            _id: { $oid: VIEWER },
            email: "viewer@example.test",
            password: "synthetic-not-a-hash",
            role: "viewer",
            username: "viewer",
            session_version: { $numberInt: "3" },
            scope: { kind: "country", countryCodes: ["TH"] },
            createdAt: { $date: { $numberLong: "1790000000000" } },
            updatedAt: { $date: { $numberLong: "1790000000000" } },
            __v: { $numberInt: "0" },
          },
          {
            _id: { $oid: GHOST },
            email: "ghost@example.test",
            password: "synthetic-not-a-hash",
            role: "ghost-role",
            username: "ghost",
            session_version: { $numberInt: "0" },
          },
        ],
      },
      requests: [
        { method: "GET", path: "/admin/home-layout?market=TH", headers: { origin: ADMIN_ORIGIN } },
        { method: "GET", path: "/admin/home-layout", headers: { authorization: "Basic YTpi" } },
        { method: "GET", path: "/admin/home-layout", auth: { admin: { sub: VIEWER, role: "viewer", session_version: 3, secret: "other" } } },
        { method: "GET", path: "/admin/home-layout", auth: { admin: { sub: NO_ROW, role: "viewer" } } },
        { method: "GET", path: "/admin/home-layout", auth: { admin: { sub: VIEWER, role: "viewer", session_version: 2 } } },
        { method: "GET", path: "/admin/home-layout", headers: { origin: ADMIN_ORIGIN }, auth: { admin: { sub: GHOST, role: "viewer" } } },
        { method: "GET", path: "/admin/home-layout", auth: { admin: { sub: VIEWER, role: "viewer", session_version: 3, issuedSecondsAgo: 1000 } } },
        { method: "HEAD", path: "/admin/home-layout" },
        {
          method: "OPTIONS",
          path: "/admin/home-layout",
          headers: { origin: ADMIN_ORIGIN, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
        },
        { method: "GET", path: "/admin/home-layout", headers: { origin: "https://not-allowed.example" } },
      ],
    },
  ],
};

export default suite;
