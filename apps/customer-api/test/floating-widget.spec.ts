import { readFileSync } from "node:fs";
import { parse as nodeQueryParse } from "node:querystring";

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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp } from "../src/app.ts";
import { BsonOpaque, fromCanonicalEjson } from "../../../packages/workers-kernel/src/bson/decode.ts";
import { parseExpressQuery } from "../../../packages/workers-kernel/src/http/query.ts";
import { lazySqlClient, type SqlClient, type SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { findFloatingWidgetSet, listRegisteredCodes } from "../src/w1/floating-widget.ts";

function targetFor(file: string) {
  const result = validateContract(
    JSON.parse(readFileSync(new URL(`../../../packages/db/contracts/code/${file}`, import.meta.url), "utf8")),
  );
  if (!result.ok) throw new Error(`${file} contract invalid`);
  return { model: modelFor(result.contract), schema: "app_config" };
}
const SETS = targetFor("floating_widget_sets.json");
const COUNTRIES = targetFor("countries.json");

let db: PGlite;
let bridge: SqlQueryable;
let sql: SqlClient;
let srcTs = 1n;
let oid = 0;

// One database for the file (applying the draft DDL is the slow part); each
// test starts from empty tables.
beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  const query = async (text: string, params?: readonly unknown[]) => {
    const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rows.length };
  };
  bridge = { query: query as SqlQueryable["query"] };
  sql = { query: query as SqlClient["query"] };
}, 120_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec("DELETE FROM app_config.floating_widget_sets; DELETE FROM app_config.countries;");
});

const nextId = () => new ObjectId((0x66f00000000 + (oid += 1)).toString(16).padStart(24, "0"));

/** Loads Mongo-shaped documents (or raw BSON) exactly as the sync bridge would. */
async function load(ns: string, target: typeof SETS, ...documents: (Record<string, unknown> | Uint8Array)[]) {
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    const bytes = document instanceof Uint8Array ? document : BSON.serialize(document);
    await binder.writeRows(bridge, ns, target, toPg(target.model, bytes), srcTs);
  }
}
const loadSets = (...documents: (Record<string, unknown> | Uint8Array)[]) =>
  load("gogocash.floating_widget_sets", SETS, ...documents);
const country = (iso2: unknown, over: Record<string, unknown> = {}) => ({
  _id: nextId(),
  iso2,
  name: String(iso2),
  timezone: "UTC",
  fee_lane: "USD",
  ...over,
});
const loadCountryDocs = (...documents: (Record<string, unknown> | Uint8Array)[]) =>
  load("gogocash.countries", COUNTRIES, ...documents);
const loadCountries = (...iso2: string[]) => loadCountryDocs(...iso2.map((code) => country(code)));

// Raw BSON, for what BSON.serialize cannot write: undefined (0x06), a
// DBPointer (0x0c), a string that is not valid UTF-8.
const utf8 = (text: string) => new TextEncoder().encode(text);
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function int32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return out;
}
const bsonEl = (type: number, name: string, payload: Uint8Array) =>
  concat(Uint8Array.of(type), utf8(name), Uint8Array.of(0), payload);
const bsonStr = (bytes: Uint8Array) => concat(int32(bytes.length + 1), bytes, Uint8Array.of(0));
function bsonDoc(...elements: Uint8Array[]): Uint8Array {
  const body = concat(...elements);
  return concat(int32(body.length + 5), body, Uint8Array.of(0));
}
/** Bytes 0xC3 0x28: a lead byte without its continuation, which the driver refuses. */
const INVALID_UTF8 = Uint8Array.of(0x61, 0xc3, 0x28);
/** A code-with-scope value: total size, the code string, the scope document. */
function codeWithScope(code: string, scope: Uint8Array): Uint8Array {
  const body = concat(bsonStr(utf8(code)), scope);
  return concat(int32(body.length + 4), body);
}
/** A document's BSON with raw elements appended. */
function withElements(document: Record<string, unknown>, ...elements: Uint8Array[]): Uint8Array {
  const head = BSON.serialize(document);
  return bsonDoc(head.subarray(4, head.length - 1), ...elements);
}

const at = new Date("2026-09-30T00:00:00.000Z");
/** A set document as FloatingWidgetService.replaceSet writes it. */
const set = (key: string, widgets: unknown, extra: Record<string, unknown> = {}) => ({
  _id: nextId(),
  key,
  market: key,
  widgets,
  createdAt: at,
  updatedAt: at,
  __v: 0,
  ...extra,
});

const STATIC = "https://media.gogocash.co/floating-widget/";
const ANIMATED = "https://media.gogocash.co/floating-widget-animated/";
const NOW = new Date("2026-10-05T12:00:00.000Z");
const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-10-08T00:00:00.000Z");

/** A stored widget row as toStoredFloatingWidget writes it. */
const widget = (over: Record<string, unknown> = {}) => ({
  widget_id: "fw-songkran",
  appearance: { size: 64, shape: "circle", corner: "bottom-right" },
  enabled: true,
  priority: 10,
  label: "Songkran quest",
  image_static_url: `${STATIC}1700000000000-bubble.webp`,
  image_animated_url: null,
  motion: "bob",
  link_kind: "app",
  link: "quest",
  starts_at: START,
  ends_at: END,
  ...over,
});

const ON = { FLOATING_WIDGET_ENABLED: "1" };

function appAt(now: Date) {
  return createApp({ now: () => now });
}

async function get(path = "/floating-widget", env: Record<string, unknown> = ON, now = NOW, client: SqlClient = sql) {
  const response = await appAt(now).request(path, {}, { sql: client, ...env });
  return { response, text: await response.text() };
}

/** The served widget id, or null. */
async function servedId(path = "/floating-widget", env: Record<string, unknown> = ON, now = NOW) {
  const { response, text } = await get(path, env, now);
  expect(response.status).toBe(200);
  const body = JSON.parse(text) as { widget: { id: string } | null };
  return body.widget?.id ?? null;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The SanitisedExceptionFilter envelope, with its timestamp checked and pinned. */
async function expectEnvelope(
  path: string,
  status: number,
  message: string,
  echoed: string,
  env: Record<string, unknown> = ON,
  client: SqlClient = sql,
) {
  const { response, text } = await get(path, env, NOW, client);
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  const body = JSON.parse(text) as { timestamp: string };
  expect(Object.keys(body)).toEqual(["statusCode", "message", "timestamp", "path"]);
  expect(body.timestamp).toMatch(ISO);
  expect(text).toBe(
    JSON.stringify({ statusCode: status, message, timestamp: body.timestamp, path: echoed }),
  );
}

const HAPPY =
  '{"widget":{"id":"fw-songkran","appearance":{"size":64,"shape":"circle","corner":"bottom-right"},' +
  '"label":"Songkran quest","imageUrl":"https://media.gogocash.co/floating-widget/1700000000000-bubble.webp",' +
  '"animatedImageUrl":null,"motion":"bob","link":{"kind":"app","destination":"quest"},' +
  '"endsAt":"2026-10-08T00:00:00.000Z"}}';

describe("GET /floating-widget on Workers, against the bridge's rows", () => {
  it("answers Nest's JSON byte for byte: key order, ISO endsAt, Express's content type, no extra headers", async () => {
    await loadSets(set("TH", [widget()]));
    const { response, text } = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBeNull();
    expect(text).toBe(HAPPY);
  });

  it("composes with createApp(): /countries still answers beside the widget route", async () => {
    await loadSets(set("TH", [widget()]));
    const app = createApp({ now: () => NOW });
    const widgetResponse = await app.request("/floating-widget", {}, { sql, ...ON });
    expect(await widgetResponse.text()).toBe(HAPPY);
    const countries = await app.request("/countries", {}, { sql });
    expect(countries.status).toBe(200);
  });

  it("is mounted by createApp() itself", async () => {
    // createApp() uses the real clock, so this checks the route answers, not which widget.
    const response = await createApp().request("/floating-widget", {}, { sql, ...ON });
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/^\{"widget":/);
  });

  // Nest's RateLimitGuard reads Mongo before the flag, the query and the market are checked, so with Mongo down Nest
  // answers 500 for the first two requests below too. The Worker has no such read (README gap 1).
  it("answers the JSON 500 envelope when the connection cannot open, and opens none when it needs none (README gap 1)", async () => {
    await loadSets(set("TH", [widget()]));
    let opens = 0;
    const refused = lazySqlClient({
      connect: async () => {
        opens += 1;
        throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
      },
      query: async () => ({ rows: [] }),
    });
    expect((await get("/floating-widget", {}, NOW, refused)).text).toBe('{"widget":null}');
    await expectEnvelope("/floating-widget?cursor=1", 400, "property cursor should not exist", "/floating-widget?cursor=[redacted]", ON, refused);
    expect(opens).toBe(0);
    await expectEnvelope("/floating-widget?country=th", 500, "Internal server error", "/floating-widget?country=[redacted]", ON, refused);
    // The registry read's failure falls back to the seed; the set read then fails on the same open.
    expect(opens).toBe(1);

    let healthyOpens = 0;
    const healthy = lazySqlClient({
      connect: async () => {
        healthyOpens += 1;
      },
      query: (text, values) => sql.query(text, values as SqlParam[]),
    });
    expect((await get("/floating-widget", ON, NOW, healthy)).text).toBe(HAPPY);
    expect(healthyOpens).toBe(1);
  });

  it("matches the path as Express does: any case, one optional trailing slash, nothing else", async () => {
    await loadSets(set("TH", [widget()]));
    expect((await get("/FLOATING-WIDGET")).text).toBe(HAPPY);
    expect((await get("/Floating-Widget/?country=th")).text).toBe(HAPPY);
    expect((await get("/floating-widget//")).response.status).toBe(404);
    expect((await get("/floating%2Dwidget")).response.status).toBe(404);
    expect((await get("/floating-widgets")).response.status).toBe(404);
  });

  it("answers { widget: null } on an empty table", async () => {
    expect((await get()).text).toBe('{"widget":null}');
    expect((await get("/floating-widget?country=VN")).text).toBe('{"widget":null}');
  });
});

describe("the FLOATING_WIDGET_ENABLED flag", () => {
  it('serves only for "1" (a numeric 1 var is "1", as process.env holds it), and reads nothing when off', async () => {
    await loadSets(set("TH", [widget()]));
    let calls = 0;
    const counting: SqlClient = {
      query: (text, params) => {
        calls += 1;
        return sql.query(text, params);
      },
    };
    for (const value of [undefined, "0", "true", " 1", "1 ", "01", 0, 2, 1.5, true, false, null, {}]) {
      const env = value === undefined ? {} : { FLOATING_WIDGET_ENABLED: value };
      const { response, text } = await get("/floating-widget", env, NOW, counting);
      expect(response.status).toBe(200);
      expect(text).toBe('{"widget":null}');
    }
    // No query at all while off: not the registry, not the set.
    expect(calls).toBe(0);
    for (const value of ["1", 1]) {
      expect((await get("/floating-widget", { FLOATING_WIDGET_ENABLED: value }, NOW, counting)).text).toBe(HAPPY);
    }
    expect(calls).toBeGreaterThan(0);
  });

  it("still validates the query while off: the pipe runs before the service", async () => {
    await expectEnvelope(
      "/floating-widget?cursor=1",
      400,
      "property cursor should not exist",
      "/floating-widget?cursor=[redacted]",
      {} as typeof ON,
    );
  });
});

describe("selection: enabled, inside [startsAt, endsAt), highest priority", () => {
  it("picks the highest priority whatever the set order, and keeps set order on a tie", async () => {
    await loadSets(
      set("TH", [
        widget({ widget_id: "low", priority: 1 }),
        widget({ widget_id: "high-a", priority: 50 }),
        widget({ widget_id: "high-b", priority: 50 }),
      ]),
    );
    expect(await servedId()).toBe("high-a");
  });

  it("skips a disabled widget for a lower enabled one", async () => {
    await loadSets(set("TH", [widget({ widget_id: "off", priority: 90, enabled: false }), widget({ widget_id: "on" })]));
    expect(await servedId()).toBe("on");
  });

  it("opens at startsAt inclusive and closes at endsAt exclusive, on the server clock", async () => {
    await loadSets(set("TH", [widget()]));
    expect(await servedId("/floating-widget", ON, new Date(START.getTime() - 1))).toBeNull();
    expect(await servedId("/floating-widget", ON, START)).toBe("fw-songkran");
    expect(await servedId("/floating-widget", ON, new Date(END.getTime() - 1))).toBe("fw-songkran");
    expect(await servedId("/floating-widget", ON, END)).toBeNull();
  });

  it("accepts a hand-edited string window with an offset and prints endsAt as a UTC instant", async () => {
    await loadSets(
      set("TH", [widget({ starts_at: "2026-10-01T07:00:00+07:00", ends_at: "2026-10-08T07:00:00+07:00" })]),
    );
    expect(JSON.parse((await get()).text).widget.endsAt).toBe("2026-10-08T00:00:00.000Z");
  });

  it("hides every row the contract or the media host refuses, and serves the valid one below it", async () => {
    const refused: Record<string, unknown>[] = [
      { widget_id: 7 },
      { widget_id: "bad id!" },
      { link_kind: "deeplink" },
      { starts_at: undefined },
      { starts_at: "2026-10-01T00:00:00" },
      { starts_at: END, ends_at: START },
      { starts_at: 1 },
      { enabled: "true" },
      { priority: 101 },
      { priority: -1 },
      { priority: 2.5 },
      { priority: "10" },
      { priority: new Decimal128("10") },
      { priority: Long.fromString("9007199254740993") },
      { label: "   " },
      { label: "x".repeat(41) },
      { label: 5 },
      { image_static_url: "https://evil.example/floating-widget/a.webp" },
      { image_static_url: "http://media.gogocash.co/floating-widget/a.webp" },
      { image_static_url: `${ANIMATED}a.gif` },
      { image_static_url: `${STATIC}nested/a.webp` },
      { image_static_url: `${STATIC}A.webp` },
      { image_static_url: ` ${STATIC}a.webp` },
      { image_animated_url: `${STATIC}a.webp` },
      { image_animated_url: 5 },
      { motion: "spin" },
      { link: "nowhere" },
      { link: 5 },
      { link_kind: "external", link: "http://example.com" },
    ];
    for (const [index, over] of refused.entries()) {
      await db.exec("DELETE FROM app_config.floating_widget_sets");
      const bad = Object.fromEntries(
        Object.entries(widget({ widget_id: `bad-${index}`, priority: 99, ...over })).filter(([, value]) => value !== undefined),
      );
      await loadSets(set("TH", [bad, widget({ widget_id: "good", priority: 0 })]));
      expect({ index, served: await servedId() }).toEqual({ index, served: "good" });
    }
  });

  it("serves Int32, Double, Long and Int64-in-range priorities as the same number", async () => {
    for (const priority of [new Int32(10), new Double(10), Long.fromNumber(10)]) {
      await db.exec("DELETE FROM app_config.floating_widget_sets");
      await loadSets(set("TH", [widget({ priority })]));
      expect(await servedId()).toBe("fw-songkran");
    }
  });

  it("trims the label and an app destination, and passes an external https link through", async () => {
    await loadSets(set("TH", [widget({ label: "  Songkran  ", link: "  quest  " })]));
    const served = JSON.parse((await get()).text).widget;
    expect(served.label).toBe("Songkran");
    expect(served.link).toEqual({ kind: "app", destination: "quest" });
    await db.exec("DELETE FROM app_config.floating_widget_sets");
    await loadSets(set("TH", [widget({ link_kind: "external", link: "https://example.com/promo?x=1" })]));
    // Byte for byte: Nest writes kind before url.
    expect((await get()).text).toBe(
      HAPPY.replace('{"kind":"app","destination":"quest"}', '{"kind":"external","url":"https://example.com/promo?x=1"}'),
    );
  });
});

describe("missing vs null, and no schema defaults on lean()", () => {
  it("reads a missing, null or empty animated image as null, and serves a valid one", async () => {
    for (const [stored, served] of [
      [undefined, null],
      [null, null],
      ["", null],
      [`${ANIMATED}1700000000001-bubble.gif`, `${ANIMATED}1700000000001-bubble.gif`],
    ] as const) {
      await db.exec("DELETE FROM app_config.floating_widget_sets");
      const row = widget({ image_animated_url: stored });
      if (stored === undefined) delete (row as Record<string, unknown>).image_animated_url;
      await loadSets(set("TH", [row]));
      const body = JSON.parse((await get()).text);
      expect(body.widget.animatedImageUrl).toBe(served);
      expect(Object.keys(body.widget)).toContain("animatedImageUrl");
    }
  });

  it("omits appearance when missing, serves null when null or invalid, and keeps the stored key order", async () => {
    const cases: [unknown, string][] = [
      [undefined, '{"id":"fw-songkran","label"'],
      [null, '{"id":"fw-songkran","appearance":null,"label"'],
      [{ size: 50, shape: "circle", corner: "bottom-right" }, '{"id":"fw-songkran","appearance":null,"label"'],
      [{ size: 64, shape: "circle" }, '{"id":"fw-songkran","appearance":null,"label"'],
      [{ size: 64, shape: "circle", corner: "top-left", extra: 1 }, '{"id":"fw-songkran","appearance":null,"label"'],
      ["circle", '{"id":"fw-songkran","appearance":null,"label"'],
      [
        { corner: "top-left", size: new Double(80), shape: "artwork" },
        '{"id":"fw-songkran","appearance":{"corner":"top-left","size":80,"shape":"artwork"},"label"',
      ],
    ];
    for (const [appearance, prefix] of cases) {
      await db.exec("DELETE FROM app_config.floating_widget_sets");
      const row = widget({ appearance });
      if (appearance === undefined) delete (row as Record<string, unknown>).appearance;
      await loadSets(set("TH", [row]));
      expect((await get()).text.startsWith(`{"widget":${prefix}`)).toBe(true);
    }
  });

  it("treats widgets missing, null, empty, a string or a document as no widgets", async () => {
    for (const widgets of [undefined, null, [], "oops", {}]) {
      await db.exec("DELETE FROM app_config.floating_widget_sets");
      const doc = set("TH", widgets);
      if (widgets === undefined) delete (doc as Record<string, unknown>).widgets;
      await loadSets(doc);
      expect((await get()).text).toBe('{"widget":null}');
    }
  });

  it("skips non-document elements but answers 500 for a null element, as Nest's mapping throws on it", async () => {
    await loadSets(set("TH", ["text", 5, [], widget({ widget_id: "after" })]));
    expect(await servedId()).toBe("after");
    await db.exec("DELETE FROM app_config.floating_widget_sets");
    await loadSets(set("TH", [widget(), null]));
    await expectEnvelope("/floating-widget?country=TH", 500, "Internal server error", "/floating-widget?country=[redacted]");
    // Flag off never reads the row.
    expect((await get("/floating-widget", {})).text).toBe('{"widget":null}');
  });
});

describe("widgets the bridge could only keep as BSON bytes", () => {
  it("serves a label holding NUL, which the bridge moves to the _extra_bson envelope", async () => {
    await loadSets(set("TH", [widget({ label: "Song\u0000kran" })]));
    const [row] = (await db.query<{ widgets_ejson: unknown; widgets_state: string }>(
      "SELECT widgets_ejson, widgets_state FROM app_config.floating_widget_sets",
    )).rows;
    expect(row).toEqual({ widgets_ejson: null, widgets_state: "value" });
    expect(JSON.parse((await get()).text).widget.label).toBe("Song\u0000kran");
  });

  it("serves a widget whose appearance has a $-name (bytes), with appearance null", async () => {
    await loadSets(set("TH", [widget({ appearance: { $size: 64 } })]));
    const body = JSON.parse((await get()).text);
    expect(body.widget.id).toBe("fw-songkran");
    expect(body.widget.appearance).toBeNull();
  });

  it("keeps the last of a repeated top-level widgets field, as the driver does", async () => {
    const head = BSON.serialize({ _id: nextId(), key: "TH", widgets: [widget({ widget_id: "first" })] });
    const tail = BSON.serialize({ widgets: [widget({ widget_id: "second" })] });
    const body = new Uint8Array(head.length + tail.length - 5);
    body.set(head.subarray(0, head.length - 1), 0);
    body.set(tail.subarray(4), head.length - 1);
    new DataView(body.buffer).setInt32(0, body.length, true);
    await loadSets(body);
    expect(await servedId()).toBe("second");
  });

  it("serves a widget beside one that forces bytes: Long priority, Symbol label, legacy _id, stored appearance order", async () => {
    await loadSets(
      set("TH", [
        widget({
          widget_id: "bytes",
          _id: new ObjectId(),
          priority: Long.fromNumber(20),
          label: new BSONSymbol("Songkran quest"),
          appearance: { corner: "top-left", size: new Double(80), shape: "artwork" },
        }),
        widget({ widget_id: "double", priority: new Double(10), label: "Song\u0000kran" }),
      ]),
    );
    const [row] = (await db.query<{ widgets_ejson: unknown }>("SELECT widgets_ejson FROM app_config.floating_widget_sets")).rows;
    expect(row).toEqual({ widgets_ejson: null });
    expect((await get()).text).toBe(
      HAPPY.replace("fw-songkran", "bytes").replace(
        '{"size":64,"shape":"circle","corner":"bottom-right"}',
        '{"corner":"top-left","size":80,"shape":"artwork"}',
      ),
    );
    // The Double-priority widget is served once the Long one is gone.
    await db.exec("DELETE FROM app_config.floating_widget_sets");
    await loadSets(set("TH", [widget({ widget_id: "double", priority: new Double(10), label: "Song\u0000kran" })]));
    expect(await servedId()).toBe("double");
  });

  it("keeps an appearance's own __proto__ key, as the driver does, so the appearance is null", async () => {
    const appearance = { size: 64, shape: "circle", corner: "bottom-right" };
    Object.defineProperty(appearance, "__proto__", { value: 1, enumerable: true, writable: true, configurable: true });
    await loadSets(set("TH", [widget({ appearance })]));
    const [row] = (await db.query<{ widgets_ejson: unknown }>("SELECT widgets_ejson FROM app_config.floating_widget_sets")).rows;
    expect(row).toEqual({ widgets_ejson: null });
    expect((await get()).text).toBe(HAPPY.replace('{"size":64,"shape":"circle","corner":"bottom-right"}', "null"));
  });

  it("hides a widget row shaped like a DBRef, which the driver turns into a DBRef", async () => {
    await loadSets(set("TH", [{ $ref: "x", $id: 1, ...widget({ widget_id: "dbref" }) }, widget({ widget_id: "plain", priority: 0 })]));
    expect(await servedId()).toBe("plain");
  });
});

describe("fields beside widgets: lean() ignores them, but the driver decodes them", () => {
  it("serves as usual when the set has hand-added fields (the row's _extra_ejson)", async () => {
    await loadSets(set("TH", [widget()], { notes: "hand-edited", legacy: Long.fromNumber(1), seenAt: new Date(0) }));
    const [row] = (await db.query<{ extra: unknown }>("SELECT _extra_ejson IS NOT NULL AS extra FROM app_config.floating_widget_sets")).rows;
    expect(row).toEqual({ extra: true });
    expect((await get()).text).toBe(HAPPY);
  });

  it("answers 500 when any field holds a value the driver refuses, as findOne() throws", async () => {
    const refused: (Record<string, unknown> | Uint8Array)[] = [
      // A regex whose source JavaScript cannot compile, in the text extras and inside widgets.
      set("TH", [widget()], { notes: new BSONRegExp("(", "") }),
      set("TH", [widget({ tag: new BSONRegExp("[", "i") })]),
      // A regex inside a code-with-scope's scope: the driver's deserialize throws there too.
      set("TH", [widget()], { legacy: new Code("f()", { re: new BSONRegExp("(", "") }) }),
      // A string that is not UTF-8, in the bytes extras and in a code-with-scope's scope.
      withElements(set("TH", [widget()]), bsonEl(0x02, "notes", bsonStr(INVALID_UTF8))),
      withElements(set("TH", [widget()]), bsonEl(0x0f, "legacy", codeWithScope("f()", bsonDoc(bsonEl(0x02, "s", bsonStr(INVALID_UTF8)))))),
    ];
    for (const [index, document] of refused.entries()) {
      await db.exec("DELETE FROM app_config.floating_widget_sets");
      await loadSets(document);
      const { response } = await get("/floating-widget?country=TH");
      expect({ index, status: response.status }).toEqual({ index, status: 500 });
    }
  });
});

describe("decoding parity with the Mongo driver (BSON.deserialize defaults)", () => {
  /** Opaque driver classes by kind, plus the String() the registry can depend on (Decimal128's is not reproduced). */
  function opaqueShape(kind: string, value: unknown) {
    return { opaque: kind, text: kind === "Decimal128" ? null : String(value) };
  }
  /** The driver's value, as order-sensitive JSON. */
  function driverShape(value: unknown): unknown {
    if (value instanceof Date) return { date: Number.isNaN(value.getTime()) ? "invalid" : value.getTime() };
    if (value instanceof RegExp) return { regexp: `${value.source}/${value.flags}` };
    if (typeof value === "number") return Object.is(value, -0) ? "-0" : Number.isNaN(value) ? "NaN" : value;
    if (Array.isArray(value)) return value.map(driverShape);
    if (value !== null && typeof value === "object") {
      if ("_bsontype" in value) return opaqueShape(String(value._bsontype), value);
      return Object.fromEntries(Object.keys(value).map((key) => [key, driverShape((value as Record<string, unknown>)[key])]));
    }
    return value === undefined ? "undefined" : value;
  }
  function portShape(value: unknown): unknown {
    if (value instanceof BsonOpaque) return opaqueShape(value.bsonType, value);
    if (value instanceof Date) return { date: Number.isNaN(value.getTime()) ? "invalid" : value.getTime() };
    if (value instanceof RegExp) return { regexp: `${value.source}/${value.flags}` };
    if (typeof value === "number") return Object.is(value, -0) ? "-0" : Number.isNaN(value) ? "NaN" : value;
    if (Array.isArray(value)) return value.map(portShape);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).map((key) => [key, portShape((value as Record<string, unknown>)[key])]));
    }
    return value === undefined ? "undefined" : value;
  }

  const proto = { size: 64 };
  Object.defineProperty(proto, "__proto__", { value: { inner: 1 }, enumerable: true, writable: true, configurable: true });

  const values: Record<string, unknown>[] = [
    { i: new Int32(-7), d: new Double(-0), n: new Double(Number.NaN), inf: new Double(Number.POSITIVE_INFINITY), f: 1.5 },
    {
      big: Long.fromString("9007199254740992"),
      bigger: Long.fromString("9007199254740993"),
      neg: Long.fromString("-9007199254740992"),
      ten: Long.fromNumber(10),
      tiny: Long.fromString("-9223372036854775808"),
    },
    { date: new Date("2026-10-01T00:00:00.123Z"), old: new Date(-1), ok: true, no: false, nil: null },
    {
      oid: new ObjectId("66f0000000000000000000ab"),
      dec: new Decimal128("1.5"),
      ts: new Timestamp({ t: 4_000_000_000, i: 7 }),
      re: /a+b/ims,
      // BSON options the driver maps: s → g, i and m kept, the rest dropped.
      dotAll: new BSONRegExp("a.b", "is"),
      all: new BSONRegExp("b", "ilmsux"),
    },
    { nested: { b: 1, a: [1, { z: "z", y: [] }] }, "10": "int-like", "2": "two" },
    { nul: "a\u0000b", dollar: { $weird: 1 }, dotted: { "a.b": 1 } },
    { ref: { $ref: "c", $id: 1 }, notRef: { $ref: "c" }, mixed: { $id: 1, $other: 2, $ref: "c" } },
    { sym: new BSONSymbol("KH"), code: new Code("f()"), scoped: new Code("g()", { a: 1 }), min: new MinKey(), max: new MaxKey() },
    {
      bin: new Binary(Buffer.from("KH")),
      uuid: new Binary(Buffer.from("0123456789abcdef"), 4),
      old: new Binary(Buffer.from("KH"), 2),
      bytes: new Binary(Uint8Array.of(0xff, 0x4b), 0x80),
    },
    // A subtype-4 Binary that is not 16 bytes stays a Binary; the bridge keeps it as bytes.
    { notUuid: new Binary(Buffer.from("KH"), 4) },
    { corner: "top-left", size: 80, shape: "artwork", proto },
  ];

  /** Every value once as the bridge stores it, and once beside an element that forces the whole array to bytes. */
  async function expectParity(key: string, document: Uint8Array, forced: boolean) {
    await loadSets(document);
    if (forced) {
      const { rows } = await db.query<{ ejson: boolean }>(
        "SELECT widgets_ejson IS NULL AS ejson FROM app_config.floating_widget_sets WHERE key = $1",
        [key],
      );
      expect({ key, bytes: rows[0]?.ejson }).toEqual({ key, bytes: true });
    }
    const driver = BSON.deserialize(document).widgets;
    const port = (await findFloatingWidgetSet(sql, key))?.widgets;
    expect({ key, port: JSON.stringify(portShape(port)) }).toEqual({ key, port: JSON.stringify(driverShape(driver)) });
  }

  it("reads every value from the bridge's columns as the driver reads it from the source BSON, key order included", async () => {
    for (const [index, value] of values.entries()) {
      await expectParity(`T${index}`, BSON.serialize(set(`T${index}`, [value])), false);
      await expectParity(`B${index}`, BSON.serialize(set(`B${index}`, [value, { forceBytes: "\u0000" }])), true);
    }
  });

  it("reads undefined (0x06) and a DBPointer (0x0c), which only raw BSON holds, as the driver does", async () => {
    const raw = bsonDoc(
      bsonEl(0x06, "u", new Uint8Array()),
      bsonEl(0x0c, "p", concat(bsonStr(utf8("db.c")), new ObjectId("66f0000000000000000000cd").id)),
      bsonEl(0x02, "s", bsonStr(utf8("after"))),
    );
    for (const [key, forced] of [
      ["RAW", false],
      ["RAWB", true],
    ] as const) {
      const elements = [bsonEl(0x03, "0", raw)];
      if (forced) elements.push(bsonEl(0x03, "1", BSON.serialize({ forceBytes: "\u0000" })));
      const document = bsonDoc(
        bsonEl(0x07, "_id", nextId().id),
        bsonEl(0x02, "key", bsonStr(utf8(key))),
        bsonEl(0x04, "widgets", bsonDoc(...elements)),
      );
      await expectParity(key, document, forced);
    }
  });

  it("maps canonical EJSON wrappers to driver values", () => {
    expect(fromCanonicalEjson({ $numberLong: "42" })).toBe(42);
    expect(fromCanonicalEjson({ $symbol: "s" })).toBe("s");
    expect(fromCanonicalEjson({ $numberDouble: "-0.0" })).toBe(-0);
    expect(fromCanonicalEjson({ $date: { $numberLong: "99999999999999999" } })).toBeInstanceOf(Date);
    expect(fromCanonicalEjson({ $oid: "66f000000000000000000001" })).toBeInstanceOf(BsonOpaque);
    // The bridge never writes these as text (EJSON would read them back as null and a DBRef
    // document, so its self-verify moves them to bytes), but the decoder stays complete.
    expect(fromCanonicalEjson({ $undefined: true })).toBeUndefined();
    const pointer = fromCanonicalEjson({ $dbPointer: { $ref: "db.c", $id: { $oid: "66f0000000000000000000cd" } } });
    expect(pointer).toBeInstanceOf(BsonOpaque);
    expect((pointer as BsonOpaque).bsonType).toBe("DBRef");
  });
});

describe("market resolution (parsePublicCountryQuery over the countries registry)", () => {
  beforeEach(async () => {
    await loadSets(
      set("TH", [widget({ widget_id: "th" })]),
      set("VN", [widget({ widget_id: "vn" })]),
      set("MY", []),
      set("SG", [widget({ widget_id: "sg" })]),
    );
  });

  it("reads TH when the country is absent, blank or whitespace, or names TH in any case", async () => {
    for (const query of ["", "?", "?country", "?country=", "?country=%20%20", "?country=+", "?country=th", "?country=%20Th%20"]) {
      expect({ query, served: await servedId(`/floating-widget${query}`) }).toEqual({ query, served: "th" });
    }
  });

  it("reads a registered CMS market's own set, trimmed and upper-cased", async () => {
    for (const query of ["VN", "vn", "+vn+", "%20vN"]) {
      expect(await servedId(`/floating-widget?country=${query}`)).toBe("vn");
    }
  });

  it("keeps an empty market set empty, with no TH fallback", async () => {
    expect(await servedId("/floating-widget?country=MY")).toBeNull();
  });

  it("answers null for a CMS market without a set, and for anything unregistered or malformed", async () => {
    for (const country of ["PH", "LA", "ZZ", "THA", "T", "%ZZ", "x".repeat(60), "T H"]) {
      expect({ country, served: await servedId(`/floating-widget?country=${country}`) }).toEqual({ country, served: null });
    }
  });

  it("gives a browse region its own set, or the TH set without one", async () => {
    expect(await servedId("/floating-widget?country=SG")).toBe("sg");
    await db.exec("DELETE FROM app_config.floating_widget_sets WHERE key = 'SG'");
    expect(await servedId("/floating-widget?country=SG")).toBe("th");
  });

  it("keeps a browse region's own set even when it serves nothing: no TH fallback once the set exists", async () => {
    const withoutWidgets = set("SG", undefined);
    delete (withoutWidgets as Record<string, unknown>).widgets;
    const expired = widget({ widget_id: "sg-expired", starts_at: new Date("2026-09-01T00:00:00.000Z"), ends_at: START });
    for (const document of [set("SG", []), set("SG", null), withoutWidgets, set("SG", [expired])]) {
      await db.exec("DELETE FROM app_config.floating_widget_sets WHERE key = 'SG'");
      await loadSets(document);
      expect({ widgets: document.widgets ?? "missing", served: await servedId("/floating-widget?country=SG") }).toEqual({
        widgets: document.widgets ?? "missing",
        served: null,
      });
    }
  });

  it("reads the live registry when it has rows: unregistered markets are empty, registered regions keep TH", async () => {
    await loadCountries("TH", "US", "SG");
    expect(await servedId("/floating-widget?country=VN")).toBeNull();
    expect(await servedId("/floating-widget?country=US")).toBe("th");
    expect(await servedId("/floating-widget?country=sg")).toBe("sg");
    expect(await servedId("/floating-widget")).toBe("th");
  });

  it("registers an iso2 the bridge kept out of its text column by String() of the stored value", async () => {
    // Hand edits Mongoose cannot write: String(["KH"]), a Symbol and a Binary all print "KH".
    for (const iso2 of [["KH"], new BSONSymbol("KH"), new Binary(Buffer.from("KH"))]) {
      await db.exec("DELETE FROM app_config.countries");
      await loadCountryDocs(country("TH"), country(iso2, { name: "Cambodia" }));
      const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM app_config.countries WHERE iso2 IS NULL");
      expect(rows[0]?.n).toBe(1);
      expect(await listRegisteredCodes(sql)).toEqual(expect.arrayContaining(["TH", "KH"]));
      // KH is a registered browse region without a set: the TH set.
      expect(await servedId("/floating-widget?country=KH")).toBe("th");
    }
    // Neither a two-element array nor a document prints as a code.
    for (const iso2 of [["K", "H"], { code: "KH" }]) {
      await db.exec("DELETE FROM app_config.countries");
      await loadCountryDocs(country("TH"), country(iso2, { name: "Cambodia" }));
      expect(await servedId("/floating-widget?country=KH")).toBeNull();
    }
    // An explicit null prints "null", a missing iso2 "undefined": neither registers anything.
    await db.exec("DELETE FROM app_config.countries");
    const missing = country("ZZ");
    delete (missing as Record<string, unknown>).iso2;
    await loadCountryDocs(country("TH"), country(null), missing);
    expect([...(await listRegisteredCodes(sql))].sort()).toEqual(["TH", "null", "undefined"]);
  });

  it("falls back to the compiled seed when a countries document fails to decode, as find() throws", async () => {
    // With the live registry US is a browse region (TH set); with the seed it is unregistered (empty).
    await loadCountries("TH", "US");
    expect(await servedId("/floating-widget?country=US")).toBe("th");
    const refused: (Record<string, unknown> | Uint8Array)[] = [
      country("KH", { name: new BSONRegExp("(", "") }),
      country("KH", { locale_ids: ["en", new BSONRegExp("[", "")] }),
      country("KH", { name: { toString: "not callable" } }),
      country("KH", { timezone: [{ toString: 1 }] }),
      withElements(country("KH"), bsonEl(0x02, "notes", bsonStr(INVALID_UTF8))),
    ];
    for (const [index, document] of refused.entries()) {
      await db.exec("DELETE FROM app_config.countries");
      await loadCountries("TH", "US");
      await loadCountryDocs(document);
      await expect(listRegisteredCodes(sql)).rejects.toThrow();
      expect({ index, served: await servedId("/floating-widget?country=US") }).toEqual({ index, served: null });
      expect(await servedId("/floating-widget?country=VN")).toBe("vn");
    }
  });

  it("falls back to the compiled seed codes when the registry read fails, as the public read must not 500", async () => {
    await loadCountries("TH");
    const registryDown: SqlClient = {
      query: (text, params) => {
        if (text.includes("app_config.countries")) throw new Error("registry blip");
        return sql.query(text, params);
      },
    };
    const response = await appAt(NOW).request("/floating-widget?country=VN", {}, { sql: registryDown, ...ON });
    expect(JSON.parse(await response.text()).widget.id).toBe("vn");
  });

  it("logs the SQLSTATE of a failed registry read and nothing else, then falls back to the compiled seed", async () => {
    await loadCountries("TH");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The message names a relation and a row; only the SQLSTATE may reach the log.
    const registryDown: SqlClient = {
      query: (text, params) => {
        if (text.includes("app_config.countries")) {
          throw Object.assign(new Error("relation app_config.countries, row TH, host db.internal"), { code: "42P01" });
        }
        return sql.query(text, params);
      },
    };
    const response = await appAt(NOW).request("/floating-widget?country=VN", {}, { sql: registryDown, ...ON });
    expect(JSON.parse(await response.text()).widget.id).toBe("vn");
    expect(warn.mock.calls).toEqual([["floating_widget_registered_codes_fallback sqlstate=42P01"]]);
    warn.mockRestore();
  });

  it("answers 500 with the sanitised envelope when the set read fails", async () => {
    const setsDown: SqlClient = {
      query: (text, params) => {
        if (text.includes("floating_widget_sets")) throw new Error("connection reset");
        return sql.query(text, params);
      },
    };
    const response = await appAt(NOW).request("/floating-widget?country=VN&", {}, { sql: setsDown, ...ON });
    expect(response.status).toBe(500);
    const body = JSON.parse(await response.text());
    expect(body).toEqual({
      statusCode: 500,
      message: "Internal server error",
      timestamp: body.timestamp,
      path: "/floating-widget?country=[redacted]&=[redacted]",
    });
  });
});

describe("query validation (global ValidationPipe over FloatingWidgetQueryDto, as Nest answers)", () => {
  beforeEach(async () => {
    await loadSets(set("TH", [widget()]));
  });

  it("400s a repeated country key: Express hands the pipe an array", async () => {
    await expectEnvelope(
      "/floating-widget?country=TH&country=VN",
      400,
      "country must be shorter than or equal to 60 characters, country must be a string",
      "/floating-widget?country=[redacted]&country=[redacted]",
    );
    await expectEnvelope(
      "/floating-widget?country=TH&country=TH&country=TH",
      400,
      "country must be shorter than or equal to 60 characters, country must be a string",
      "/floating-widget?country=[redacted]&country=[redacted]&country=[redacted]",
    );
  });

  it("400s an unknown key, listing whitelist errors first in Object.keys order", async () => {
    await expectEnvelope(
      "/floating-widget?country=TH&cursor=abc",
      400,
      "property cursor should not exist",
      "/floating-widget?country=[redacted]&cursor=[redacted]",
    );
    await expectEnvelope(
      "/floating-widget?cursor=abc&zeta=1&10=x&2=y",
      400,
      "property 2 should not exist, property 10 should not exist, property cursor should not exist, property zeta should not exist",
      "/floating-widget?cursor=[redacted]&zeta=[redacted]&10=[redacted]&2=[redacted]",
    );
    await expectEnvelope(
      "/floating-widget?cursor=1&country=a&country=b",
      400,
      "property cursor should not exist, country must be shorter than or equal to 60 characters, country must be a string",
      "/floating-widget?cursor=[redacted]&country=[redacted]&country=[redacted]",
    );
    await expectEnvelope("/floating-widget?Country=TH", 400, "property Country should not exist", "/floating-widget?Country=[redacted]");
    await expectEnvelope("/floating-widget?=x", 400, "property  should not exist", "/floating-widget?=[redacted]");
    await expectEnvelope(
      "/floating-widget?country[x]=1",
      400,
      "property country[x] should not exist",
      "/floating-widget?country[x]=[redacted]",
    );
    await expectEnvelope("/floating-widget?a=1&a=2", 400, "property a should not exist", "/floating-widget?a=[redacted]&a=[redacted]");
  });

  it("echoes the raw path, case and trailing slash included", async () => {
    await expectEnvelope("/FLOATING-WIDGET/?cursor=x", 400, "property cursor should not exist", "/FLOATING-WIDGET/?cursor=[redacted]");
  });

  it("lets through the keys Nest strips before validating (stripProtoKeys, class-transformer)", async () => {
    for (const query of ["constructor=1", "__proto__=1", "prototype=1", "toString=1", "__lookupGetter__=1&valueOf=2", "&", "&&&"]) {
      expect({ query, served: await servedId(`/floating-widget?${query}`) }).toEqual({ query, served: "fw-songkran" });
    }
    await expectEnvelope(
      "/floating-widget?hasOwnProperty=1&cursor=1",
      400,
      "property cursor should not exist",
      "/floating-widget?hasOwnProperty=[redacted]&cursor=[redacted]",
    );
  });

  it("bounds country at 60 characters as validator.js counts them", async () => {
    await expectEnvelope(
      `/floating-widget?country=${"x".repeat(61)}`,
      400,
      "country must be shorter than or equal to 60 characters",
      "/floating-widget?country=[redacted]",
    );
    expect(await servedId(`/floating-widget?country=${"x".repeat(60)}`)).toBeNull();
    // A surrogate pair counts once, and a variation selector after a character not at all.
    expect(await servedId(`/floating-widget?country=${encodeURIComponent(`😀${"x".repeat(59)}`)}`)).toBeNull();
    expect(await servedId(`/floating-widget?country=${encodeURIComponent(`x\uFE0F${"x".repeat(59)}`)}`)).toBeNull();
    await expectEnvelope(
      `/floating-widget?country=${encodeURIComponent(`x\uFE0F${"x".repeat(60)}`)}`,
      400,
      "country must be shorter than or equal to 60 characters",
      "/floating-widget?country=[redacted]",
    );
  });

  it("parses the query exactly as node:querystring does (Express 5's simple parser)", () => {
    const corpus = [
      "",
      "a",
      "a=",
      "=",
      "=x",
      "&",
      "&&a=1",
      "a=1&a=2&a=3",
      "a=1&&b",
      "a==b",
      "+a+=+b+",
      "%41=%42",
      "%ZZ=%E0%A4",
      "%41%ZZ=v",
      "%41%42=%ZZ",
      "country&country=x",
      "__proto__=x&constructor=y",
      "a%3Db=c",
      "%=%",
      "a=%2",
      "a=%%41",
      "k=%EF%BB%BFbom%ZZ",
      "k=%ED%A0%80%ZZ",
      "k=%C0%AF%ZZ",
      "k=%F0%9F%98%80%F0%9F",
      "x=1&10=2&2=3",
      "%2=1&%41%=2",
      "a+b%20c=d+e%20f",
      `${"&".repeat(998)}country=x`,
      `${"&".repeat(999)}&country=x`,
      Array.from({ length: 1005 }, (_, i) => `k${i}=${i}`).join("&"),
    ];
    for (const qs of corpus) {
      const expected = nodeQueryParse(qs);
      const actual = parseExpressQuery(qs);
      expect(Object.getPrototypeOf(actual)).toBeNull();
      expect({ qs: qs.slice(0, 40), keys: Object.keys(actual), json: JSON.stringify(actual) }).toEqual({
        qs: qs.slice(0, 40),
        keys: Object.keys(expected),
        json: JSON.stringify(expected),
      });
    }
  });
});

describe("the media host (R2_PUBLIC_BASE_URL, GCS_MEDIA_PREFIX_FLOATING_WIDGET)", () => {
  it("serves images only from the configured origin, base path and slugged folder", async () => {
    const env = { ...ON, R2_PUBLIC_BASE_URL: " https://cdn.example.com/media/ ", GCS_MEDIA_PREFIX_FLOATING_WIDGET: " Promo Art " };
    await loadSets(
      set("TH", [
        widget({ widget_id: "default-host", priority: 90 }),
        widget({
          widget_id: "cdn",
          image_static_url: "https://cdn.example.com/media/promo-art/a.webp",
          image_animated_url: "https://cdn.example.com/media/promo-art-animated/a.gif",
        }),
      ]),
    );
    expect(await servedId("/floating-widget", env)).toBe("cdn");
    expect(await servedId("/floating-widget")).toBe("default-host");
  });

  it("keeps the GoGoCash origin when R2_PUBLIC_BASE_URL is not https or not a URL", async () => {
    await loadSets(set("TH", [widget()]));
    for (const base of ["http://insecure.example", "not a url", ""]) {
      expect(await servedId("/floating-widget", { ...ON, R2_PUBLIC_BASE_URL: base })).toBe("fw-songkran");
    }
  });
});
