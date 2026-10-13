// What the golden recording of GET /admin/flash-sales asks Nest (packages/api-contract-golden,
// README "Recording"; W1 S2 op 11). Its 55 requests are the cases G01-G55 of the op 11 plan
// (section 9.2), over the identities of section 9.1, the region sets R0-R4, and the campaign sets
// F-ORDER, F-EMPTY, F-LIMIT, F-LIMIT+ and F-SHAPES. Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/flash-sales.suite.ts --out apps/admin-api/test/golden/flash-sales.golden.json
import { BSONSymbol, Int32, ObjectId } from "mongodb";

import type { GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const HOUR = 3_600_000;
const ADMIN_ORIGIN = "https://admin.gogocash.co";
const EVIL_ORIGIN = "https://evil.example";
const BY = "64f0c0ffee0000000000b002";
const REMOVE = Symbol("remove");

/** The identities of section 9.1: `64f0c0ffee0000000000b001` to `…b00f`. */
const WHO = {
  viewer: "64f0c0ffee0000000000b001",
  super: "64f0c0ffee0000000000b002",
  editor: "64f0c0ffee0000000000b003",
  customOk: "64f0c0ffee0000000000b004",
  customNo: "64f0c0ffee0000000000b005",
  ghost: "64f0c0ffee0000000000b006",
  th: "64f0c0ffee0000000000b007",
  mixed: "64f0c0ffee0000000000b008",
  empty: "64f0c0ffee0000000000b009",
  nocodes: "64f0c0ffee0000000000b00a",
  sea: "64f0c0ffee0000000000b00b",
  regions: "64f0c0ffee0000000000b00c",
  regionUnknown: "64f0c0ffee0000000000b00d",
  kindUnknown: "64f0c0ffee0000000000b00e",
  scopeNull: "64f0c0ffee0000000000b00f",
} as const;

/** A 24-digit id: the prefix, zeros, then the suffix. */
const hexId = (prefix: string, suffix: string) => prefix + "0".repeat(24 - prefix.length - suffix.length) + suffix;

const IDENTITIES = [
  adminDocument(WHO.viewer, { role: "viewer" }),
  adminDocument(WHO.super, { role: "superadmin", scope: { kind: "hq" } }),
  adminDocument(WHO.editor, { role: "editor", scope: { kind: "hq" } }),
  adminDocument(WHO.customOk, { role: "banner-reader", scope: { kind: "hq" } }),
  adminDocument(WHO.customNo, { role: "dash-reader", scope: { kind: "hq" } }),
  adminDocument(WHO.ghost, { role: "ghost-role", scope: { kind: "hq" } }),
  adminDocument(WHO.th, { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }),
  adminDocument(WHO.mixed, { role: "viewer", scope: { kind: "country", countryCodes: ["th", "Singapore", "TH", 5] } }),
  adminDocument(WHO.empty, { role: "viewer", scope: { kind: "country", countryCodes: [] } }),
  adminDocument(WHO.nocodes, { role: "viewer", scope: { kind: "country" } }),
  adminDocument(WHO.sea, { role: "viewer", scope: { kind: "region", regionIds: ["sea"] } }),
  adminDocument(WHO.regions, { role: "viewer", scope: { kind: "region", regionIds: ["th-only", " vn-only "] } }),
  adminDocument(WHO.regionUnknown, { role: "viewer", scope: { kind: "region", regionIds: ["nope"] } }),
  adminDocument(WHO.kindUnknown, { role: "viewer", scope: { kind: "planet", countryCodes: ["TH"] } }),
  adminDocument(WHO.scopeNull, { role: "viewer", scope: null }),
];

/** The two custom roles of section 9.1, as the admin_roles rows Mongoose writes them. */
const ROLE_TIMES = { createdAt: new Date("2026-09-01T00:00:00.000Z"), updatedAt: new Date("2026-09-01T00:00:00.000Z"), __v: new Int32(0) };
const ROLES = [
  ejson({ _id: new ObjectId("67f0c0ffee0000000000c004"), roleId: "banner-reader", label: "Banner reader", system: false, permissions: ["banner:view"], ...ROLE_TIMES }),
  ejson({ _id: new ObjectId("67f0c0ffee0000000000c005"), roleId: "dash-reader", label: "Dash reader", system: false, permissions: ["dashboard:view"], ...ROLE_TIMES }),
];

/** admin_regions rows (section 9.1: Nest's boot seed is replaced, so the bytes are fixed). */
const REGION_TIMES = { createdAt: new Date("2026-09-01T00:00:00.000Z"), updatedAt: new Date("2026-09-01T00:00:00.000Z"), __v: new Int32(0) };
const SEA = ejson({ _id: new ObjectId("66f000000000000000000101"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"], ...REGION_TIMES });
const TH_ONLY = ejson({ _id: new ObjectId("66f000000000000000000102"), slug: "th-only", label: "TH only", countryCodes: ["TH"], ...REGION_TIMES });
const VN_ONLY = ejson({ _id: new ObjectId("66f000000000000000000103"), slug: "vn-only", label: "VN only", countryCodes: ["vn"], ...REGION_TIMES });
const BROKEN = ejson({ _id: new ObjectId("66f000000000000000000104"), slug: "broken", label: "Broken", ...REGION_TIMES });
const R0 = [SEA];
const R1 = [SEA, TH_ONLY, VN_ONLY];
const R2: unknown[] = [];
const R3 = [ejson({ _id: new ObjectId("66f000000000000000000101"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH"], ...REGION_TIMES })];
const R4 = [SEA, BROKEN];

/** The campaign fields Mongoose writes beside the document's own (section 9.1). */
const CAMPAIGN_TIMES = {
  created_by: new ObjectId(BY),
  updated_by: new ObjectId(BY),
  createdAt: new Date("2026-09-20T00:00:00.000Z"),
  updatedAt: new Date("2026-09-21T00:00:00.000Z"),
  __v: new Int32(0),
};

/** A campaign with `items: []` and ends_at three hours after its start, unless `fields` says otherwise. */
function row(id: string, fields: { readonly starts_at: Date } & Record<string, unknown>): Record<string, unknown> {
  return ejson({
    _id: new ObjectId(id),
    items: [],
    ends_at: new Date(fields.starts_at.getTime() + 3 * HOUR),
    ...CAMPAIGN_TIMES,
    ...fields,
  });
}

const CUSTOM = {
  dark: { accent: "#FF7A82", background: "#000000", text: "#FFFFFF" },
  preset: "custom",
  light: { accent: "#B71938", background: "#FFFFFF", text: "#000000" },
};

const orderId = (nn: string) => hexId("65f0", nn);
const at = (iso: string) => new Date(iso);

/** F-ORDER (section 9.1): ten campaigns; the two ties at 2026-10-05 10:00 are ordered by _id. */
const F_ORDER: Record<string, unknown>[] = [
  row(orderId("01"), { market: "TH", title: "TH early", subtitle: "Early deals", starts_at: at("2026-10-01T02:00:00.000Z"), enabled: true }),
  row(orderId("02"), { market: "TH", title: "TH tie low", subtitle: null, starts_at: at("2026-10-05T10:00:00.000Z"), enabled: false, appearance: { preset: "coral" } }),
  row(orderId("03"), {
    market: "TH",
    title: "TH tie high",
    subtitle: null,
    starts_at: at("2026-10-05T10:00:00.000Z"),
    enabled: true,
    items: [{ kind: "offer", ref_id: new ObjectId("64b000000000000000000001"), position: 0 }],
  }),
  row(orderId("04"), { market: "SG", title: "SG", subtitle: null, starts_at: at("2026-10-06T00:00:00.000Z"), enabled: true }),
  row(orderId("05"), { market: "VN", title: "VN", subtitle: null, starts_at: at("2026-09-01T00:00:00.000Z"), enabled: false }),
  row(orderId("06"), { market: "TH", title: "TH future custom", subtitle: "Soon", starts_at: at("2026-12-01T00:00:00.000Z"), enabled: true, appearance: CUSTOM }),
  row(orderId("07"), { market: "th", title: "lower th", subtitle: null, starts_at: at("2026-10-03T00:00:00.000Z"), enabled: true }),
  row(orderId("08"), { market: "PH", title: "PH ended", subtitle: null, starts_at: at("2025-01-01T00:00:00.000Z"), enabled: false }),
  row(orderId("09"), { market: "LA", title: "LA", subtitle: null, starts_at: at("2026-10-02T00:00:00.000Z"), enabled: true }),
  row(orderId("0a"), { market: "SS", title: "SS", subtitle: null, starts_at: at("2026-10-04T00:00:00.000Z"), enabled: false }),
];

/** F-SHAPES (section 9.1): one base row, each edit one stored shape; the day of November is the decimal value of NN. */
const SHAPE_BASE = (nn: string): Record<string, unknown> => {
  const day = parseInt(nn, 16);
  return {
    _id: new ObjectId(hexId("65f1", nn)),
    market: "TH",
    title: `s${nn}`,
    subtitle: "Sub",
    starts_at: new Date(Date.UTC(2026, 10, day, 0)),
    ends_at: new Date(Date.UTC(2026, 10, day, 3)),
    enabled: true,
    items: [],
    ...CAMPAIGN_TIMES,
  };
};

const FIVE_ITEMS = [
  { kind: "offer", ref_id: new ObjectId("64b000000000000000000001"), position: 2 },
  { kind: "coupon", ref_id: new ObjectId("64b000000000000000000002"), position: 0 },
  { kind: "offer", ref_id: "64B0000000000000000000AA", position: 1 },
  { ref_id: new ObjectId("64b000000000000000000003") },
  { kind: "offer", ref_id: "not-an-id", position: 1 },
];
const SYMBOL_ITEMS = [
  { kind: new BSONSymbol("offer"), position: null },
  { kind: 7, position: "1" },
  { kind: "coupon", position: true },
];

const SHAPE_EDITS: Readonly<Record<string, Record<string, unknown>>> = {
  "01": { title: "  Padded  ", subtitle: "  " },
  "02": { subtitle: "" },
  "03": { title: REMOVE, subtitle: REMOVE },
  "04": { appearance: null },
  "05": { appearance: { preset: "pink" } },
  "06": { appearance: { dark: CUSTOM.dark, preset: "custom", light: { accent: "#B71938", background: "#FFFFFF", text: "#EEEEEE" } } },
  "07": { items: FIVE_ITEMS },
  "08": { items: SYMBOL_ITEMS },
  "09": { items: REMOVE },
  "0a": { items: null },
  "0b": { items: "x" },
  "0c": { items: [null, 5] },
  "0d": { enabled: REMOVE, createdAt: REMOVE, updatedAt: "2026-01-01" },
  "0e": { market: new BSONSymbol("TH") },
  "0f": { market: ["SG", "TH"] },
  "10": { market: REMOVE },
  "11": { starts_at: REMOVE },
  "12": { starts_at: null },
  "13": { starts_at: new Date(-220_000_000_000_000) },
  "14": { starts_at: [new Date("2026-11-20T12:00:00.000Z"), new Date("2026-11-28T00:00:00.000Z")] },
  "15": { title: new BSONSymbol("Sym title") },
  "16": { ends_at: [new Date("2026-11-30T00:00:00.000Z")] },
  "17": { items: [{ ref_id: "65F1000000000000000000AB" }] },
};

const F_SHAPES: Record<string, unknown>[] = Object.keys(SHAPE_EDITS).map((nn) => {
  const doc = SHAPE_BASE(nn);
  for (const [field, value] of Object.entries(SHAPE_EDITS[nn] ?? {})) {
    if (value === REMOVE) delete doc[field];
    else doc[field] = value;
  }
  return ejson(doc);
});

/** F-LIMIT (section 9.1): 205 TH campaigns, starts 2026-01-01 plus i hours; F-LIMIT+ adds one with no start and one before 4713 BC. */
const F_LIMIT: Record<string, unknown>[] = Array.from({ length: 205 }, (_, i) =>
  row(hexId("65f2", i.toString(16).padStart(3, "0")), {
    market: "TH",
    title: `L${i}`,
    subtitle: null,
    starts_at: new Date(Date.UTC(2026, 0, 1) + i * HOUR),
    enabled: false,
  }),
);
const F_LIMIT_PLUS: Record<string, unknown>[] = [
  ...F_LIMIT,
  ejson({ _id: new ObjectId(hexId("65f2", "3e8")), market: "TH", title: "L1000", subtitle: null, enabled: false, items: [], ...CAMPAIGN_TIMES }),
  row(hexId("65f2", "3e9"), { market: "TH", title: "L1001", subtitle: null, starts_at: new Date(-220_000_000_000_000), enabled: false }),
];

/** One request as the recorder sends it: the method, the target as sent, the case's own headers, and the admin it signs as. */
function request(method: string, path: string, who: string | null, headers?: Record<string, string>): GoldenSuiteRequest {
  return {
    method,
    path,
    ...(headers === undefined ? {} : { headers }),
    ...(who === null ? {} : { auth: signedAs(who) }),
  };
}
const GET = (path: string, who: string | null = WHO.viewer, headers?: Record<string, string>) => request("GET", path, who, headers);

const F = "/admin/flash-sales";

const suite: GoldenSuite = {
  op: "GET /admin/flash-sales",
  scenarios: [
    {
      name: "R0 + F-ORDER: no token, every role and scope, the market query, the 400s, HEAD, If-None-Match, CORS and the path's case",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R0, flash_sale_campaigns: F_ORDER },
      requests: [
        GET(F, null), // G01: 401 token not found
        GET(F, WHO.viewer), // G02: all, in order
        GET(F, WHO.super), // G03
        GET(F, WHO.editor), // G04
        GET(F, WHO.customOk), // G05: a custom role with banner:view
        GET(F, WHO.customNo), // G06: 403, the custom role without banner:view
        GET(F, WHO.ghost), // G07: 403, a role no row defines
        GET(F, WHO.th), // G08: TH order
        GET(F, WHO.mixed), // G09: TH and SG
        GET(F, WHO.empty), // G10: {campaigns: []}
        GET(F, WHO.nocodes), // G11: {campaigns: []}
        GET(F, WHO.sea), // G12: SEA order over R0
        GET(F, WHO.kindUnknown), // G17: an unknown scope kind is HQ
        GET(F, WHO.scopeNull), // G18: a null scope is HQ
        GET(`${F}?market=TH`, WHO.viewer), // G22
        GET(`${F}?market=th`, WHO.viewer), // G23
        GET(`${F}?market=%20th%20`, WHO.viewer), // G24
        GET(`${F}?market=`, WHO.viewer), // G25
        GET(`${F}?market=%20`, WHO.viewer), // G26
        GET(`${F}?market=T1`, WHO.viewer), // G27: 400
        GET(`${F}?market=THA`, WHO.viewer), // G28: 400
        GET(`${F}?market=ABCDEFGHI`, WHO.viewer), // G29: 400
        GET(`${F}?market=TH&market=SG`, WHO.viewer), // G30: 400
        GET(`${F}?zeta=1&5=x&alpha=2&market=T1`, WHO.viewer), // G31: 400, the unknown keys in Object.keys order
        GET(`${F}?toString=x`, WHO.viewer), // G32: an inherited name is dropped
        GET(`${F}?market=%C3%9F`, WHO.viewer), // G33: ß becomes SS
        GET(`${F}?market=VN`, WHO.viewer), // G34
        GET(`${F}?market=TH`, WHO.th), // G35
        GET(`${F}?market=SG`, WHO.th), // G36: out of scope, []
        GET(`${F}?market=T1`, WHO.th), // G37: 400
        GET(`${F}?market=TH`, WHO.empty), // G38: []
        GET(`${F}?market=T1`, WHO.empty), // G39: 400
        GET(`${F}?market=`, WHO.empty), // G40: []
        GET(`${F}?market=VN`, WHO.sea), // G41
        GET(`${F}?market=sg`, WHO.mixed), // G42
        request("HEAD", F, WHO.viewer), // G50
        GET(F, WHO.viewer, { "if-none-match": "*" }), // G51: 304
        GET(F, WHO.viewer, { origin: ADMIN_ORIGIN }), // G52: CORS on
        GET(F, WHO.viewer, { origin: EVIL_ORIGIN }), // G53: no CORS
        GET("/ADMIN/FLASH-SALES/", WHO.viewer), // G54: Express matching
        GET(`${F}?market=T1`, WHO.viewer, { origin: ADMIN_ORIGIN }), // G55: 400 with CORS and the redacted path
      ],
    },
    {
      name: "R1 + F-ORDER: a region scope over two named regions, and an unknown region",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R1, flash_sale_campaigns: F_ORDER },
      requests: [
        GET(F, WHO.regions), // G13: TH and VN
        GET(F, WHO.regionUnknown), // G14: []
      ],
    },
    {
      name: "R2 (no regions) + F-ORDER: a region scope falls back to the compiled SEA region",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R2, flash_sale_campaigns: F_ORDER },
      requests: [GET(F, WHO.sea)], // G15
    },
    {
      name: "R3 + F-ORDER: a region named sea that holds TH only",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R3, flash_sale_campaigns: F_ORDER },
      requests: [GET(F, WHO.sea)], // G16
    },
    {
      name: "R4 + F-ORDER: a region row with no countryCodes fails the scope read for every admin, HQ included",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R4, flash_sale_campaigns: F_ORDER },
      requests: [
        GET(F, WHO.viewer), // G19: 500
        GET(`${F}?extra=1`, WHO.viewer), // G20: 400, the pipe runs first
        GET(`${F}?market=T1`, WHO.viewer), // G21: 500, the scope runs before the service's 400
      ],
    },
    {
      name: "R0 + F-EMPTY: no campaigns",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R0, flash_sale_campaigns: [] },
      requests: [
        GET(F, WHO.viewer), // G43
        GET(`${F}?market=TH`, WHO.th), // G44
      ],
    },
    {
      name: "R0 + F-LIMIT: 205 campaigns, the 200 latest",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R0, flash_sale_campaigns: F_LIMIT },
      requests: [GET(F, WHO.viewer)], // G45
    },
    {
      name: "R0 + F-LIMIT+: the same 200, with a row that has no start and a row before 4713 BC",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R0, flash_sale_campaigns: F_LIMIT_PLUS },
      requests: [GET(F, WHO.viewer)], // G46
    },
    {
      name: "R0 + F-SHAPES: every stored shape the mapping must print (or 503 for), over HQ, a country scope and a market",
      now: NOW,
      collections: { useradmins: IDENTITIES, admin_roles: ROLES, admin_regions: R0, flash_sale_campaigns: F_SHAPES },
      requests: [
        GET(F, WHO.viewer), // G47
        GET(F, WHO.th), // G48: no 10, the market removed
        GET(`${F}?market=SG`, WHO.viewer), // G49: 0f only
      ],
    },
  ],
};

export default suite;
