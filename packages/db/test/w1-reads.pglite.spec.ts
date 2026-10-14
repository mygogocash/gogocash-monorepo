import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { BSON, BSONSymbol, Double, Int32, Long, ObjectId } from "bson";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findSet, listRegistry } from "../../../apps/customer-api/src/w1/app-open-popups.ts";
import { listCountries } from "../../../apps/customer-api/src/w1/countries.ts";
import { findFloatingWidgetSet, listRegisteredCodes } from "../../../apps/customer-api/src/w1/floating-widget.ts";
import { readMarket } from "../../../apps/customer-api/src/w1/home-layout.ts";
import { getProviderAvailability } from "../../../apps/customer-api/src/w1/provider-availability.ts";
import { createBinder } from "../../../apps/sync-bridge/src/apply/bind.ts";
import type { SqlClient as BridgeSqlClient, SqlParam as BridgeSqlParam, SqlQueryable } from "../../../apps/sync-bridge/src/sql/client.ts";
import { applySyncSchema } from "../../../apps/sync-bridge/src/state/store.ts";
import { modelFor, toPg } from "../../data-model/src/index.ts";
import type { SqlClient, SqlParam } from "../../workers-kernel/src/sql.ts";
import { parseDomains, resolveDomain } from "../src/ddl/domains.ts";
import { W1_READS, type W1Read } from "../src/ddl/w1-reads.ts";
import { applyD1Draft } from "../src/route-b/apply-draft.ts";
import { validateContract } from "../src/validate-contract.ts";

// W1 S4a gap 12 (src/ddl/w1-reads.ts): the fifteen W1 admin reads as the
// SECURITY DEFINER functions ddl/draft/w1-reads.sql creates. A function runs
// its statement verbatim, so its call answers what the statement answered:
// - each function's stored source is its body, and each shared reader's
//   default statement is that body (since W1 S4b customer-api's public
//   routes pass the calls of the public twins, src/ddl/w1-public-reads.ts,
//   proved by test/w1-public-reads.pglite.spec.ts; the readers keep the
//   statement as their seam's default);
// - on Mongo documents written the bridge's way (typed cells, explicit nulls,
//   missing fields, extras as canonical EJSON and as BSON bytes, symbols and
//   arrays where a string is expected), the call returns the body's rows,
//   cell for cell, in the body's order, with the same names and type OIDs;
// - an argument the statement refuses is refused with the same SQLSTATE.
// Every value is synthetic. test/definer-reads.pglite.spec.ts proves each
// read's column grant exact; apps/admin-api/test/definer-calls.spec.ts proves
// the admin routes send only the calls.

const ROOT = resolve(import.meta.dirname, "..");
const domains = parseDomains(JSON.parse(readFileSync(join(ROOT, "ddl/domains.json"), "utf8")));
const READS: readonly W1Read[] = Object.values(W1_READS);

function target(collection: string) {
  const result = validateContract(JSON.parse(readFileSync(join(ROOT, `contracts/code/${collection}.json`), "utf8")));
  if (!result.ok) throw new Error(`${collection} contract invalid`);
  return { model: modelFor(result.contract), schema: resolveDomain(result.contract, domains) };
}

/** The bridge's SqlClient contract over PGlite (apps/sync-bridge/test/support/pglite.ts, without the writer lock). */
function bridgeClient(db: PGlite): BridgeSqlClient {
  const run = async (on: PGlite | Transaction, text: string, params?: readonly BridgeSqlParam[]) => {
    const result = await on.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
  };
  return {
    query: ((text: string, params?: readonly BridgeSqlParam[]) => run(db, text, params)) as SqlQueryable["query"],
    transaction: (fn) =>
      db.transaction((tx) => fn({ query: ((text: string, params?: readonly BridgeSqlParam[]) => run(tx, text, params)) as SqlQueryable["query"] })),
  };
}

let db: PGlite;
let bridge: BridgeSqlClient;
let srcTs = 1n;

/** Writes Mongo documents as the bridge does: data-model toPg, then the binder. */
async function load(collection: string, ...documents: Record<string, unknown>[]) {
  const into = target(collection);
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, `gogocash.${collection}`, into, toPg(into.model, BSON.serialize(document)), srcTs);
  }
}

/** A 24-digit ObjectId whose hex ends in `suffix`. */
const oid = (suffix: string) => new ObjectId("64f0c0ffee" + suffix.padStart(14, "0"));
const AT = new Date("2026-09-20T03:04:05.678Z");
/** An extra field whose name canonical EJSON text cannot carry, so the bridge keeps every extra of its document as BSON bytes. */
const BYTES = { "held.as.bytes": new Int32(1) } as const;

/**
 * The statement inline, then the call, with the same arguments: the call must
 * answer the same column names and type OIDs, and the same rows in the same
 * order. Returns the row count, so a case can show it is not vacuous.
 */
async function sameAnswer(read: W1Read, params: readonly unknown[]): Promise<number> {
  const label = `${read.signature} with ${JSON.stringify(params)}`;
  const inline = await db.query<Record<string, unknown>>(read.body, [...params]);
  const called = await db.query<Record<string, unknown>>(read.call, [...params]);
  expect(called.fields.map((field) => [field.name, field.dataTypeID]), label).toEqual(
    inline.fields.map((field) => [field.name, field.dataTypeID]),
  );
  expect(called.rows, label).toStrictEqual(inline.rows);
  return inline.rows.length;
}

/** A SqlClient that answers no row and records each statement it was given. */
function recording(): { sql: SqlClient; seen: { text: string; params: readonly SqlParam[] }[] } {
  const seen: { text: string; params: readonly SqlParam[] }[] = [];
  const sql: SqlClient = {
    async query<Row extends Record<string, unknown>>(text: string, params: readonly SqlParam[] = []) {
      seen.push({ text, params });
      return { rows: [] as Row[] };
    },
  };
  return { sql, seen };
}

beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  bridge = bridgeClient(db);
  await applySyncSchema(bridge);

  // Ids are loaded out of order, so a heap scan's order is not the _id order.
  await load(
    "countries",
    { _id: oid("c7"), iso2: "TH", name: "Thailand again", timezone: "Asia/Bangkok" },
    { _id: oid("c1"), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok", locale_ids: ["th", "en"], payout_rails: ["promptpay"], fee_lane: "THB", updated_at: AT, updated_by: "seed" },
    { _id: oid("c2"), iso2: "VN", name: new BSONSymbol("Vietnam"), timezone: null, locale_ids: [new BSONSymbol("vi")], payout_rails: [], fee_lane: "USD" },
    { _id: oid("c4"), name: "no iso2" },
    { _id: oid("c3"), iso2: null, name: "null iso2", locale_ids: null },
    { _id: oid("c5"), iso2: new Int32(5), name: "Int32 iso2", updated_by: null },
    { _id: oid("c6"), iso2: "SG", name: "Singapore", timezone: "Asia/Singapore", ...BYTES },
  );
  await load(
    "market_home_layout",
    { _id: oid("a6"), market: "SG", modules: [{ id: "hero", enabled: false }], updated_at: new Date(-62_198_755_200_000), updated_by: new Int32(7) },
    { _id: oid("a1"), market: "TH", modules: [{ id: "hero", enabled: true }, { id: "rails" }], updated_at: AT, updated_by: "ops" },
    { _id: oid("a2"), market: new BSONSymbol("TH"), modules: [] },
    { _id: oid("a3"), market: ["SG", "TH"], modules: null },
    { _id: oid("a4"), market: [new BSONSymbol("VN")], modules: "not an array" },
    { _id: oid("a5"), market: new BSONSymbol("TH"), ...BYTES },
    { _id: oid("a7"), updated_at: null },
  );
  await load(
    "auth_provider_availability",
    { _id: oid("b3"), platform: "web", provider: "line", market: new BSONSymbol("TH"), enabled: new Int32(1) },
    { _id: oid("b1"), platform: "ios", provider: "apple", enabled: true },
    { _id: oid("b2"), platform: new BSONSymbol("android"), provider: "google", market: "TH", enabled: false },
    { _id: oid("b4"), platform: "ios", provider: "google", market: null, ...BYTES },
    { _id: oid("b5") },
  );
  await load(
    "app_open_popup_sets",
    { _id: oid("d2"), market: "TH", popups: [] },
    { _id: oid("d1"), key: "default", popups: [{ popup_id: "p1", order: new Int32(1), enabled: true }] },
    { _id: oid("d3"), market: new BSONSymbol("TH"), popups: null },
    { _id: oid("d4"), market: ["SG", new BSONSymbol("TH")], popups: [{ popup_id: "p4" }] },
    { _id: oid("d5"), market: new BSONSymbol("SG"), ...BYTES },
    { _id: oid("d6"), key: new BSONSymbol("default") },
    { _id: oid("d7"), key: ["default"], market: "VN" },
  );
  await load(
    "floating_widget_sets",
    { _id: oid("e2"), key: "TH", widgets: [{ widget_id: "w2" }] },
    { _id: oid("e1"), key: "TH", widgets: [] },
    { _id: oid("e3"), key: "SG", widgets: null, ...BYTES },
    { _id: oid("e4"), key: new BSONSymbol("VN"), widgets: [{ widget_id: "w4" }] },
  );
  await load(
    "market_app_chrome",
    { _id: oid("f3"), market: "VN", slot: "bottom_nav_4", ...BYTES },
    { _id: oid("f1"), market: "TH", slot: "bottom_nav_4", destination: "favorites", badge: "new", updated_at: AT, updated_by: "ops" },
    { _id: oid("f2"), market: null, slot: "bottom_nav_3", destination: new BSONSymbol("quests") },
    { _id: oid("f4") },
    { _id: oid("f5"), market: "SG", updated_at: new Date(8_640_000_000_000_000), updated_by: null },
  );
  const nov = (day: number) => new Date(Date.UTC(2026, 10, day));
  const created = { createdAt: AT, updatedAt: AT, __v: new Int32(0) };
  await load(
    "flash_sale_campaigns",
    { _id: oid("0a"), market: [["TH"]], title: "nested", starts_at: nov(10), ...created },
    { _id: oid("01"), market: "TH", title: "typed", subtitle: null, enabled: true, items: [], starts_at: nov(1), ends_at: nov(2), ...created },
    { _id: oid("02"), market: "TH", title: "typed later", starts_at: nov(2), appearance: { theme: "dark" }, items: [{ kind: "offer", refId: "x" }], ...created },
    { _id: oid("03"), market: new BSONSymbol("TH"), title: "symbol market", starts_at: nov(3), ...created },
    { _id: oid("04"), market: ["SG", "TH"], title: "array market", starts_at: nov(4), ...created },
    { _id: oid("05"), market: "TH", title: "early", starts_at: new Date(-220_000_000_000_000), ...created },
    { _id: oid("06"), market: "TH", title: "held start", starts_at: [nov(20), nov(28)], ...created },
    { _id: oid("07"), market: "TH", title: "null start", starts_at: null, ...created },
    { _id: oid("08"), market: "SG", title: "other market", starts_at: nov(8), ...created },
    { _id: oid("09"), market: "TH", title: "no start", ...created },
    { _id: oid("0b"), market: [], title: "empty market", starts_at: nov(12), ...created },
    { _id: oid("0c"), title: "no market", starts_at: nov(13), ...created },
    { _id: oid("0d"), market: "TH", title: "bytes", starts_at: nov(14), ...BYTES, ...created },
  );
  const offerA = oid("71").toHexString();
  await load(
    "landingrailconfigs",
    { _id: oid("63"), railId: "r3", title: "Long", position: Long.fromNumber(7), enabled: true, market: ["SG", "TH"], brandsDesktop: [] },
    { _id: oid("61"), railId: "r1", title: "Top", emoji: "*", link: "/top", cardVariant: "compact", position: new Int32(2), enabled: true, market: "TH", brands: [{ offerId: offerA, cashback: "5%" }] },
    { _id: oid("62"), railId: "r2", title: "Double", position: new Double(1.5), market: new BSONSymbol("TH"), brandsDesktop: [{ offerId: offerA }], brandsMobile: null },
    { _id: oid("64"), railId: "r4", title: "Bytes", position: "3", market: new BSONSymbol("SG"), ...BYTES },
    { _id: oid("65"), railId: null, title: null, enabled: null },
  );
  // The smaller id is written first, so a heap scan and the primary key agree on which match LIMIT 1 finds.
  await load(
    "offers",
    { _id: oid("71"), offer_name: "Synthetic offer", commission_store: 5, createdAt: AT, __v: 0 },
    { _id: oid("72"), offer_name: "Second synthetic offer", commission_store: 1, createdAt: AT, __v: 0 },
  );
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("W1_READS (src/ddl/w1-reads.ts)", () => {
  it("hold the fifteen statements of the eight W1 S2 admin reads, each with its own function", () => {
    expect(Object.keys(W1_READS)).toEqual([
      "countriesList",
      "countriesRegistry",
      "countriesRegisteredCodes",
      "homeLayoutReadMarket",
      "providerAvailabilityRows",
      "popupSetByMarket",
      "popupSetByKey",
      "floatingWidgetSetByKey",
      "appChromeAdminRows",
      "flashSaleCampaignsAll",
      "flashSaleCampaignsMarket",
      "flashSaleCampaignsMarkets",
      "landingRailsAll",
      "landingRailsByMarket",
      "offersByIds",
    ]);
    expect(new Set(READS.map((read) => read.signature)).size).toBe(15);
    expect(new Set(READS.map((read) => read.body)).size).toBe(15);
    for (const read of READS) {
      expect(read.call, read.signature).toMatch(/ WITH ORDINALITY AS r ORDER BY r\.ordinality$/);
      expect(read.body, read.signature).not.toMatch(/\b(INSERT|UPDATE|DELETE|EXECUTE|format)\b/i);
      // Every relation a body reads is schema-qualified (extract's FROM names a column; a subquery opens with a parenthesis).
      for (const relation of read.body.matchAll(/(?<!epoch )\b(?:FROM|JOIN)\s+([a-z_"][\w".]*)/gi)) {
        if (relation[1] === "jsonb_array_elements") continue;
        expect(relation[1], `${read.signature} reads ${relation[1]}`).toMatch(/^(app_config|catalog)\.[a-z_]+$/);
      }
    }
  });

  it("are the shared readers' own statements: customer-api's default statement is the body, with the same arguments", async () => {
    const shared: readonly [W1Read, (sql: SqlClient) => Promise<unknown>, readonly SqlParam[]][] = [
      [W1_READS.countriesList, (sql) => listCountries(sql), []],
      [W1_READS.countriesRegistry, (sql) => listRegistry(sql), []],
      [W1_READS.countriesRegisteredCodes, (sql) => listRegisteredCodes(sql), []],
      [W1_READS.homeLayoutReadMarket, (sql) => readMarket(sql, "TH"), ["TH"]],
      [W1_READS.providerAvailabilityRows, (sql) => getProviderAvailability(sql, "TH"), []],
      [W1_READS.popupSetByMarket, (sql) => findSet(sql, "market", "TH"), ["TH"]],
      [W1_READS.popupSetByKey, (sql) => findSet(sql, "key", "default"), ["default"]],
      [W1_READS.floatingWidgetSetByKey, (sql) => findFloatingWidgetSet(sql, "TH"), ["TH"]],
    ];
    for (const [read, run, params] of shared) {
      const { sql, seen } = recording();
      await run(sql);
      expect(seen, read.signature).toEqual([{ text: read.body, params }]);
    }
  });
});

describe("the functions of ddl/draft/w1-reads.sql", () => {
  it("are STABLE LANGUAGE sql set-returning functions of the declared arguments, each stored with its body verbatim", async () => {
    for (const read of READS) {
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT p.prosrc, p.proretset, p.provolatile, l.lanname, pg_get_function_identity_arguments(p.oid) AS args
           FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
          WHERE p.oid = to_regprocedure($1)`,
        [read.signature],
      );
      expect(rows, read.signature).toEqual([
        { prosrc: read.body, proretset: true, provolatile: "s", lanname: "sql", args: read.args.join(", ") },
      ]);
    }
  });

  it("countries: list, registry and registered codes answer the statements' rows, a null and a missing iso2 first, a held iso2 and bytes extras included", async () => {
    expect(await sameAnswer(W1_READS.countriesList, [])).toBe(7);
    expect(await sameAnswer(W1_READS.countriesRegistry, [])).toBe(7);
    // No ORDER BY: Nest only asks which codes exist, and both answer the heap's order.
    expect(await sameAnswer(W1_READS.countriesRegisteredCodes, [])).toBe(7);
    const { rows } = await db.query<{ iso2: string | null }>(W1_READS.countriesList.call);
    expect(rows.map((row) => row.iso2)).toEqual([null, null, null, "SG", "TH", "TH", "VN"]);
  });

  it("home layout: a typed, a symbol and an array market match, a bytes-held market is returned for the reader, in _id order", async () => {
    expect(await sameAnswer(W1_READS.homeLayoutReadMarket, ["TH"])).toBe(4);
    expect(await sameAnswer(W1_READS.homeLayoutReadMarket, ["SG"])).toBe(3);
    expect(await sameAnswer(W1_READS.homeLayoutReadMarket, ["VN"])).toBe(2);
    expect(await sameAnswer(W1_READS.homeLayoutReadMarket, ["ZZ"])).toBe(1);
  });

  it("provider availability: every row in _id order, a symbol promoted, held and bytes extras returned", async () => {
    expect(await sameAnswer(W1_READS.providerAvailabilityRows, [])).toBe(5);
  });

  it("popup sets: by market and by key, typed, symbol, array and bytes-held values", async () => {
    expect(await sameAnswer(W1_READS.popupSetByMarket, ["TH"])).toBe(4);
    expect(await sameAnswer(W1_READS.popupSetByMarket, ["SG"])).toBe(2);
    expect(await sameAnswer(W1_READS.popupSetByMarket, ["ZZ"])).toBe(1);
    // d5 holds its extras as bytes and has no key column, so every key read returns it for the reader to check.
    expect(await sameAnswer(W1_READS.popupSetByKey, ["default"])).toBe(4);
    expect(await sameAnswer(W1_READS.popupSetByKey, ["TH"])).toBe(1);
  });

  it("floating widget set: the lowest _id of the key, bytes extras included, and no row for a symbol key", async () => {
    expect(await sameAnswer(W1_READS.floatingWidgetSetByKey, ["TH"])).toBe(1);
    expect(await sameAnswer(W1_READS.floatingWidgetSetByKey, ["SG"])).toBe(1);
    expect(await sameAnswer(W1_READS.floatingWidgetSetByKey, ["VN"])).toBe(0);
    const { rows } = await db.query<{ widgets_ejson: string }>(W1_READS.floatingWidgetSetByKey.call, ["TH"]);
    expect(rows).toEqual([expect.objectContaining({ widgets_ejson: "[]" })]);
  });

  it("app chrome: every row in _id order, with nulls, a held symbol, bytes extras and a date at the end of the JS range", async () => {
    expect(await sameAnswer(W1_READS.appChromeAdminRows, [])).toBe(5);
  });

  it("flash sales: the page and the side for no filter, one market and a list of markets", async () => {
    expect(await sameAnswer(W1_READS.flashSaleCampaignsAll, [])).toBe(13);
    expect(await sameAnswer(W1_READS.flashSaleCampaignsMarket, ["TH"])).toBe(12);
    expect(await sameAnswer(W1_READS.flashSaleCampaignsMarket, ["SG"])).toBe(6);
    expect(await sameAnswer(W1_READS.flashSaleCampaignsMarkets, [["TH"]])).toBe(12);
    expect(await sameAnswer(W1_READS.flashSaleCampaignsMarkets, [["TH", "SG"]])).toBe(13);
    expect(await sameAnswer(W1_READS.flashSaleCampaignsMarkets, [[]])).toBe(5);
  });

  it("landing rails: every rail, and one market's typed, symbol, array and bytes-held matches, positions of every numeric type", async () => {
    expect(await sameAnswer(W1_READS.landingRailsAll, [])).toBe(5);
    // Rail 65 has no market, and its key order is not the slot order, so the bridge keeps an order-only
    // envelope: every market read returns it as a bytes candidate, which the reader then drops.
    expect(await sameAnswer(W1_READS.landingRailsByMarket, ["TH"])).toBe(5);
    expect(await sameAnswer(W1_READS.landingRailsByMarket, ["SG"])).toBe(3);
    // HQ with a non-blank invalid market reads market "a" (resolveMerchandisingMarket, bug for bug).
    expect(await sameAnswer(W1_READS.landingRailsByMarket, ["a"])).toBe(2);
  });

  it("offers: every found id in id order, none, and the lower-cased ids the Worker sends (W1 S2b)", async () => {
    const [first, second] = [oid("71").toHexString(), oid("72").toHexString()];
    expect(await sameAnswer(W1_READS.offersByIds, [[first]])).toBe(1);
    expect(await sameAnswer(W1_READS.offersByIds, [["0".repeat(24)]])).toBe(0);
    expect(await sameAnswer(W1_READS.offersByIds, [[second, first]])).toBe(2);
    expect(await sameAnswer(W1_READS.offersByIds, [[]])).toBe(0);
  });

  it("refuse what the statement refuses, with its SQLSTATE: a NUL in a text argument (22021) and a text[] argument that is no array (22P02)", async () => {
    for (const read of READS.filter((each) => each.args.length > 0)) {
      const nul = read.args.map((type) => (type === "text" ? "T\u0000H" : ["T\u0000H"]));
      await expect(db.query(read.body, nul), read.signature).rejects.toMatchObject({ code: "22021" });
      await expect(db.query(read.call, nul), read.signature).rejects.toMatchObject({ code: "22021" });
    }
    for (const read of READS.filter((each) => each.args.includes("text[]"))) {
      await expect(db.query(read.body, ["TH"]), read.signature).rejects.toMatchObject({ code: "22P02" });
      await expect(db.query(read.call, ["TH"]), read.signature).rejects.toMatchObject({ code: "22P02" });
    }
  });
});
