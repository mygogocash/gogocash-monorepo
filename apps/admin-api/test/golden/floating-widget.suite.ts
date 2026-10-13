// What the golden recording of GET /admin/floating-widget/{market} asks Nest
// (packages/api-contract-golden, README "Recording"; W1 S2 op 9). Every
// scenario inserts its documents as canonical EJSON and asks each request
// once, in order. Edit this file only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/floating-widget.suite.ts --out apps/admin-api/test/golden/floating-widget.golden.json
// The sessions cases (maintenance on) are in floating-widget-sessions.suite.ts.
import { BSONRegExp, BSONSymbol, Int32, Long, ObjectId } from "mongodb";

import type { GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-10-08T00:00:00.000Z");
const CREATED = new Date("2026-09-30T00:00:00.000Z");
const STATIC = "https://media.gogocash.co/floating-widget/";
const ANIMATED = "https://media.gogocash.co/floating-widget-animated/";
const ORIGIN_STAGING = "https://admin.staging.gogocash.co";
const ORIGIN_EVIL = "https://evil.example";

/** The sixteen identities of §9.1, in the plan's list order. */
const ID = Array.from({ length: 16 }, (_, index) => `64f0c0ffee0000000000a0${String(index + 1).padStart(2, "0")}`);
const [HQ, SUPERADMIN, NULL_SCOPE, UNKNOWN_KIND, MISCASED_KIND, STRING_SCOPE, VN_SUPPORT, NORM_EDITOR, SEA_ACCOUNTANT, NOWHERE, EMPTY, GLOBAL, CUSTOM_BANNER, CUSTOM_NOBANNER, GHOST, NULL_ROLE] = ID;
/** No useradmins row has this id. */
const NO_ROW = "64f0c0ffee0000000000a0ee";

const USERS = [
  adminDocument(HQ, { role: "viewer", scope: { kind: "hq" } }),
  adminDocument(SUPERADMIN, { role: "superadmin" }),
  adminDocument(NULL_SCOPE, { role: "viewer", scope: null }),
  adminDocument(UNKNOWN_KIND, { role: "viewer", scope: { kind: "continent", countryCodes: ["VN"] } }),
  adminDocument(MISCASED_KIND, { role: "viewer", scope: { kind: "Country", countryCodes: ["VN"] } }),
  adminDocument(STRING_SCOPE, { role: "viewer", scope: "country" }),
  adminDocument(VN_SUPPORT, { role: "support", scope: { kind: "country", countryCodes: ["VN"] } }),
  adminDocument(NORM_EDITOR, { role: "editor", scope: { kind: "country", countryCodes: ["th", " Vietnam ", "XX", 5] } }),
  adminDocument(SEA_ACCOUNTANT, { role: "accountant", scope: { kind: "region", regionIds: [" sea ", 7] } }),
  adminDocument(NOWHERE, { role: "viewer", scope: { kind: "region", regionIds: ["nowhere"] } }),
  adminDocument(EMPTY, { role: "viewer", scope: { kind: "country", countryCodes: [] } }),
  adminDocument(GLOBAL, { role: "viewer", scope: { kind: "country", countryCodes: ["GLOBAL"] } }),
  adminDocument(CUSTOM_BANNER, { role: "banner_reader", scope: { kind: "country", countryCodes: ["VN"] } }),
  adminDocument(CUSTOM_NOBANNER, { role: "brand_reader" }),
  adminDocument(GHOST, { role: "ghost-role" }),
  adminDocument(NULL_ROLE, { role: null, scope: { kind: "country", countryCodes: ["TH"] } }),
];

const ROLES = [
  ejson({ _id: new ObjectId("64f0c0ffee0000000000d001"), roleId: "banner_reader", system: false, permissions: ["banner:view"] }),
  ejson({ _id: new ObjectId("64f0c0ffee0000000000d002"), roleId: "brand_reader", system: false, permissions: ["brands:view"] }),
];

const SEA_ID = "64f0c0ffee0000000000e001";
const APAC_ID = "64f0c0ffee0000000000e002";
const SEA = ejson({ _id: new ObjectId(SEA_ID), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] });

/** The compact registry: every market a case asks for keeps its status (US and ST are registered; UK and ZZ are not). */
const COUNTRY_CODES = ["TH", "VN", "PH", "LA", "ID", "SG", "MY", "MM", "US", "ST", "KH"];
const countryId = (index: number) => `64f0c0ffee0000000000c0${String(index + 1).padStart(2, "0")}`;
const COUNTRIES = COUNTRY_CODES.map((iso2, index) => ejson({ _id: new ObjectId(countryId(index)), iso2, name: iso2, timezone: "UTC" }));

/** A set document as Mongoose writes one; `widgets` is left out when undefined. */
function setDoc(idHex: string, key: string, widgets: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const document: Record<string, unknown> = { _id: new ObjectId(idHex), key, market: key };
  if (widgets !== undefined) document.widgets = widgets;
  return ejson({ ...document, createdAt: CREATED, updatedAt: CREATED, __v: new Int32(0), ...extra });
}

const APPEARANCE = { size: 64, shape: "circle", corner: "bottom-right" };
/** The TH set of the order cases: stored order, a disabled row and an expired row. */
const P10 = [
  {
    widget_id: "fw-low",
    appearance: APPEARANCE,
    enabled: true,
    priority: 10,
    label: "Low",
    image_static_url: `${STATIC}low.webp`,
    image_animated_url: null,
    motion: "none",
    link_kind: "app",
    link: "quest",
    starts_at: START,
    ends_at: END,
  },
  {
    widget_id: "fw-high",
    appearance: APPEARANCE,
    enabled: false,
    priority: 90,
    label: "High",
    image_static_url: `${STATIC}high.webp`,
    image_animated_url: `${ANIMATED}high.webp`,
    motion: "pulse",
    link_kind: "external",
    link: "https://example.com/high",
    starts_at: START,
    ends_at: END,
  },
  {
    widget_id: "fw-mid",
    appearance: APPEARANCE,
    enabled: true,
    priority: 50,
    label: "Mid",
    image_static_url: `${STATIC}mid.webp`,
    image_animated_url: null,
    motion: "wiggle",
    link_kind: "app",
    link: "wallet",
    starts_at: new Date("2026-09-01T00:00:00.000Z"),
    ends_at: new Date("2026-09-08T00:00:00.000Z"),
  },
];

const VN_WIDGET = {
  widget_id: "fw-vn",
  appearance: null,
  enabled: true,
  priority: 5,
  label: "VN",
  image_static_url: `${STATIC}vn.webp`,
  image_animated_url: null,
  motion: "none",
  link_kind: "app",
  link: "wallet",
  starts_at: START,
  ends_at: END,
};

const SETS_BASIC = [
  setDoc("64f0c0ffee0000000000b001", "TH", P10),
  setDoc("64f0c0ffee0000000000b002", "VN", [VN_WIDGET]),
  setDoc("64f0c0ffee0000000000b003", "MY", []),
];

const SHAPE_WIDGET = (widgetId: string, priority: number) => ({
  widget_id: widgetId,
  appearance: APPEARANCE,
  enabled: true,
  priority,
  label: widgetId,
  image_static_url: `${STATIC}${widgetId}.webp`,
  image_animated_url: null,
  motion: "bob",
  link_kind: "app",
  link: "quest",
  starts_at: START,
  ends_at: END,
});

/** TH, hand-edited: every shape of §4 the bridge keeps as a row, a value or as bytes. */
const SHAPES_TH = [
  "text",
  5,
  { widget_id: 7, priority: 2.5 },
  { widget_id: "  padded  ", priority: Long.fromNumber(10) },
  { widget_id: "sym-label", label: new BSONSymbol("Songkran") },
  { widget_id: "spin-motion", motion: "spin" },
  { widget_id: "deeplink-row", link_kind: "deeplink", link: "  quest  " },
  { widget_id: "enabled-string", enabled: "true" },
  { widget_id: "animated-empty", image_animated_url: "" },
  { widget_id: "offset-start", starts_at: "2026-10-01T07:00:00+07:00" },
  { widget_id: "bad-end", ends_at: "2026-02-30T00:00:00Z", appearance: { size: 50, shape: "circle", corner: "bottom-right" } },
  { widget_id: "ordered-appearance", appearance: { corner: "bottom-right", size: 64, shape: "circle" } },
  { $ref: "x", $id: 1, widget_id: "dbref" },
  { widget_id: "fw-dup", label: "first copy" },
  { widget_id: "fw-dup", label: "second copy" },
  { widget_id: "year-zero", starts_at: new Date(-62167219200000), ends_at: new Date(-62167219200000) },
  { widget_id: "year-20000", starts_at: new Date(Date.UTC(20000, 0, 1)), ends_at: new Date(Date.UTC(20000, 0, 1)) },
];

const SETS_SHAPES = [
  setDoc("64f0c0ffee0000000000b011", "TH", SHAPES_TH),
  setDoc("64f0c0ffee0000000000b012", "ID", [
    SHAPE_WIDGET("fw-id-1", 1),
    SHAPE_WIDGET("fw-id-2", 2),
    SHAPE_WIDGET("fw-id-dup", 3),
    SHAPE_WIDGET("fw-id-dup", 4),
    SHAPE_WIDGET("fw-id-5", 5),
  ]),
  setDoc("64f0c0ffee0000000000b013", "PH", null),
  setDoc("64f0c0ffee0000000000b014", "LA", undefined),
  setDoc("64f0c0ffee0000000000b015", "SG", "oops"),
  setDoc("64f0c0ffee0000000000b016", "MM", {}),
];

/** The sets and registry of §9.1's seeds; each scenario overrides what its seed changes. */
type Collections = Readonly<Record<string, readonly unknown[]>>;
const BASE: Collections = {
  useradmins: USERS,
  admin_roles: ROLES,
  admin_regions: [SEA],
  countries: COUNTRIES,
  floating_widget_sets: SETS_BASIC,
};

const hq = signedAs(HQ);
const sea = signedAs(SEA_ACCOUNTANT);
const TH = "/admin/floating-widget/TH";

// Group A: the guards, the token and the role checks, all on sets-basic.
const GUARDS: GoldenSuiteRequest[] = [
  { method: "GET", path: TH }, // no Authorization header
  { method: "GET", path: TH, auth: signedAs(HQ, { secret: "other" }) }, // a bad signature
  { method: "GET", path: TH, auth: signedAs(NO_ROW) }, // a token for an id with no row
  { method: "GET", path: TH, auth: signedAs(HQ) }, // hq-viewer
  { method: "GET", path: "/admin/floating-widget/VN", auth: signedAs(CUSTOM_BANNER) }, // custom-banner, VN
  { method: "GET", path: TH, auth: signedAs(CUSTOM_BANNER) }, // custom-banner, TH: out of scope
  { method: "GET", path: TH, auth: signedAs(CUSTOM_NOBANNER) }, // custom-nobanner: RolesGuard
  { method: "GET", path: TH, auth: signedAs(GHOST) }, // ghost-role: RolesGuard
  { method: "GET", path: TH, auth: signedAs(NULL_ROLE) }, // null role, TH
  { method: "GET", path: "/admin/floating-widget/VN", auth: signedAs(NULL_ROLE) }, // null role, VN: out of scope
];

// Group B: twelve identities against five markets.
const SCOPE_IDENTITIES: Array<[string, string]> = [
  [HQ, "hq-viewer"],
  [SUPERADMIN, "superadmin-noscope"],
  [NULL_SCOPE, "viewer-null-scope"],
  [UNKNOWN_KIND, "viewer-unknown-kind"],
  [MISCASED_KIND, "viewer-miscased-kind"],
  [STRING_SCOPE, "viewer-string-scope"],
  [VN_SUPPORT, "vn-support"],
  [NORM_EDITOR, "norm-editor"],
  [SEA_ACCOUNTANT, "sea-accountant"],
  [NOWHERE, "nowhere-viewer"],
  [EMPTY, "empty-viewer"],
  [GLOBAL, "global-viewer"],
];
const SCOPE_MARKETS = ["TH", "VN", "SG", "ZZ", "THA"];
const SCOPE: GoldenSuiteRequest[] = SCOPE_IDENTITIES.flatMap(([idHex]) =>
  SCOPE_MARKETS.map((market) => ({ method: "GET", path: `/admin/floating-widget/${market}`, auth: signedAs(idHex) })),
);

// Group C: the path, the query and the HTTP behaviour, as hq-viewer.
const OFFSET = GUARDS.length + SCOPE.length;
const PATHS: GoldenSuiteRequest[] = [];
/** Appends one request and returns its exchange index. */
function push(request: GoldenSuiteRequest): number {
  PATHS.push(request);
  return OFFSET + PATHS.length - 1;
}
push({ method: "GET", path: "/admin/floating-widget/th", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/%20vN%20", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/VN/", auth: hq });
push({ method: "GET", path: "/ADMIN/FLOATING-WIDGET/vn", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/T%48", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/%EF%AC%86", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/US", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/UK", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/media", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/T%2FH", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/%20", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/%E0", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/%E0" });
push({ method: "GET", path: "/admin/floating-widget/TH//", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/TH?market=VN&token=abc", auth: hq });
push({ method: "GET", path: "/admin/floating-widget/ZZ?token=abc&x", auth: hq });
push({ method: "HEAD", path: TH, auth: hq });
const TAGGED = push({ method: "GET", path: TH, auth: hq });
push({ method: "GET", path: TH, auth: hq, headers: { "if-none-match": `{{etag:${TAGGED}}}` } });
push({ method: "GET", path: TH, auth: hq, headers: { "if-none-match": `{{etag:${TAGGED}}}`, "cache-control": "no-cache" } });
push({ method: "GET", path: TH, auth: hq, headers: { origin: ORIGIN_STAGING } });
push({ method: "GET", path: TH, auth: hq, headers: { origin: ORIGIN_EVIL } });

const SCENARIOS: GoldenSuite["scenarios"] = [
  {
    name: "sets-basic: guards, scope and path cases (groups A, B and C)",
    now: NOW,
    collections: BASE,
    requests: [...GUARDS, ...SCOPE, ...PATHS],
  },
  {
    name: "sets-shapes: hand-edited rows, and set shapes that answer no rows (group D)",
    now: NOW,
    collections: { ...BASE, floating_widget_sets: SETS_SHAPES },
    requests: [
      { method: "GET", path: TH, auth: hq },
      { method: "GET", path: "/admin/floating-widget/ID", auth: hq },
      { method: "GET", path: "/admin/floating-widget/PH", auth: hq },
      { method: "GET", path: "/admin/floating-widget/LA", auth: hq },
      { method: "GET", path: "/admin/floating-widget/SG", auth: hq },
      { method: "GET", path: "/admin/floating-widget/MM", auth: hq },
    ],
  },
  {
    name: "sets-null-element: a null element refuses the whole read (group D)",
    now: NOW,
    collections: { ...BASE, floating_widget_sets: [setDoc("64f0c0ffee0000000000b021", "TH", [P10[0], null])] },
    requests: [{ method: "GET", path: TH, auth: hq }],
  },
  {
    name: "sets-refused-extra: an invalid regex beside the widgets (group D)",
    now: NOW,
    collections: { ...BASE, floating_widget_sets: [setDoc("64f0c0ffee0000000000b031", "TH", P10, { notes: new BSONRegExp("(", "") })] },
    requests: [{ method: "GET", path: TH, auth: hq }],
  },
  {
    name: "boot: no sets at all (group D)",
    now: NOW,
    collections: { ...BASE, floating_widget_sets: [] },
    requests: [{ method: "GET", path: TH, auth: hq }],
  },
  {
    name: "registry-empty: no country rows, so the seed decides (group E)",
    now: NOW,
    collections: { ...BASE, countries: [] },
    requests: [
      { method: "GET", path: TH, auth: hq },
      { method: "GET", path: "/admin/floating-widget/US", auth: hq },
      { method: "GET", path: "/admin/floating-widget/MM", auth: hq },
    ],
  },
  {
    name: "registry-no-th: only VN is a country row (group E)",
    now: NOW,
    collections: { ...BASE, countries: [COUNTRIES[COUNTRY_CODES.indexOf("VN")]] },
    requests: [
      { method: "GET", path: TH, auth: hq },
      { method: "GET", path: "/admin/floating-widget/VN", auth: hq },
    ],
  },
  {
    // KH keeps its row's _id but holds a name the driver refuses, rather than a second KH row.
    name: "registry-refused: a country name the driver refuses (group E)",
    now: NOW,
    collections: {
      ...BASE,
      countries: COUNTRY_CODES.map((iso2, index) =>
        iso2 === "KH"
          ? ejson({ _id: new ObjectId(countryId(index)), iso2, name: new BSONRegExp("(", ""), timezone: "UTC" })
          : COUNTRIES[index],
      ),
    },
    requests: [
      { method: "GET", path: TH, auth: hq },
      { method: "GET", path: "/admin/floating-widget/THA", auth: hq },
    ],
  },
  {
    name: "regions-edited: the sea region holds SG only (group F)",
    now: NOW,
    collections: { ...BASE, admin_regions: [ejson({ _id: new ObjectId(SEA_ID), slug: "sea", label: "Southeast Asia", countryCodes: ["SG"] })] },
    requests: [
      { method: "GET", path: TH, auth: sea },
      { method: "GET", path: "/admin/floating-widget/SG", auth: sea },
    ],
  },
  {
    name: "regions-empty: no region rows, so the compiled sea decides (group F)",
    now: NOW,
    collections: { ...BASE, admin_regions: [] },
    requests: [
      { method: "GET", path: TH, auth: sea },
      { method: "GET", path: "/admin/floating-widget/SG", auth: sea },
    ],
  },
  {
    name: "regions-broken: a region row with no countryCodes (group F)",
    now: NOW,
    collections: { ...BASE, admin_regions: [SEA, ejson({ _id: new ObjectId(APAC_ID), slug: "apac", label: "APAC" })] },
    requests: [
      { method: "GET", path: TH, auth: hq },
      { method: "GET", path: "/admin/floating-widget/THA", auth: hq },
      { method: "GET", path: TH, auth: sea },
    ],
  },
];

const suite: GoldenSuite = {
  op: "GET /admin/floating-widget/{market}",
  scenarios: SCENARIOS,
};

export default suite;
