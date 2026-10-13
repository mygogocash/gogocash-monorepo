import { readFileSync } from "node:fs";

import {
  APP_CHROME_SLOTS,
  isKnownChromeDestination,
  resolveAppChromeMatrix,
  resolveFeatureBadge,
  SEEDED_COUNTRIES,
  type AppChromeRowLike,
} from "@gogocash/contracts";
import { BSON, BSONRegExp, BSONSymbol, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { W1_READS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { readAdminAppChromeView } from "../src/w1/app-chrome.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// The Worker's read of GET /admin/app-chrome (readAdminAppChromeView) against
// Nest's answer for the same documents (AppChromeService.getView over the
// driver's lean() rows), on the approved D1 draft in PGlite, written through
// the bridge's own path. nestView below is that computation, written out in
// this spec. A pinned gap asserts the Worker's answer and that Nest's differs,
// so a fix shows up as a failing pin.

type Doc = Record<string, unknown>;
type Raw = Uint8Array;
type Source = Doc | Raw;
type View = Awaited<ReturnType<typeof readAdminAppChromeView>>;

const T0 = new Date("2026-09-01T00:00:00.000Z");
const T1 = new Date("2026-09-28T00:00:00.000Z");
const T2 = new Date("2026-10-01T03:04:05.678Z");
const A = "64f0c0ffee0000000000a001";
const hex4 = (i: number) => i.toString(16).padStart(4, "0");
const chromeId = (i: number) => new ObjectId(`66f0c0de00000000000a${hex4(i)}`);
const countryId = (i: number) => new ObjectId(`66f0c0de00000000000c${hex4(i)}`);

/** A registry document: _id 66f0c0de00000000000c + hex4(i). */
const country = (i: number, iso2: unknown, name = "Country", timezone = "UTC"): Doc => ({
  _id: countryId(i),
  iso2,
  name,
  timezone,
  locale_ids: ["en"],
  payout_rails: [],
  fee_lane: "USD",
  updated_at: T0,
  updated_by: "seed:countries",
});

/** A chrome row: _id 66f0c0de00000000000a + hex4(i). */
const r = (i: number, market: unknown, slot: unknown, destination: unknown, extra: Doc = {}): Doc => ({
  _id: chromeId(i),
  market,
  slot,
  destination,
  ...extra,
});

/** The updated_at and updated_by a row carries when the case does not set its own. */
const U: Doc = { updated_at: T2, updated_by: A };

/** The same document without one field. */
const without = (document: Doc, field: string): Doc => {
  const copy: Doc = { ...document };
  delete copy[field];
  return copy;
};

const F1_COUNTRIES = (): Doc[] => [
  country(1, "VN", "Vietnam", "Asia/Ho_Chi_Minh"),
  country(2, "TH", "Thailand", "Asia/Bangkok"),
  country(3, "PH", "Philippines", "Asia/Manila"),
  country(4, "LA", "Laos", "Asia/Vientiane"),
  country(5, "SG", "Singapore", "Asia/Singapore"),
];

const F2_CHROME = (): Doc[] => [
  r(1, "jp", "bottom_nav_4", "hidden", { ...U }),
  r(2, " KR ", "feature.quest", "hidden", { ...U }),
];

const F3_CHROME = (): Doc[] => [
  r(1, "VN", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" }),
  r(2, "PH", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" }),
  r(3, "TH", "feature.spend", "live", { badge: "beta", ...U }),
  r(4, "TH", "mobile.density", "3", { badge: "none", ...U }),
  r(5, "TH", "customer.shell", "v2", { badge: "none", ...U }),
  r(6, "VN", "feature.quest", "hidden", { badge: "none", ...U }),
  r(7, "SG", "feature.golink", "coming_soon", { badge: "beta", ...U }),
  r(8, "JP", "bottom_nav_4", "hidden", { badge: "none", ...U }),
];

const F5_COUNTRIES = (): Doc[] => [
  country(1, "TH", "Thailand", "Asia/Bangkok"),
  country(2, "VN", "Vietnam", "Asia/Ho_Chi_Minh"),
];

const F5_CHROME = (): Doc[] => [
  r(1, "th", "bottom_nav_4", "favorites", { ...U }),
  r(2, " TH ", "bottom_nav_4", "hidden", { ...U }),
  r(3, "KR", "bottom_nav_4", "favorites", { ...U }),
  r(4, "jp", "bottom_nav_4", "favorites", { ...U }),
  r(5, "Th", "feature.quest", "hidden", { ...U }),
  r(6, "TH", "feature.quest", "live", { ...U }),
];

const F6_COUNTRIES = (): Doc[] => [country(1, "vn"), country(2, "ZZ"), country(3, null), country(4, "12")];

const F6B_COUNTRIES = (): Doc[] => [without(country(1, "x"), "iso2"), country(2, "TH", "Thailand", "Asia/Bangkok")];

const F7_CHROME = (): Doc[] => [
  r(1, "TH", "mobile.density", new Int32(3), { ...U }),
  r(2, "VN", "mobile.density", new Double(5), { updated_at: new Date(-1), updated_by: A }),
  r(3, "PH", "mobile.density", Long.fromNumber(3), { updated_at: new Date(-65322892800000), updated_by: A }),
  r(4, new BSONSymbol("vn"), "feature.quest", "live", {
    badge: new BSONSymbol("beta"),
    updated_at: "2026-10-01",
    updated_by: new Int32(7),
  }),
  r(5, "LA", "feature.gogopass", "live", { badge: "BETA", updated_by: A }),
  r(6, "SG", "customer.shell", "v2", { updated_at: new Date(Date.UTC(10000, 0, 1)), updated_by: null }),
  r(7, "ID", "mobile.density", Decimal128.fromString("3"), { ...U }),
  r(8, new Int32(5), "bottom_nav_4", "hidden", { ...U }),
  r(9, "ID", "Bottom_nav_4", "hidden", { ...U }),
  r(10, "MM", "bottom_nav_4", "Hidden", { ...U }),
  r(11, "MY", "mobile.density", new Int32(3), { ...U, "dotted.name": new Int32(1) }),
  r(12, "KH", "feature.spend", "live", { badge: "beta", updated_at: T2, updated_by: new BSONSymbol("ops") }),
];

/** Nest's recorded rows for F7, in load order (the plan's expected list). */
const F7_RECORDED: Doc[] = [
  { market: "TH", slot: "mobile.density", destination: "3", updated_at: "2026-10-01T03:04:05.678Z", updated_by: A },
  { market: "VN", slot: "mobile.density", destination: "5", updated_at: "1969-12-31T23:59:59.999Z", updated_by: A },
  { market: "PH", slot: "mobile.density", destination: "3", updated_at: "-000100-01-01T00:00:00.000Z", updated_by: A },
  { market: "vn", slot: "feature.quest", destination: "live", badge: "beta" },
  { market: "LA", slot: "feature.gogopass", destination: "live", updated_by: A },
  { market: "SG", slot: "customer.shell", destination: "v2", updated_at: "+010000-01-01T00:00:00.000Z" },
  { market: "MY", slot: "mobile.density", destination: "3", updated_at: "2026-10-01T03:04:05.678Z", updated_by: A },
  { market: "KH", slot: "feature.spend", destination: "live", badge: "beta", updated_at: "2026-10-01T03:04:05.678Z", updated_by: "ops" },
];

const int32le = (value: number): number[] => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
const int64le = (value: bigint): number[] => Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
/** A BSON string value (length prefix, bytes, NUL) from raw bytes. */
const stringValue = (bytes: number[]): number[] => [...int32le(bytes.length + 1), ...bytes, 0x00];
/** Bytes that are not UTF-8. */
const NOT_UTF8 = [0xff, 0xfe];

/** One element with a hand-written value. */
function element(type: number, name: string, value: number[]): Raw {
  return Uint8Array.from([type, ...new TextEncoder().encode(name), 0, ...value]);
}

/** A raw BSON document from element bytes. */
function documentOf(...elements: Raw[]): Raw {
  const size = 4 + elements.reduce((total, item) => total + item.length, 0) + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  let at = 4;
  for (const item of elements) {
    out.set(item, at);
    at += item.length;
  }
  return out;
}

/** The element bytes js-bson writes for these fields. */
function elementsOf(fields: Doc): Raw {
  const bytes = BSON.serialize(fields);
  return bytes.subarray(4, bytes.length - 1);
}

/** sort({ iso2: 1 }) for the iso2 shapes these cases store (a string, null or missing): null and missing first, then UTF-8 bytes, ties in insertion order. */
function mongoIso2Order(docs: readonly Doc[]): Doc[] {
  const rank = (d: Doc) => (d.iso2 === undefined || d.iso2 === null ? 0 : 1);
  return docs
    .map((d, i) => ({ d, i }))
    .sort(
      (a, b) =>
        rank(a.d) - rank(b.d) ||
        (rank(a.d) === 1 ? Buffer.compare(Buffer.from(String(a.d.iso2)), Buffer.from(String(b.d.iso2))) : 0) ||
        a.i - b.i,
    )
    .map((x) => x.d);
}

/** AppChromeService.getView() over these stored documents, in insertion order. A refusal is Nest's 500. */
function nestView(chromeRaws: readonly Raw[], countryRaws: readonly Raw[]): { status: 200; body: string } | { status: 500 } {
  let rows: Doc[];
  let codes: string[];
  try {
    rows = chromeRaws.map((raw) => BSON.deserialize(raw) as Doc);
    const countries = countryRaws.map((raw) => BSON.deserialize(raw) as Doc);
    codes =
      countries.length === 0
        ? SEEDED_COUNTRIES.map((entry) => entry.iso2)
        : mongoIso2Order(countries).map((row) => {
            const iso2 = String(row.iso2);
            String(row.name);
            String(row.timezone);
            return iso2;
          });
  } catch {
    return { status: 500 };
  }
  const recorded = rows.flatMap((row) => {
    if (typeof row.market !== "string" || !isKnownChromeDestination(row.slot, row.destination)) return [];
    const badge = typeof row.badge === "string" ? resolveFeatureBadge(String(row.destination), row.badge) : undefined;
    return [
      {
        market: row.market,
        slot: String(row.slot),
        destination: String(row.destination),
        ...(badge && badge !== "none" ? { badge } : {}),
        updated_at: row.updated_at instanceof Date ? row.updated_at : undefined,
        updated_by: typeof row.updated_by === "string" ? row.updated_by : undefined,
      },
    ];
  });
  return {
    status: 200,
    body: JSON.stringify({ chrome: resolveAppChromeMatrix(rows as unknown as AppChromeRowLike[], codes), recorded }),
  };
}

let database: AdminDatabase;

beforeAll(async () => {
  database = await adminDatabase();
}, 120_000);

beforeEach(async () => {
  await database.db.exec("DELETE FROM app_config.market_app_chrome; DELETE FROM app_config.countries");
});

afterAll(async () => {
  await database.close();
});

const toRaw = (source: Source): Raw => (source instanceof Uint8Array ? source : BSON.serialize(source));

/** Loads the documents the bridge's way, in array order; returns their bytes for the oracle. */
async function seed(chrome: readonly Source[], countries: readonly Source[] = []): Promise<{ chromeRaws: Raw[]; countryRaws: Raw[] }> {
  const chromeRaws = chrome.map(toRaw);
  const countryRaws = countries.map(toRaw);
  if (chromeRaws.length > 0) await database.load("market_app_chrome", ...chromeRaws);
  if (countryRaws.length > 0) await database.load("countries", ...countryRaws);
  return { chromeRaws, countryRaws };
}

/** The Worker's view, which must equal Nest's answer for the same documents byte for byte. */
async function parity(chromeRaws: readonly Raw[], countryRaws: readonly Raw[]): Promise<View> {
  const view = await readAdminAppChromeView(database.sql);
  const nest = nestView(chromeRaws, countryRaws);
  if (nest.status !== 200) throw new Error("the oracle refused a parity case");
  expect(JSON.stringify(view)).toBe(nest.body);
  return view;
}

describe("GET /admin/app-chrome: the Worker's read against Nest's answer (W1 S2 op 3)", () => {
  it("V1: the source reads market_app_chrome in _id order and the shared countries reader, never app_config.countries", () => {
    const source = readFileSync(new URL("../src/w1/app-chrome.ts", import.meta.url), "utf8");
    // W1 S4a: the statement is the definer function's body (packages/db src/ddl/w1-reads.ts); the module sends its call.
    const body = W1_READS.appChromeAdminRows.body;
    expect(body).toContain("FROM app_config.market_app_chrome");
    expect(body).toContain('ORDER BY id COLLATE "C" ASC');
    expect(body).toContain("(extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_at_ms");
    expect(source).toContain("W1_READS.appChromeAdminRows.call");
    expect(source).not.toMatch(/app_config\.countries/);
    expect(source).toMatch(/from "\.\.\/\.\.\/\.\.\/customer-api\/src\/w1\/countries\.ts"/);
  });

  it("V2: both tables empty: the seeded registry, the launch seed, no recorded row", async () => {
    const { chromeRaws, countryRaws } = await seed([], []);
    const view = await parity(chromeRaws, countryRaws);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(5346);
    expect(Object.keys(view.chrome)).toEqual(["TH", "VN", "PH", "LA", "ID", "SG", "MY", "MM"]);
    expect(view.chrome.VN?.bottom_nav_4).toBe("favorites");
    expect(view.chrome.PH?.bottom_nav_4).toBe("favorites");
    expect(view.recorded).toEqual([]);
  });

  it("V3: the registry alone: keys in byte order, not load order", async () => {
    const { chromeRaws, countryRaws } = await seed([], F1_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(Object.keys(view.chrome)).toEqual(["LA", "PH", "SG", "TH", "VN"]);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(3354);
  });

  it("V4: chrome rows only: the seed order, then the rows' markets in row order", async () => {
    const { chromeRaws, countryRaws } = await seed(F2_CHROME(), []);
    const view = await parity(chromeRaws, countryRaws);
    expect(Object.keys(view.chrome)).toEqual(["TH", "VN", "PH", "LA", "ID", "SG", "MY", "MM", "JP", "KR"]);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(6964);
  });

  it("V5: the realistic set: the same bytes as Nest, recorded in load order, badges as the contracts resolve them", async () => {
    const { chromeRaws, countryRaws } = await seed(F3_CHROME(), F1_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(5156);
    expect(view.recorded.map((entry) => entry.market)).toEqual(["VN", "PH", "TH", "TH", "TH", "VN", "SG", "JP"]);
    expect(view.recorded.find((entry) => entry.slot === "feature.spend")).toMatchObject({ market: "TH", badge: "beta" });
    const golink = view.recorded.find((entry) => entry.slot === "feature.golink");
    expect(golink).toBeDefined();
    expect(golink).not.toHaveProperty("badge");
    for (const entry of view.recorded.filter((item) => item.slot !== "feature.spend" && item.slot !== "feature.golink")) {
      expect(entry).not.toHaveProperty("badge");
    }
  });

  it("V6: order-sensitive: the last matching row wins, ' TH ' normalises, and a later row beats an earlier one", async () => {
    const { chromeRaws, countryRaws } = await seed(F5_CHROME(), F5_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(view.chrome.TH?.bottom_nav_4).toBe("hidden");
    expect(view.chrome.TH?.features.quest).toBe("live");
    expect(Object.keys(view.chrome)).toEqual(["TH", "VN", "KR", "JP"]);
    expect(view.recorded.map((entry) => entry.market)).toEqual(["th", " TH ", "KR", "jp", "Th", "TH"]);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(3551);
  });

  it("V7: rows are read in _id order, not load order", async () => {
    const expected = nestView(F5_CHROME().map(toRaw), F5_COUNTRIES().map(toRaw));
    if (expected.status !== 200) throw new Error("the oracle refused F5");
    await seed([...F5_CHROME()].reverse(), F5_COUNTRIES());
    expect(JSON.stringify(await readAdminAppChromeView(database.sql))).toBe(expected.body);
  });

  it("V8: registry byte order with NULLS FIRST, and an integer-like key first", async () => {
    const { chromeRaws, countryRaws } = await seed([r(1, "VN", "bottom_nav_4", "hidden", { ...U })], F6_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(Object.keys(view.chrome)).toEqual(["12", "null", "ZZ", "vn", "VN"]);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(3490);
  });

  it("V9: a missing iso2 prints undefined and sorts first", async () => {
    const { chromeRaws, countryRaws } = await seed([], F6B_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(Object.keys(view.chrome)).toEqual(["undefined", "TH"]);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(1361);
  });

  it("V10: an explicit null and a missing iso2 sort by _id: the earlier id first", async () => {
    const first = await seed([], [without(country(1, "x"), "iso2"), country(2, null)]);
    const view = await parity(first.chromeRaws, first.countryRaws);
    expect(Object.keys(view.chrome).slice(0, 2)).toEqual(["undefined", "null"]);
    await database.db.exec("DELETE FROM app_config.countries");
    const swapped = await seed([], [country(1, null), without(country(2, "x"), "iso2")]);
    const other = await parity(swapped.chromeRaws, swapped.countryRaws);
    expect(Object.keys(other.chrome).slice(0, 2)).toEqual(["null", "undefined"]);
  });

  it("V11: a duplicate iso2 prints one key", async () => {
    const { chromeRaws, countryRaws } = await seed([], [country(1, "TH", "Thailand", "Asia/Bangkok"), country(2, "TH", "Thailand", "Asia/Bangkok")]);
    const view = await parity(chromeRaws, countryRaws);
    expect(Object.keys(view.chrome)).toEqual(["TH"]);
  });

  it("V12: a __proto__ iso2 leaves no own key, and the JSON is valid", async () => {
    const { chromeRaws, countryRaws } = await seed([], [country(1, "__proto__"), country(2, "TH", "Thailand", "Asia/Bangkok")]);
    const view = await parity(chromeRaws, countryRaws);
    expect(Object.keys(view.chrome)).not.toContain("__proto__");
    expect(() => JSON.parse(JSON.stringify(view))).not.toThrow();
  });

  it("V13: BSON types: each value reads as the driver hands it over, and the recorded rows match", async () => {
    const { chromeRaws, countryRaws } = await seed(F7_CHROME(), F5_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(Buffer.byteLength(JSON.stringify(view))).toBe(6972);
    expect(Object.keys(view.chrome)).toEqual(["TH", "VN", "PH", "LA", "SG", "ID", "MM", "MY", "KH"]);
    expect(JSON.parse(JSON.stringify(view.recorded))).toEqual(F7_RECORDED);
  });

  it("V14: an updated_at past the JS date range reads as null", async () => {
    const doc = documentOf(
      elementsOf({ _id: chromeId(1), market: "TH", slot: "mobile.density", destination: "3" }),
      element(0x09, "updated_at", int64le(8640000000000001n)),
    );
    const { chromeRaws, countryRaws } = await seed([doc], F5_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(JSON.parse(JSON.stringify(view.recorded))[0].updated_at).toBeNull();
    expect(JSON.stringify(view)).toContain('"updated_at":null');
  });

  it("V15: a repeated destination takes the last occurrence, everywhere", async () => {
    const doc = documentOf(
      elementsOf({ _id: chromeId(1), market: "TH", slot: "bottom_nav_4" }),
      elementsOf({ destination: "hidden" }),
      elementsOf({ destination: "favorites" }),
    );
    const { chromeRaws, countryRaws } = await seed([doc], F5_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(view.chrome.TH?.bottom_nav_4).toBe("favorites");
    expect(view.recorded[0]?.destination).toBe("favorites");
  });

  it("V16: a BSON undefined destination is absent: the seed applies and no row is recorded", async () => {
    const doc = documentOf(elementsOf({ _id: chromeId(1), market: "VN", slot: "bottom_nav_4" }), element(0x06, "destination", []));
    const { chromeRaws, countryRaws } = await seed([doc], F5_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(view.chrome.VN?.bottom_nav_4).toBe("favorites");
    expect(view.recorded).toEqual([]);
  });

  it("V17: a root DBRef-shaped chrome document has no fields", async () => {
    const doc = BSON.serialize({ _id: chromeId(1), $ref: "x", $id: 1, market: "TH", slot: "feature.quest", destination: "hidden" });
    const { chromeRaws, countryRaws } = await seed([doc], F5_COUNTRIES());
    const view = await parity(chromeRaws, countryRaws);
    expect(view.chrome.TH?.features.quest).toBe("live");
    expect(view.recorded).toEqual([]);
  });

  describe("documents the driver refuses fail the whole read, as Nest's find() does", () => {
    const refused: [string, () => Raw][] = [
      [
        "invalid UTF-8 in an unrelated field",
        () =>
          documentOf(
            elementsOf({ _id: chromeId(1), market: "TH", slot: "bottom_nav_4", destination: "hidden" }),
            element(0x02, "note", [...int32le(3), 0xff, 0xfe, 0x00]),
          ),
      ],
      [
        "a regex JS cannot compile, in the text extras",
        () => BSON.serialize({ _id: chromeId(1), market: "TH", slot: "bottom_nav_4", destination: "hidden", note: new BSONRegExp("(?i)x", "") }),
      ],
      [
        "a subtype-2 binary whose inner length lies",
        () =>
          documentOf(
            elementsOf({ _id: chromeId(1), market: "TH", slot: "bottom_nav_4", destination: "hidden" }),
            element(0x05, "blob", [...int32le(6), 0x02, ...int32le(1), 0x61, 0x62]),
          ),
      ],
    ];

    it.each(refused)("%s", async (_name, build) => {
      const doc = build();
      expect(nestView([doc], []).status).toBe(500);
      await seed([doc]);
      await expect(readAdminAppChromeView(database.sql)).rejects.toThrow();
    });
  });

  it("V19: pinned gap 8: a non-string iso2 prints undefined here, where Nest prints 12", async () => {
    await seed([], [country(1, new Int32(12)), country(2, "TH", "Thailand", "Asia/Bangkok")]);
    const view = await readAdminAppChromeView(database.sql);
    expect(Object.keys(view.chrome)).toEqual(["undefined", "TH"]);
    // Nest's keys, hand-written: Mongo sorts the Int32 before the strings, and String(12) is "12".
    expect(Object.keys(view.chrome)).not.toEqual(["12", "TH"]);
  });

  it("V20: pinned gap 8: a registry document the driver refuses is read here, and fails Nest's read", async () => {
    const refusedCountry = documentOf(
      elementsOf({ _id: countryId(2), iso2: "VN", name: "Vietnam", timezone: "UTC" }),
      element(0x02, "note", stringValue(NOT_UTF8)),
    );
    const { chromeRaws, countryRaws } = await seed([], [country(1, "TH", "Thailand", "Asia/Bangkok"), refusedCountry]);
    const view = await readAdminAppChromeView(database.sql);
    expect(Object.keys(view.chrome)).toEqual(["TH", "VN"]);
    expect(nestView(chromeRaws, countryRaws).status).toBe(500);
  });

  it("V21: pinned gap 8: a name whose String() throws is read here, and fails Nest's read", async () => {
    const throwingName = BSON.serialize({ _id: countryId(2), iso2: "VN", name: { toString: 1 }, timezone: "UTC" });
    const { chromeRaws, countryRaws } = await seed([], [country(1, "TH", "Thailand", "Asia/Bangkok"), throwingName]);
    const view = await readAdminAppChromeView(database.sql);
    expect(Object.keys(view.chrome)).toEqual(["TH", "VN"]);
    expect(nestView(chromeRaws, countryRaws).status).toBe(500);
  });

  it("V22: pinned DBRef analogue: a root DBRef-shaped registry document keeps its iso2 here, and prints undefined in Nest", async () => {
    const dbref = BSON.serialize({ _id: countryId(3), $ref: "x", $id: 1, iso2: "MM", name: "Myanmar", timezone: "Asia/Yangon" });
    await seed([], [country(1, "TH", "Thailand", "Asia/Bangkok"), country(2, "VN", "Vietnam", "Asia/Ho_Chi_Minh"), dbref]);
    const view = await readAdminAppChromeView(database.sql);
    expect(Object.keys(view.chrome)).toEqual(["MM", "TH", "VN"]);
    expect(Object.keys(view.chrome)).not.toEqual(["undefined", "TH", "VN"]);
  });

  it("V23: 25 generated scenarios match Nest's answer for the same documents", async () => {
    let seedValue = 0xc0ffee;
    const random = () => {
      seedValue = (seedValue * 1103515245 + 12345) & 0x7fffffff;
      return seedValue / 0x7fffffff;
    };
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const ABSENT = Symbol("absent");
    const markets: readonly unknown[] = ["TH", "th", " VN ", "VN", "PH", "ph", "ZZ", "", null, ABSENT, 5, new BSONSymbol("PH"), "ß"];
    const slots: readonly unknown[] = [...APP_CHROME_SLOTS, ...APP_CHROME_SLOTS, "bogus", null, ABSENT];
    const destinations: readonly unknown[] = [
      "quest", "favorites", "hidden", "live", "coming_soon", "3", "5", "legacy", "v2", "LIVE", null, ABSENT,
      3, new Double(5), new Double(3), Long.fromNumber(3), Long.fromNumber(5), Decimal128.fromString("5"),
      new BSONSymbol("live"), true, T2,
    ];
    const badges: readonly unknown[] = ["beta", "none", "BETA", null, ABSENT, new BSONSymbol("beta"), 1];
    const updatedAt: readonly unknown[] = [T2, new Date(-1), "x", null, ABSENT];
    const updatedBy: readonly unknown[] = ["a", new Int32(7), new BSONSymbol("s"), null, ABSENT];
    const iso2s: readonly string[] = ["TH", "VN", "th", "ZZ", "12", "ß", "", "Ü"];

    for (let scenario = 0; scenario < 25; scenario += 1) {
      await database.db.exec("DELETE FROM app_config.market_app_chrome; DELETE FROM app_config.countries");
      const chrome: Doc[] = [];
      const count = 1 + Math.floor(random() * 30);
      for (let i = 0; i < count; i += 1) {
        const fields: Doc = { _id: chromeId(i + 1) };
        const columns: [string, readonly unknown[]][] = [
          ["market", markets],
          ["slot", slots],
          ["destination", destinations],
          ["badge", badges],
          ["updated_at", updatedAt],
          ["updated_by", updatedBy],
        ];
        for (const [name, values] of columns) {
          const value = pick(values);
          if (value !== ABSENT) fields[name] = value;
        }
        if (random() < 0.2) fields["dotted.extra"] = 1;
        if (random() < 0.1) Object.assign(fields, { $ref: "x", $id: 1 });
        chrome.push(fields);
      }
      const countries: Doc[] = [];
      const countryCount = Math.floor(random() * 13);
      for (let i = 0; i < countryCount; i += 1) countries.push(country(i + 1, pick(iso2s), "n", "UTC"));
      if (random() < 0.3) {
        countries.push(
          pick([true, false])
            ? country(countryCount + 1, null, "n", "UTC")
            : without(country(countryCount + 1, "x", "n", "UTC"), "iso2"),
        );
      }
      const { chromeRaws, countryRaws } = await seed(chrome, countries);
      const view = await readAdminAppChromeView(database.sql);
      const nest = nestView(chromeRaws, countryRaws);
      if (nest.status !== 200) throw new Error(`scenario ${scenario}: the oracle refused generated documents`);
      expect(JSON.stringify(view), `scenario ${scenario}`).toBe(nest.body);
    }
  }, 120_000);
});
