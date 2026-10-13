import { readFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import {
  BSON,
  BSONRegExp,
  BSONSymbol,
  Binary,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp,
} from "mongodb";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp } from "../src/app.ts";
import { lazySqlClient, type PgConnection, type SqlClient } from "../../../packages/workers-kernel/src/sql.ts";
import worker from "../src/worker.ts";

const contract = (() => {
  const result = validateContract(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/db/contracts/code/auth_provider_availability.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  if (!result.ok) throw new Error("auth_provider_availability contract invalid");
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Loads raw BSON documents exactly as the sync bridge would, in this order. */
async function loadBytes(...documents: Uint8Array[]) {
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, "gogocash.auth_provider_availability", target, toPg(target.model, document), srcTs);
  }
}

/** Loads Mongo-shaped documents exactly as the sync bridge would, in this order. */
async function load(...documents: Record<string, unknown>[]) {
  await loadBytes(...documents.map((document) => BSON.serialize(document)));
}

/** What lean() hands buildMatrix: the driver's cursor deserializes with utf8 validation on. */
function lean(document: Uint8Array): Record<string, unknown> {
  return BSON.deserialize(document, { validation: { utf8: true } });
}

/** One element's bytes (type, name, value), cut from a one-field document. */
function element(name: string, value: unknown): Uint8Array {
  const bytes = BSON.serialize({ [name]: value });
  return bytes.subarray(4, bytes.length - 1);
}

/** An element built by hand: a type byte, a name (text or raw bytes) and raw value bytes. */
function rawElement(type: number, name: string | readonly number[], value: Uint8Array | readonly number[]): Uint8Array {
  const nameBytes = typeof name === "string" ? new TextEncoder().encode(name) : Uint8Array.from(name);
  const out = new Uint8Array(nameBytes.length + 2 + value.length);
  out[0] = type;
  out.set(nameBytes, 1);
  out.set(value, nameBytes.length + 2);
  return out;
}

/** A document of these elements in this order. Duplicate names allowed, which no JS object can hold. */
function documentOf(...elements: Uint8Array[]): Uint8Array {
  const size = 4 + elements.reduce((total, part) => total + part.length, 0) + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  let at = 4;
  for (const part of elements) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A BSON string body (int32 length, the bytes, NUL) from raw bytes, UTF-8 or not. */
function stringBody(bytes: readonly number[]): number[] {
  const length = bytes.length + 1;
  return [length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, length >>> 24, ...bytes, 0];
}

/** An int32's little-endian bytes. */
function int32(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >>> 24];
}

/** "ios" followed by a byte that is never valid UTF-8. */
const NOT_UTF8 = [0x69, 0x6f, 0x73, 0xff];

/** The real app, which serves this op beside the others. */
function app() {
  return createApp();
}

async function get(path = "/auth/provider-availability", init: RequestInit = {}, client: SqlClient = sql) {
  const response = await app().request(path, init, { sql: client });
  return { response, text: await response.text() };
}

const at = new Date("2026-10-01T03:04:05.678Z");

/** An ObjectId whose hex order is the insertion order the test intends. */
function oid(n: number): ObjectId {
  return new ObjectId(`66f00000${n.toString(16).padStart(16, "0")}`);
}

/** One admin decision as the Nest writer stores it (market absent = base). */
function cell(n: number, fields: Record<string, unknown>): Record<string, unknown> {
  return { _id: oid(n), ...fields, updated_at: at, updated_by: "admin-1" };
}

describe("GET /auth/provider-availability query", () => {
  it("orders by the ObjectId (natural-order proxy) with COLLATE \"C\" and reads a promoted BSON symbol", () => {
    const source = readFileSync(new URL("../src/w1/provider-availability.ts", import.meta.url), "utf8");
    expect(source).toMatch(/ORDER BY id COLLATE "C" ASC`/);
    for (const field of ["platform", "provider", "market"]) {
      expect(source).toContain(`COALESCE(${field}, _extra -> '${field}' ->> '$symbol') AS ${field}`);
    }
  });
});

describe("GET /auth/provider-availability on Workers, against the bridge's rows", () => {
  it("answers {} while no opinion is recorded, with or without a market", async () => {
    for (const path of ["/auth/provider-availability", "/auth/provider-availability?market=th"]) {
      const { response, text } = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(text).toBe("{}");
    }
  });

  it("answers the base matrix byte for byte, unauthenticated, with no Cache-Control (Nest sets none)", async () => {
    await load(
      cell(1, { platform: "ios", provider: "apple", enabled: true }),
      cell(2, { platform: "ios", provider: "google", enabled: true }),
      cell(3, { platform: "android", provider: "google", enabled: false }),
      cell(4, { platform: "web", provider: "line", enabled: true }),
      cell(5, { platform: "ios", provider: "line", market: "TH", enabled: true }),
    );
    const { response, text } = await get("/auth/provider-availability", {
      headers: { Authorization: "Bearer not-a-token" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBeNull();
    expect(text).toBe('{"ios":{"apple":true,"google":true},"android":{"google":false},"web":{"line":true}}');
  });

  it("keeps Mongo's natural order through an update: the ObjectId, not where Postgres put the new tuple", async () => {
    await load(
      cell(1, { platform: "ios", provider: "google", enabled: true }),
      cell(2, { platform: "ios", provider: "apple", enabled: true }),
      cell(3, { platform: "android", provider: "line", enabled: true }),
    );
    // An admin flips google later. Mongo leaves the document where it was;
    // Postgres writes a new tuple after the others.
    await load(cell(1, { platform: "ios", provider: "google", enabled: false }));
    const { text } = await get();
    expect(text).toBe('{"ios":{"google":false,"apple":true},"android":{"line":true}}');
  });

  it("gives a duplicate cell its first row's position and its last row's value", async () => {
    await load(
      cell(1, { platform: "ios", provider: "apple", enabled: true }),
      cell(2, { platform: "ios", provider: "google", enabled: true }),
      // Base rows too: an explicit null market and a market that is not a code.
      cell(3, { platform: "ios", provider: "apple", market: null, enabled: false }),
      cell(4, { platform: "ios", provider: "google", market: "VNM", enabled: false }),
    );
    expect((await get()).text).toBe('{"ios":{"apple":false,"google":false}}');
  });

  it("reads enabled as row.enabled === true: missing, null, \"true\" and 1 are all false", async () => {
    await load(
      cell(1, { platform: "ios", provider: "apple", enabled: true }),
      cell(2, { platform: "ios", provider: "google", enabled: false }),
      cell(3, { platform: "ios", provider: "facebook" }),
      cell(4, { platform: "ios", provider: "line", enabled: null }),
      cell(5, { platform: "ios", provider: "telegram", enabled: "true" }),
      cell(6, { platform: "android", provider: "apple", enabled: new Int32(1) }),
    );
    expect((await get()).text).toBe(
      '{"ios":{"apple":true,"google":false,"facebook":false,"line":false,"telegram":false},"android":{"apple":false}}',
    );
  });

  it("drops rows whose platform or provider this build does not know, or that are not strings", async () => {
    await load(
      cell(1, { platform: "IOS", provider: "apple", enabled: true }),
      cell(2, { platform: "desktop", provider: "apple", enabled: true }),
      cell(3, { platform: "ios", provider: "github", enabled: true }),
      cell(4, { platform: new Int32(7), provider: "apple", enabled: true }),
      cell(5, { platform: "ios", provider: null, enabled: true }),
      cell(6, { provider: "apple", enabled: true }),
      cell(7, { platform: { name: "ios" }, provider: "apple", enabled: true }),
      cell(8, { platform: "miniapp", provider: "telegram", enabled: true }),
    );
    expect((await get()).text).toBe('{"miniapp":{"telegram":true}}');
  });

  it("reads a BSON symbol as the string the driver promotes it to (the bridge keeps it in _extra)", async () => {
    await load(
      cell(1, { platform: new BSONSymbol("android"), provider: "google", enabled: true }),
      cell(2, { platform: "ios", provider: new BSONSymbol("line"), market: new BSONSymbol("th"), enabled: true }),
      // A real subdocument spelled like the symbol wrapper is an object to
      // Nest, and the bridge keeps it in _extra_bson, not _extra.
      cell(3, { platform: { $symbol: "web" }, provider: "line", enabled: true }),
    );
    expect((await get()).text).toBe('{"android":{"google":true}}');
    expect((await get("/auth/provider-availability?market=TH")).text).toBe(
      '{"android":{"google":true},"ios":{"line":true}}',
    );
  });

  it("normalises each row's market as rowMarketCode does: anything that is not two letters is a base row", async () => {
    await load(
      cell(1, { platform: "ios", provider: "apple", enabled: true }),
      cell(2, { platform: "ios", provider: "google", market: " th ", enabled: true }),
      cell(3, { platform: "ios", provider: "line", market: "VNM", enabled: true }),
      cell(4, { platform: "ios", provider: "facebook", market: null, enabled: true }),
      cell(5, { platform: "ios", provider: "telegram", market: new Int32(12), enabled: true }),
      cell(6, { platform: "android", provider: "google", market: { iso2: "TH" }, enabled: false }),
      cell(7, { platform: "android", provider: "line", market: "", enabled: true }),
    );
    expect((await get()).text).toBe(
      '{"ios":{"apple":true,"line":true,"facebook":true,"telegram":true},"android":{"google":false,"line":true}}',
    );
    expect((await get("/auth/provider-availability?market=th")).text).toBe(
      '{"ios":{"apple":true,"line":true,"facebook":true,"telegram":true,"google":true},"android":{"google":false,"line":true}}',
    );
  });

  describe("market overlay", () => {
    const BASE = '{"ios":{"apple":true,"google":true},"android":{"google":true}}';
    const TH = '{"ios":{"apple":true,"google":false,"line":true},"android":{"google":true},"web":{"line":true}}';
    const VN = '{"ios":{"apple":false,"google":true},"android":{"google":true}}';

    beforeEach(async () => {
      await load(
        // An overlay-only platform recorded before any base row still comes
        // after the base platforms: mergeAvailability spreads the base first.
        cell(1, { platform: "web", provider: "line", market: "TH", enabled: true }),
        cell(2, { platform: "ios", provider: "apple", enabled: true }),
        cell(3, { platform: "ios", provider: "google", enabled: true }),
        cell(4, { platform: "android", provider: "google", enabled: true }),
        cell(5, { platform: "ios", provider: "line", market: "TH", enabled: true }),
        cell(6, { platform: "ios", provider: "google", market: "TH", enabled: false }),
        cell(7, { platform: "ios", provider: "apple", market: "VN", enabled: false }),
      );
    });

    it("merges the market's rows over the base: base providers keep their place, new ones append", async () => {
      expect((await get("/auth/provider-availability?market=TH")).text).toBe(TH);
      expect((await get("/auth/provider-availability?market=VN")).text).toBe(VN);
    });

    it.each([
      ["absent", "", BASE],
      ["blank", "?market=", BASE],
      ["whitespace only", "?market=%20%20", BASE],
      ["a key with no value", "?market", BASE],
      ["lower case", "?market=th", TH],
      ["upper case", "?market=TH", TH],
      ["padded", "?market=%20th%09", TH],
      ["percent-encoded letters", "?market=%54%48", TH],
      ["a plus inside, which decodes to a space", "?market=t+h", BASE],
      ["three letters", "?market=THA", BASE],
      ["a digit", "?market=T1", BASE],
      ["a well-formed code with no overlay (no registry check)", "?market=ZZ", BASE],
      ["a repeated key, which String() joins to th,th", "?market=th&market=th", BASE],
      ["bracket syntax, which the simple parser keeps as its own key", "?market[]=th", BASE],
      ["a differently cased key", "?Market=th", BASE],
      ["an unknown extra param next to it (no DTO, so no 400)", "?foo=bar&market=th", TH],
      ["only an unknown param", "?foo=bar", BASE],
      ["a trailing separator", "?market=vn&", VN],
    ])("?market %s", async (_label, query, expected) => {
      const { response, text } = await get(`/auth/provider-availability${query}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(text).toBe(expected);
    });

    it("parses at most 1000 pairs, as node:querystring under Express does", async () => {
      const filler = (count: number) => Array.from({ length: count }, (_, i) => `k${i}=1`).join("&");
      expect((await get(`/auth/provider-availability?${filler(999)}&market=th`)).text).toBe(TH);
      expect((await get(`/auth/provider-availability?${filler(1000)}&market=th`)).text).toBe(BASE);
    });

    it("answers HEAD as Express does for a GET route: same status and type, no body", async () => {
      const { response, text } = await get("/auth/provider-availability?market=th", { method: "HEAD" });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(text).toBe("");
    });
  });

  it("upper-cases ?market as JavaScript does, so ß reads as SS", async () => {
    await load(
      cell(1, { platform: "ios", provider: "apple", enabled: true }),
      cell(2, { platform: "ios", provider: "apple", market: "SS", enabled: false }),
    );
    expect((await get("/auth/provider-availability?market=%C3%9F")).text).toBe('{"ios":{"apple":false}}');
  });

  it("answers SanitisedExceptionFilter's 500 envelope when the database fails, with every query value redacted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T01:02:03.456Z"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: SqlClient = {
      query: async () => {
        throw new Error("connect ECONNREFUSED db.internal:5432");
      },
    };
    const { response, text } = await get("/auth/provider-availability?market=th&token=secret", {}, failing);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(text).toBe(
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.456Z",' +
        '"path":"/auth/provider-availability?market=[redacted]&token=[redacted]"}',
    );
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("secret");
  });
});

describe("GET /auth/provider-availability: fields the bridge parks in the _extra_bson envelope", () => {
  /** _id, then the given elements, then the writer's audit fields. */
  const doc = (n: number, ...elements: Uint8Array[]) =>
    documentOf(element("_id", oid(n)), ...elements, element("updated_at", at), element("updated_by", "admin-1"));

  it("reads a duplicated field as lean() does, the LAST occurrence winning, though no column holds it", async () => {
    const documents = [
      // enabled twice: false, then true.
      doc(1, element("platform", "ios"), element("provider", "apple"), element("enabled", false), element("enabled", true)),
      // platform twice: web, then ios.
      doc(2, element("platform", "web"), element("platform", "ios"), element("provider", "google"), element("enabled", true)),
      // provider twice, the last a BSON symbol, which the driver promotes.
      doc(3, element("platform", "ios"), element("provider", "line"), element("provider", new BSONSymbol("facebook")), element("enabled", true)),
      // platform twice, the last not a string: the row is dropped, not read as android.
      doc(4, element("platform", "android"), element("platform", new Int32(1)), element("provider", "google"), element("enabled", true)),
      // market twice: TH, then vn, so a VN overlay row.
      doc(5, element("platform", "ios"), element("provider", "apple"), element("market", "TH"), element("market", "vn"), element("enabled", false)),
      // enabled twice, the last a string: false.
      doc(6, element("platform", "web"), element("provider", "line"), element("enabled", true), element("enabled", "true")),
    ];
    expect(documents.map(lean).map(({ platform, provider, market, enabled }) => [platform, provider, market, enabled])).toEqual([
      ["ios", "apple", undefined, true],
      ["ios", "google", undefined, true],
      ["ios", "facebook", undefined, true],
      [1, "google", undefined, true],
      ["ios", "apple", "vn", false],
      ["web", "line", undefined, "true"],
    ]);
    await loadBytes(...documents);
    // The precondition the reviewers named: the duplicated field has no column and no text extra.
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT enabled, platform, provider, market, _extra, _extra_bson IS NOT NULL AS parked
         FROM app_config.auth_provider_availability ORDER BY id`,
    );
    expect(rows.map((row) => [row.enabled, row.platform, row.provider, row.market, row._extra, row.parked])).toEqual([
      [null, "ios", "apple", null, null, true],
      [true, null, "google", null, null, true],
      [true, "ios", null, null, null, true],
      [true, null, "google", null, null, true],
      [false, "ios", "apple", null, null, true],
      [null, "web", "line", null, null, true],
    ]);
    const BASE = '{"ios":{"apple":true,"google":true,"facebook":true},"web":{"line":false}}';
    expect((await get()).text).toBe(BASE);
    expect((await get("/auth/provider-availability?market=vn")).text).toBe(
      '{"ios":{"apple":false,"google":true,"facebook":true},"web":{"line":false}}',
    );
    expect((await get("/auth/provider-availability?market=TH")).text).toBe(BASE);
  });

  it("drops a row whose root is shaped like a DBRef, as lean() hands buildMatrix no platform for it", async () => {
    // $ref and $id make bson's root a DBRef (deserializer.ts:789-792); Nest's buildMatrix skips it (service.ts:306).
    await load(
      { _id: oid(1), platform: "ios", provider: "google", enabled: true },
      { _id: oid(2), platform: "ios", provider: "apple", enabled: true, $ref: "auth_provider_availability", $id: 1 },
    );
    expect((await get()).text).toBe('{"ios":{"google":true}}');
    expect((await get("/auth/provider-availability?market=th")).text).toBe('{"ios":{"google":true}}');
  });

  it("keeps a byte-order mark that starts a stored value, so \"\\uFEFFgoogle\" is no provider and its row is dropped", async () => {
    await loadBytes(
      doc(1, element("platform", "ios"), element("provider", "apple"), element("enabled", true)),
      doc(2, element("platform", "ios"), element("provider", "google"), element("provider", "\uFEFFgoogle"), element("enabled", true)),
    );
    expect((await get()).text).toBe('{"ios":{"apple":true}}');
  });

  it("reads a BSON symbol that sits beside an extra forcing the bytes envelope (dotted, integer-like, $-prefixed)", async () => {
    await load(
      cell(1, { platform: "ios", provider: "line", enabled: true }),
      cell(2, { platform: "ios", provider: "line", market: new BSONSymbol("TH"), enabled: false, "note.by": "ops" }),
      cell(3, { platform: new BSONSymbol("android"), provider: "google", enabled: true, "0": 1 }),
      cell(4, { platform: "web", provider: new BSONSymbol("line"), enabled: true, $note: "ops" }),
    );
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT _extra, _extra_bson IS NOT NULL AS parked FROM app_config.auth_provider_availability ORDER BY id`,
    );
    expect(rows.slice(1).map((row) => [row._extra, row.parked])).toEqual([
      [null, true],
      [null, true],
      [null, true],
    ]);
    expect((await get()).text).toBe('{"ios":{"line":true},"android":{"google":true},"web":{"line":true}}');
    expect((await get("/auth/provider-availability?market=th")).text).toBe(
      '{"ios":{"line":false},"android":{"google":true},"web":{"line":true}}',
    );
  });

  it("walks past every BSON type an extra can hold to reach the last duplicate", async () => {
    const scope = BSON.serialize({ a: 1 });
    const document = doc(
      1,
      element("platform", "ios"),
      element("provider", "apple"),
      element("enabled", false),
      element("double", new Double(1.5)),
      element("string", "text"),
      element("object", { nested: { deeper: ["x"] } }),
      element("array", [1, "two", { three: 3 }]),
      element("binary", new Binary(new Uint8Array([1, 2, 3]), 0)),
      rawElement(0x06, "undefined", []),
      element("objectId", oid(99)),
      element("bool", true),
      element("date", at),
      element("null", null),
      element("regex", new BSONRegExp("^a", "i")),
      rawElement(0x0c, "dbPointer", [...stringBody([0x6e, 0x73]), ...oid(98).id]),
      element("code", new Code("x()")),
      element("symbol", new BSONSymbol("sym")),
      rawElement(0x0f, "codeWithScope", [...int32(4 + 4 + 2 + scope.length), ...stringBody([0x78]), ...scope]),
      element("int", new Int32(7)),
      element("timestamp", new Timestamp({ t: 1, i: 2 })),
      element("long", Long.fromNumber(8)),
      element("decimal", Decimal128.fromString("9.5")),
      element("minKey", new MinKey()),
      element("maxKey", new MaxKey()),
      element("note.by", "ops"),
      element("enabled", true),
    );
    expect(lean(document).enabled).toBe(true);
    await loadBytes(document);
    expect((await get()).text).toBe('{"ios":{"apple":true}}');
  });

  it.each([
    ["in the text extras", false],
    ["in the bytes extras (a dotted name sends every extra there)", true],
  ])("answers the 500 envelope for a regex the driver cannot compile %s, as Nest's find() rejects", async (_label, bytes) => {
    const fields: Record<string, unknown> = { platform: "ios", provider: "apple", enabled: true, note: new BSONRegExp("(", "") };
    if (bytes) fields["note.by"] = "ops";
    const document = BSON.serialize(cell(1, fields));
    expect(() => lean(document)).toThrow();
    await loadBytes(document);
    // The envelope may also hold the element order, so only the text cell tells the two apart.
    const { rows } = await db.query<{ text: boolean }>(
      `SELECT _extra_ejson IS NOT NULL AS text FROM app_config.auth_provider_availability`,
    );
    expect(rows).toEqual([{ text: !bytes }]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, text } = await get();
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toMatchObject({ statusCode: 500, message: "Internal server error", path: "/auth/provider-availability" });
  });

  describe("a string that is not UTF-8, which the driver refuses (enableUtf8Validation is on by default)", () => {
    const valid = () => doc(1, element("platform", "android"), element("provider", "google"), element("enabled", true));
    const broken = (bad: Uint8Array) =>
      doc(2, element("platform", "ios"), element("provider", "apple"), element("enabled", true), bad);

    it.each([
      ["a field buildMatrix reads", rawElement(0x02, "platform", stringBody(NOT_UTF8))],
      ["an unrelated string", rawElement(0x02, "note", stringBody(NOT_UTF8))],
      [
        "a string inside an array inside a subdocument",
        rawElement(0x03, "note", documentOf(rawElement(0x04, "list", documentOf(rawElement(0x02, "0", stringBody(NOT_UTF8)))))),
      ],
      ["a symbol", rawElement(0x0e, "tag", stringBody(NOT_UTF8))],
      ["JavaScript code", rawElement(0x0d, "code", stringBody(NOT_UTF8))],
      [
        "the code of a code-with-scope",
        rawElement(0x0f, "code", [...int32(4 + 4 + NOT_UTF8.length + 1 + 5), ...stringBody(NOT_UTF8), ...documentOf()]),
      ],
      [
        "a string in a code-with-scope's scope",
        (() => {
          const scope = documentOf(rawElement(0x02, "s", stringBody(NOT_UTF8)));
          return rawElement(0x0f, "code", [...int32(4 + 4 + 2 + scope.length), ...stringBody([0x78]), ...scope]);
        })(),
      ],
      ["a dbPointer's namespace", rawElement(0x0c, "pointer", [...stringBody(NOT_UTF8), ...oid(97).id])],
    ])("in %s: Nest's find() rejects, so the whole read answers the 500 envelope", async (_label, bad) => {
      const document = broken(bad);
      expect(() => lean(document)).toThrow(/UTF-8/);
      await loadBytes(valid(), document);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-10-10T01:02:03.456Z"));
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { response, text } = await get("/auth/provider-availability?market=th");
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(text).toBe(
        '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.456Z",' +
          '"path":"/auth/provider-availability?market=[redacted]"}',
      );
      expect(logged).toHaveBeenCalledTimes(1);
    });

    it("but not in a name or a regex pattern, which js-bson decodes without validating", async () => {
      const document = broken(
        documentOf(
          rawElement(0x02, [0x6e, 0xff], stringBody([0x6f, 0x6b])),
          rawElement(0x0b, "regex", [...NOT_UTF8, 0, 0x69, 0]),
        ).subarray(4, -1),
      );
      expect(() => lean(document)).not.toThrow();
      await loadBytes(valid(), document);
      expect((await get()).text).toBe('{"android":{"google":true},"ios":{"apple":true}}');
    });
  });
});

describe("GET /auth/provider-availability when the database cannot be reached", () => {
  let server: Server;
  let url: string;

  beforeEach(async () => {
    // Accepts the TCP connection and drops it: pg's connect() rejects.
    server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `postgres://customer_api:unused@127.0.0.1:${(server.address() as AddressInfo).port}/gogocash`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("answers the 500 envelope for a failed connect when the client connects on its first query (lazySqlClient)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T01:02:03.456Z"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = lazySqlClient(new Client({ connectionString: url }));
    const { response, text } = await get("/auth/provider-availability?market=th", {}, client);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(text).toBe(
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.456Z",' +
        '"path":"/auth/provider-availability?market=[redacted]"}',
    );
    expect(logged).toHaveBeenCalledTimes(1);
    await expect(client.end()).resolves.toBeUndefined();
  });

  it("lazySqlClient connects once, before the first query, and ends only a client it connected", async () => {
    const calls: string[] = [];
    const connection: PgConnection = {
      connect: async () => void calls.push("connect"),
      query: async (text) => {
        calls.push(`query ${text}`);
        return { rows: [{ one: 1 }] };
      },
      end: async () => void calls.push("end"),
    };
    const idle = lazySqlClient(connection);
    await idle.end();
    expect(calls).toEqual([]);
    const used = lazySqlClient(connection);
    expect((await used.query("SELECT 1")).rows).toEqual([{ one: 1 }]);
    await used.query("SELECT 2");
    await used.end();
    expect(calls).toEqual(["connect", "query SELECT 1", "query SELECT 2", "end"]);
  });

  it("lazySqlClient ends no client whose connect failed: a refused socket has nothing to close", async () => {
    const calls: string[] = [];
    const refused: PgConnection = {
      connect: async () => {
        calls.push("connect");
        throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
      },
      query: async (text) => {
        calls.push(`query ${text}`);
        return { rows: [] };
      },
      end: async () => void calls.push("end"),
    };
    const client = lazySqlClient(refused);
    await expect(client.query("SELECT 1")).rejects.toThrow("ECONNREFUSED");
    await expect(client.query("SELECT 2")).rejects.toThrow("ECONNREFUSED");
    await client.end();
    expect(calls).toEqual(["connect"]);
  });

  // worker.ts builds its client with lazySqlClient, so a failed connect
  // answers the JSON envelope, as Nest does, not Cloudflare's 1101 page.
  it("a failed connect answers the 500 envelope through the shipped Worker", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} };
    const response = await worker.fetch(
      new Request("https://api.gogocash.test/auth/provider-availability?market=th"),
      { HYPERDRIVE: { connectionString: url } },
      ctx as never,
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(JSON.parse(await response.text())).toMatchObject({
      statusCode: 500,
      message: "Internal server error",
      path: "/auth/provider-availability?market=[redacted]",
    });
  });
});

it("createApp() alone serves GET /auth/provider-availability", async () => {
  const response = await createApp().request("/auth/provider-availability", {}, { sql });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(await response.text()).toBe("{}");
});
