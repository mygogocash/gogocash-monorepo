// W1 S4b: the customer-api Worker sends only the public calls. Each of the
// seven W1 public routes, served by createApp over the D1 draft, sends only
// calls of the W1 public read functions (packages/db
// src/ddl/w1-public-reads.ts): customer_rw holds EXECUTE on those ten
// functions and no table privilege, so an inline statement would be refused,
// and it holds no EXECUTE on an admin read's function (src/ddl/w1-reads.ts).
// Two readers turn a failed registry read into the compiled seed, so a route
// that forgot its call could still answer 200: the exact call sequence per
// request below is what catches it. The fixtures reach every call: TH and a
// named market, the popup set's legacy key, and an upcoming flash sale. Every
// value is synthetic.
import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { BSON, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { W1_PUBLIC_READS } from "../../../packages/db/src/ddl/w1-public-reads.ts";
import { W1_READS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp, type AppEnv } from "../src/app.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";

const NOW = new Date("2026-10-01T03:04:05.678Z");
const H = 3_600_000;
const oid = (n: number) => new ObjectId(`66f00000000000000000${n.toString(16).padStart(4, "0")}`);

type PublicKey = keyof typeof W1_PUBLIC_READS;

/** Each request, and the calls it sends, in order. */
const CASES: readonly { readonly name: string; readonly path: string; readonly calls: readonly PublicKey[] }[] = [
  { name: "countries", path: "/countries", calls: ["countriesList"] },
  {
    name: "app-open popups with no country: the registry, the TH set, then the legacy key set",
    path: "/app-open-popups",
    calls: ["countriesRegistry", "popupSetByMarket", "popupSetByKey"],
  },
  { name: "app-open popups for a named market", path: "/app-open-popups?country=SG", calls: ["countriesRegistry", "popupSetByMarket"] },
  { name: "auth provider availability for TH", path: "/auth/provider-availability?market=TH", calls: ["providerAvailabilityRows"] },
  { name: "app chrome for TH", path: "/app-chrome?market=TH", calls: ["appChromePublicRows"] },
  { name: "home layout for TH", path: "/home-layout?market=TH", calls: ["homeLayoutReadMarket"] },
  { name: "the current flash sale", path: "/flash-sale/current", calls: ["flashSaleCurrent"] },
  { name: "floating widget with no country: the registry, then the TH set", path: "/floating-widget", calls: ["countriesRegisteredCodes", "floatingWidgetSetByKey"] },
  {
    name: "floating widget for a named market",
    path: "/floating-widget?country=SG",
    calls: ["countriesRegisteredCodes", "floatingWidgetSetByKey"],
  },
];

let db: PGlite;
let bridge: SqlQueryable;
let env: AppEnv["Bindings"];
/** Every statement the routes sent, in order (the fixtures are written through `bridge`, unrecorded). */
const statements: string[] = [];
let srcTs = 1n;

function target(collection: string) {
  const result = validateContract(
    JSON.parse(readFileSync(new URL(`../../../packages/db/contracts/code/${collection}.json`, import.meta.url), "utf8")),
  );
  if (!result.ok) throw new Error(`${collection} contract invalid`);
  return { model: modelFor(result.contract), schema: "app_config" };
}

/** Loads Mongo-shaped documents exactly as the sync bridge would. */
async function load(collection: string, ...documents: Record<string, unknown>[]) {
  const into = target(collection);
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, `gogocash.${collection}`, into, toPg(into.model, BSON.serialize(document)), srcTs);
  }
}

beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  const query = async (text: string, params?: readonly unknown[]) => {
    const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rows.length };
  };
  bridge = { query: query as SqlQueryable["query"] };
  const sql: SqlClient = {
    query: (async (text: string, params?: readonly unknown[]) => {
      statements.push(text);
      return query(text, params);
    }) as SqlClient["query"],
  };
  env = { sql, FLASH_SALE_ENABLED: "1", FLOATING_WIDGET_ENABLED: "1" } as AppEnv["Bindings"];

  const country = (n: number, iso2: string, name: string, timezone: string) => ({
    _id: oid(n),
    iso2,
    name,
    timezone,
    locale_ids: ["en"],
    payout_rails: [],
    fee_lane: "USD",
  });
  await load("countries", country(1, "TH", "Thailand", "Asia/Bangkok"), country(2, "SG", "Singapore", "Asia/Singapore"));
  // No set is named TH, so the TH read falls back to the legacy key 'default'.
  await load("app_open_popup_sets", { _id: oid(3), key: "default", popups: [] }, { _id: oid(4), market: "SG", popups: [] });
  await load("auth_provider_availability", { _id: oid(5), platform: "ios", provider: "apple", enabled: true });
  await load("market_app_chrome", { _id: oid(6), market: "TH", slot: "bottom_nav_4", destination: "favorites" });
  await load("market_home_layout", { _id: oid(7), market: "TH", modules: [] });
  // Upcoming: it starts an hour after NOW, so the answer needs no catalogue read.
  await load("flash_sale_campaigns", {
    _id: oid(8),
    market: "TH",
    title: "Synthetic sale",
    enabled: true,
    items: [],
    starts_at: new Date(NOW.getTime() + H),
    ends_at: new Date(NOW.getTime() + 2 * H),
  });
  await load("floating_widget_sets", { _id: oid(9), key: "TH", widgets: [] }, { _id: oid(10), key: "SG", widgets: [] });
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("the customer-api Worker's W1 public reads send only the public definer calls (W1 S4b)", () => {
  for (const { name, path, calls } of CASES) {
    it(`${name}: ${path} answers 200 after ${calls.join(", ")}`, async () => {
      const before = statements.length;
      const response = await createApp({ now: () => NOW }).request(path, {}, env);
      const text = await response.text();
      expect(response.status, text).toBe(200);
      expect(statements.slice(before)).toEqual(calls.map((key) => W1_PUBLIC_READS[key].call));
    }, 60_000);
  }

  it("reached every public call, and nothing else: no inline statement, no admin read's call", () => {
    const publicCalls = Object.values(W1_PUBLIC_READS).map((read) => read.call);
    expect([...new Set(statements)].sort()).toEqual([...publicCalls].sort());
    const refused = new Set([...Object.values(W1_READS).map((read) => read.call), ...Object.values(W1_PUBLIC_READS).map((read) => read.body)]);
    expect(statements.filter((text) => refused.has(text))).toEqual([]);
  });
});
