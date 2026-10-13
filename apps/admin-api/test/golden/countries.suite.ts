// What the golden recording of GET /admin/countries asks Nest (W1 S2 op 15;
// op-15 plan §J.5, README §7). The D5 documents are the generated data file,
// so this suite never computes names with Intl. Env-dependent cases are in
// countries-sessions.suite.ts. Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/countries.suite.ts --out apps/admin-api/test/golden/countries.golden.json
import { ObjectId } from "mongodb";

import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import iso3166 from "./countries-iso3166.data.json" with { type: "json" };
import { adminDocument, ejson, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const at = new Date(NOW);
const PATH = "/admin/countries";
/** The viewer: A1, A3–A7, B1, and the session and header cases. */
const VIEWER = "64f0c0ffee0000000000a001";
/** Identities are 64f0c0ffee0000000000a0NN, NN the plan's identity position (01, 02 …). */
const id = (n: number) => `64f0c0ffee0000000000a0${String(n).padStart(2, "0")}`;
/** A country _id as 24 zero-padded hex digits. */
const hex = (n: number) => n.toString(16).padStart(24, "0");

/** A country document the seeds write, its name String(iso2). */
function country(idHex: string, iso2: unknown, updatedAt: Date = at): Record<string, unknown> {
  return ejson({
    _id: new ObjectId(idHex),
    iso2,
    name: `N-${String(iso2)}`,
    timezone: "Asia/Bangkok",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
    updated_at: updatedAt,
    updated_by: "seed:countries",
    __v: 0,
  });
}

/** D1: the launch four, inserted TH, VN, LA, PH (not _id order, not iso2 order). */
const LAUNCH_FOUR: Record<string, unknown>[] = [
  ejson({ _id: new ObjectId(hex(0xa4)), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok", locale_ids: ["en", "th"], payout_rails: ["bank", "promptpay", "crypto"], fee_lane: "THB", updated_at: at, updated_by: "seed:countries", __v: 0 }),
  ejson({ _id: new ObjectId(hex(0xa3)), iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh", locale_ids: ["en", "vi"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: at, updated_by: "seed:countries", __v: 0 }),
  ejson({ _id: new ObjectId(hex(0xa2)), iso2: "LA", name: "Laos", timezone: "Asia/Vientiane", locale_ids: ["en", "lo"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: new Date("1969-12-31T23:59:59.999Z"), updated_by: "seed:countries", __v: 0 }),
  ejson({ _id: new ObjectId(hex(0xa1)), iso2: "PH", name: "Philippines", timezone: "Asia/Manila", locale_ids: ["en", "fil"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: at, updated_by: VIEWER, __v: 0 }),
];

/** D2: the byte order of iso2 (U+E000 sorts between Ü and the emoji in UTF-8, after it in UTF-16). */
const BYTE_ORDER = ["vn", "SG", "\u{1F600}", "Ü", "", "TH ", "Z", "", "ID", "TH"];

/** D1's identities: every role, scope and session the cases sign as. */
const D1_USERS: Record<string, unknown>[] = [
  adminDocument(VIEWER, { role: "viewer" }), // 01: A2, B1, E2, F11, F12, H*
  adminDocument(id(2), { role: "support" }), // B2
  adminDocument(id(3), { role: "approver" }), // B3
  adminDocument(id(4), { role: "superadmin" }), // B4, E4
  adminDocument(id(5), { role: "super_admin" }), // B5
  adminDocument(id(6), { role: "admin" }), // B6
  adminDocument(id(7), { role: "editor" }), // B7
  adminDocument(id(8), { role: "accountant" }), // B8
  adminDocument(id(9), {}), // B9: no role field
  adminDocument(id(10), { role: null }), // B10: a stored null
  adminDocument(id(11), { role: "" }), // B11
  adminDocument(id(12), { role: "ghost-role" }), // B12
  adminDocument(id(13), { role: "Superadmin" }), // B13
  adminDocument(id(14), { role: "constructor" }), // B14
  adminDocument(id(15), { role: "ops-lead" }), // B15: a custom role with a row
  adminDocument(id(16), { role: "viewer", scope: { kind: "hq" } }), // C1
  adminDocument(id(17), { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }), // C2
  adminDocument(id(18), { role: "viewer", scope: { kind: "region", regionIds: ["sea"] } }), // C3
  adminDocument(id(19), { role: "viewer", scope: { kind: "country", countryCodes: [] } }), // C4: empty assignment
  adminDocument(id(20), { role: "viewer", scope: { kind: "region", regionIds: ["nowhere"] } }), // C5: resolves empty
  adminDocument(id(21), { role: "viewer", scope: {} }), // C6
  adminDocument(id(22), { role: "viewer", scope: { kind: "galaxy" } }), // C7
  adminDocument(id(23), { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }), // Q1–Q10
  adminDocument(id(24), { role: "viewer", session_version: 1 }), // F9: the row's session_version is 1
  adminDocument(id(25), { role: "ghost-role", scope: { kind: "country", countryCodes: ["TH"] } }), // Q11
];

/** The custom role of B15: a row with system false. */
const OPS_LEAD = ejson({
  _id: new ObjectId("64f0c0ffee0000000000d001"),
  roleId: "ops-lead",
  label: "Ops lead",
  system: false,
  permissions: ["banner:view", "banner:manage", "brands:manage"],
});

const suite: GoldenSuite = {
  op: "GET /admin/countries",
  scenarios: [
    {
      name: "D0 empty table: the compiled seed list (A1)",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
      },
      requests: [
        { method: "GET", path: PATH, auth: signedAs(VIEWER) }, // A1
      ],
    },
    {
      name: "D1 launch four: the roles, scopes, queries, channels, headers (A2–H12)",
      now: NOW,
      collections: {
        useradmins: D1_USERS,
        admin_roles: [OPS_LEAD],
        countries: LAUNCH_FOUR,
      },
      requests: [
        // Exchange 0 is A2: H3 and H7 send its ETag.
        { method: "GET", path: PATH, auth: signedAs(VIEWER) }, // A2
        { method: "GET", path: PATH, auth: signedAs(VIEWER) }, // B1 viewer
        { method: "GET", path: PATH, auth: signedAs(id(2)) }, // B2 support
        { method: "GET", path: PATH, auth: signedAs(id(3)) }, // B3 approver
        { method: "GET", path: PATH, auth: signedAs(id(4)) }, // B4 superadmin
        { method: "GET", path: PATH, auth: signedAs(id(5)) }, // B5 super_admin
        { method: "GET", path: PATH, auth: signedAs(id(6)) }, // B6 admin
        { method: "GET", path: PATH, auth: signedAs(id(7)) }, // B7 editor
        { method: "GET", path: PATH, auth: signedAs(id(8)) }, // B8 accountant
        { method: "GET", path: PATH, auth: signedAs(id(9)) }, // B9 no role field
        { method: "GET", path: PATH, auth: signedAs(id(10)) }, // B10 null role
        { method: "GET", path: PATH, auth: signedAs(id(11)) }, // B11 empty role
        { method: "GET", path: PATH, auth: signedAs(id(12)) }, // B12 ghost-role
        { method: "GET", path: PATH, auth: signedAs(id(13)) }, // B13 Superadmin
        { method: "GET", path: PATH, auth: signedAs(id(14)) }, // B14 constructor
        { method: "GET", path: PATH, auth: signedAs(id(15)) }, // B15 custom role with a row
        { method: "GET", path: PATH, auth: signedAs(id(16)) }, // C1 hq
        { method: "GET", path: PATH, auth: signedAs(id(17)) }, // C2 country TH
        { method: "GET", path: PATH, auth: signedAs(id(18)) }, // C3 region sea
        { method: "GET", path: PATH, auth: signedAs(id(19)) }, // C4 empty assignment
        { method: "GET", path: PATH, auth: signedAs(id(20)) }, // C5 region resolves empty
        { method: "GET", path: PATH, auth: signedAs(id(21)) }, // C6 {}
        { method: "GET", path: PATH, auth: signedAs(id(22)) }, // C7 unknown kind
        { method: "GET", path: `${PATH}?market=TH`, auth: signedAs(id(23)) }, // Q1
        { method: "GET", path: `${PATH}?market=VN`, auth: signedAs(id(23)) }, // Q2
        { method: "GET", path: `${PATH}?market=ZZ`, auth: signedAs(id(23)) }, // Q3
        { method: "GET", path: `${PATH}?market=`, auth: signedAs(id(23)) }, // Q4
        { method: "GET", path: `${PATH}?market=TH&market=VN`, auth: signedAs(id(23)) }, // Q5
        { method: "GET", path: `${PATH}?country=th&page=2&limit=1`, auth: signedAs(id(23)) }, // Q6
        { method: "GET", path: `${PATH}?__proto__=x&constructor=y`, auth: signedAs(id(23)) }, // Q7
        { method: "GET", path: `${PATH}?q=%E0%A4%A`, auth: signedAs(id(23)) }, // Q8
        { method: "GET", path: `${PATH}?`, auth: signedAs(id(23)) }, // Q9
        { method: "GET", path: `${PATH}?market=TH&x=` }, // Q10 no token
        { method: "GET", path: `${PATH}?market=TH`, auth: signedAs(id(25)) }, // Q11 ghost-role
        { method: "GET", path: PATH, auth: signedAs(VIEWER, { session_channel: "native", session_generation: "native-gen-1" }) }, // E2 native, sessions off
        { method: "GET", path: PATH, auth: signedAs(id(4), { session_channel: "mcp", session_generation: "mcp-gen-1" }) }, // E4 mcp, sessions off
        { method: "GET", path: PATH }, // F1 no Authorization
        { method: "GET", path: PATH, headers: { authorization: "Basic abc" } }, // F2
        { method: "GET", path: PATH, auth: signedAs(VIEWER, { secret: "other" }) }, // F4 bad signature
        { method: "GET", path: PATH, auth: signedAs(VIEWER, { issuedSecondsAgo: 901 }) }, // F5 expired
        { method: "GET", path: PATH, auth: signedAs("not-an-objectid") }, // F7
        { method: "GET", path: PATH, auth: signedAs("64f0c0ffee0000000000a0ff") }, // F8 no row
        { method: "GET", path: PATH, auth: signedAs(id(24)) }, // F9 session_version mismatch
        { method: "GET", path: PATH, auth: signedAs(VIEWER.toUpperCase()) }, // F11 upper-case sub
        { method: "GET", path: PATH, auth: signedAs(` ${VIEWER} `) }, // F12 padded sub
        { method: "HEAD", path: PATH, auth: signedAs(VIEWER) }, // H1
        { method: "HEAD", path: PATH }, // H2 no token
        { method: "GET", path: PATH, headers: { "if-none-match": "{{etag:0}}" }, auth: signedAs(VIEWER) }, // H3
        { method: "GET", path: PATH, headers: { "if-none-match": "{{etag:0}}", "cache-control": "no-cache" }, auth: signedAs(VIEWER) }, // H4
        { method: "GET", path: PATH, headers: { "if-none-match": 'W/"0-x"' }, auth: signedAs(VIEWER) }, // H5
        { method: "GET", path: PATH, headers: { "if-none-match": "*" }, auth: signedAs(VIEWER) }, // H6
        { method: "HEAD", path: PATH, headers: { "if-none-match": "{{etag:0}}" }, auth: signedAs(VIEWER) }, // H7
        { method: "GET", path: `${PATH}/`, auth: signedAs(VIEWER) }, // H8
        { method: "GET", path: "/ADMIN/Countries", auth: signedAs(VIEWER) }, // H9
        { method: "GET", path: PATH, headers: { origin: "https://admin.gogocash.co" }, auth: signedAs(VIEWER) }, // H10
        { method: "GET", path: PATH, headers: { origin: "https://evil.example" }, auth: signedAs(VIEWER) }, // H11
        { method: "GET", path: PATH, headers: { origin: "https://admin.gogocash.co" } }, // H12 no token
      ],
    },
    {
      name: "D2 byte order of iso2 (A3)",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
        countries: BYTE_ORDER.map((iso2, i) => country(hex(0xb0 + i), iso2)),
      },
      requests: [{ method: "GET", path: PATH, auth: signedAs(VIEWER) }], // A3
    },
    {
      name: "D3a missing iso2 sorts first and prints undefined (A4)",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
        countries: [
          country(hex(0xc1), "TH"),
          // iso2 left out: Mongo stores no field, which sorts first as null.
          ejson({ _id: new ObjectId(hex(0xc2)), name: "N-x", timezone: "Asia/Bangkok", locale_ids: ["en"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: at, updated_by: "seed:countries", __v: 0 }),
          country(hex(0xc3), ""),
        ],
      },
      requests: [{ method: "GET", path: PATH, auth: signedAs(VIEWER) }], // A4
    },
    {
      name: "D3b explicit null iso2 sorts first and prints null (A5)",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
        countries: [country(hex(0xd1), "TH"), country(hex(0xd2), null), country(hex(0xd3), "")],
      },
      requests: [{ method: "GET", path: PATH, auth: signedAs(VIEWER) }], // A5
    },
    {
      name: "D4 every typed-column shape: null, missing, wrong types, extras (A6)",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
        countries: [
          ejson({ _id: new ObjectId(hex(0xe1)), iso2: "AA", name: null, locale_ids: ["en"] }),
          ejson({ _id: new ObjectId(hex(0xe2)), iso2: "AB" }),
          ejson({ _id: new ObjectId(hex(0xe3)), iso2: "AC", name: "C", timezone: "UTC", locale_ids: ["en", "xx-unknown", 7, "th", "en"], payout_rails: ["promptpay", "carrier-pigeon", "bank"], fee_lane: "GBP", updated_at: at, updated_by: 42 }),
          ejson({ _id: new ObjectId(hex(0xe4)), iso2: "AD", name: "D", timezone: "UTC", locale_ids: "en", payout_rails: null, fee_lane: "thb", updated_at: "2026-10-01T00:00:00Z", updated_by: null }),
          ejson({ _id: new ObjectId(hex(0xe5)), iso2: "AE", name: "E", timezone: "UTC", locale_ids: [], payout_rails: [], fee_lane: null, updated_at: null, legacy_flag: true, __v: 3 }),
          ejson({ _id: new ObjectId(hex(0xe6)), iso2: "AF", name: "F", timezone: "UTC", locale_ids: { en: 1 }, payout_rails: ["crypto"], fee_lane: "THB", updated_at: new Date(0), updated_by: "" }),
        ],
      },
      requests: [{ method: "GET", path: PATH, auth: signedAs(VIEWER) }], // A6
    },
    {
      name: "D5 the full ISO-3166 seed, _id in reverse iso2 order (A7)",
      now: NOW,
      collections: {
        useradmins: [adminDocument(VIEWER, { role: "viewer" })],
        countries: iso3166 as Record<string, unknown>[],
      },
      requests: [{ method: "GET", path: PATH, auth: signedAs(VIEWER) }], // A7
    },
  ],
};

export default suite;
