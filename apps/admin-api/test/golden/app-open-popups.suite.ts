// What the golden recording of GET /admin/app-open-popups asks Nest (W1 S2 op
// 7; packages/api-contract-golden). One scenario per data set, in the plan's
// order; each request is one case of the plan's §3.3, numbered as there. The
// native, MCP and maintenance cases (#70–#73, #107) are in the -sessions
// suite. Edit this file only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/app-open-popups.suite.ts --out apps/admin-api/test/golden/app-open-popups.golden.json
import { BSONSymbol, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";

import type { GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const PATH = "/admin/app-open-popups";
const ADMIN_ORIGIN = "https://admin.gogocash.co";
const EVIL_ORIGIN = "https://evil.example";

/** Identity n of the plan's list, 64f0c0ffee0000000000a0NN (01 is the viewer). */
const identity = (n: number) => `64f0c0ffee0000000000a0${String(n).padStart(2, "0")}`;
const VIEWER = identity(1);
const setId = (n: number) => new ObjectId(`64f0c0ffee0000000000b0${String(n).padStart(2, "0")}`);
const countryId = (n: number) => new ObjectId(`64f0c0ffee0000000000c0${String(n).padStart(2, "0")}`);

type Auth = ReturnType<typeof signedAs>;
/** A request as the viewer, with the given query (percent-encoded as sent). */
const get = (query: string, auth: Auth): GoldenSuiteRequest => ({ method: "GET", path: `${PATH}${query}`, auth });
/** The viewer's identity as the plan's web token signs it. */
const VIEW = signedAs(VIEWER, { role: "viewer" });

/** Every identity of the plan's list: the viewer, the five scope variants, the nine passing roles, the four denied roles. */
const ROSTER = [
  adminDocument(VIEWER, { role: "viewer" }),
  adminDocument(identity(2), { role: "viewer", scope: { kind: "hq" } }),
  adminDocument(identity(3), { role: "viewer", scope: { kind: "country", countryCodes: ["VN"] } }),
  adminDocument(identity(4), { role: "viewer", scope: { kind: "country", countryCodes: [] } }),
  adminDocument(identity(5), { role: "viewer", scope: { kind: "region", regionIds: ["sea"] } }),
  adminDocument(identity(6), { role: "viewer", scope: { kind: "planet" } }),
  adminDocument(identity(7), { role: "support" }),
  adminDocument(identity(8), { role: "approver" }),
  adminDocument(identity(9), { role: "superadmin" }),
  adminDocument(identity(10), { role: "super_admin" }),
  adminDocument(identity(11), { role: "admin" }),
  adminDocument(identity(12), { role: "editor" }),
  adminDocument(identity(13), { role: "accountant" }),
  adminDocument(identity(14)),
  adminDocument(identity(15), { role: null }),
  adminDocument(identity(16), { role: "matrix_custom_role" }),
  adminDocument(identity(17), { role: "ghost-role" }),
  adminDocument(identity(18), { role: "" }),
  adminDocument(identity(19), { role: "__proto__" }),
];
const VIEWER_ONLY = [adminDocument(VIEWER, { role: "viewer" })];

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

// The std seed's sets: a legacy set, the named TH set and a named VN set.
const LEGACY = { _id: setId(1), key: "default", popups: [P("legacy-a", { order: 1 }), P("legacy-b", { order: 2 })] };
const TH = {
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
};
const VN = { _id: setId(3), key: "VN", market: "VN", popups: [P("vn-1")] };

/** A country row as CountriesService.list() reads it. */
const COUNTRY = (n: number, fields: Record<string, unknown>) => ({ _id: countryId(n), ...fields });
/** The registry of the reg-iso scenario: the compact list (only membership matters), with US registered and no set. */
const COMPACT_REGISTRY = ["TH", "VN", "PH", "LA", "ID", "SG", "MY", "MM", "US"].map((iso2, i) =>
  COUNTRY(i + 1, { iso2, name: iso2, timezone: "UTC" }),
);
const STD_SETS = [LEGACY, TH, VN];

/** The odd seed's entries: every BSON type a value can take, and every shape list() must order. */
const ODD_POPUPS = [
  new Int32(5),
  "str",
  { image_mobile: " m.webp " },
  { popup_id: null, order: null, image_desktop: "d.webp", image_mobile: null, link: null, duration: null, start_date: null, end_forever: null, end_date: null, enabled: null },
  { popup_id: " padded ", order: "2", duration: "3" },
  { order: new Double(2.5), duration: "until_close" },
  { order: 0 },
  { order: -1 },
  { order: "abc" },
  { order: true },
  { duration: "UNTIL_CLOSE", enabled: 0, end_forever: "false" },
  { order: Long.fromNumber(7) },
  { order: Decimal128.fromString("1.5") },
  new BSONSymbol("sym"),
];

/** The grid of the scope cases: one identity, five queries (#77–#106). */
const GRID = ["", "?market=TH", "?market=VN", "?market=PH", "?market=ZZ"];
const grid = (auth: Auth): GoldenSuiteRequest[] => GRID.map((query) => get(query, auth));

const suite: GoldenSuite = {
  op: "GET /admin/app-open-popups",
  scenarios: [
    {
      name: "empty: no set and no registry row, so the seed codes register",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY },
      requests: [
        get("", VIEW), // #1
        get("?market=VN", VIEW), // #2
        get("?market=ZZ", VIEW), // #3
      ],
    },
    {
      name: "std: the legacy, TH and VN sets, with every row shape the handler sorts",
      now: NOW,
      collections: { useradmins: ROSTER, app_open_popup_sets: STD_SETS.map(ejson) },
      requests: [
        get("", VIEW), // #4
        get("?market=", VIEW), // #5
        get("?market", VIEW), // #6
        get("?market=%20th%20", VIEW), // #7
        get("?market=+TH+", VIEW), // #8
        get("?market=TH", VIEW), // #9
        get("?market=VN", VIEW), // #10
        get("?market=vn", VIEW), // #11
        get("?market=PH", VIEW), // #12
        get("?market=SG", VIEW), // #13
        get("?market=US", VIEW), // #14
        get("?market=THA", VIEW), // #15
        get("?market=T", VIEW), // #16
        get("?market=1A", VIEW), // #17
        get("?market=%E0%B8%97", VIEW), // #18
        get("?market=VN&market=VN", VIEW), // #19
        get("?market=VN&market=", VIEW), // #20
        get("?Market=VN", VIEW), // #21
        get("?utm_source=x&market=VN&popups=1", VIEW), // #22
        get("?market[x]=VN", VIEW), // #23
        get("?market=%ZZ", VIEW), // #24
        { method: "HEAD", path: PATH, auth: VIEW }, // #47
        { method: "GET", path: PATH, headers: { "if-none-match": "{{etag:0}}" }, auth: VIEW }, // #48, the ETag of #4
        { method: "GET", path: `${PATH}/`, auth: VIEW }, // #49
        { method: "GET", path: "/ADMIN/APP-OPEN-POPUPS", auth: VIEW }, // #50
        { method: "GET", path: PATH, headers: { origin: ADMIN_ORIGIN }, auth: VIEW }, // #51
        { method: "GET", path: PATH, headers: { origin: EVIL_ORIGIN }, auth: VIEW }, // #52
        get("?market=VN", signedAs(identity(7), { role: "support" })), // #53
        get("?market=VN", signedAs(identity(8), { role: "approver" })), // #54
        get("?market=VN", signedAs(identity(9), { role: "superadmin" })), // #55
        get("?market=VN", signedAs(identity(10), { role: "super_admin" })), // #56
        get("?market=VN", signedAs(identity(11), { role: "admin" })), // #57
        get("?market=VN", signedAs(identity(12), { role: "editor" })), // #58
        get("?market=VN", signedAs(identity(13), { role: "accountant" })), // #59
        get("?market=VN", signedAs(identity(14))), // #60, role absent
        get("?market=VN", signedAs(identity(15))), // #61, role stored as null
        get("", signedAs(identity(16), { role: "matrix_custom_role" })), // #62
        get("?market=ZZ", signedAs(identity(16), { role: "matrix_custom_role" })), // #63
        get("", signedAs(identity(17), { role: "ghost-role" })), // #64
        get("?market=ZZ", signedAs(identity(17), { role: "ghost-role" })), // #65
        get("", signedAs(identity(18), { role: "" })), // #66
        get("?market=ZZ", signedAs(identity(18), { role: "" })), // #67
        get("", signedAs(identity(19), { role: "__proto__" })), // #68
        get("?market=ZZ", signedAs(identity(19), { role: "__proto__" })), // #69
        { method: "GET", path: PATH }, // #74, no token
        { method: "GET", path: `${PATH}?market=ZZ` }, // #75, no token
        get("", signedAs(VIEWER, { role: "viewer", issuedSecondsAgo: 901 })), // #76, expired
        ...grid(signedAs(identity(2), { role: "viewer" })), // #77–#81, hq
        ...grid(signedAs(identity(3), { role: "viewer" })), // #82–#86, country VN
        ...grid(signedAs(identity(4), { role: "viewer" })), // #87–#91, country with no codes
        ...grid(signedAs(identity(5), { role: "viewer" })), // #92–#96, region sea
        ...grid(signedAs(identity(6), { role: "viewer" })), // #97–#101, an unknown kind
        ...grid(VIEW), // #102–#106, the viewer with no scope field
      ],
    },
    {
      name: "legacy-only: no named set, so the default set answers",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: [LEGACY].map(ejson) },
      requests: [
        get("", VIEW), // #25
        get("?market=VN", VIEW), // #26
      ],
    },
    {
      name: "th-empty: an empty named TH set wins over the legacy set",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: [LEGACY, { _id: setId(4), key: "TH", market: "TH", popups: [] }].map(ejson) },
      requests: [get("", VIEW)], // #27
    },
    {
      name: "th-nofield: a named TH set with no popups field answers empty",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: [LEGACY, { _id: setId(4), key: "TH", market: "TH" }].map(ejson) },
      requests: [get("", VIEW)], // #28
    },
    {
      name: "odd: every value shape, sorted by order (stable)",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: [{ _id: setId(2), key: "TH", market: "TH", popups: ODD_POPUPS }].map(ejson) },
      requests: [get("", VIEW)], // #29
    },
    {
      name: "null-entry: a null popup is a 500 for the TH set, and the VN read never touches it",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: [{ _id: setId(2), key: "TH", market: "TH", popups: [P("ok"), null] }].map(ejson) },
      requests: [
        get("", VIEW), // #30
        get("?market=VN", VIEW), // #31
      ],
    },
    {
      name: "not-array: a popups string answers empty",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: [{ _id: setId(2), key: "TH", market: "TH", popups: "str" }].map(ejson) },
      requests: [get("", VIEW)], // #32
    },
    {
      name: "shapes: a market held as an array, as a symbol, or as a nested array",
      now: NOW,
      collections: {
        useradmins: VIEWER_ONLY,
        app_open_popup_sets: [
          { _id: setId(2), key: "VN", market: ["x", "VN"], popups: [P("vn-array")] },
          { _id: setId(3), key: "LA", market: new BSONSymbol("LA"), popups: [P("la-symbol")] },
          { _id: setId(4), key: "PH", market: [["PH"]], popups: [P("ph-nested")] },
        ].map(ejson),
      },
      requests: [
        get("?market=VN", VIEW), // #33
        get("?market=LA", VIEW), // #34
        get("?market=PH", VIEW), // #35
      ],
    },
    {
      name: "legacy-vn: a legacy set tagged VN answers for both the default and VN",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: [{ _id: setId(1), key: "default", market: "VN", popups: [P("legacy-vn")] }].map(ejson) },
      requests: [
        get("", VIEW), // #36
        get("?market=VN", VIEW), // #37
      ],
    },
    {
      name: "reg-kr: a registry of KR and VN, so TH and PH are refused and KR is served",
      now: NOW,
      collections: {
        useradmins: VIEWER_ONLY,
        app_open_popup_sets: [...STD_SETS, { _id: setId(4), key: "KR", market: "KR", popups: [P("kr")] }].map(ejson),
        countries: [
          COUNTRY(1, { iso2: "KR", name: "Korea", timezone: "Asia/Seoul" }),
          COUNTRY(2, { iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" }),
        ].map(ejson),
      },
      requests: [
        get("?market=KR", VIEW), // #38
        get("?market=TH", VIEW), // #39
        get("", VIEW), // #40
        get("?market=PH", VIEW), // #41
      ],
    },
    {
      name: "reg-iso: the compact registry, where US is registered with no set and ZZ is not",
      now: NOW,
      collections: { useradmins: VIEWER_ONLY, app_open_popup_sets: STD_SETS.map(ejson), countries: COMPACT_REGISTRY.map(ejson) },
      requests: [
        get("?market=US", VIEW), // #42
        get("?market=ZZ", VIEW), // #43
      ],
    },
    {
      name: "reg-throws: a registry row whose name String() throws is a 500, before validation",
      now: NOW,
      collections: {
        useradmins: VIEWER_ONLY,
        app_open_popup_sets: STD_SETS.map(ejson),
        countries: [COUNTRY(1, { iso2: "VN", name: { toString: "x" }, timezone: "Asia/Ho_Chi_Minh" })].map(ejson),
      },
      requests: [
        get("", VIEW), // #44
        get("?market=ZZ", VIEW), // #45
      ],
    },
    {
      name: "reg-symbol: a symbol iso2 registers as its text",
      now: NOW,
      collections: {
        useradmins: VIEWER_ONLY,
        app_open_popup_sets: STD_SETS.map(ejson),
        countries: [
          COUNTRY(1, { iso2: new BSONSymbol("VN"), name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" }),
          COUNTRY(2, { iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok" }),
        ].map(ejson),
      },
      requests: [get("?market=VN", VIEW)], // #46
    },
  ],
};

export default suite;
