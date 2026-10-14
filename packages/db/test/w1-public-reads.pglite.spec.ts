import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { BSON, BSONSymbol, Int32, ObjectId } from "bson";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findSet, listRegistry } from "../../../apps/customer-api/src/w1/app-open-popups.ts";
import { readPublicAppChrome } from "../../../apps/customer-api/src/w1/app-chrome.ts";
import { listCountries } from "../../../apps/customer-api/src/w1/countries.ts";
import { CATALOG_NOT_PORTED, getFlashSaleCurrent } from "../../../apps/customer-api/src/w1/flash-sale.ts";
import { findFloatingWidgetSet, listRegisteredCodes } from "../../../apps/customer-api/src/w1/floating-widget.ts";
import { readMarket } from "../../../apps/customer-api/src/w1/home-layout.ts";
import { getProviderAvailability } from "../../../apps/customer-api/src/w1/provider-availability.ts";
import { createBinder } from "../../../apps/sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../../apps/sync-bridge/src/sql/client.ts";
import { modelFor, toPg } from "../../data-model/src/index.ts";
import type { SqlClient, SqlParam } from "../../workers-kernel/src/sql.ts";
import { parseDomains, resolveDomain } from "../src/ddl/domains.ts";
import { W1_PUBLIC_READS } from "../src/ddl/w1-public-reads.ts";
import { W1_READS, type W1Read } from "../src/ddl/w1-reads.ts";
import { DEFINER_SEARCH_PATH } from "../src/roles/definers.ts";
import { applyD1Draft } from "../src/route-b/apply-draft.ts";
import { validateContract } from "../src/validate-contract.ts";

// W1 S4b (src/ddl/w1-public-reads.ts): the ten W1 public reads as the
// SECURITY DEFINER functions ddl/draft/w1-public-reads.sql creates, one per
// statement the customer-api Worker's seven W1 public routes send. The routes
// pass each function's call through their reader's statement seam, and the
// reader keeps the statement as the seam's default. A function runs its
// statement verbatim, so its call answers what the statement answered:
// - each reader's default statement is the function's body, with the route's
//   arguments (a drift fails here, and its message names both copies);
// - each function is stored as declared: its body verbatim, LANGUAGE sql,
//   STABLE, SECURITY DEFINER, search_path pinned, closed to PUBLIC;
// - on Mongo documents written the bridge's way (typed cells, explicit nulls,
//   missing fields, extras as canonical EJSON and as BSON bytes, symbols and
//   arrays where a string is expected, dates outside timestamptz's range,
//   more flash sale candidates than the scan reads), each call returns the
//   body's rows, cell for cell, in the body's order, with the same names and
//   type OIDs, and each of the eight twins answers what its admin read
//   answers;
// - an argument the statement refuses is refused with the same SQLSTATE.
// Every value is synthetic. test/definer-reads.pglite.spec.ts proves each
// declaration's column grant exact; apps/customer-api/test/definer-calls.spec.ts
// proves the routes send only these calls.

const ROOT = resolve(import.meta.dirname, "..");
const domains = parseDomains(JSON.parse(readFileSync(join(ROOT, "ddl/domains.json"), "utf8")));

type PublicKey = keyof typeof W1_PUBLIC_READS;
type TwinKey = PublicKey & keyof typeof W1_READS;

/** The ten keys, in the order the draft creates the functions. */
const PUBLIC_KEYS: readonly PublicKey[] = [
  "countriesList",
  "countriesRegistry",
  "countriesRegisteredCodes",
  "homeLayoutReadMarket",
  "providerAvailabilityRows",
  "popupSetByMarket",
  "popupSetByKey",
  "floatingWidgetSetByKey",
  "appChromePublicRows",
  "flashSaleCurrent",
];
/** The statements both Workers' shared readers send: a public twin of each admin read. */
const TWINS: readonly TwinKey[] = [
  "countriesList",
  "countriesRegistry",
  "countriesRegisteredCodes",
  "homeLayoutReadMarket",
  "providerAvailabilityRows",
  "popupSetByMarket",
  "popupSetByKey",
  "floatingWidgetSetByKey",
];
const isTwin = (key: PublicKey): key is TwinKey => (TWINS as readonly string[]).includes(key);
const READS: readonly W1Read[] = PUBLIC_KEYS.map((key) => W1_PUBLIC_READS[key]);

/** The clock the drift case runs getFlashSaleCurrent with, and the window it binds (FLASH_SALE_UPCOMING_LEAD_HOURS). */
const NOW = new Date("2026-11-01T00:00:00.000Z");
const LEAD_MS = 12 * 3_600_000;
const nov = (day: number) => new Date(Date.UTC(2026, 10, day));
/** flashSaleCurrent's arguments: the market, then the window [at, at + 12 h] as ISO text, as the route binds them. */
const flashWindow = (market: string, at: Date) => [market, at.toISOString(), new Date(at.getTime() + LEAD_MS).toISOString()];

/**
 * Each reader, called with its default statement, and the arguments the route
 * binds. `reader` names the customer-api copy of the statement.
 */
const READERS: readonly { key: PublicKey; reader: string; run: (sql: SqlClient) => Promise<unknown>; params: readonly SqlParam[] }[] = [
  { key: "countriesList", reader: "src/w1/countries.ts LIST_SQL (listCountries)", run: (sql) => listCountries(sql), params: [] },
  { key: "countriesRegistry", reader: "src/w1/app-open-popups.ts REGISTRY_SQL (listRegistry)", run: (sql) => listRegistry(sql), params: [] },
  {
    key: "countriesRegisteredCodes",
    reader: "src/w1/floating-widget.ts REGISTRY_SQL (listRegisteredCodes)",
    run: (sql) => listRegisteredCodes(sql),
    params: [],
  },
  { key: "homeLayoutReadMarket", reader: "src/w1/home-layout.ts READ_SQL (readMarket)", run: (sql) => readMarket(sql, "TH"), params: ["TH"] },
  {
    key: "providerAvailabilityRows",
    reader: "src/w1/provider-availability.ts ROWS_SQL (getProviderAvailability)",
    run: (sql) => getProviderAvailability(sql, "TH"),
    params: [],
  },
  {
    key: "popupSetByMarket",
    reader: 'src/w1/app-open-popups.ts findStatement("market") (findSet)',
    run: (sql) => findSet(sql, "market", "TH"),
    params: ["TH"],
  },
  {
    key: "popupSetByKey",
    reader: 'src/w1/app-open-popups.ts findStatement("key") (findSet)',
    run: (sql) => findSet(sql, "key", "default"),
    params: ["default"],
  },
  {
    key: "floatingWidgetSetByKey",
    reader: "src/w1/floating-widget.ts FIND_SET_SQL (findFloatingWidgetSet)",
    run: (sql) => findFloatingWidgetSet(sql, "TH"),
    params: ["TH"],
  },
  { key: "appChromePublicRows", reader: "src/w1/app-chrome.ts ROWS_SQL (readPublicAppChrome)", run: (sql) => readPublicAppChrome(sql, "TH"), params: [] },
  {
    key: "flashSaleCurrent",
    reader: "src/w1/flash-sale.ts CAMPAIGN_SQL (getFlashSaleCurrent)",
    run: (sql) => getFlashSaleCurrent(sql, undefined, NOW, "1", CATALOG_NOT_PORTED),
    params: flashWindow("TH", NOW),
  },
];

/** Every call's parameter sets, each with the row count it answers on the fixtures below (so no case is vacuous). */
const ANSWERS: Readonly<Record<PublicKey, readonly { readonly params: readonly unknown[]; readonly rows: number }[]>> = {
  countriesList: [{ params: [], rows: 7 }],
  countriesRegistry: [{ params: [], rows: 7 }],
  // No ORDER BY: Nest only asks which codes exist, and both answer the heap's order.
  countriesRegisteredCodes: [{ params: [], rows: 7 }],
  homeLayoutReadMarket: [
    { params: ["TH"], rows: 4 },
    { params: ["SG"], rows: 3 },
    { params: ["VN"], rows: 2 },
    { params: ["ZZ"], rows: 1 },
  ],
  providerAvailabilityRows: [{ params: [], rows: 5 }],
  popupSetByMarket: [
    { params: ["TH"], rows: 4 },
    { params: ["SG"], rows: 2 },
    { params: ["ZZ"], rows: 1 },
  ],
  // d5 holds its extras as bytes and has no key column, so every key read returns it for the reader to check.
  popupSetByKey: [
    { params: ["default"], rows: 4 },
    { params: ["TH"], rows: 1 },
  ],
  floatingWidgetSetByKey: [
    { params: ["TH"], rows: 1 },
    { params: ["SG"], rows: 1 },
    { params: ["VN"], rows: 0 },
  ],
  appChromePublicRows: [{ params: [], rows: 5 }],
  flashSaleCurrent: [
    // More candidates than the scan reads: the untyped and held ones first, then 30 typed ones,
    // cut at the scan's limit.
    { params: flashWindow("TH", nov(1)), rows: 25 },
    // Past every typed end: only the rows whose end the extras may hold (the two held ends, bytes
    // extras, and order-only envelopes) are still candidates, for the reader to decide on.
    { params: flashWindow("TH", nov(25)), rows: 7 },
    // SG's live campaign, and the symbol market for the reader to decide on.
    { params: flashWindow("SG", nov(1)), rows: 2 },
    // Only the symbol market, for the reader to decide on.
    { params: flashWindow("ZZ", nov(1)), rows: 1 },
  ],
};

function target(collection: string) {
  const result = validateContract(JSON.parse(readFileSync(join(ROOT, `contracts/code/${collection}.json`), "utf8")));
  if (!result.ok) throw new Error(`${collection} contract invalid`);
  return { model: modelFor(result.contract), schema: resolveDomain(result.contract, domains) };
}

let db: PGlite;
let bridge: SqlQueryable;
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

/** Two statements' answers: the same column names and type OIDs, and the same rows in the same order. Returns the row count. */
async function sameRows(label: string, expected: string, actual: string, params: readonly unknown[]): Promise<number> {
  const want = await db.query<Record<string, unknown>>(expected, [...params]);
  const got = await db.query<Record<string, unknown>>(actual, [...params]);
  expect(got.fields.map((field) => [field.name, field.dataTypeID]), label).toEqual(want.fields.map((field) => [field.name, field.dataTypeID]));
  expect(got.rows, label).toStrictEqual(want.rows);
  return want.rows.length;
}

/** The statement inline, then the call, with the same arguments (w1-reads.pglite.spec.ts sameAnswer). */
function sameAnswer(read: W1Read, params: readonly unknown[]): Promise<number> {
  return sameRows(`${read.signature} with ${JSON.stringify(params)}`, read.body, read.call, params);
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
  const query = async (text: string, params?: readonly unknown[]) => {
    const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
  };
  bridge = { query: query as SqlQueryable["query"] };

  // test/w1-reads.pglite.spec.ts's documents for the eight shared statements and app chrome.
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

  // test/w1-reads.pglite.spec.ts's flash sale documents, then the candidates GET /flash-sale/current scans for:
  // a filter field held in the extras (enabled as text and as Int32, an array end, an end before
  // timestamptz's range, bytes extras, a symbol market), another market, and more typed candidates
  // than the scan reads.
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
  // Started before every typed candidate below, so they sort ahead of them within the scan's 25 rows.
  const live = { starts_at: new Date(Date.UTC(2026, 9, 30)), ends_at: nov(2) };
  await load(
    "flash_sale_campaigns",
    { _id: oid("11"), market: "TH", title: "enabled as text", enabled: "yes", ...live, ...created },
    { _id: oid("12"), market: "TH", title: "enabled as Int32", enabled: new Int32(1), ...live, ...created },
    { _id: oid("13"), market: "TH", title: "held end", enabled: true, starts_at: live.starts_at, ends_at: [nov(2), nov(28)], ...created },
    { _id: oid("14"), market: "TH", title: "end before timestamptz", enabled: true, starts_at: live.starts_at, ends_at: new Date(-220_000_000_000_000), ...created },
    { _id: oid("15"), market: "TH", title: "bytes extras", enabled: true, ...live, ...BYTES, ...created },
    { _id: oid("16"), market: "SG", title: "other market, live", enabled: true, ...live, ...created },
    { _id: oid("17"), market: new BSONSymbol("TH"), title: "symbol market, live", enabled: true, ...live, ...created },
    ...Array.from({ length: 30 }, (_, n) => ({
      _id: oid((0x100 + n).toString(16)),
      market: "TH",
      title: `typed candidate ${n}`,
      enabled: true,
      items: [],
      starts_at: new Date(Date.UTC(2026, 9, 31) + n * 60_000),
      ends_at: nov(2),
      ...created,
    })),
  );
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("W1_PUBLIC_READS (src/ddl/w1-public-reads.ts)", () => {
  it("hold one function per statement the seven customer-api W1 routes send: ten, each app_config.<table>__public_<what>, called by customer_rw alone", () => {
    expect(Object.keys(W1_PUBLIC_READS)).toEqual(PUBLIC_KEYS);
    expect(READERS.map((each) => each.key)).toEqual(PUBLIC_KEYS);
    expect(new Set(READS.map((read) => read.signature)).size).toBe(10);
    expect(new Set(READS.map((read) => read.body)).size).toBe(10);
    expect(new Set(READS.map((read) => read.call)).size).toBe(10);
    const admin = Object.values(W1_READS);
    for (const read of READS) {
      const table = /^app_config\.([a-z_]+)__public_[a-z0-9_]+$/.exec(read.name)?.[1];
      expect(table, `${read.name} is not app_config.<table>__public_<what>`).toBeDefined();
      expect(read.signature).toBe(`${read.name}(${read.args.join(", ")})`);
      expect(read.definer, read.signature).toBe(true);
      expect(read.callers, read.signature).toEqual(["customer_rw"]);
      expect(read.call, read.signature).toMatch(new RegExp(`^SELECT r\\."[a-z_0-9]+"(, r\\."[a-z_0-9]+")* FROM ${read.name.replace(".", "\\.")}\\(`));
      expect(read.call, read.signature).toMatch(/ WITH ORDINALITY AS r ORDER BY r\.ordinality$/);
      expect(read.body, read.signature).not.toMatch(/\b(INSERT|UPDATE|DELETE|EXECUTE|format)\b/i);
      // Every relation a body reads is its own app_config table (extract's FROM names a column; a subquery opens with a parenthesis).
      for (const relation of read.body.matchAll(/(?<!epoch )\b(?:FROM|JOIN)\s+([a-z_"][\w".]*)/gi)) {
        if (relation[1] === "jsonb_array_elements") continue;
        expect(relation[1], `${read.signature} reads ${relation[1]}`).toBe(`app_config.${table}`);
      }
      expect(Object.keys(read.reads), read.signature).toEqual([`app_config.${table}`]);
      // No admin read model entry point is a public one, or is called the same way.
      expect(admin.map((each) => each.signature), read.signature).not.toContain(read.signature);
      expect(admin.map((each) => each.call), read.signature).not.toContain(read.call);
    }
  });

  it("the eight twins: an admin read's statement, columns, column list, arguments and probe, in a function of their own", () => {
    for (const key of TWINS) {
      const [twin, admin] = [W1_PUBLIC_READS[key], W1_READS[key]];
      expect({ body: twin.body, columns: twin.columns, reads: twin.reads, args: twin.args, probe: twin.probe }, key).toEqual({
        body: admin.body,
        columns: admin.columns,
        reads: admin.reads,
        args: admin.args,
        probe: admin.probe,
      });
      expect(twin.signature, key).not.toBe(admin.signature);
    }
    expect(PUBLIC_KEYS.filter((key) => !isTwin(key))).toEqual(["appChromePublicRows", "flashSaleCurrent"]);
  });

  it("the two public-only reads: no admin body, and app chrome is the admin rows without updated_at or updated_by", () => {
    const adminBodies = Object.values(W1_READS).map((read) => read.body);
    expect(adminBodies).not.toContain(W1_PUBLIC_READS.appChromePublicRows.body);
    expect(adminBodies).not.toContain(W1_PUBLIC_READS.flashSaleCurrent.body);
    const audit = new Set(["updated_at_ms", "updated_by"]);
    expect(W1_PUBLIC_READS.appChromePublicRows.columns).toEqual(W1_READS.appChromeAdminRows.columns.filter(([column]) => !audit.has(column)));
    const auditCells = new Set(["updated_at", "updated_by"]);
    expect(W1_PUBLIC_READS.appChromePublicRows.reads).toEqual({
      "app_config.market_app_chrome": W1_READS.appChromeAdminRows.reads["app_config.market_app_chrome"]!.filter((column) => !auditCells.has(column)),
    });
  });

  it("are the customer-api readers' own statements: each reader's default statement is the function's body, with the route's arguments", async () => {
    for (const { key, reader, run, params } of READERS) {
      const read = W1_PUBLIC_READS[key];
      const body = isTwin(key)
        ? `packages/db src/ddl/w1-reads.ts (W1_READS.${key}, whose body the twin takes)`
        : "packages/db src/ddl/w1-public-reads.ts";
      const { sql, seen } = recording();
      await run(sql);
      expect(seen, `${read.signature}: customer-api ${reader} and its body in ${body} must stay byte-identical: change both`).toEqual([
        { text: read.body, params },
      ]);
    }
  });
});

describe("the functions of ddl/draft/w1-public-reads.sql", () => {
  it("are STABLE LANGUAGE sql SECURITY DEFINER set-returning functions with search_path pinned, closed to PUBLIC, each stored with its body verbatim", async () => {
    for (const read of READS) {
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT p.prosrc, p.proretset, p.provolatile, l.lanname, pg_get_function_identity_arguments(p.oid) AS args,
                p.prosecdef, p.proconfig,
                p.proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) AS a WHERE a.grantee = 0) AS closed
           FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
          WHERE p.oid = to_regprocedure($1)`,
        [read.signature],
      );
      expect(rows, read.signature).toEqual([
        {
          prosrc: read.body,
          proretset: true,
          provolatile: "s",
          lanname: "sql",
          args: read.args.join(", "),
          prosecdef: true,
          proconfig: [`search_path=${DEFINER_SEARCH_PATH}`],
          closed: true,
        },
      ]);
    }
  });

  for (const key of PUBLIC_KEYS) {
    it(`${key}: the call answers the body's rows, cell for cell, in order, with the same names and types`, async () => {
      for (const { params, rows } of ANSWERS[key]) {
        expect(await sameAnswer(W1_PUBLIC_READS[key], params), `${key} with ${JSON.stringify(params)}`).toBe(rows);
      }
    });
  }

  it("each twin answers what its admin read answers, for every parameter set", async () => {
    for (const key of TWINS) {
      for (const { params, rows } of ANSWERS[key]) {
        const label = `${W1_PUBLIC_READS[key].signature} against ${W1_READS[key].signature} with ${JSON.stringify(params)}`;
        expect(await sameRows(label, W1_READS[key].call, W1_PUBLIC_READS[key].call, params), label).toBe(rows);
      }
    }
  });

  it("flash sale: the held candidates come back for the reader to decide on, ahead of the typed ones, and the scan stops at 25", async () => {
    const { rows } = await db.query<{ id: string }>(W1_PUBLIC_READS.flashSaleCurrent.call, flashWindow("TH", nov(1)));
    const ids = rows.map((row) => row.id);
    expect(ids).toHaveLength(25);
    for (const held of ["11", "12", "13", "14", "15", "17"]) expect(ids, held).toContain(oid(held).toHexString());
    expect(ids).not.toContain(oid("16").toHexString());
    expect(ids).not.toContain(oid((0x100 + 29).toString(16)).toHexString());
  });

  it("refuse what the statement refuses, with its SQLSTATE: a NUL in any text argument (22021) and a window end that is no instant (22007)", async () => {
    for (const read of READS) {
      const probe = read.probe ?? [];
      for (let index = 0; index < read.args.length; index += 1) {
        const nul = probe.map((value, at) => (at === index ? "T\u0000H" : value));
        await expect(db.query(read.body, nul), `${read.signature} $${index + 1}`).rejects.toMatchObject({ code: "22021" });
        await expect(db.query(read.call, nul), `${read.signature} $${index + 1}`).rejects.toMatchObject({ code: "22021" });
      }
    }
    const flash = W1_PUBLIC_READS.flashSaleCurrent;
    for (const index of [1, 2]) {
      const bad = flashWindow("TH", nov(1)).map((value, at) => (at === index ? "not a time" : value));
      await expect(db.query(flash.body, bad), `${flash.signature} $${index + 1}`).rejects.toMatchObject({ code: "22007" });
      await expect(db.query(flash.call, bad), `${flash.signature} $${index + 1}`).rejects.toMatchObject({ code: "22007" });
    }
  });
});
