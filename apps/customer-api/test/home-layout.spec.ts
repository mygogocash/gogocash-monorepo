import { readFileSync } from "node:fs";

import { resolveHomeLayout } from "@gogocash/contracts";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { BSON, BSONRegExp, BSONSymbol, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp } from "../src/app.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";

const contract = (() => {
  const result = validateContract(
    JSON.parse(readFileSync(new URL("../../../packages/db/contracts/code/market_home_layout.json", import.meta.url), "utf8")),
  );
  if (!result.ok) throw new Error("market_home_layout contract invalid");
  return result.contract;
})();
const target = { model: modelFor(contract), schema: "app_config" };

let db: PGlite;
let bridge: SqlQueryable;
let sql: SqlClient;
let srcTs = 1n;

beforeEach(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  const query = async (text: string, params?: readonly unknown[]) => {
    const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rows.length };
  };
  bridge = { query: query as SqlQueryable["query"] };
  sql = { query: query as SqlClient["query"] };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Loads Mongo documents (objects, or raw BSON bytes) exactly as the sync bridge would. */
async function load(...documents: (Record<string, unknown> | Uint8Array)[]) {
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    const raw = document instanceof Uint8Array ? document : BSON.serialize(document);
    await binder.writeRows(bridge, "gogocash.market_home_layout", target, toPg(target.model, raw), srcTs);
  }
}

// Raw BSON, for documents a JS object cannot express: duplicate names, BSON
// undefined, invalid UTF-8, dates outside the JS range, irregular array names.
const utf8 = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function int32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, n, true);
  return out;
}

function int64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, n, true);
  return out;
}

/** One element exactly as BSON.serialize writes `{ [name]: value }`. */
function el(name: string, value: unknown): Uint8Array {
  const doc = BSON.serialize({ [name]: value });
  return doc.subarray(4, doc.length - 1);
}

/** An element from its parts: type byte, name (text or raw bytes), value bytes. */
function rawEl(type: number, name: string | number[], value: Uint8Array): Uint8Array {
  return concat(Uint8Array.of(type), typeof name === "string" ? utf8.encode(name) : Uint8Array.from(name), Uint8Array.of(0), value);
}

/** A document (or array) from whole elements, duplicates and all. */
function doc(...elements: Uint8Array[]): Uint8Array {
  const body = concat(...elements);
  return concat(int32(body.length + 5), body, Uint8Array.of(0));
}

/** A BSON string value from raw bytes, so NUL and invalid UTF-8 can be written. */
function str(bytes: number[]): Uint8Array {
  return concat(int32(bytes.length + 1), Uint8Array.from(bytes), Uint8Array.of(0));
}

const T = { string: 0x02, object: 0x03, array: 0x04, binary: 0x05, undefined: 0x06, date: 0x09, symbol: 0x0e } as const;
const INVALID_UTF8 = [0x61, 0xc3, 0x28]; // "a", then a lead byte with no continuation

/**
 * Nest's answer for a document its findOne matched: the bytes deserialised
 * with the cursor's options (mongodb 7.5.0: validation { utf8: true }), then
 * HomeLayoutService.readMarket line for line. A throw is the filter's 500.
 */
function nestAnswer(market: string, raw: Uint8Array): { status: number; body?: string } {
  let doc: Record<string, unknown>;
  try {
    doc = BSON.deserialize(raw, { validation: { utf8: true } });
  } catch {
    return { status: 500 };
  }
  try {
    const stored = Array.isArray(doc?.modules) ? (doc.modules as never[]) : [];
    return {
      status: 200,
      body: JSON.stringify({
        market,
        modules: resolveHomeLayout(stored),
        source: stored.length > 0 ? "recorded" : "compiled",
        updated_at: doc?.updated_at instanceof Date ? doc.updated_at : undefined,
        updated_by: typeof doc?.updated_by === "string" ? doc.updated_by : undefined,
      }),
    };
  } catch {
    return { status: 500 };
  }
}

/** The port's answer in the same shape (the body only for a 200). */
async function portAnswer(path: string): Promise<{ status: number; body?: string }> {
  const { response, text } = await get(path);
  return response.status === 200 ? { status: 200, body: text } : { status: response.status };
}

/** The bridge's cells that decide where a field lives. */
async function cellsOf(id: ObjectId) {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT market, modules_state, modules IS NULL AS modules_null, updated_at IS NULL AS updated_at_null,
            updated_by IS NULL AS updated_by_null, _extra IS NULL AS extra_null, _extra_bson IS NOT NULL AS has_bytes
       FROM app_config.market_home_layout WHERE id = $1`,
    [id.toHexString()],
  );
  return rows[0];
}

/** The real app, which serves this route beside the others. */
async function get(path: string, client: SqlClient = sql, init: RequestInit = {}) {
  const app = createApp();
  const response = await app.request(path, init, { sql: client });
  return { response, text: await response.text() };
}

/** A database that must not be touched. */
const untouchable: SqlClient = {
  query: () => {
    throw new Error("the database was read");
  },
};

const oid = (n: number) => new ObjectId(n.toString(16).padStart(24, "0"));
const at = new Date("2026-10-01T03:04:05.678Z");
const COMPILED =
  '[{"id":"hero_banners","state":"live"},{"id":"top_brands","state":"live"},{"id":"categories","state":"live"},' +
  '{"id":"landing_rails","state":"live"},{"id":"quest_promo","state":"live"}]';
const UNSCOPED = `{"market":null,"modules":${COMPILED},"source":"compiled"}`;
const compiledFor = (market: string) => `{"market":"${market}","modules":${COMPILED},"source":"compiled"}`;

const TH = {
  _id: oid(1),
  market: "TH",
  modules: [
    { id: "landing_rails", state: "hidden" },
    { id: "hero_banners", state: "live" },
    { id: "top_brands", state: "live" },
    { id: "categories", state: "hidden" },
    { id: "quest_promo", state: "live" },
  ],
  updated_at: at,
  updated_by: "admin-1",
};
const TH_BODY =
  '{"market":"TH","modules":[{"id":"landing_rails","state":"hidden"},{"id":"hero_banners","state":"live"},' +
  '{"id":"top_brands","state":"live"},{"id":"categories","state":"hidden"},{"id":"quest_promo","state":"live"}],' +
  '"source":"recorded","updated_at":"2026-10-01T03:04:05.678Z","updated_by":"admin-1"}';

describe("GET /home-layout query", () => {
  it('compares and orders by byte with COLLATE "C": PGlite\'s default collation is C, so only this pin catches a locale-collated database', () => {
    const source = readFileSync(new URL("../src/w1/home-layout.ts", import.meta.url), "utf8");
    expect(source).toMatch(/\(market COLLATE "C" = \$1/);
    expect(source).toMatch(/ORDER BY id COLLATE "C" ASC`/);
  });
});

describe("GET /home-layout on Workers, against the bridge's rows", () => {
  it("answers Nest's JSON byte for byte for a recorded market: key order, ISO date, Express's content type", async () => {
    await load(TH);
    const { response, text } = await get("/home-layout?market=TH");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(text).toBe(TH_BODY);
  });

  it("keeps the stored order and the first of a duplicate id, drops unknown ids and states, and appends missing modules in compiled order", async () => {
    await load({
      _id: oid(2),
      market: "JP",
      modules: [
        { id: "categories", state: "hidden" },
        { id: "categories", state: "live" },
        { id: "top_brands", state: "LIVE" },
        { id: "made_up", state: "live" },
        { id: "quest_promo", state: "hidden", note: at },
      ],
    });
    const { text } = await get("/home-layout?market=jp");
    expect(text).toBe(
      '{"market":"JP","modules":[{"id":"categories","state":"hidden"},{"id":"quest_promo","state":"hidden"},' +
        '{"id":"hero_banners","state":"live"},{"id":"top_brands","state":"live"},{"id":"landing_rails","state":"live"}],"source":"recorded"}',
    );
  });

  it("says recorded for any non-empty array, even when no element is a usable module, and then draws the compiled order", async () => {
    await load({
      _id: oid(3),
      market: "VN",
      modules: [{ id: "bogus", state: "live" }, "hero_banners", new Int32(5), { id: new Int32(7) }, [{ id: "categories", state: "hidden" }]],
    });
    const { text } = await get("/home-layout?market=vn");
    expect(text).toBe(`{"market":"VN","modules":${COMPILED},"source":"recorded"}`);
  });

  it("answers compiled with the market code when modules is missing, null, empty or not an array (lean() applies no default)", async () => {
    await load(
      { _id: oid(4), market: "SG" },
      { _id: oid(5), market: "MY", modules: null },
      { _id: oid(6), market: "ID", modules: [], updated_at: at, updated_by: "a" },
      { _id: oid(7), market: "KH", modules: "hero_banners" },
      { _id: oid(8), market: "TL", modules: { id: "categories", state: "hidden" } },
    );
    expect((await get("/home-layout?market=sg")).text).toBe(compiledFor("SG"));
    expect((await get("/home-layout?market=my")).text).toBe(compiledFor("MY"));
    expect((await get("/home-layout?market=id")).text).toBe(
      `{"market":"ID","modules":${COMPILED},"source":"compiled","updated_at":"2026-10-01T03:04:05.678Z","updated_by":"a"}`,
    );
    expect((await get("/home-layout?market=kh")).text).toBe(compiledFor("KH"));
    expect((await get("/home-layout?market=tl")).text).toBe(compiledFor("TL"));
  });

  it("omits updated_at and updated_by alike when they are an explicit null or missing", async () => {
    // BSON.serialize writes an undefined key as null, so "missing" leaves the keys out.
    const { updated_at: _at, updated_by: _by, ...withoutAudit } = TH;
    await load({ ...TH, _id: oid(9), market: "MY", updated_at: null, updated_by: null }, { ...withoutAudit, _id: oid(10), market: "PH" });
    const my = (await get("/home-layout?market=my")).text;
    const ph = (await get("/home-layout?market=ph")).text;
    expect(my).toBe(TH_BODY.replace('"TH"', '"MY"').replace(',"updated_at":"2026-10-01T03:04:05.678Z","updated_by":"admin-1"', ""));
    expect(ph).toBe(my.replace('"MY"', '"PH"'));
  });

  it("drops an updated_at that is not a date and an updated_by that is not a string", async () => {
    await load({ ...TH, updated_at: "2026-10-01T03:04:05.678Z", updated_by: new Int32(42) });
    expect((await get("/home-layout?market=th")).text).toBe(
      TH_BODY.replace(',"updated_at":"2026-10-01T03:04:05.678Z","updated_by":"admin-1"', ""),
    );
  });

  it("answers the compiled layout under the asked code, with no audit fields, while the table is empty", async () => {
    const { response, text } = await get("/home-layout?market=th");
    expect(response.status).toBe(200);
    expect(text).toBe(compiledFor("TH"));
  });

  it("answers market null without reading the database for an absent, blank, malformed, repeated or bracketed ?market", async () => {
    for (const query of [
      "",
      "?",
      "?market",
      "?market=",
      "?market=%20%20",
      "?market=THA",
      "?market=t1",
      "?market=t%00h",
      "?market=%zz",
      "?market=TH&market=SG",
      "?market=th&market=",
      "?market[]=th",
      "?MARKET=th",
      "?country=th",
    ]) {
      const { response, text } = await get(`/home-layout${query}`, untouchable);
      expect([query, response.status, text]).toEqual([query, 200, UNSCOPED]);
    }
  });

  it("normalises ?market as Nest does: decoding, Unicode trim and upper-casing, any two letters, extra parameters ignored", async () => {
    await load(TH);
    for (const query of ["?market=th", "?market=%20th%20", "?market=+th+", "?market=%E2%80%83th%0A", "?market=%74h", "?m%61rket=th", "?market=th&foo=bar&foo=baz"]) {
      const { response, text } = await get(`/home-layout${query}`);
      expect([query, response.status, text]).toEqual([query, 200, TH_BODY]);
    }
    // No registry check: an unregistered code still reads (and answers) under its own name.
    expect((await get("/home-layout?market=zz")).text).toBe(compiledFor("ZZ"));
    // "ß".toUpperCase() is "SS", two letters.
    expect((await get("/home-layout?market=%C3%9F")).text).toBe(compiledFor("SS"));
  });

  it("matches the code byte for byte: a stored lower-case market is another market", async () => {
    await load({ ...TH, market: "th" });
    expect((await get("/home-layout?market=th")).text).toBe(compiledFor("TH"));
  });

  it("matches a stored market array holding the code, as Mongo's equality does, but not a nested array or a number", async () => {
    await load(
      { ...TH, _id: oid(11), market: ["LA", "MM"] },
      { ...TH, _id: oid(12), market: [new Int32(5), "KR"] },
      { ...TH, _id: oid(13), market: [["AU"]] },
      { ...TH, _id: oid(14), market: new Int32(5) },
    );
    expect((await get("/home-layout?market=la")).text).toBe(TH_BODY.replace('"TH"', '"LA"'));
    expect((await get("/home-layout?market=mm")).text).toBe(TH_BODY.replace('"TH"', '"MM"'));
    expect((await get("/home-layout?market=kr")).text).toBe(TH_BODY.replace('"TH"', '"KR"'));
    expect((await get("/home-layout?market=au")).text).toBe(compiledFor("AU"));
    expect((await get("/home-layout?market=lm")).text).toBe(compiledFor("LM"));
  });

  it("reads BSON symbols as lean() does, promoted to strings: market, market array, module id and state, updated_by", async () => {
    await load(
      {
        _id: oid(15),
        market: new BSONSymbol("BN"),
        modules: [{ id: new BSONSymbol("top_brands"), state: new BSONSymbol("hidden") }],
        updated_by: new BSONSymbol("adm"),
      },
      { _id: oid(16), market: [new BSONSymbol("NZ")], modules: [{ id: "categories", state: "hidden" }] },
    );
    expect((await get("/home-layout?market=bn")).text).toBe(
      '{"market":"BN","modules":[{"id":"top_brands","state":"hidden"},{"id":"hero_banners","state":"live"},' +
        '{"id":"categories","state":"live"},{"id":"landing_rails","state":"live"},{"id":"quest_promo","state":"live"}],' +
        '"source":"recorded","updated_by":"adm"}',
    );
    expect((await get("/home-layout?market=nz")).text).toBe(
      '{"market":"NZ","modules":[{"id":"categories","state":"hidden"},{"id":"hero_banners","state":"live"},' +
        '{"id":"top_brands","state":"live"},{"id":"landing_rails","state":"live"},{"id":"quest_promo","state":"live"}],"source":"recorded"}',
    );
  });

  it("prints any stored instant as Date.toISOString does: a BC date, one before Postgres' range (kept in _extra), and the last JS date", async () => {
    await load(
      { _id: oid(17), market: "KR", updated_at: new Date(-200000000000000) },
      { _id: oid(18), market: "LA", updated_at: new Date(-8.6e15) },
      { _id: oid(19), market: "MM", updated_at: new Date(8.64e15) },
    );
    expect(JSON.parse((await get("/home-layout?market=kr")).text).updated_at).toBe("-004368-04-02T04:26:40.000Z");
    expect(JSON.parse((await get("/home-layout?market=la")).text).updated_at).toBe("-270554-11-06T23:06:40.000Z");
    expect(JSON.parse((await get("/home-layout?market=mm")).text).updated_at).toBe("+275760-09-13T00:00:00.000Z");
  });

  it("answers the lowest _id when two documents share a market (the DDL has no unique constraint)", async () => {
    await load({ ...TH, _id: oid(21), updated_by: "second" }, { ...TH, _id: oid(20), updated_by: "first" });
    expect(JSON.parse((await get("/home-layout?market=th")).text).updated_by).toBe("first");
  });

  it("answers SanitisedExceptionFilter's 500 for a null module element (Nest's TypeError), redacting every query value in the body and the log", async () => {
    await load({ ...TH, modules: [{ id: "categories", state: "live" }, null] });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T01:02:03.004Z"));
    const { response, text } = await get("/home-layout?market=th&token=s3cret");
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(text).toBe(
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.004Z",' +
        '"path":"/home-layout?market=[redacted]&token=[redacted]"}',
    );
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).toMatch(/^GET \/home-layout\?market=\[redacted\]&token=\[redacted\] → 500: /);
    expect(String(logged.mock.calls[0]?.[0])).not.toMatch(/s3cret|=th/);
  });

  it("answers the same 500 envelope when the database fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing: SqlClient = { query: () => Promise.reject(new Error("connection reset")) };
    const { response, text } = await get("/home-layout?market=th", failing);
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({
      statusCode: 500,
      message: "Internal server error",
      timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      path: "/home-layout?market=[redacted]",
    });
    expect(Object.keys(JSON.parse(text))).toEqual(["statusCode", "message", "timestamp", "path"]);
  });

  it("serves the trailing-slash spelling and HEAD, as Express's non-strict router does", async () => {
    await load(TH);
    expect((await get("/home-layout/?market=th")).text).toBe(TH_BODY);
    const head = await get("/home-layout?market=th", sql, { method: "HEAD" });
    expect(head.response.status).toBe(200);
    expect(head.response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(head.text).toBe("");
  });
});

describe("GET /home-layout when the bridge keeps fields only as BSON bytes (_extra_bson), checked against bson's own deserializer", () => {
  const CATEGORIES_FIRST =
    '[{"id":"categories","state":"hidden"},{"id":"hero_banners","state":"live"},{"id":"top_brands","state":"live"},' +
    '{"id":"landing_rails","state":"live"},{"id":"quest_promo","state":"live"}]';
  const AUDIT = ',"updated_at":"2026-10-01T03:04:05.678Z","updated_by":"admin-1"';
  const NUL_NOTE = rawEl(T.string, "note", str([0x61, 0x00, 0x62]));
  const ok = (body: string) => ({ status: 200, body });
  const FAILED = { status: 500 };

  /** The port's answer, and the same answer from bson's deserializer plus Nest's readMarket. */
  async function expectParity(code: string, raw: Uint8Array, expected: { status: number; body?: string }) {
    expect(nestAnswer(code.toUpperCase(), raw)).toEqual(expected);
    expect(await portAnswer(`/home-layout?market=${code}`)).toEqual(expected);
  }

  it("reads a duplicate top-level modules as lean() does, the last occurrence, though the bridge left the modules slot 'missing'", async () => {
    const last = doc(
      el("_id", oid(30)),
      el("market", "TH"),
      el("modules", []),
      el("modules", [{ id: "categories", state: "hidden" }]),
      el("updated_at", at),
      el("updated_by", "admin-1"),
    );
    const first = doc(
      el("_id", oid(31)),
      el("market", "SG"),
      el("modules", [{ id: "categories", state: "hidden" }]),
      el("modules", []),
      el("updated_at", at),
      el("updated_by", "admin-1"),
    );
    await load(last, first);
    expect(await cellsOf(oid(30))).toMatchObject({ modules_state: "missing", modules_null: true, extra_null: true, has_bytes: true });
    await expectParity("th", last, ok(`{"market":"TH","modules":${CATEGORIES_FIRST},"source":"recorded"${AUDIT}}`));
    await expectParity("sg", first, ok(`{"market":"SG","modules":${COMPILED},"source":"compiled"${AUDIT}}`));
  });

  it("reads a duplicate updated_at or updated_by as its last occurrence, which may not be a date or a string", async () => {
    const later = new Date("2026-10-02T00:00:00.000Z");
    const th = doc(
      el("_id", oid(32)),
      el("market", "TH"),
      el("modules", TH.modules),
      el("updated_at", at),
      el("updated_at", later),
      el("updated_by", "first"),
      el("updated_by", "second"),
    );
    const sg = doc(
      el("_id", oid(33)),
      el("market", "SG"),
      el("modules", TH.modules),
      el("updated_at", later),
      el("updated_at", "2026-10-02T00:00:00.000Z"),
      el("updated_by", "first"),
      el("updated_by", new Int32(7)),
    );
    await load(th, sg);
    expect(await cellsOf(oid(32))).toMatchObject({ updated_at_null: true, updated_by_null: true, extra_null: true, has_bytes: true });
    await expectParity("th", th, ok(TH_BODY.replace(AUDIT, ',"updated_at":"2026-10-02T00:00:00.000Z","updated_by":"second"')));
    await expectParity("sg", sg, ok(TH_BODY.replace('"TH"', '"SG"').replace(AUDIT, "")));
  });

  it("matches a duplicate market on its first occurrence, as Mongo's matcher and the unique index key read it", async () => {
    await load(
      doc(el("_id", oid(34)), el("market", "TH"), el("market", "TH"), el("modules", [{ id: "categories", state: "hidden" }])),
      doc(el("_id", oid(35)), el("market", "SG"), el("market", "MY"), el("modules", [{ id: "categories", state: "hidden" }])),
    );
    expect(await cellsOf(oid(34))).toMatchObject({ market: null, extra_null: true, has_bytes: true });
    expect((await get("/home-layout?market=th")).text).toBe(`{"market":"TH","modules":${CATEGORIES_FIRST},"source":"recorded"}`);
    expect((await get("/home-layout?market=sg")).text).toBe(`{"market":"SG","modules":${CATEGORIES_FIRST},"source":"recorded"}`);
    expect((await get("/home-layout?market=my")).text).toBe(compiledFor("MY"));
  });

  it("keeps a symbol or array market, a symbol updated_by and a pre-Postgres date when an unrelated NUL sibling sends every extra to bytes", async () => {
    const bn = doc(
      el("_id", oid(36)),
      el("market", new BSONSymbol("BN")),
      el("modules", [{ id: "categories", state: "hidden" }]),
      el("updated_at", new Date(-8.6e15)),
      el("updated_by", new BSONSymbol("adm")),
      NUL_NOTE,
    );
    const la = doc(el("_id", oid(37)), el("market", ["LA", "MM"]), el("modules", [{ id: "categories", state: "hidden" }]), NUL_NOTE);
    await load(bn, la);
    expect(await cellsOf(oid(36))).toMatchObject({ market: null, updated_at_null: true, updated_by_null: true, extra_null: true, has_bytes: true });
    expect(await cellsOf(oid(37))).toMatchObject({ market: null, extra_null: true, has_bytes: true });
    await expectParity(
      "bn",
      bn,
      ok(`{"market":"BN","modules":${CATEGORIES_FIRST},"source":"recorded","updated_at":"-270554-11-06T23:06:40.000Z","updated_by":"adm"}`),
    );
    await expectParity("mm", la, ok(`{"market":"MM","modules":${CATEGORIES_FIRST},"source":"recorded"}`));
    expect((await get("/home-layout?market=la")).text).toBe(`{"market":"LA","modules":${CATEGORIES_FIRST},"source":"recorded"}`);
  });

  it("matches a market array whose item names are irregular by its items, but not through a nested array", async () => {
    const kr = doc(
      el("_id", oid(38)),
      rawEl(T.array, "market", doc(rawEl(T.string, "1", str([0x58, 0x58])), rawEl(T.symbol, "0", str([0x4b, 0x52])), el("2", ["AU"]))),
      el("modules", [{ id: "categories", state: "hidden" }]),
    );
    await load(kr);
    expect(await cellsOf(oid(38))).toMatchObject({ market: null, extra_null: true, has_bytes: true });
    await expectParity("kr", kr, ok(`{"market":"KR","modules":${CATEGORIES_FIRST},"source":"recorded"}`));
    expect((await get("/home-layout?market=xx")).text).toBe(`{"market":"XX","modules":${CATEGORIES_FIRST},"source":"recorded"}`);
    expect((await get("/home-layout?market=au")).text).toBe(compiledFor("AU"));
  });

  it("answers compiled, as Array.isArray does, for a modules value held as bytes that is not an array", async () => {
    const cases: [string, Uint8Array][] = [
      ["sg", rawEl(T.string, "modules", str([0x68, 0x00, 0x62]))],
      ["my", rawEl(T.object, "modules", doc(el("0", { id: "categories", state: "hidden" })))],
      ["id", rawEl(T.undefined, "modules", new Uint8Array())],
      ["kh", rawEl(T.date, "modules", int64(9_300_000_000_000_000n))],
    ];
    let n = 40;
    for (const [code, modules] of cases) {
      const raw = doc(el("_id", oid(n)), el("market", code.toUpperCase()), modules, el("updated_at", at), el("updated_by", "admin-1"));
      await load(raw);
      expect(await cellsOf(oid(n))).toMatchObject({ modules_state: "value", modules_null: true, has_bytes: true });
      await expectParity(code, raw, ok(`{"market":"${code.toUpperCase()}","modules":${COMPILED},"source":"compiled"${AUDIT}}`));
      n += 1;
    }
  });

  it("reads a modules array held as bytes item by item: $-prefixed names, a duplicate id (last wins), irregular item names, symbols", async () => {
    const raw = doc(
      el("_id", oid(45)),
      el("market", "TH"),
      rawEl(
        T.array,
        "modules",
        doc(
          rawEl(T.object, "0", doc(el("id", "categories"), el("state", "hidden"), el("$note", 1))),
          rawEl(T.object, "0", doc(el("id", "quest_promo"), el("id", "top_brands"), el("state", "hidden"))),
          rawEl(T.string, "9", str([...utf8.encode("hero_banners")])),
          rawEl(T.object, "x", doc(el("id", new BSONSymbol("landing_rails")), el("state", new BSONSymbol("hidden")))),
        ),
      ),
      el("updated_at", at),
      el("updated_by", "admin-1"),
    );
    await load(raw);
    expect(await cellsOf(oid(45))).toMatchObject({ modules_state: "value", modules_null: true, has_bytes: true });
    await expectParity(
      "th",
      raw,
      ok(
        '{"market":"TH","modules":[{"id":"categories","state":"hidden"},{"id":"top_brands","state":"hidden"},' +
          '{"id":"landing_rails","state":"hidden"},{"id":"hero_banners","state":"live"},{"id":"quest_promo","state":"live"}],' +
          `"source":"recorded"${AUDIT}}`,
      ),
    );
  });

  it("reads a module item shaped like a DBRef as bson does (a DBRef, so no id or state), and only that shape", async () => {
    const raw = doc(
      el("_id", oid(46)),
      el("market", "TH"),
      el("modules", [
        { $ref: "layouts", $id: 1, id: "categories", state: "hidden" },
        { $ref: "layouts", $id: 1, $note: 1, id: "quest_promo", state: "hidden" },
        { $ref: "layouts", $id: null, id: "top_brands", state: "hidden" },
        { $ref: new Int32(1), $id: 1, id: "landing_rails", state: "hidden" },
        { $ref: "layouts", $id: 1, $db: new Int32(1), id: "hero_banners", state: "hidden" },
      ]),
    );
    await load(raw);
    await expectParity(
      "th",
      raw,
      ok(
        '{"market":"TH","modules":[{"id":"quest_promo","state":"hidden"},{"id":"top_brands","state":"hidden"},' +
          '{"id":"landing_rails","state":"hidden"},{"id":"hero_banners","state":"hidden"},{"id":"categories","state":"live"}],"source":"recorded"}',
      ),
    );
  });

  it("answers compiled with no audit fields for a document shaped like a DBRef, which lean() returns as a DBRef", async () => {
    const dbRef = doc(
      el("_id", oid(47)),
      el("market", "TH"),
      el("modules", TH.modules),
      el("updated_at", at),
      el("updated_by", "admin-1"),
      el("$ref", "layouts"),
      el("$id", 1),
    );
    const plain = doc(
      el("_id", oid(48)),
      el("market", "SG"),
      el("modules", TH.modules),
      el("updated_at", at),
      el("updated_by", "admin-1"),
      el("$ref", "layouts"),
      el("$id", 1),
      el("$note", 1),
    );
    await load(dbRef, plain);
    await expectParity("th", dbRef, ok(compiledFor("TH")));
    await expectParity("sg", plain, ok(TH_BODY.replace('"TH"', '"SG"')));
  });

  it("answers Nest's TypeError 500 for an undefined module item held as bytes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const raw = doc(
      el("_id", oid(49)),
      el("market", "TH"),
      rawEl(T.array, "modules", doc(el("0", { id: "categories", state: "hidden" }), rawEl(T.undefined, "1", new Uint8Array()))),
    );
    await load(raw);
    await expectParity("th", raw, FAILED);
  });

  it("prints an updated_at outside the JS range as null, as JSON.stringify prints the Invalid Date bson returns", async () => {
    const th = doc(el("_id", oid(50)), el("market", "TH"), el("modules", TH.modules), rawEl(T.date, "updated_at", int64(9_300_000_000_000_000n)), el("updated_by", "admin-1"));
    const sg = doc(el("_id", oid(51)), el("market", "SG"), el("modules", TH.modules), rawEl(T.date, "updated_at", int64(-8_700_000_000_000_000n)), el("updated_by", "admin-1"));
    await load(th, sg);
    expect(await cellsOf(oid(50))).toMatchObject({ updated_at_null: true, has_bytes: true });
    await expectParity("th", th, ok(TH_BODY.replace('"2026-10-01T03:04:05.678Z"', "null")));
    await expectParity("sg", sg, ok(TH_BODY.replace('"TH"', '"SG"').replace('"2026-10-01T03:04:05.678Z"', "null")));
  });

  it("answers the driver's 500 for invalid UTF-8 in any string, symbol or code of the matched document, never for a name", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const th = doc(el("_id", oid(52)), el("market", "TH"), el("modules", TH.modules), el("updated_at", at), rawEl(T.string, "updated_by", str(INVALID_UTF8)));
    const sg = doc(el("_id", oid(53)), el("market", "SG"), el("modules", TH.modules), el("updated_by", "admin-1"), rawEl(T.string, "note", str(INVALID_UTF8)));
    const my = doc(
      el("_id", oid(54)),
      el("market", "MY"),
      rawEl(T.array, "modules", doc(rawEl(T.object, "0", doc(el("id", "categories"), el("state", "hidden"), rawEl(T.symbol, "tag", str(INVALID_UTF8)))))),
    );
    const vn = doc(el("_id", oid(55)), el("market", "VN"), el("modules", TH.modules), rawEl(0x0d, "code", str(INVALID_UTF8)));
    const id = doc(el("_id", oid(56)), el("market", "ID"), el("modules", TH.modules), rawEl(T.string, [0xc3, 0x28], str([0x78])));
    // Matches nothing asked below (its first market is KH), so its bytes are never read as a document.
    const kh = doc(el("_id", oid(57)), el("market", "KH"), el("market", "KH"), rawEl(T.string, "note", str(INVALID_UTF8)));
    await load(th, sg, my, vn, id, kh);
    expect(await cellsOf(oid(52))).toMatchObject({ updated_by_null: true, has_bytes: true });
    await expectParity("th", th, FAILED);
    await expectParity("sg", sg, FAILED);
    await expectParity("my", my, FAILED);
    await expectParity("vn", vn, FAILED);
    await expectParity("id", id, ok(TH_BODY.replace('"TH"', '"ID"').replace(AUDIT, "")));
    expect((await get("/home-layout?market=la")).text).toBe(compiledFor("LA"));
    await expectParity("kh", kh, FAILED);
  });

  it("answers the deserializer's 500 for a regex JS cannot compile, in a text extra, a module item or bytes; a valid one reads", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const th = doc(el("_id", oid(58)), el("market", "TH"), el("modules", TH.modules), el("pattern", new BSONRegExp("(?i)th")));
    const sg = doc(el("_id", oid(59)), el("market", "SG"), el("modules", [{ id: "categories", state: "hidden", match: new BSONRegExp("(") }]));
    const my = doc(el("_id", oid(60)), el("market", "MY"), el("modules", TH.modules), el("pattern", new BSONRegExp("(")), NUL_NOTE);
    const vn = doc(el("_id", oid(61)), el("market", "VN"), el("modules", TH.modules), el("pattern", new BSONRegExp("a", "ss")));
    const kh = doc(el("_id", oid(62)), el("market", "KH"), el("modules", TH.modules), el("pattern", new BSONRegExp("^th$", "imsx")));
    await load(th, sg, my, vn, kh);
    expect(await cellsOf(oid(58))).toMatchObject({ extra_null: false });
    expect(await cellsOf(oid(60))).toMatchObject({ extra_null: true, has_bytes: true });
    await expectParity("th", th, FAILED);
    await expectParity("sg", sg, FAILED);
    await expectParity("my", my, FAILED);
    await expectParity("vn", vn, FAILED);
    await expectParity("kh", kh, ok(TH_BODY.replace('"TH"', '"KH"').replace(AUDIT, "")));
  });

  it("answers the deserializer's 500 for a subtype-2 binary whose inner length is wrong, and reads a well-formed one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bad = doc(el("_id", oid(63)), el("market", "TH"), el("modules", TH.modules), rawEl(T.binary, "blob", concat(int32(6), Uint8Array.of(2), int32(5), Uint8Array.of(1, 2))));
    // The NUL sibling keeps this well-formed one in the bytes extras too, where the length check runs.
    const good = doc(
      el("_id", oid(64)),
      el("market", "SG"),
      el("modules", TH.modules),
      rawEl(T.binary, "blob", concat(int32(6), Uint8Array.of(2), int32(2), Uint8Array.of(1, 2))),
      NUL_NOTE,
    );
    const short = doc(el("_id", oid(65)), el("market", "MY"), el("modules", TH.modules), rawEl(T.binary, "blob", concat(int32(3), Uint8Array.of(2), Uint8Array.of(0xff, 0xff, 0xff))));
    await load(bad, good, short);
    expect(await cellsOf(oid(64))).toMatchObject({ extra_null: true, has_bytes: true });
    await expectParity("th", bad, FAILED);
    await expectParity("sg", good, ok(TH_BODY.replace('"TH"', '"SG"').replace(AUDIT, "")));
    await expectParity("my", short, FAILED);
  });

  it("fails closed with the 500 envelope when a row says modules has a value that neither the jsonb nor the bytes hold, or the envelope is not the bridge's", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await load(TH, { ...TH, _id: oid(66), market: "SG" });
    await db.query(`UPDATE app_config.market_home_layout SET modules = NULL, modules_ejson = NULL WHERE id = $1`, [oid(1).toHexString()]);
    await db.query(`UPDATE app_config.market_home_layout SET _extra_bson = '\\x01020304'::bytea WHERE id = $1`, [oid(66).toHexString()]);
    expect((await get("/home-layout?market=th")).response.status).toBe(500);
    expect((await get("/home-layout?market=sg")).response.status).toBe(500);
  });
});
