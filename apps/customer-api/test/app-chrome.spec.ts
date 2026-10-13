import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import querystring from "node:querystring";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import {
  APP_CHROME_SLOTS,
  COMPILED_DEFAULT_APP_CHROME,
  resolveAppChrome,
  type AppChromeRowLike,
} from "@gogocash/contracts";
import { BSON, BSONRegExp, BSONSymbol, Binary, Decimal128, Double, Long, ObjectId } from "mongodb";
import type { Client as PgClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp } from "../src/app.ts";
import { parseExpressQuery } from "../../../packages/workers-kernel/src/http/query.ts";
import { lazySqlClient, type SqlClient } from "../../../packages/workers-kernel/src/sql.ts";

// Express's own response helpers, as Nest's res.json runs them.
const requireFromHere = createRequire(import.meta.url);
const etag = requireFromHere("etag") as (body: Buffer, options: { weak: boolean }) => string;
const fresh = requireFromHere("fresh") as (
  reqHeaders: Record<string, string | undefined>,
  resHeaders: Record<string, string | undefined>,
) => boolean;

const contract = (() => {
  const result = validateContract(
    JSON.parse(readFileSync(new URL("../../../packages/db/contracts/code/market_app_chrome.json", import.meta.url), "utf8")),
  );
  if (!result.ok) throw new Error("market_app_chrome contract invalid");
  return result.contract;
})();
const target = { model: modelFor(contract), schema: "app_config" };

let db: PGlite;
let bridge: SqlQueryable;
let sql: SqlClient;
let srcTs = 1n;
let nextId = 0x66f0_0000;

// One database for the file: applying the whole D1 draft per test dominated
// the run. Only market_app_chrome is written, and every test starts it empty.
beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  const query = async (text: string, params?: readonly unknown[]) => {
    const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rows.length };
  };
  bridge = { query: query as SqlQueryable["query"] };
  sql = { query: query as SqlClient["query"] };
});

beforeEach(async () => {
  await db.query("DELETE FROM app_config.market_app_chrome");
});

afterAll(async () => {
  await db.close();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A fresh ObjectId, increasing in call order (insertion order = _id order). */
function oid(): ObjectId {
  nextId += 1;
  return new ObjectId(nextId.toString(16).padStart(24, "0"));
}

/** Loads raw BSON documents exactly as the sync bridge would. */
async function loadRaw(...documents: Uint8Array[]) {
  const binder = createBinder();
  for (const raw of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, "gogocash.market_app_chrome", target, toPg(target.model, raw), srcTs);
  }
}

/** Loads Mongo-shaped documents (each gets the next _id unless it has one). */
async function load(...documents: Record<string, unknown>[]) {
  await loadRaw(...documents.map((document) => BSON.serialize({ _id: oid(), ...document })));
}

function app() {
  return createApp();
}

async function get(path: string, init: RequestInit = {}, client: SqlClient = sql) {
  const response = await app().request(path, init, { sql: client });
  return { response, text: await response.text() };
}

async function chrome(path: string) {
  const { response, text } = await get(path);
  expect(response.status).toBe(200);
  return JSON.parse(text) as typeof COMPILED_DEFAULT_APP_CHROME & { market: string | null };
}

/** A raw BSON document from element bytes. */
function documentOf(...elements: Uint8Array[]): Uint8Array {
  const size = 4 + elements.reduce((total, element) => total + element.length, 0) + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  let at = 4;
  for (const element of elements) {
    out.set(element, at);
    at += element.length;
  }
  return out;
}

/** The element bytes js-bson writes for these fields. */
function elementsOf(fields: Record<string, unknown>): Uint8Array {
  const bytes = BSON.serialize(fields);
  return bytes.subarray(4, bytes.length - 1);
}

/** One element with a hand-written value. */
function element(type: number, name: string, value: number[]): Uint8Array {
  return Uint8Array.from([type, ...new TextEncoder().encode(name), 0, ...value]);
}

function int32le(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
}

/** A BSON string value (length prefix, bytes, NUL) from raw bytes. */
function stringValue(bytes: number[]): number[] {
  return [...int32le(bytes.length + 1), ...bytes, 0x00];
}

/** A code-with-scope value: total length, the code string, the scope document. */
function codeWithScope(code: number[], scope: Uint8Array): number[] {
  const text = stringValue(code);
  return [...int32le(4 + text.length + scope.length), ...text, ...scope];
}

/** Bytes that are not UTF-8. */
const NOT_UTF8 = [0xff, 0xfe];

/** What the bridge wrote for a row: whether its extras are text or bytes. */
async function extrasForm(): Promise<{ ejson: boolean; bytes: boolean }[]> {
  const { rows } = await db.query<{ ejson: boolean; bytes: boolean }>(
    `SELECT _extra_ejson IS NOT NULL AS ejson, _extra_bson IS NOT NULL AS bytes
       FROM app_config.market_app_chrome ORDER BY id`,
  );
  return rows;
}

/**
 * Nest's answer for the same documents, computed the way Nest computes it:
 * the driver's js-bson deserialize (utf8 validation on, longs and values
 * promoted), Express 5's node:querystring parse, ValidationPipe's String(),
 * knownQueryMarket, and the same resolveAppChrome.
 */
function nestAnswer(raws: readonly Uint8Array[], path: string): { status: number; body?: string } {
  let rows: AppChromeRowLike[];
  try {
    rows = raws.map((raw) => BSON.deserialize(raw) as AppChromeRowLike);
  } catch {
    return { status: 500 };
  }
  const url = new URL(path, "http://localhost");
  const raw = querystring.parse(url.search.slice(1)).market;
  const market = raw === undefined ? undefined : String(raw);
  const trimmed = market?.trim().toUpperCase();
  const code = trimmed !== undefined && /^[A-Z]{2}$/.test(trimmed) ? trimmed : null;
  return { status: 200, body: JSON.stringify({ ...resolveAppChrome(rows, code), market: code }) };
}

const VN_BODY =
  '{"bottom_nav_4":"hidden","features":{"golink":"coming_soon","quest":"live","gogopass":"live","gototrack":"live",' +
  '"referral":"live","credit_score":"live","missing_order":"live","spend":"live","compare":"hidden","onboarding":"hidden",' +
  '"welcome_v2":"hidden","chat":"hidden","support_chat":"hidden"},"feature_badges":{"golink":"none","quest":"beta",' +
  '"gogopass":"none","gototrack":"none","referral":"none","credit_score":"none","missing_order":"none","spend":"none",' +
  '"compare":"none","onboarding":"none","welcome_v2":"none","chat":"none","support_chat":"none"},"desktop":{"quest_pill":true},' +
  '"profile_quest_history":true,"mobile":{"density":3},"customer":{"shell":"v2"},"market":"VN"}';

const at = new Date("2026-10-01T03:04:05.678Z");
const row = (market: unknown, slot: unknown, destination: unknown, extra: Record<string, unknown> = {}) => ({
  market,
  slot,
  destination,
  updated_at: at,
  updated_by: "admin-1",
  ...extra,
});

describe("GET /app-chrome query", () => {
  it('reads in _id order with COLLATE "C", the stand-in for Mongo\'s natural order', () => {
    const source = readFileSync(new URL("../src/w1/app-chrome.ts", import.meta.url), "utf8");
    expect(source).toMatch(/FROM app_config\.market_app_chrome\s+ORDER BY id COLLATE "C" ASC`/);
  });
});

describe("GET /app-chrome on Workers, against the bridge's rows", () => {
  it("answers Nest's JSON byte for byte: key order, Express's content type, length and weak ETag", async () => {
    await load(
      row("VN", "bottom_nav_4", "hidden"),
      row("VN", "feature.golink", "coming_soon", { badge: "beta" }),
      row("VN", "feature.quest", "live", { badge: "beta" }),
      row("VN", "feature.spend", "live"),
      row("VN", "mobile.density", "3"),
      row("VN", "customer.shell", "v2"),
      row("TH", "bottom_nav_4", "favorites"),
    );
    const { response, text } = await get("/app-chrome?market=vn");
    expect(response.status).toBe(200);
    expect(text).toBe(VN_BODY);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(VN_BODY)));
    expect(response.headers.get("etag")).toBe(etag(Buffer.from(VN_BODY), { weak: true }));
    // Nothing else Nest's route sets: no Cache-Control decorator on it.
    expect(response.headers.get("cache-control")).toBeNull();
  });

  it("answers the compiled default with market null when the query names no market", async () => {
    await load(row("TH", "bottom_nav_4", "hidden"));
    const { text } = await get("/app-chrome");
    expect(text).toBe(JSON.stringify({ ...COMPILED_DEFAULT_APP_CHROME, market: null }));
  });

  describe("with an empty table", () => {
    it("answers the compiled Quest default for no market and for TH", async () => {
      expect((await get("/app-chrome")).text).toBe(JSON.stringify({ ...COMPILED_DEFAULT_APP_CHROME, market: null }));
      expect((await get("/app-chrome?market=TH")).text).toBe(
        JSON.stringify({ ...COMPILED_DEFAULT_APP_CHROME, market: "TH" }),
      );
    });

    it("still answers the VN and PH launch seed (Favorites) with Quest on", async () => {
      for (const market of ["VN", "PH"]) {
        const body = await chrome(`/app-chrome?market=${market}`);
        expect(body).toEqual({ ...COMPILED_DEFAULT_APP_CHROME, bottom_nav_4: "favorites", market });
        expect(body.features.quest).toBe("live");
      }
    });
  });

  describe("query input, as Express's simple parser and ValidationPipe's String() hand it over", () => {
    const cases: [string, string, string | null, "hidden" | "quest"][] = [
      ["absent", "/app-chrome", null, "quest"],
      ["blank", "/app-chrome?market=", null, "quest"],
      ["no '='", "/app-chrome?market", null, "quest"],
      ["only spaces", "/app-chrome?market=%20%20", null, "quest"],
      ["lower case", "/app-chrome?market=th", "TH", "hidden"],
      ["mixed case, '+' and a tab around it", "/app-chrome?market=+tH%09", "TH", "hidden"],
      ["a repeated key (an array, joined by String())", "/app-chrome?market=TH&market=TH", null, "quest"],
      ["unknown extra params beside it", "/app-chrome?market=TH&foo=bar&market%5B%5D=VN", "TH", "hidden"],
      ["bracket syntax, which the simple parser keeps as its own key", "/app-chrome?market%5B%5D=TH", null, "quest"],
      ["a differently cased key", "/app-chrome?Market=TH", null, "quest"],
      ["a percent-encoded key", "/app-chrome?%6Darket=th", "TH", "hidden"],
      ["an unknown two-letter code (named, but the compiled default)", "/app-chrome?market=zz", "ZZ", "quest"],
      ["three letters", "/app-chrome?market=THA", null, "quest"],
      ["a digit", "/app-chrome?market=T1", null, "quest"],
      ["ß, which toUpperCase() makes SS", "/app-chrome?market=%C3%9F", "SS", "quest"],
      ["an undecodable escape", "/app-chrome?market=%E0%A4", null, "quest"],
      ["the 1000th pair", `/app-chrome?${"a=1&".repeat(999)}market=th`, "TH", "hidden"],
      ["past node:querystring's 1000 pairs", `/app-chrome?${"a=1&".repeat(1000)}market=th`, null, "quest"],
      ["after 999 empty '&' segments", `/app-chrome?${"&".repeat(999)}market=th`, "TH", "hidden"],
      ["after 1000 empty '&' segments, which count as pairs", `/app-chrome?${"&".repeat(1000)}market=th`, null, "quest"],
    ];

    it.each(cases)("%s", async (_name, path, market, tab) => {
      await load(row("TH", "bottom_nav_4", "hidden"));
      const { response, text } = await get(path);
      expect(response.status).toBe(200);
      const body = JSON.parse(text);
      expect(body.market).toBe(market);
      expect(body.bottom_nav_4).toBe(tab);
      expect(text).toBe(nestAnswer([BSON.serialize({ _id: new ObjectId(), ...row("TH", "bottom_nav_4", "hidden") })], path).body);
    });

    it("parses every query string exactly as node:querystring does", () => {
      const tokens = ["market", "m", "=", "=", "&", "&", "%", "%2", "%41", "%6D", "%C3", "%9F", "%C2", "%E0", "+", " ", "é", "Ơ", "Ā", " ", "th", "z", "[]"];
      let seed = 0x5eed;
      const random = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
      for (let n = 0; n < 4000; n += 1) {
        let qs = "";
        const length = Math.floor(random() * 14);
        for (let i = 0; i < length; i += 1) qs += tokens[Math.floor(random() * tokens.length)];
        expect(Object.entries(parseExpressQuery(qs)), qs).toEqual(Object.entries(querystring.parse(qs)));
      }
    });
  });

  describe("rows, as find().lean() reads them", () => {
    it("lets the last row win when two markets normalise alike, in _id order", async () => {
      await load(row("th", "bottom_nav_4", "favorites"), row(" TH ", "bottom_nav_4", "hidden"));
      expect((await chrome("/app-chrome?market=TH")).bottom_nav_4).toBe("hidden");
    });

    it("follows _id order, not load order", async () => {
      const [first, second] = [oid(), oid()];
      await load({ ...row(" TH ", "bottom_nav_4", "hidden"), _id: second }, { ...row("th", "bottom_nav_4", "favorites"), _id: first });
      expect((await chrome("/app-chrome?market=TH")).bottom_nav_4).toBe("hidden");
    });

    it("keeps the launch seed for a missing 4th-tab destination but not for an explicit null", async () => {
      await load({ market: "VN", slot: "bottom_nav_4" }, { market: "PH", slot: "bottom_nav_4", destination: null });
      expect((await chrome("/app-chrome?market=VN")).bottom_nav_4).toBe("favorites");
      expect((await chrome("/app-chrome?market=PH")).bottom_nav_4).toBe("quest");
    });

    it("ignores a row whose market or slot is missing, null, not a string or not exact", async () => {
      await load(
        row(null, "bottom_nav_4", "hidden"),
        { slot: "bottom_nav_4", destination: "hidden" },
        row(7, "bottom_nav_4", "hidden"),
        row("TH", null, "hidden"),
        row("TH", "Bottom_nav_4", "hidden"),
        row("THA", "bottom_nav_4", "hidden"),
      );
      expect(await chrome("/app-chrome?market=TH")).toEqual({ ...COMPILED_DEFAULT_APP_CHROME, market: "TH" });
    });

    it("draws no Quest tab while Quest is off, and the pill and history follow the feature", async () => {
      await load(row("TH", "feature.quest", "hidden"), row("TH", "bottom_nav_4", "quest"));
      const body = await chrome("/app-chrome?market=TH");
      expect(body.bottom_nav_4).toBe("hidden");
      expect(body.desktop).toEqual({ quest_pill: false });
      expect(body.profile_quest_history).toBe(false);
    });

    it("falls back per cell for unknown destinations", async () => {
      await load(
        row("TH", "bottom_nav_4", "Quest"),
        row("TH", "feature.golink", "on"),
        row("TH", "feature.spend", "LIVE"),
        row("TH", "mobile.density", "4"),
        row("TH", "customer.shell", "V2"),
      );
      const body = await chrome("/app-chrome?market=TH");
      expect(body.bottom_nav_4).toBe("quest");
      expect(body.features.golink).toBe("live");
      expect(body.features.spend).toBe("hidden");
      expect(body.mobile.density).toBe(5);
      expect(body.customer.shell).toBe("legacy");
    });

    it("keeps a Beta badge only as an exact 'beta' on a live feature", async () => {
      await load(
        row("TH", "feature.gogopass", "live", { badge: "beta" }),
        row("TH", "feature.referral", "hidden", { badge: "beta" }),
        row("TH", "feature.gototrack", "live", { badge: "BETA" }),
        row("TH", "feature.compare", "live", { badge: null }),
        row("TH", "feature.chat", "live"),
      );
      const body = await chrome("/app-chrome?market=TH");
      expect(body.feature_badges).toMatchObject({ gogopass: "beta", referral: "none", gototrack: "none", compare: "none", chat: "none" });
      expect(body.features).toMatchObject({ referral: "hidden", compare: "live", chat: "live" });
    });

    it("leaves other markets' rows out of a market's answer", async () => {
      await load(row("VN", "bottom_nav_4", "hidden"), row("VN", "feature.quest", "hidden"));
      expect(await chrome("/app-chrome?market=TH")).toEqual({ ...COMPILED_DEFAULT_APP_CHROME, market: "TH" });
    });
  });

  describe("values the bridge kept in the extras because their BSON type did not fit the column", () => {
    const densities: [string, unknown, number][] = [
      ["Int32 3", 3, 3],
      ["Double 3.0", new Double(3), 3],
      ["Double 5.0", new Double(5), 5],
      ["Long 3", Long.fromNumber(3), 3],
      ["a symbol '3'", new BSONSymbol("3"), 3],
      ["Decimal128 3 (not promoted)", Decimal128.fromString("3"), 5],
      // Promoted or not, a Long past 2^53 can never read as 3 or 5 here.
      ["a Long past 2^53", Long.fromString("9007199254740995"), 5],
      ["Double 3.5", new Double(3.5), 5],
      ["a boolean", true, 5],
    ];

    it.each(densities)("reads a density stored as %s as lean() would", async (_name, destination, density) => {
      const document = BSON.serialize({ _id: oid(), ...row("TH", "mobile.density", destination) });
      await loadRaw(document);
      expect(await extrasForm()).toEqual([{ ejson: true, bytes: expect.any(Boolean) }]);
      const { text } = await get("/app-chrome?market=TH");
      expect(JSON.parse(text).mobile.density).toBe(density);
      expect(text).toBe(nestAnswer([document], "/app-chrome?market=TH").body);
    });

    it("reads a symbol market and a symbol badge as strings", async () => {
      await load(row(new BSONSymbol("vn"), "feature.quest", "live", { badge: new BSONSymbol("beta") }));
      expect((await chrome("/app-chrome?market=VN")).feature_badges.quest).toBe("beta");
    });

    it("counts a 4th-tab destination of another type as recorded, so the launch seed no longer applies", async () => {
      await load(row("VN", "bottom_nav_4", 1));
      expect((await chrome("/app-chrome?market=VN")).bottom_nav_4).toBe("quest");
    });

    const bytesDensities: [string, unknown, number][] = [
      ["Int32 3", 3, 3],
      ["Double 3.0", new Double(3), 3],
      ["Long 3", Long.fromNumber(3), 3],
      ["Long -1 (two's complement)", Long.fromNumber(-1), 5],
      ["a symbol '3'", new BSONSymbol("3"), 3],
    ];

    it.each(bytesDensities)("reads a density stored as %s from the bytes envelope, when another extra forces bytes", async (_name, destination, density) => {
      const document = BSON.serialize({ _id: oid(), ...row("TH", "mobile.density", destination), "dotted.name": 1 });
      await loadRaw(document);
      expect(await extrasForm()).toEqual([{ ejson: false, bytes: true }]);
      const { text } = await get("/app-chrome?market=TH");
      expect(JSON.parse(text).mobile.density).toBe(density);
      expect(text).toBe(nestAnswer([document], "/app-chrome?market=TH").body);
    });

    it("keeps the last of a repeated field name, as js-bson does", async () => {
      const document = documentOf(
        elementsOf({ _id: oid(), market: "TH", slot: "bottom_nav_4" }),
        elementsOf({ destination: "hidden" }),
        elementsOf({ destination: "favorites" }),
      );
      await loadRaw(document);
      expect(await extrasForm()).toEqual([{ ejson: false, bytes: true }]);
      const { text } = await get("/app-chrome?market=TH");
      expect(JSON.parse(text).bottom_nav_4).toBe("favorites");
      expect(text).toBe(nestAnswer([document], "/app-chrome?market=TH").body);
    });

    it("treats a BSON undefined destination as absent, so the launch seed applies", async () => {
      const document = documentOf(
        elementsOf({ _id: oid(), market: "VN", slot: "bottom_nav_4" }),
        element(0x06, "destination", []),
      );
      await loadRaw(document);
      const { text } = await get("/app-chrome?market=VN");
      expect(JSON.parse(text).bottom_nav_4).toBe("favorites");
      expect(text).toBe(nestAnswer([document], "/app-chrome?market=VN").body);
    });

    it("answers 200 for a regex JS can compile", async () => {
      const document = BSON.serialize({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden"), note: new BSONRegExp("^a+$", "i") });
      await loadRaw(document);
      expect((await get("/app-chrome?market=TH")).response.status).toBe(200);
      expect(nestAnswer([document], "/").status).toBe(200);
    });
  });

  describe("a document shaped like a DBRef at its root, which the driver hands lean() as a DBRef", () => {
    const vn = () => row("VN", "bottom_nav_4", "hidden");
    const shapes: [string, () => Uint8Array, "favorites" | "hidden"][] = [
      ["$ref and $id", () => BSON.serialize({ _id: oid(), $ref: "x", $id: 1, ...vn() }), "favorites"],
      ["$ref, $id and a string $db", () => BSON.serialize({ _id: oid(), ...vn(), $ref: "x", $id: new ObjectId(), $db: "d" }), "favorites"],
      ["a symbol $ref", () => BSON.serialize({ _id: oid(), $ref: new BSONSymbol("x"), $id: "a", ...vn() }), "favorites"],
      [
        "a repeated $ref whose last value is a string",
        () => documentOf(elementsOf({ _id: oid(), $ref: 1, $id: 1, ...vn() }), elementsOf({ $ref: "x" })),
        "favorites",
      ],
      // Not DBRef-like, so the row is a plain document and counts.
      ["a $ref that is not a string", () => BSON.serialize({ _id: oid(), $ref: 1, $id: 1, ...vn() }), "hidden"],
      ["a null $id", () => BSON.serialize({ _id: oid(), $ref: "x", $id: null, ...vn() }), "hidden"],
      ["a BSON undefined $id", () => documentOf(elementsOf({ _id: oid(), $ref: "x", ...vn() }), element(0x06, "$id", [])), "hidden"],
      ["no $id", () => BSON.serialize({ _id: oid(), $ref: "x", ...vn() }), "hidden"],
      ["a $db that is not a string", () => BSON.serialize({ _id: oid(), $ref: "x", $id: 1, $db: 1, ...vn() }), "hidden"],
      ["another '$' name beside them", () => BSON.serialize({ _id: oid(), $ref: "x", $id: 1, $x: 1, ...vn() }), "hidden"],
      [
        "a repeated $ref whose last value is not a string",
        () => documentOf(elementsOf({ _id: oid(), $ref: "x", $id: 1, ...vn() }), elementsOf({ $ref: 1 })),
        "hidden",
      ],
    ];

    it.each(shapes)("%s", async (_name, build, tab) => {
      const document = build();
      await loadRaw(document);
      expect(await extrasForm()).toEqual([{ ejson: false, bytes: true }]);
      const { response, text } = await get("/app-chrome?market=VN");
      expect(response.status).toBe(200);
      expect(JSON.parse(text).bottom_nav_4).toBe(tab);
      expect(text).toBe(nestAnswer([document], "/app-chrome?market=VN").body);
    });

    it("hides a Quest switch-off, so the Quest tab, pill and history stay", async () => {
      const document = BSON.serialize({ _id: oid(), $ref: "x", $id: 1, ...row("TH", "feature.quest", "hidden") });
      await loadRaw(document);
      const { text } = await get("/app-chrome?market=TH");
      expect(JSON.parse(text)).toMatchObject({
        bottom_nav_4: "quest",
        features: { quest: "live" },
        desktop: { quest_pill: true },
        profile_quest_history: true,
      });
      expect(text).toBe(nestAnswer([document], "/app-chrome?market=TH").body);
    });
  });

  describe("documents the Node driver refuses to deserialize fail the whole read with 500, as Nest's find() does", () => {
    const base = () => elementsOf({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden") });
    const refused: [string, "ejson" | "bytes", () => Uint8Array][] = [
      [
        "invalid UTF-8 in an unrelated field",
        "bytes",
        () =>
          documentOf(
            elementsOf({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden") }),
            element(0x02, "note", [...int32le(3), 0xff, 0xfe, 0x00]),
          ),
      ],
      ["a regex JS cannot compile, in the text extras", "ejson", () => BSON.serialize({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden"), note: new BSONRegExp("(?i)x", "") })],
      ["a regex whose options map to a repeated JS flag", "ejson", () => BSON.serialize({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden"), note: new BSONRegExp("x", "ss") })],
      [
        "a regex JS cannot compile inside an array, in the text extras",
        "ejson",
        () => BSON.serialize({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden"), note: ["a", new BSONRegExp("(?i)x", "")] }),
      ],
      [
        "a regex JS cannot compile, in the bytes extras",
        "bytes",
        () => BSON.serialize({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden"), "dotted.name": { deep: new BSONRegExp("(?i)x", "") } }),
      ],
      [
        "a subtype-2 binary whose inner length lies",
        "bytes",
        () =>
          documentOf(
            elementsOf({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden") }),
            element(0x05, "blob", [...int32le(6), 0x02, ...int32le(1), 0x61, 0x62]),
          ),
      ],
      [
        "a subtype-2 binary shorter than 4 bytes, whose next bytes read as its size less 4",
        "bytes",
        () => documentOf(base(), element(0x05, "blob", [...int32le(3), 0x02, 0xff, 0xff, 0xff]), element(0xff, "z", [])),
      ],
      [
        "invalid UTF-8 in an array item",
        "bytes",
        () => documentOf(base(), element(0x04, "tags", [...documentOf(element(0x02, "0", stringValue(NOT_UTF8)))])),
      ],
      ["invalid UTF-8 in a symbol", "bytes", () => documentOf(base(), element(0x0e, "note", stringValue(NOT_UTF8)))],
      ["invalid UTF-8 in code", "bytes", () => documentOf(base(), element(0x0d, "note", stringValue(NOT_UTF8)))],
      [
        "invalid UTF-8 in a code-with-scope's code",
        "bytes",
        () => documentOf(base(), element(0x0f, "note", codeWithScope(NOT_UTF8, documentOf()))),
      ],
      [
        "invalid UTF-8 in a code-with-scope's scope",
        "bytes",
        () => documentOf(base(), element(0x0f, "note", codeWithScope([0x78], documentOf(element(0x02, "s", stringValue(NOT_UTF8)))))),
      ],
      [
        "invalid UTF-8 in a dbPointer's namespace",
        "bytes",
        () => documentOf(base(), element(0x0c, "note", [...stringValue(NOT_UTF8), ...new ObjectId().id])),
      ],
    ];

    it.each(refused)("%s", async (_name, form, build) => {
      const document = build();
      expect(nestAnswer([document], "/").status).toBe(500);
      await loadRaw(document);
      expect(await extrasForm()).toEqual([form === "ejson" ? { ejson: true, bytes: expect.any(Boolean) } : { ejson: false, bytes: true }]);
      await load(row("VN", "bottom_nav_4", "hidden"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { response, text } = await get("/app-chrome?market=VN");
      expect(response.status).toBe(500);
      expect(JSON.parse(text)).toMatchObject({ statusCode: 500, message: "Internal server error", path: "/app-chrome?market=[redacted]" });
    });

    it("still reads a valid subtype-2 binary", async () => {
      const document = BSON.serialize({ _id: oid(), ...row("TH", "bottom_nav_4", "hidden"), blob: new Binary(Buffer.from("ab"), 2) });
      expect(nestAnswer([document], "/").status).toBe(200);
      await loadRaw(document);
      expect((await get("/app-chrome?market=TH")).response.status).toBe(200);
    });
  });

  it("answers SanitisedExceptionFilter's 500 envelope byte for byte when the read fails, with every query value redacted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T01:02:03.004Z"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: SqlClient = {
      query: async () => {
        throw new Error("connection terminated: host=db.internal");
      },
    };
    const { response, text } = await get("/app-chrome?market=secret-th&x=1", {}, failing);
    const expected =
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.004Z","path":"/app-chrome?market=[redacted]&x=[redacted]"}';
    expect(response.status).toBe(500);
    expect(text).toBe(expected);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("etag")).toBe(etag(Buffer.from(expected), { weak: true }));
    expect(logged).toHaveBeenCalledOnce();
    expect(String(logged.mock.calls[0]![0])).not.toContain("secret-th");
  });

  it("answers 500 even without a market, because Nest reads the rows first", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: SqlClient = { query: async () => Promise.reject(new Error("down")) };
    const { response, text } = await get("/app-chrome", {}, failing);
    expect(response.status).toBe(500);
    expect(JSON.parse(text).path).toBe("/app-chrome");
  });

  describe("Express's conditional GET (weak ETag, fresh@2)", () => {
    const BODY = JSON.stringify({ ...COMPILED_DEFAULT_APP_CHROME, market: "TH" });
    const tag = etag(Buffer.from(BODY), { weak: true });
    const conditions: [string, Record<string, string>][] = [
      ["a matching If-None-Match", { "if-none-match": tag }],
      ["the strong form of the tag", { "if-none-match": tag.slice(2) }],
      ["a list holding the tag", { "if-none-match": `"other", ${tag}` }],
      ["If-None-Match: *", { "if-none-match": "*" }],
      ["a different tag", { "if-none-match": 'W/"1-abc"' }],
      ["a matching tag with Cache-Control: no-cache", { "if-none-match": tag, "cache-control": "no-cache" }],
      ["If-Modified-Since alone (res.json sets no Last-Modified)", { "if-modified-since": "Sat, 10 Oct 2026 00:00:00 GMT" }],
    ];

    it.each(conditions)("%s", async (_name, headers) => {
      const { response, text } = await get("/app-chrome?market=TH", { headers });
      const expected304 = fresh(headers, { etag: tag });
      expect(response.status).toBe(expected304 ? 304 : 200);
      expect(response.headers.get("etag")).toBe(tag);
      if (expected304) {
        expect(text).toBe("");
        expect(response.headers.get("content-type")).toBeNull();
        expect(response.headers.get("content-length")).toBeNull();
      } else {
        expect(text).toBe(BODY);
      }
    });

    it("answers HEAD with GET's headers and no body", async () => {
      const head = await get("/app-chrome?market=TH", { method: "HEAD" });
      expect(head.response.status).toBe(200);
      expect(head.text).toBe("");
      expect(head.response.headers.get("etag")).toBe(tag);
      expect(head.response.headers.get("content-length")).toBe(String(Buffer.byteLength(BODY)));
      expect(head.response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    });
  });

  describe("routing, as Express 5 matches the raw path", () => {
    const expressMatch = (requireFromHere("path-to-regexp") as {
      match: (path: string, options: object) => (pathname: string) => unknown;
    }).match("/app-chrome", { sensitive: false, end: true, trailing: true });

    it.each(["/app%2Dchrome?market=VN", "/%61pp-chrome?market=VN", "/app-chrom%65"])(
      "does not answer %s, which Hono decodes before matching but Express does not",
      async (path) => {
        await load(row("VN", "bottom_nav_4", "hidden"));
        expect(expressMatch(new URL(path, "http://localhost").pathname)).toBe(false);
        const { response } = await get(path);
        expect(response.status).toBe(404);
      },
    );

    it("leaves such a path to the app's own not-found handling", async () => {
      const hono = app();
      hono.notFound((c) => c.text("app-level 404", 404));
      const response = await hono.request("/app%2Dchrome?market=VN", {}, { sql });
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("app-level 404");
    });
  });

  describe("lazySqlClient, the SqlClient the Worker hands the route", () => {
    it("answers the 500 envelope byte for byte when the connection is refused, connecting only on the first query", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-10-10T01:02:03.004Z"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const connect = vi.fn(async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.1:5432");
      });
      const query = vi.fn(async () => ({ rows: [] }));
      const client = lazySqlClient({ connect, query });
      expect(connect).not.toHaveBeenCalled();
      const { response, text } = await get("/app-chrome?market=TH", {}, client);
      const expected =
        '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.004Z","path":"/app-chrome?market=[redacted]"}';
      expect(response.status).toBe(500);
      expect(text).toBe(expected);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("etag")).toBe(etag(Buffer.from(expected), { weak: true }));
      expect(connect).toHaveBeenCalledOnce();
      expect(query).not.toHaveBeenCalled();
    });

    it("connects once and passes every query through", async () => {
      await load(row("TH", "bottom_nav_4", "hidden"));
      const connect = vi.fn(async () => undefined);
      const client = lazySqlClient({ connect, query: (text, values) => db.query(text, values) });
      for (let i = 0; i < 2; i += 1) {
        const { response, text } = await get("/app-chrome?market=TH", {}, client);
        expect(response.status).toBe(200);
        expect(JSON.parse(text).bottom_nav_4).toBe("hidden");
      }
      expect(connect).toHaveBeenCalledOnce();
    });

    it("takes pg's Client as it is", () => {
      const fromPg: (client: PgClient) => SqlClient = lazySqlClient;
      expect(fromPg).toBe(lazySqlClient);
    });
  });

  it("is served by createApp() beside the existing routes", async () => {
    const combined = createApp();
    expect((await combined.request("/countries", {}, { sql })).status).toBe(200);
    expect(await (await combined.request("/app-chrome?market=TH", {}, { sql })).text()).toBe(
      JSON.stringify({ ...COMPILED_DEFAULT_APP_CHROME, market: "TH" }),
    );
  });

  it("matches Nest's answer for generated documents and queries", async () => {
    let seed = 0xc0ffee;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const ABSENT = Symbol("absent");
    const markets = ["TH", "th", " VN ", "VN", "PH", "ph", "ZZ", "", null, ABSENT, 5, new BSONSymbol("PH"), "ß"];
    const slots = [...APP_CHROME_SLOTS, ...APP_CHROME_SLOTS, "bogus", null, ABSENT];
    const destinations = [
      "quest", "favorites", "hidden", "live", "coming_soon", "3", "5", "legacy", "v2", "LIVE", null, ABSENT,
      3, new Double(5), new Double(3), Long.fromNumber(3), Long.fromNumber(5), Decimal128.fromString("5"),
      new BSONSymbol("live"), true, at,
    ];
    const badges = ["beta", "none", "BETA", null, ABSENT, new BSONSymbol("beta"), 1];
    const queries = [
      "/app-chrome", "/app-chrome?market=th", "/app-chrome?market=VN", "/app-chrome?market=+ph+",
      "/app-chrome?market=zz", "/app-chrome?market=TH&market=VN", "/app-chrome?market=ss",
    ];
    for (let scenario = 0; scenario < 25; scenario += 1) {
      await db.query("DELETE FROM app_config.market_app_chrome");
      const documents: Uint8Array[] = [];
      const count = 1 + Math.floor(random() * 30);
      for (let i = 0; i < count; i += 1) {
        const fields: Record<string, unknown> = { _id: oid() };
        for (const [name, values] of [["market", markets], ["slot", slots], ["destination", destinations], ["badge", badges]] as const) {
          const value = pick<unknown>(values);
          if (value !== ABSENT) fields[name] = value;
        }
        if (random() < 0.2) fields["dotted.extra"] = 1;
        if (random() < 0.1) Object.assign(fields, { $ref: "x", $id: 1 });
        documents.push(BSON.serialize(fields));
      }
      await loadRaw(...documents);
      for (const path of queries) {
        const { response, text } = await get(path);
        const nest = nestAnswer(documents, path);
        expect(response.status, `scenario ${scenario} ${path}`).toBe(nest.status);
        expect(text, `scenario ${scenario} ${path}`).toBe(nest.body);
      }
    }
  }, 120_000);
});
