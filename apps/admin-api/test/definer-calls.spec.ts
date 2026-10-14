// W1 S4a gap 12: the admin-api Worker sends only calls. Each of the eight W1
// S2 admin routes, served by createAdminApp with the Worker's own ROUTES over
// the D1 draft, runs the session snapshot and then only calls of the SECURITY
// DEFINER read functions (packages/db src/ddl/w1-reads.ts), never an inline
// statement, which admin_rw holds no grant to run. The fixtures reach every
// read: TH and a named market, the popup set's legacy key, the legacy and the
// market rail reads with an offer id lookup, and the three flash sale
// filters. Every value is synthetic.
import { Int32, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_SESSION_SNAPSHOT_QUERY } from "../../../packages/db/src/ddl/admin-session.ts";
import { W1_READS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { ROUTES } from "../src/app.ts";
import { bearer, callAdmin } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const NOW_MS = Date.parse("2026-10-01T03:04:05.678Z");
const AT = new Date(NOW_MS - 86_400_000);
const HQ_VIEWER = "66a0000000000000000053aa";
const TH_SG_VIEWER = "66a0000000000000000053bb";
/** An offer id a rail names and no offer has: the lookup runs and finds nothing, so the route answers 200. */
const UNKNOWN_OFFER = "64ab00000000000000000001";
const oid = (n: number) => new ObjectId(`65c00000000000000000${n.toString(16).padStart(4, "0")}`);

type ReadKey = keyof typeof W1_READS;

/** Each request, and the calls it sends after the snapshot, in order. */
const CASES: readonly { readonly name: string; readonly path: string; readonly sub: string; readonly calls: readonly ReadKey[] }[] = [
  { name: "countries", path: "/admin/countries", sub: HQ_VIEWER, calls: ["countriesList"] },
  {
    name: "app-open popups for TH: the registry, the TH set, then the legacy key set",
    path: "/admin/app-open-popups",
    sub: HQ_VIEWER,
    calls: ["countriesRegistry", "popupSetByMarket", "popupSetByKey"],
  },
  { name: "app-open popups for a named market", path: "/admin/app-open-popups?market=SG", sub: HQ_VIEWER, calls: ["countriesRegistry", "popupSetByMarket"] },
  { name: "auth provider availability", path: "/admin/auth-provider-availability", sub: HQ_VIEWER, calls: ["providerAvailabilityRows"] },
  { name: "auth provider availability for TH", path: "/admin/auth-provider-availability?market=TH", sub: HQ_VIEWER, calls: ["providerAvailabilityRows"] },
  { name: "app chrome: its rows, then the countries", path: "/admin/app-chrome", sub: HQ_VIEWER, calls: ["appChromeAdminRows", "countriesList"] },
  { name: "home layout for TH", path: "/admin/home-layout?market=TH", sub: HQ_VIEWER, calls: ["homeLayoutReadMarket"] },
  { name: "landing rails, HQ legacy, with an offer lookup", path: "/admin/landing-rails", sub: HQ_VIEWER, calls: ["landingRailsAll", "offersAnyId"] },
  { name: "landing rails for TH, with an offer lookup", path: "/admin/landing-rails?market=TH", sub: HQ_VIEWER, calls: ["landingRailsByMarket", "offersAnyId"] },
  { name: "flash sales, HQ with no market", path: "/admin/flash-sales", sub: HQ_VIEWER, calls: ["flashSaleCampaignsAll"] },
  { name: "flash sales for TH", path: "/admin/flash-sales?market=TH", sub: HQ_VIEWER, calls: ["flashSaleCampaignsMarket"] },
  { name: "flash sales, a TH and SG admin with no market", path: "/admin/flash-sales", sub: TH_SG_VIEWER, calls: ["flashSaleCampaignsMarkets"] },
  { name: "floating widget for TH", path: "/admin/floating-widget/TH", sub: HQ_VIEWER, calls: ["countriesRegisteredCodes", "floatingWidgetSetByKey"] },
  { name: "floating widget for SG", path: "/admin/floating-widget/SG", sub: HQ_VIEWER, calls: ["countriesRegisteredCodes", "floatingWidgetSetByKey"] },
];

let database: AdminDatabase;

/** An admin row, written as the bridge writes one. */
async function admin(id: string, fields: Record<string, unknown>): Promise<void> {
  await database.load("useradmins", {
    _id: new ObjectId(id),
    email: `${id}@example.test`,
    password: "synthetic-not-a-hash",
    username: id,
    session_version: new Int32(0),
    ...fields,
  });
}

beforeAll(async () => {
  database = await adminDatabase();
  await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
  await admin(TH_SG_VIEWER, { role: "viewer", scope: { kind: "country", countryCodes: ["TH", "SG"] } });
  const country = (n: number, iso2: string, name: string, timezone: string) => ({
    _id: oid(n),
    iso2,
    name,
    timezone,
    locale_ids: ["en"],
    payout_rails: [],
    fee_lane: "USD",
  });
  await database.load("countries", country(1, "TH", "Thailand", "Asia/Bangkok"), country(2, "SG", "Singapore", "Asia/Singapore"));
  await database.load("market_home_layout", { _id: oid(3), market: "TH", modules: [], updated_at: AT, updated_by: "ops" });
  await database.load("auth_provider_availability", { _id: oid(4), platform: "ios", provider: "apple", enabled: true });
  // No set is named TH, so the TH read falls back to the legacy key 'default'.
  await database.load("app_open_popup_sets", { _id: oid(5), key: "default", popups: [] }, { _id: oid(6), market: "SG", popups: [] });
  await database.load("floating_widget_sets", { _id: oid(7), key: "TH", widgets: [] }, { _id: oid(8), key: "SG", widgets: [] });
  await database.load("market_app_chrome", { _id: oid(9), market: "TH", slot: "bottom_nav_4", destination: "favorites", updated_at: AT, updated_by: "ops" });
  await database.load("flash_sale_campaigns", {
    _id: oid(10),
    market: "TH",
    title: "Synthetic sale",
    subtitle: null,
    enabled: true,
    items: [],
    starts_at: AT,
    ends_at: new Date(NOW_MS + 86_400_000),
    createdAt: AT,
    updatedAt: AT,
    __v: new Int32(0),
  });
  await database.load("landingrailconfigs", {
    _id: oid(11),
    railId: "top",
    title: "Top",
    position: new Int32(1),
    enabled: true,
    market: "TH",
    brands: [{ offerId: UNKNOWN_OFFER }],
  });
}, 120_000);

afterAll(async () => {
  await database.close();
});

describe("the admin-api Worker's W1 reads send only the snapshot and the definer calls (W1 S4a gap 12)", () => {
  for (const { name, path, sub, calls } of CASES) {
    it(`${name}: ${path} answers 200 after the snapshot and ${calls.join(", ")}`, async () => {
      await database.bridgeGroup();
      const before = database.sql.statements.length;
      const response = await callAdmin({ routes: ROUTES, sql: database.sql, nowMs: NOW_MS, path, init: { headers: bearer({ sub }, NOW_MS) } });
      expect(response.status, response.text).toBe(200);
      expect(database.sql.statements.slice(before)).toEqual([ADMIN_SESSION_SNAPSHOT_QUERY, ...calls.map((key) => W1_READS[key].call)]);
    }, 60_000);
  }

  it("reached every W1 read's call, and nothing else but the snapshot", () => {
    const allowed = new Set([ADMIN_SESSION_SNAPSHOT_QUERY, ...Object.values(W1_READS).map((read) => read.call)]);
    expect(database.sql.statements.filter((text) => !allowed.has(text))).toEqual([]);
    expect([...new Set(database.sql.statements)].sort()).toEqual([...allowed].sort());
  });
});
