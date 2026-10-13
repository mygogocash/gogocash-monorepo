// What the golden recording of GET /admin/app-chrome asks Nest (W1 S2 op 3,
// manifest registration_index 285). Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/app-chrome.suite.ts --out apps/admin-api/test/golden/app-chrome.golden.json
// Each scenario stores the documents themselves: Nest reads market_app_chrome in
// natural order and the registry through CountriesService.list(). The viewer
// and the other identities each have their own useradmins document.
import { BSONSymbol, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";

import type { GoldenSuite } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs } from "./kit.ts";

const NOW = "2026-10-01T03:04:05.678Z";

/** An admin's id, 64f0c0ffee0000000000a0NN, with NN the identity's position in the plan's list. */
const adminId = (nn: number): string => `64f0c0ffee0000000000a0${String(nn).padStart(2, "0")}`;
/** The default viewer: every data scenario, every R-case and the S-cases' base. */
const VIEWER = adminId(1);
/** No useradmins document has this id (A4). */
const NO_ROW = adminId(2);
/** The production admin origin, on Nest's CORS allowlist (apps/api/src/main.ts:119), so a 200 carries the CORS headers. */
const ADMIN_ORIGIN = "https://admin.gogocash.co";

const T0 = new Date("2026-09-01T00:00:00.000Z");
const T1 = new Date("2026-09-28T00:00:00.000Z");
const T2 = new Date(NOW);
/** What a row gets for updated_at and updated_by when it sets neither (the plan's U). */
const STAMP = { updated_at: T2, updated_by: VIEWER };

const hex4 = (i: number): string => i.toString(16).padStart(4, "0");

/** A countries document as the seed writes one (the plan's country(i, iso2, name, timezone)). */
function countryDoc(i: number, iso2: unknown, name = "Country", timezone = "UTC"): Record<string, unknown> {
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

/** A market_app_chrome row (the plan's r(i, market, slot, destination, extra)). */
function chromeDoc(i: number, market: unknown, slot: unknown, destination: unknown, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { _id: new ObjectId(`66f0c0de00000000000a${hex4(i)}`), market, slot, destination, ...fields };
}

/** countryDoc(1, ...) with its iso2 key removed. */
function countryWithoutIso2(): Record<string, unknown> {
  const doc = countryDoc(1, "XX");
  delete doc.iso2;
  return ejson(doc);
}

/** The default viewer's useradmins document: role viewer, session_version 0. */
const viewerDocs = (): Record<string, unknown>[] => [adminDocument(VIEWER, { role: "viewer" })];

/** F1's registry: five countries, in load order. */
const REGISTRY_F1 = (): Record<string, unknown>[] => [
  ejson(countryDoc(1, "VN", "Vietnam", "Asia/Ho_Chi_Minh")),
  ejson(countryDoc(2, "TH", "Thailand", "Asia/Bangkok")),
  ejson(countryDoc(3, "PH", "Philippines", "Asia/Manila")),
  ejson(countryDoc(4, "LA", "Laos", "Asia/Vientiane")),
  ejson(countryDoc(5, "SG", "Singapore", "Asia/Singapore")),
];

/** F3's chrome rows: the realistic set. */
const CHROME_F3 = (): Record<string, unknown>[] => [
  ejson(chromeDoc(1, "VN", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" })),
  ejson(chromeDoc(2, "PH", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" })),
  ejson(chromeDoc(3, "TH", "feature.spend", "live", { badge: "beta", ...STAMP })),
  ejson(chromeDoc(4, "TH", "mobile.density", "3", { badge: "none", ...STAMP })),
  ejson(chromeDoc(5, "TH", "customer.shell", "v2", { badge: "none", ...STAMP })),
  ejson(chromeDoc(6, "VN", "feature.quest", "hidden", { badge: "none", ...STAMP })),
  ejson(chromeDoc(7, "SG", "feature.golink", "coming_soon", { badge: "beta", ...STAMP })),
  ejson(chromeDoc(8, "JP", "bottom_nav_4", "hidden", { badge: "none", ...STAMP })),
];

/** The viewer's token: a web-channel admin access token for the default viewer. */
const VIEWER_AUTH = signedAs(VIEWER, { role: "viewer" });

const suite: GoldenSuite = {
  op: "GET /admin/app-chrome",
  scenarios: [
    {
      name: "D.F0: no registry rows and no chrome rows (the seed registry, an empty view)",
      now: NOW,
      collections: { useradmins: viewerDocs() },
      requests: [{ method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }], // D.F0
    },
    {
      name: "D.F1: the registry alone, sorted by iso2 in byte order",
      now: NOW,
      collections: { useradmins: viewerDocs(), countries: REGISTRY_F1() },
      requests: [{ method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }], // D.F1
    },
    {
      name: "D.F2: chrome rows with no registry, a market outside it and a padded one",
      now: NOW,
      collections: {
        useradmins: viewerDocs(),
        market_app_chrome: [
          ejson(chromeDoc(1, "jp", "bottom_nav_4", "hidden", STAMP)),
          ejson(chromeDoc(2, " KR ", "feature.quest", "hidden", STAMP)),
        ],
      },
      requests: [{ method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }], // D.F2
    },
    {
      name: "D.F5: order-sensitive markets and destinations (a padded, a lower-case and a repeated market)",
      now: NOW,
      collections: {
        useradmins: viewerDocs(),
        countries: [ejson(countryDoc(1, "TH", "Thailand", "Asia/Bangkok")), ejson(countryDoc(2, "VN", "Vietnam", "Asia/Ho_Chi_Minh"))],
        market_app_chrome: [
          ejson(chromeDoc(1, "th", "bottom_nav_4", "favorites", STAMP)),
          ejson(chromeDoc(2, " TH ", "bottom_nav_4", "hidden", STAMP)),
          ejson(chromeDoc(3, "KR", "bottom_nav_4", "favorites", STAMP)),
          ejson(chromeDoc(4, "jp", "bottom_nav_4", "favorites", STAMP)),
          ejson(chromeDoc(5, "Th", "feature.quest", "hidden", STAMP)),
          ejson(chromeDoc(6, "TH", "feature.quest", "live", STAMP)),
        ],
      },
      requests: [{ method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }], // D.F5
    },
    {
      name: "D.F6: registry byte order, a null iso2 sorted first, and an integer-like iso2",
      now: NOW,
      collections: {
        useradmins: viewerDocs(),
        countries: [ejson(countryDoc(1, "vn")), ejson(countryDoc(2, "ZZ")), ejson(countryDoc(3, null)), ejson(countryDoc(4, "12"))],
        market_app_chrome: [ejson(chromeDoc(1, "VN", "bottom_nav_4", "hidden", STAMP))],
      },
      requests: [{ method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }], // D.F6
    },
    {
      name: "D.F6b: a registry document with no iso2 (printed as undefined, sorted first)",
      now: NOW,
      collections: {
        useradmins: viewerDocs(),
        countries: [countryWithoutIso2(), ejson(countryDoc(2, "TH", "Thailand", "Asia/Bangkok"))],
      },
      requests: [{ method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }], // D.F6b
    },
    {
      name: "D.F7: BSON types in chrome rows (Int32, Double, Long, Decimal128, symbols, dates, null and a dotted name)",
      now: NOW,
      collections: {
        useradmins: viewerDocs(),
        countries: [ejson(countryDoc(1, "TH", "Thailand", "Asia/Bangkok")), ejson(countryDoc(2, "VN", "Vietnam", "Asia/Ho_Chi_Minh"))],
        market_app_chrome: [
          ejson(chromeDoc(1, "TH", "mobile.density", new Int32(3), STAMP)),
          ejson(chromeDoc(2, "VN", "mobile.density", new Double(5), { updated_at: new Date(-1), updated_by: VIEWER })),
          ejson(chromeDoc(3, "PH", "mobile.density", new Long(3), { updated_at: new Date(-65322892800000), updated_by: VIEWER })),
          ejson(
            chromeDoc(4, new BSONSymbol("vn"), "feature.quest", "live", {
              badge: new BSONSymbol("beta"),
              updated_at: "2026-10-01",
              updated_by: new Int32(7),
            }),
          ),
          ejson(chromeDoc(5, "LA", "feature.gogopass", "live", { badge: "BETA", updated_by: VIEWER })),
          ejson(chromeDoc(6, "SG", "customer.shell", "v2", { updated_at: new Date(Date.UTC(10000, 0, 1)), updated_by: null })),
          ejson(chromeDoc(7, "ID", "mobile.density", new Decimal128("3"), STAMP)),
          ejson(chromeDoc(8, new Int32(5), "bottom_nav_4", "hidden", STAMP)),
          ejson(chromeDoc(9, "ID", "Bottom_nav_4", "hidden", STAMP)),
          ejson(chromeDoc(10, "MM", "bottom_nav_4", "Hidden", STAMP)),
          ejson(chromeDoc(11, "MY", "mobile.density", new Int32(3), { "dotted.name": new Int32(1), ...STAMP })),
          ejson(chromeDoc(12, "KH", "feature.spend", "live", { badge: "beta", updated_at: T2, updated_by: new BSONSymbol("ops") })),
        ],
      },
      requests: [{ method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }], // D.F7
    },
    {
      name: "F3: the realistic set, with every HTTP, auth and scope case the view answers",
      now: NOW,
      collections: {
        useradmins: [
          adminDocument(VIEWER, { role: "viewer" }),
          adminDocument(adminId(5), { role: "viewer", session_version: 1 }),
          adminDocument(adminId(6), { role: "superadmin" }),
          adminDocument(adminId(7), { role: "accountant" }),
          adminDocument(adminId(8)),
          adminDocument(adminId(9), { role: null }),
          adminDocument(adminId(10), { role: "" }),
          adminDocument(adminId(11), { role: "ghost-role" }),
          adminDocument(adminId(12), { role: "matrix_custom_role" }),
          adminDocument(adminId(21), { role: "viewer", scope: { kind: "hq" } }),
          adminDocument(adminId(22), { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }),
          adminDocument(adminId(23), { role: "viewer", scope: { kind: "country", countryCodes: [] } }),
          adminDocument(adminId(24), { role: "viewer", scope: { kind: "region", regionIds: ["sea"] } }),
          adminDocument(adminId(25), { role: "viewer", scope: { kind: "region", regionIds: ["empty"] } }),
          adminDocument(adminId(26), { role: "viewer", scope: {} }),
          adminDocument(adminId(27), { role: "viewer", scope: { kind: "galaxy" } }),
          adminDocument(adminId(28), { role: "viewer", scope: null }),
        ],
        countries: REGISTRY_F1(),
        market_app_chrome: CHROME_F3(),
        admin_roles: [
          ejson({
            _id: new ObjectId("66f0c0de00000000000b0001"),
            roleId: "matrix_custom_role",
            label: "Matrix custom",
            system: false,
            permissions: ["banner:view", "banner:manage", "brands:manage"],
          }),
        ],
        admin_regions: [
          ejson({ _id: new ObjectId("66f0c0de00000000000d0001"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] }),
          ejson({ _id: new ObjectId("66f0c0de00000000000d0002"), slug: "empty", label: "Empty", countryCodes: [] }),
        ],
      },
      requests: [
        // Exchange 0 is R1; R3 revalidates it.
        { method: "GET", path: "/admin/app-chrome", auth: VIEWER_AUTH }, // R1
        { method: "HEAD", path: "/admin/app-chrome", auth: VIEWER_AUTH }, // R2
        { method: "GET", path: "/admin/app-chrome", headers: { "if-none-match": "{{etag:0}}" }, auth: VIEWER_AUTH }, // R3
        { method: "GET", path: "/admin/app-chrome", headers: { "if-none-match": 'W/"1-x"' }, auth: VIEWER_AUTH }, // R3b
        { method: "GET", path: "/admin/app-chrome?market=TH&x=1", auth: VIEWER_AUTH }, // R4
        { method: "GET", path: "/ADMIN/APP-CHROME/", auth: VIEWER_AUTH }, // R5
        { method: "GET", path: "/admin/app-chrome", headers: { origin: ADMIN_ORIGIN }, auth: VIEWER_AUTH }, // R6
        { method: "GET", path: "/admin/app%2Dchrome", auth: VIEWER_AUTH }, // R7
        { method: "GET", path: "/admin/app-chrome" }, // A1
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(VIEWER, { secret: "other" }) }, // A2
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(VIEWER, { issuedSecondsAgo: 901 }) }, // A3
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(NO_ROW) }, // A4
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(5)) }, // A5
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(6), { role: "superadmin" }) }, // A6
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(7), { role: "accountant" }) }, // A7
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(8)) }, // A8
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(9)) }, // A9
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(10), { role: "" }) }, // A10
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(11), { role: "ghost-role" }) }, // A11
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(12), { role: "matrix_custom_role" }) }, // A12
        { method: "GET", path: "/admin/app-chrome?market=TH&x=1" }, // A16
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(21), { role: "viewer" }) }, // S1
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(22), { role: "viewer" }) }, // S2
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(23), { role: "viewer" }) }, // S3
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(24), { role: "viewer" }) }, // S4
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(25), { role: "viewer" }) }, // S5
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(26), { role: "viewer" }) }, // S6
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(27), { role: "viewer" }) }, // S7
        { method: "GET", path: "/admin/app-chrome", auth: signedAs(adminId(28), { role: "viewer" }) }, // S8
      ],
    },
  ],
};

export default suite;
