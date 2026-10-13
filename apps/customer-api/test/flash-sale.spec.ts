import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { FlashSaleItem, FlashSaleItemRef } from "@gogocash/contracts";
import { BSON, BSONRegExp, BSONSymbol, Double, Int32, ObjectId } from "mongodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp, type AppEnv } from "../src/app.ts";
import { fromCanonicalEjson } from "../../../packages/workers-kernel/src/bson/decode.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";
import type { FlashSaleCatalog } from "../src/w1/flash-sale.ts";

// Every expected body below was recorded from the real Nest stack
// (FlashSaleController + FlashSaleService + the global ValidationPipe and
// SanitisedExceptionFilter, Express 5) over the same documents in mongod
// 8.0.28, with the service's clock pinned to NOW. Error timestamps are the
// filter's own clock, so the port's injected clock stands in for it.

const contract = (() => {
  const result = validateContract(
    JSON.parse(
      readFileSync(new URL("../../../packages/db/contracts/code/flash_sale_campaigns.json", import.meta.url), "utf8"),
    ),
  );
  if (!result.ok) throw new Error("flash_sale_campaigns contract invalid");
  return result.contract;
})();
const target = { model: modelFor(contract), schema: "app_config" };

const NOW = new Date("2026-10-01T12:00:00.000Z");
const H = 3_600_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const oid = (hex: string) => new ObjectId(hex);

let db: PGlite;
let bridge: SqlQueryable;
let sql: SqlClient;
let queries: string[];
let srcTs = 1n;

// One database per file (applying the whole draft per test costs ~1 s); each
// test starts from an empty campaigns table.
beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
});

beforeEach(async () => {
  await db.exec("DELETE FROM app_config.flash_sale_campaigns");
  const query = async (text: string, params?: readonly unknown[]) => {
    const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rows.length };
  };
  bridge = { query: query as SqlQueryable["query"] };
  queries = [];
  sql = {
    query: (async (text: string, params?: readonly unknown[]) => {
      queries.push(text);
      return query(text, params);
    }) as SqlClient["query"],
  };
});

/** Loads Mongo-shaped documents exactly as the sync bridge would. */
async function load(...documents: Record<string, unknown>[]) {
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, "gogocash.flash_sale_campaigns", target, toPg(target.model, BSON.serialize(document)), srcTs);
  }
}

/** Loads raw BSON bytes the way the bridge reads them off the change stream. */
async function loadBytes(...documents: Uint8Array[]) {
  const binder = createBinder();
  for (const bytes of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, "gogocash.flash_sale_campaigns", target, toPg(target.model, bytes), srcTs);
  }
}

/** BSON of `doc` with a top-level date rewritten to `ms`: a stored date no JS Date can hold. */
function withRawDate(doc: Record<string, unknown>, field: string, ms: bigint): Uint8Array {
  const bytes = BSON.serialize(doc);
  const marker = Buffer.from(`\x09${field}\0`, "latin1");
  const offset = Buffer.from(bytes).indexOf(marker);
  if (offset < 0) throw new Error(`no date field ${field}`);
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setBigInt64(offset + marker.length, ms, true);
  return bytes;
}

/** BSON of `doc` with the first byte of the string `text` set to 0xFF: stored text that is not UTF-8. */
function withInvalidUtf8(doc: Record<string, unknown>, text: string): Uint8Array {
  const bytes = BSON.serialize(doc);
  const offset = Buffer.from(bytes).indexOf(Buffer.from(text));
  if (offset < 0) throw new Error("no such text");
  bytes[offset] = 0xff;
  return bytes;
}

function campaign(over: Record<string, unknown> = {}): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    _id: oid("65a000000000000000000001"),
    market: "TH",
    title: "11.11 Flash Sale",
    subtitle: "Top deals",
    starts_at: at(2 * H),
    ends_at: at(5 * H),
    enabled: true,
    items: [],
    created_by: "admin-1",
    updated_by: "admin-1",
    ...over,
  };
  // A key set to undefined means "not stored", as in the Nest probe.
  return Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined));
}

type FlashSaleOptions = { now?: () => Date; catalog?: FlashSaleCatalog };

function appWith(options: FlashSaleOptions = {}) {
  return createApp({ now: options.now ?? (() => NOW), flashSaleCatalog: options.catalog });
}

async function get(
  path: string,
  { flag = "1", options = {} }: { flag?: string | null; options?: FlashSaleOptions } = {},
) {
  const env = (flag === null ? { sql } : { sql, FLASH_SALE_ENABLED: flag }) as AppEnv["Bindings"];
  const response = await appWith(options).request(path, {}, env);
  return { response, text: await response.text() };
}

const SERVER_NOW = '"serverNow":"2026-10-01T12:00:00.000Z"';
const NONE = `{"status":"none",${SERVER_NOW},"campaign":null}`;
const UPCOMING_TH =
  `{"status":"upcoming",${SERVER_NOW},"campaign":{"id":"65a000000000000000000001","title":"11.11 Flash Sale",` +
  '"subtitle":"Top deals","startsAt":"2026-10-01T14:00:00.000Z","endsAt":"2026-10-01T17:00:00.000Z"}}';

function upcoming(fields: string): string {
  return `{"status":"upcoming",${SERVER_NOW},"campaign":{${fields}}}`;
}
const TAIL = '"startsAt":"2026-10-01T14:00:00.000Z","endsAt":"2026-10-01T17:00:00.000Z"';

function refusal(status: number, message: string, path: string): string {
  return JSON.stringify({ statusCode: status, message, timestamp: NOW.toISOString(), path });
}

function expectNestHeaders(response: Response) {
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
}

/** The brand card Nest's catalogue produced for the probe offers (name only). */
function brandItem(hex: string, name: string): FlashSaleItem {
  return {
    kind: "brand",
    id: hex,
    brandId: hex,
    brandName: name,
    logoUrl: null,
    imageUrl: null,
    title: name,
    value: null,
    cashbackRate: null,
  };
}

/** A stand-in catalogue: every ref survives as a brand card named by `names`. */
function echoCatalog(names: Record<string, string> = {}) {
  const calls: { refs: readonly FlashSaleItemRef[]; market: string; now: Date }[] = [];
  const catalog: FlashSaleCatalog = {
    resolve: async (refs, market, now) => {
      calls.push({ refs, market, now });
      return refs.map((ref) => brandItem(ref.refId, names[ref.refId] ?? ref.refId));
    },
  };
  return { catalog, calls };
}

describe("GET /flash-sale/current query", () => {
  it('pins byte order and exact market equality: PGlite defaults to C, a locale-collated database would not', () => {
    const source = readFileSync(new URL("../src/w1/flash-sale.ts", import.meta.url), "utf8");
    expect(source).toMatch(/ORDER BY starts_at ASC NULLS FIRST, id COLLATE "C" ASC/);
    expect(source).toMatch(/market COLLATE "C" = \$1/);
  });
});

describe("GET /flash-sale/current input (ValidationPipe over FlashSaleCurrentQueryDto)", () => {
  it("answers Nest's upcoming body byte for byte, with no-store and Express's content type", async () => {
    await load(campaign());
    const { response, text } = await get("/flash-sale/current?country=TH");
    expect(response.status).toBe(200);
    expectNestHeaders(response);
    expect(text).toBe(UPCOMING_TH);
  });

  it.each([
    ["absent", "/flash-sale/current"],
    ["a bare ?", "/flash-sale/current?"],
    ["blank", "/flash-sale/current?country="],
    ["a key with no =", "/flash-sale/current?country"],
    ["only spaces", "/flash-sale/current?country=%20%20"],
    ["padded with + and lower case", "/flash-sale/current?country=+th+"],
    ["lower case", "/flash-sale/current?country=th"],
    ["a percent-encoded key", "/flash-sale/current?co%75ntry=th"],
  ])("reads TH when country is %s", async (_label, path) => {
    await load(campaign());
    const { response, text } = await get(path);
    expect(response.status).toBe(200);
    expect(text).toBe(UPCOMING_TH);
  });

  it("reads the market it was asked for, never TH instead", async () => {
    await load(campaign({ market: "VN" }));
    expect((await get("/flash-sale/current?country=VN")).text).toBe(UPCOMING_TH);
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it.each([
    ["toString", "/flash-sale/current?toString=1"],
    ["constructor", "/flash-sale/current?constructor=x"],
    ["an empty constructor", "/flash-sale/current?constructor="],
    ["__proto__", "/flash-sale/current?__proto__=x"],
    ["an empty prototype", "/flash-sale/current?prototype="],
    ["a repeated toString", "/flash-sale/current?toString=a&toString=b"],
    [
      "every other Object.prototype method",
      "/flash-sale/current?__defineGetter__=1&__defineSetter__=2&__lookupGetter__=3&__lookupSetter__=4" +
        "&hasOwnProperty=5&isPrototypeOf=6&propertyIsEnumerable=7&toLocaleString=8&valueOf=9",
    ],
  ])("reads TH when the only extra key is %s, which Nest's pipe drops before whitelisting", async (_label, path) => {
    await load(campaign());
    const { response, text } = await get(path);
    expect(response.status).toBe(200);
    expectNestHeaders(response);
    expect(text).toBe(UPCOMING_TH);
  });

  it("reads country beside keys the pipe drops", async () => {
    await load(campaign({ market: "VN" }));
    const { response, text } = await get("/flash-sale/current?country=VN&hasOwnProperty=1&valueOf=2&__proto__=a&__proto__=b");
    expect(response.status).toBe(200);
    expect(text).toBe(UPCOMING_TH);
  });

  it.each([
    ["an unregistered ISO-2 code", "/flash-sale/current?country=XX", true],
    ["three letters", "/flash-sale/current?country=THA", false],
    ["a digit", "/flash-sale/current?country=T1", false],
    ["60 characters (the MaxLength bound)", `/flash-sale/current?country=${"A".repeat(60)}`, false],
    ["31 emoji (62 UTF-16 units, 31 for validator.js)", `/flash-sale/current?country=${encodeURIComponent("😀".repeat(31))}`, false],
    ["31 letters each followed by U+FE0F (62 UTF-16 units, 31 for validator.js)", `/flash-sale/current?country=${encodeURIComponent("a\uFE0F".repeat(31))}`, false],
    ["a malformed percent escape", "/flash-sale/current?country=%E0%A4%A", false],
  ])("answers none for %s", async (_label, path, queriesTable) => {
    await load(campaign());
    const { response, text } = await get(path);
    expect(response.status).toBe(200);
    expectNestHeaders(response);
    expect(text).toBe(NONE);
    // Not an ISO-2 code: Nest answers before any query.
    expect(queries.length).toBe(queriesTable ? 1 : 0);
  });

  it.each([
    ["61 characters", `/flash-sale/current?country=${"A".repeat(61)}`, "country must be shorter than or equal to 60 characters", "/flash-sale/current?country=[redacted]"],
    ["61 emoji", `/flash-sale/current?country=${encodeURIComponent("😀".repeat(61))}`, "country must be shorter than or equal to 60 characters", "/flash-sale/current?country=[redacted]"],
    ["a repeated key", "/flash-sale/current?country=TH&country=VN", "country must be shorter than or equal to 60 characters, country must be a string", "/flash-sale/current?country=[redacted]&country=[redacted]"],
    ["a repeated key with a blank", "/flash-sale/current?country=TH&country=", "country must be shorter than or equal to 60 characters, country must be a string", "/flash-sale/current?country=[redacted]&country=[redacted]"],
    ["an unknown extra param", "/flash-sale/current?country=TH&debug=1", "property debug should not exist", "/flash-sale/current?country=[redacted]&debug=[redacted]"],
    ["two unknown params", "/flash-sale/current?zeta=1&alpha=2", "property zeta should not exist, property alpha should not exist", "/flash-sale/current?zeta=[redacted]&alpha=[redacted]"],
    ["an integer-like key (object key order puts it first)", "/flash-sale/current?zeta=1&5=x&alpha=2", "property 5 should not exist, property zeta should not exist, property alpha should not exist", "/flash-sale/current?zeta=[redacted]&5=[redacted]&alpha=[redacted]"],
    ["unknown keys before country's errors", "/flash-sale/current?x=1&country=a&country=b", "property x should not exist, country must be shorter than or equal to 60 characters, country must be a string", "/flash-sale/current?x=[redacted]&country=[redacted]&country=[redacted]"],
    ["a bracket key (no qs nesting in Express 5)", "/flash-sale/current?country[]=TH", "property country[] should not exist", "/flash-sale/current?country[]=[redacted]"],
    ["an empty key", "/flash-sale/current?=x", "property  should not exist", "/flash-sale/current?=[redacted]"],
    ["an empty pair (skipped by the parser, kept in the path)", "/flash-sale/current?country=TH&&debug", "property debug should not exist", "/flash-sale/current?country=[redacted]&=[redacted]&debug=[redacted]"],
    ["a differently cased key", "/flash-sale/current?Country=TH", "property Country should not exist", "/flash-sale/current?Country=[redacted]"],
    ["an unknown key beside a dropped one", "/flash-sale/current?toString=1&debug=1", "property debug should not exist", "/flash-sale/current?toString=[redacted]&debug=[redacted]"],
    ["a dropped key after an unknown one", "/flash-sale/current?zeta=1&constructor=2", "property zeta should not exist", "/flash-sale/current?zeta=[redacted]&constructor=[redacted]"],
    ["country's errors beside a dropped key", "/flash-sale/current?hasOwnProperty=1&country=a&country=b", "country must be shorter than or equal to 60 characters, country must be a string", "/flash-sale/current?hasOwnProperty=[redacted]&country=[redacted]&country=[redacted]"],
    ["a method name in another case", "/flash-sale/current?TOSTRING=1", "property TOSTRING should not exist", "/flash-sale/current?TOSTRING=[redacted]"],
  ])("refuses %s with SanitisedExceptionFilter's 400", async (_label, path, message, safePath) => {
    const { response, text } = await get(path);
    expect(response.status).toBe(400);
    expectNestHeaders(response);
    expect(text).toBe(refusal(400, message, safePath));
    expect(queries).toEqual([]);
  });

  it("refuses a bad query even with the flag off: the pipe runs before the handler", async () => {
    const { response, text } = await get("/flash-sale/current?country=TH&debug=1", { flag: null });
    expect(response.status).toBe(400);
    expect(text).toBe(refusal(400, "property debug should not exist", "/flash-sale/current?country=[redacted]&debug=[redacted]"));
  });

  it("matches Express's routing: case-insensitive, optional trailing slash, no percent-encoded spelling", async () => {
    await load(campaign());
    expect((await get("/flash-sale/current/?country=TH")).text).toBe(UPCOMING_TH);
    expect((await get("/Flash-Sale/CURRENT?country=TH")).text).toBe(UPCOMING_TH);
    expect((await get("/flash-sale/currentx?country=TH")).response.status).toBe(404);
    // Express matches the raw path, so an encoded hyphen is no segment of the route (router layer.js:86-89).
    expect((await get("/flash%2Dsale/current?country=TH")).response.status).toBe(404);
  });
});

describe("GET /flash-sale/current kill switch", () => {
  it.each([
    ["unset", null],
    ['"true"', "true"],
    ['" 1"', " 1"],
  ])("answers the flag-off body without a query when FLASH_SALE_ENABLED is %s", async (_label, flag) => {
    await load(campaign());
    const { response, text } = await get("/flash-sale/current?country=TH", { flag });
    expect(response.status).toBe(200);
    expectNestHeaders(response);
    expect(text).toBe(NONE);
    expect(queries).toEqual([]);
  });
});

describe("GET /flash-sale/current campaign pick (findOne + sort, against the bridge's rows)", () => {
  it("answers none for an empty table", async () => {
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it("trims title and subtitle and puts appearance first, as Nest builds the campaign", async () => {
    await load(campaign({ title: "  11.11 Flash Sale \n", subtitle: "  Top deals  ", appearance: { preset: "green" } }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"appearance":{"preset":"green"},"id":"65a000000000000000000001","title":"11.11 Flash Sale","subtitle":"Top deals",${TAIL}`),
    );
  });

  it("reads a campaign from exactly 12 hours before its start, not 1 ms earlier", async () => {
    await load(campaign({ starts_at: at(12 * H), ends_at: at(13 * H) }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(
        '"id":"65a000000000000000000001","title":"11.11 Flash Sale","subtitle":"Top deals",' +
          '"startsAt":"2026-10-02T00:00:00.000Z","endsAt":"2026-10-02T01:00:00.000Z"',
      ),
    );
    await db.exec("DELETE FROM app_config.flash_sale_campaigns");
    await load(campaign({ starts_at: at(12 * H + 1), ends_at: at(13 * H) }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it("treats the window as half-open: a campaign ending exactly now is over", async () => {
    await load(campaign({ starts_at: at(-2 * H), ends_at: at(0) }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it("never lets a campaign that ended exactly now shadow the next one (the query, not only the re-check, is half-open)", async () => {
    await load(
      campaign({ _id: oid("65a000000000000000000001"), title: "Over", starts_at: at(-2 * H), ends_at: at(0) }),
      campaign({ _id: oid("65a000000000000000000002"), title: "Next" }),
    );
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"id":"65a000000000000000000002","title":"Next","subtitle":"Top deals",${TAIL}`),
    );
  });

  it.each([
    ["false", { enabled: false }],
    ['the string "true"', { enabled: "true" }],
    ["missing", { enabled: undefined }],
    ["1", { enabled: 1 }],
  ])("skips a campaign whose enabled is %s (only boolean true matches)", async (_label, over) => {
    await load(campaign(over));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it("matches the stored market exactly: a lower-case market is never TH", async () => {
    await load(campaign({ market: "th" }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it("skips a campaign whose dates are not BSON dates or are missing", async () => {
    await load(
      campaign({ _id: oid("65a000000000000000000001"), starts_at: at(2 * H).toISOString() }),
      campaign({ _id: oid("65a000000000000000000002"), ends_at: undefined }),
    );
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it("picks the earliest start, then the lowest _id in byte order", async () => {
    await load(
      campaign({ _id: oid("65a000000000000000000001"), title: "Later", starts_at: at(3 * H) }),
      campaign({ _id: oid("65a000000000000000000002"), title: "Earlier", starts_at: at(2 * H) }),
    );
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"id":"65a000000000000000000002","title":"Earlier","subtitle":"Top deals",${TAIL}`),
    );
    await db.exec("DELETE FROM app_config.flash_sale_campaigns");
    await load(
      campaign({ _id: oid("65a0000000000000000000f2"), title: "Higher id" }),
      campaign({ _id: oid("65a0000000000000000000a1"), title: "Lower id" }),
      campaign({ _id: oid("65a000000000000000000091"), title: "Digit before letter" }),
    );
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"id":"65a000000000000000000091","title":"Digit before letter","subtitle":"Top deals",${TAIL}`),
    );
  });

  it("answers none when the one row findOne picks has a blank title, even with a valid campaign behind it", async () => {
    await load(
      campaign({ _id: oid("65a000000000000000000001"), title: "   ", starts_at: at(1 * H) }),
      campaign({ _id: oid("65a000000000000000000002"), title: "Valid", starts_at: at(2 * H) }),
    );
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it.each([
    ["a number", { title: 5 }],
    ["missing", { title: undefined }],
    ["null", { title: null }],
  ])("answers none when the title is %s", async (_label, over) => {
    await load(campaign(over));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it.each([
    ["missing", { subtitle: undefined }],
    ["null", { subtitle: null }],
    ["blank", { subtitle: " \t " }],
    ["a number", { subtitle: 7 }],
  ])("sends subtitle null when it is %s", async (_label, over) => {
    await load(campaign(over));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"id":"65a000000000000000000001","title":"11.11 Flash Sale","subtitle":null,${TAIL}`),
    );
  });

  it.each([
    ["null", null],
    ["an empty object", {}],
    ["an unknown key", { preset: "green", style: "x" }],
    ["an array", [{ preset: "green" }]],
    ["a number", 7],
  ])("sends appearance null when the stored appearance is %s, and omits it when missing", async (_label, appearance) => {
    await load(campaign({ appearance }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"appearance":null,"id":"65a000000000000000000001","title":"11.11 Flash Sale","subtitle":"Top deals",${TAIL}`),
    );
  });

  it("echoes a valid custom appearance in its stored key order (json, not jsonb)", async () => {
    await load(
      campaign({
        appearance: {
          dark: { accent: "#FFFFFF", text: "#FFFFFF", background: "#000000" },
          preset: "custom",
          light: { text: "#000000", background: "#FFFFFF", accent: "#000000" },
        },
      }),
    );
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(
        '"appearance":{"dark":{"accent":"#FFFFFF","text":"#FFFFFF","background":"#000000"},"preset":"custom",' +
          '"light":{"text":"#000000","background":"#FFFFFF","accent":"#000000"}},' +
          `"id":"65a000000000000000000001","title":"11.11 Flash Sale","subtitle":"Top deals",${TAIL}`,
      ),
    );
  });

  it("echoes an appearance preset stored as a BSON Symbol as the string lean() hands over", async () => {
    await load(campaign({ appearance: { preset: new BSONSymbol("green") } }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"appearance":{"preset":"green"},"id":"65a000000000000000000001","title":"11.11 Flash Sale","subtitle":"Top deals",${TAIL}`),
    );
  });

  // The bridge keeps a string with a NUL in the envelope's verbatim extras and a
  // Symbol in _extra; the typed column is NULL for both. lean() reads strings.
  it.each([
    ["holding a NUL (kept as BSON bytes)", { title: "  Flash\u0000Sale " }, '"title":"Flash\\u0000Sale","subtitle":"Top deals"'],
    ["stored as a Symbol (kept in _extra)", { title: new BSONSymbol(" 11.11 Flash Sale ") }, '"title":"11.11 Flash Sale","subtitle":"Top deals"'],
    ["a subtitle holding a NUL", { subtitle: " Top\u0000deals " }, '"title":"11.11 Flash Sale","subtitle":"Top\\u0000deals"'],
    ["a subtitle stored as a Symbol", { subtitle: new BSONSymbol(" Top deals ") }, '"title":"11.11 Flash Sale","subtitle":"Top deals"'],
    ["a blank subtitle stored as a Symbol", { subtitle: new BSONSymbol("   ") }, '"title":"11.11 Flash Sale","subtitle":null'],
  ])("reads a title or subtitle %s", async (_label, over, fields) => {
    await load(campaign(over));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(
      upcoming(`"id":"65a000000000000000000001",${fields},${TAIL}`),
    );
  });

  it("answers none for a blank title stored as a Symbol", async () => {
    await load(campaign({ title: new BSONSymbol("   ") }));
    expect((await get("/flash-sale/current?country=TH")).text).toBe(NONE);
  });

  it.each([
    ["the title", { title: "Broken title" }, "Broken title"],
    ["any other stored field", { created_by: "admin-broken" }, "admin-broken"],
  ])("answers Nest's 500 when %s of the picked campaign is not UTF-8 (the driver's validation rejects the read)", async (_label, over, text) => {
    await loadBytes(withInvalidUtf8(campaign(over), text));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, text: body } = await get("/flash-sale/current?country=TH");
    error.mockRestore();
    expect(response.status).toBe(500);
    expectNestHeaders(response);
    expect(body).toBe(refusal(500, "Internal server error", "/flash-sale/current?country=[redacted]"));
  });

  it.each([
    ["in appearance", { appearance: { preset: new BSONRegExp("(", "") } }],
    ["in items, which an upcoming answer never reads", { items: [{ kind: "offer", note: new BSONRegExp("(", "") }] }],
    ["in a field the read never uses", { note: new BSONRegExp("(", "") }],
  ])("answers Nest's 500 when the picked campaign holds a regex the driver cannot compile, %s", async (_label, over) => {
    const document = campaign(over);
    expect(() => BSON.deserialize(BSON.serialize(document))).toThrow();
    await load(document);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, text: body } = await get("/flash-sale/current?country=TH");
    error.mockRestore();
    expect(response.status).toBe(500);
    expectNestHeaders(response);
    expect(body).toBe(refusal(500, "Internal server error", "/flash-sale/current?country=[redacted]"));
  });

  it("reads past a campaign holding text that is not UTF-8 when findOne never returns it", async () => {
    await loadBytes(
      withInvalidUtf8(campaign({ _id: oid("65a000000000000000000002"), title: "Broken", starts_at: at(3 * H) }), "Broken"),
      BSON.serialize(campaign({ _id: oid("65a000000000000000000001") })),
    );
    expect((await get("/flash-sale/current?country=TH")).text).toBe(UPCOMING_TH);
  });
});

describe("GET /flash-sale/current live window", () => {
  const live = { starts_at: at(-H) };

  it.each([
    ["no items (starting exactly now)", { starts_at: at(0), ends_at: at(1) }],
    ["items missing", { ...live, items: undefined }],
    ["items null", { ...live, items: null }],
    ["items not an array", { ...live, items: "offer" }],
    [
      "only malformed refs",
      {
        ...live,
        items: [
          { kind: "product", ref_id: oid("64b000000000000000000001"), position: 0 },
          { kind: "offer", ref_id: "shopee", position: 1 },
          null,
          "offer",
          { kind: "coupon" },
          { kind: "offer", ref_id: 7 },
        ],
      },
    ],
  ])("answers none without reading the catalogue when there are %s", async (_label, over) => {
    await load(campaign(over));
    const { catalog, calls } = echoCatalog();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { response, text } = await get("/flash-sale/current?country=TH", { options: { catalog } });
    expect(response.status).toBe(200);
    expect(text).toBe(NONE);
    expect(calls).toEqual([]);
    expect(warn).toHaveBeenCalledWith("flash_sale_live_without_items market=TH campaign=65a000000000000000000001");
    warn.mockRestore();
  });

  it("re-checks refs in Nest's display order (position, else index; ties by index) and answers live byte for byte", async () => {
    await load(
      campaign({
        ...live,
        items: [
          { kind: "offer", ref_id: oid("64b0000000000000000000a3"), position: new Int32(2) },
          { kind: "offer", ref_id: oid("64b0000000000000000000a1"), position: new Int32(0) },
          { kind: "offer", ref_id: " 64B0000000000000000000A2 ", position: "1" },
          { kind: "offer", ref_id: oid("64b0000000000000000000a4"), position: null },
          { kind: "offer", ref_id: oid("64b0000000000000000000a5") },
          { kind: "offer", ref_id: oid("64b0000000000000000000a6"), position: new Double(1.5) },
          { kind: "offer", ref_id: oid("64b0000000000000000000a7"), position: true },
          { kind: "offer", ref_id: oid("64b0000000000000000000a1"), position: new Int32(-1) },
        ],
      }),
    );
    const names = { a1: "A", a2: "B", a3: "C", a4: "D", a5: "E", a6: "F", a7: "G" };
    const { catalog, calls } = echoCatalog(
      Object.fromEntries(Object.entries(names).map(([suffix, name]) => [`64b0000000000000000000${suffix}`, name])),
    );
    const { response, text } = await get("/flash-sale/current?country=TH", { options: { catalog } });
    expect(response.status).toBe(200);
    expectNestHeaders(response);
    expect(calls.map((call) => call.refs.map((ref) => ref.refId.slice(-2)))).toEqual([
      ["a1", "a1", "a4", "a2", "a7", "a6", "a3", "a5"],
    ]);
    expect(calls[0]).toMatchObject({ market: "TH", now: NOW });
    const card = (hex: string, name: string) =>
      `{"kind":"brand","id":"${hex}","brandId":"${hex}","brandName":"${name}","logoUrl":null,"imageUrl":null,"title":"${name}","value":null,"cashbackRate":null}`;
    const order: [string, string][] = [
      ["a1", "A"], ["a1", "A"], ["a4", "D"], ["a2", "B"], ["a7", "G"], ["a6", "F"], ["a3", "C"], ["a5", "E"],
    ];
    expect(text).toBe(
      `{"status":"live",${SERVER_NOW},"campaign":{"id":"65a000000000000000000001","title":"11.11 Flash Sale",` +
        '"subtitle":"Top deals","startsAt":"2026-10-01T11:00:00.000Z","endsAt":"2026-10-01T17:00:00.000Z",' +
        `"items":[${order.map(([suffix, name]) => card(`64b0000000000000000000${suffix}`, name)).join(",")}]}}`,
    );
  });

  it("keeps refs whose kind and ref_id are stored as BSON Symbols, as lean() hands them over as strings", async () => {
    await load(
      campaign({
        ...live,
        items: [{ kind: new BSONSymbol("offer"), ref_id: new BSONSymbol("64b000000000000000000001"), position: 0 }],
      }),
    );
    const { catalog, calls } = echoCatalog({ "64b000000000000000000001": "A" });
    const { response, text } = await get("/flash-sale/current?country=TH", { options: { catalog } });
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.refs)).toEqual([[{ kind: "offer", refId: "64b000000000000000000001" }]]);
    expect(JSON.parse(text)).toMatchObject({ status: "live", campaign: { items: [{ id: "64b000000000000000000001", brandName: "A" }] } });
  });

  it("keeps coupon and offer refs with their kinds", async () => {
    await load(
      campaign({
        ...live,
        items: [
          { kind: "coupon", ref_id: oid("64c000000000000000000001"), position: 1 },
          { kind: "offer", ref_id: oid("64b000000000000000000001"), position: 0 },
        ],
      }),
    );
    const { catalog, calls } = echoCatalog();
    await get("/flash-sale/current?country=TH", { options: { catalog } });
    expect(calls[0]!.refs).toEqual([
      { kind: "offer", refId: "64b000000000000000000001" },
      { kind: "coupon", refId: "64c000000000000000000001" },
    ]);
  });

  it("lists at most 12 surviving items, skipping refs the catalogue drops", async () => {
    const hex = (i: number) => `64b0000000000000000000${(0xb0 + i).toString(16)}`;
    await load(
      campaign({
        ...live,
        items: Array.from({ length: 14 }, (_, i) => ({ kind: "offer", ref_id: oid(hex(i)), position: i })),
      }),
    );
    const catalog: FlashSaleCatalog = {
      resolve: async (refs) => refs.map((ref, i) => (i === 1 ? null : brandItem(ref.refId, `S${i}`))),
    };
    const body = JSON.parse((await get("/flash-sale/current?country=TH", { options: { catalog } })).text);
    expect(body.status).toBe("live");
    expect(body.campaign.items.map((item: FlashSaleItem) => item.brandName)).toEqual([
      "S0", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10", "S11", "S12",
    ]);
  });

  it("answers none when the catalogue drops every ref", async () => {
    await load(campaign({ ...live, items: [{ kind: "offer", ref_id: oid("64b000000000000000000001"), position: 0 }] }));
    const catalog: FlashSaleCatalog = { resolve: async (refs) => refs.map(() => null) };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await get("/flash-sale/current?country=TH", { options: { catalog } })).text).toBe(NONE);
    warn.mockRestore();
  });
});

describe("GET /flash-sale/current filter fields the typed columns cannot carry (matched and ordered as Mongo does)", () => {
  // Each case loads a held row "Held" (_id ...01) beside a valid typed TH
  // campaign "Valid" (_id ...02, 2h to 5h). Which one findOne returns, if any,
  // was recorded against mongod 8.0.28 with the same filter and sort.
  const HELD_ID = oid("65a000000000000000000001");
  const VALID = () => campaign({ _id: oid("65a000000000000000000002"), title: "Valid" });
  const held = (over: Record<string, unknown>) => campaign({ _id: HELD_ID, title: "Held", starts_at: at(H), ...over });
  const PICK_VALID = upcoming(`"id":"65a000000000000000000002","title":"Valid","subtitle":"Top deals",${TAIL}`);
  const pickHeld = (startsAt = "2026-10-01T13:00:00.000Z") =>
    upcoming(`"id":"65a000000000000000000001","title":"Held","subtitle":"Top deals","startsAt":"${startsAt}","endsAt":"2026-10-01T17:00:00.000Z"`);

  async function answer() {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { response, text } = await get("/flash-sale/current?country=TH");
    warn.mockRestore();
    expect(response.status).toBe(200);
    return text;
  }

  it.each([
    ["market ['VN']", { market: ["VN"] }, PICK_VALID],
    ["market []", { market: [] }, PICK_VALID],
    ["market [['TH']] (no nested match)", { market: [["TH"]] }, PICK_VALID],
    ["market ['TH']", { market: ["TH"] }, pickHeld()],
    ["market ['VN', 'TH']", { market: ["VN", "TH"] }, pickHeld()],
    ["market Symbol('TH') (equal to the string)", { market: new BSONSymbol("TH") }, pickHeld()],
    ["market [Symbol('TH')]", { market: [new BSONSymbol("TH")] }, pickHeld()],
    ["market Symbol('VN')", { market: new BSONSymbol("VN") }, PICK_VALID],
    ["market ['TH'] starting after Valid", { market: ["TH"], starts_at: at(3 * H) }, PICK_VALID],
    ["market ['TH'] starting with Valid (lower _id wins)", { market: ["TH"], starts_at: at(2 * H) }, pickHeld("2026-10-01T14:00:00.000Z")],
    ["enabled [false]", { enabled: [false] }, PICK_VALID],
    ["enabled [true]", { enabled: [true] }, pickHeld()],
    ["enabled [[true]]", { enabled: [[true]] }, PICK_VALID],
    ["ends_at [5h] (picked; an array is no date)", { ends_at: [at(5 * H)] }, NONE],
    ["ends_at [-1h]", { ends_at: [at(-H)] }, PICK_VALID],
    ["ends_at [-1h, 5h]", { ends_at: [at(-H), at(5 * H)] }, NONE],
    ["ends_at before timestamptz's range", { ends_at: new Date(-220_000_000_000_000) }, PICK_VALID],
    ["starts_at [1h] (picked; an array is no date)", { starts_at: [at(H)] }, NONE],
    ["starts_at [20h]", { starts_at: [at(20 * H)] }, PICK_VALID],
    ["starts_at [3h] (sorts after Valid)", { starts_at: [at(3 * H)] }, PICK_VALID],
    ["starts_at [20h, -30h] (sorts by its smallest)", { starts_at: [at(20 * H), at(-30 * H)] }, NONE],
    ["starts_at [3h, 2h] (ties Valid, lower _id wins)", { starts_at: [at(3 * H), at(2 * H)] }, NONE],
    ["starts_at before timestamptz's range (picked; live, no items)", { starts_at: new Date(-220_000_000_000_000) }, NONE],
    ["market ['TH'] and enabled [true] together", { market: ["TH"], enabled: [true] }, pickHeld()],
    ["market ['TH'] with enabled false", { market: ["TH"], enabled: false }, PICK_VALID],
  ])("%s", async (_label, over, expected) => {
    await load(held(over), VALID());
    expect(await answer()).toBe(expected);
  });

  it("answers a held row alone, and none when it alone does not match", async () => {
    await load(held({ market: ["TH"] }));
    expect(await answer()).toBe(pickHeld());
    await db.exec("DELETE FROM app_config.flash_sale_campaigns");
    await load(held({ market: ["VN"] }));
    expect(await answer()).toBe(NONE);
  });

  it("reads a held start before timestamptz's range as the date lean() hands over", async () => {
    await load(held({ starts_at: new Date(-220_000_000_000_000) }), VALID());
    const { catalog, calls } = echoCatalog();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { text } = await get("/flash-sale/current?country=TH", { options: { catalog } });
    expect(warn).toHaveBeenCalledWith("flash_sale_live_without_items market=TH campaign=65a000000000000000000001");
    warn.mockRestore();
    expect(text).toBe(NONE);
    expect(calls).toEqual([]);
  });

  // Dates no JS Date can hold: the bridge keeps them as verbatim BSON bytes.
  it.each([
    ["an end past timestamptz's range (matched, picked; lean() reads an Invalid Date)", "ends_at", 9_300_000_000_000_000n, NONE],
    ["a start before the JS range (sorts first; an Invalid Date)", "starts_at", -9_300_000_000_000_000n, NONE],
    ["a start past the JS range (never matches)", "starts_at", 9_300_000_000_000_000n, PICK_VALID],
    ["an end before the JS range (never matches)", "ends_at", -9_300_000_000_000_000n, PICK_VALID],
  ])("%s", async (_label, field, ms, expected) => {
    await loadBytes(withRawDate(held({}), field, ms), BSON.serialize(VALID()));
    expect(await answer()).toBe(expected);
  });

  it("matches a market array kept as BSON bytes (an element holds a NUL)", async () => {
    await load(held({ market: ["T\u0000H", "TH"] }), VALID());
    expect(await answer()).toBe(pickHeld());
    await db.exec("DELETE FROM app_config.flash_sale_campaigns");
    await load(held({ market: ["T\u0000H", "VN"] }), VALID());
    expect(await answer()).toBe(PICK_VALID);
  });

  it("reads past up to 24 held rows that do not match", async () => {
    const rows = Array.from({ length: 24 }, (_, i) =>
      campaign({ _id: oid(`65a0000000000000000001${(0x10 + i).toString(16)}`), market: ["VN"], starts_at: at(H) }),
    );
    await load(...rows, VALID());
    expect(await answer()).toBe(PICK_VALID);
  });
});

describe("GET /flash-sale/current refuses what W1 cannot answer exactly (503, never a guess)", () => {
  async function expect503(path = "/flash-sale/current?country=TH", options: FlashSaleOptions = {}) {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, text } = await get(path, { options });
    expect(response.status).toBe(503);
    expectNestHeaders(response);
    expect(text).toBe(refusal(503, "Service Unavailable", "/flash-sale/current?country=[redacted]"));
    const logged = String(error.mock.calls[0]?.[0]);
    error.mockRestore();
    return logged;
  }

  it("a live campaign with item refs: the catalogue (coupons, offers, brands) is a later wave", async () => {
    await load(campaign({ starts_at: at(-H), items: [{ kind: "offer", ref_id: oid("64b000000000000000000001"), position: 0 }] }));
    expect(await expect503()).toContain("catalog-not-ported");
  });

  it("a live campaign whose item kind is a Symbol: the ref is kept, so the catalogue is still needed", async () => {
    await load(
      campaign({ starts_at: at(-H), items: [{ kind: new BSONSymbol("offer"), ref_id: oid("64b000000000000000000001"), position: 0 }] }),
    );
    expect(await expect503()).toContain("catalog-not-ported");
  });

  it("a matching held start array that mixes types: Mongo's cross-type sort key is not reproduced", async () => {
    await load(campaign({ starts_at: ["x", at(3 * H)] }), campaign({ _id: oid("65a000000000000000000002"), title: "Valid" }));
    expect(await expect503()).toContain("start-sort-key");
  });

  it("more held rows ahead of the pick than one read scans", async () => {
    const held = Array.from({ length: 25 }, (_, i) =>
      campaign({ _id: oid(`65a0000000000000000001${(0x10 + i).toString(16)}`), market: ["VN"], starts_at: at(H) }),
    );
    await load(...held, campaign({ _id: oid("65a000000000000000000002"), title: "Valid" }));
    expect(await expect503()).toContain("scan-limit");
  });

  it("an appearance the bridge could only keep as BSON bytes (a duplicate key)", async () => {
    // { appearance: { preset: 'green', presex: 'green' } } with 'presex'
    // rewritten to 'preset': lean() would read { preset: 'green' }.
    const bytes = BSON.serialize(campaign({ appearance: { preset: "green", presex: "green" } }));
    const name = Buffer.from("presex\0");
    const offset = Buffer.from(bytes).indexOf(name);
    bytes.set(Buffer.from("preset\0"), offset);
    await loadBytes(bytes);
    expect(await expect503()).toContain("appearance-held-as-bson");
  });

  // Nest answers this 500 with no-store only once its rate-limit write has succeeded; the Worker has no such write (README gap 1).
  it("answers Nest's 500 envelope when the campaign read fails, as Nest does once its rate-limit write succeeds (README gap 1)", async () => {
    sql = { query: async () => Promise.reject(new Error("connection reset")) };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, text } = await get("/flash-sale/current?country=TH");
    error.mockRestore();
    expect(response.status).toBe(500);
    expectNestHeaders(response);
    expect(text).toBe(refusal(500, "Internal server error", "/flash-sale/current?country=[redacted]"));
  });
});

describe("GET /flash-sale/current wiring", () => {
  it("is served by createApp() beside the existing routes", async () => {
    await load(campaign());
    const app = createApp({ now: () => NOW });
    const env = { sql, FLASH_SALE_ENABLED: "1" } as AppEnv["Bindings"];
    expect(await (await app.request("/flash-sale/current?country=TH", {}, env)).text()).toBe(UPCOMING_TH);
    expect((await app.request("/countries", {}, env)).status).toBe(200);
  });

  it("uses the real clock by default", async () => {
    const app = createApp();
    const before = Date.now();
    const body = JSON.parse(await (await app.request("/flash-sale/current", {}, { sql } as AppEnv["Bindings"])).text());
    expect(Date.parse(body.serverNow)).toBeGreaterThanOrEqual(before);
    expect(body.serverNow.endsWith("Z")).toBe(true);
  });
});

describe("fromCanonicalEjson (what lean() hands the service)", () => {
  it("coerces like the driver's values under Number()", () => {
    const decode = (text: string) => Number(fromCanonicalEjson(JSON.parse(text)));
    expect(decode('{"$numberInt":"-1"}')).toBe(-1);
    expect(decode('{"$numberDouble":"1.5"}')).toBe(1.5);
    expect(decode('{"$numberDouble":"-0.0"}')).toBe(-0);
    expect(decode('{"$numberLong":"9007199254740993"}')).toBe(9007199254740992);
    expect(decode('{"$numberDecimal":"1.5E+3"}')).toBe(1500);
    expect(decode('{"$oid":"000000000000000000000001"}')).toBe(1);
    expect(decode('{"$oid":"64b000000000000000000001"}')).toBeNaN();
    expect(decode('{"$date":{"$numberLong":"1759320000000"}}')).toBe(1759320000000);
    expect(decode('{"$timestamp":{"t":1,"i":2}}')).toBe(4294967298);
    expect(decode('{"$binary":{"base64":"MTI=","subType":"00"}}')).toBe(12);
    expect(decode('{"$minKey":1}')).toBeNaN();
    expect(decode("[]")).toBe(0);
    expect(decode('[{"$numberInt":"5"}]')).toBe(5);
    expect(decode("null")).toBe(0);
  });

  it("hands a Symbol over as a plain string (promoteValues), at any depth", () => {
    expect(fromCanonicalEjson(JSON.parse('{"$symbol":"green"}'))).toBe("green");
    expect(fromCanonicalEjson(JSON.parse('{"preset":{"$symbol":"green"},"kinds":[{"$symbol":"offer"}]}'))).toEqual({
      preset: "green",
      kinds: ["offer"],
    });
  });
});
