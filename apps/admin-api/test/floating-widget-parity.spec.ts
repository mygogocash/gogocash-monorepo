// W1 S2 op 9, function level: the port's market check, set read and row
// mapping against Nest's own source (floating-widget.mapping.ts,
// floating-widget.service.ts, utils/strict-cms-market.ts), evaluated with its
// types stripped. The same oracle pattern as customer-api's
// app-open-popups.spec.ts: the service pulls in Nest and Mongoose, so it is
// read as text and a copy cannot drift from it. No HTTP and no pipeline:
// floating-widget.spec.ts covers those.
import { readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";

import {
  buildIso3166CountrySeed,
  FLOATING_WIDGET_PRIORITY_MAX,
  isFloatingWidgetMotion,
  normalizeFloatingWidgetAppearance,
  parseIso2,
  parseIsoInstantMs,
  SEEDED_COUNTRY_CODES,
} from "@gogocash/contracts";
import {
  Binary,
  BSON,
  BSONRegExp,
  BSONSymbol,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MinKey,
  ObjectId,
  Timestamp,
} from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  assertInScope,
  HQ_ACCESS,
  resolveAccessFromUser,
  SEA_ADMIN_REGION,
  type AdminGeoAccess,
} from "../../../packages/workers-kernel/src/index.ts";
import {
  ADMIN_CMS_MARKET_REQUIRED_MESSAGE,
  getAdminFloatingWidgetSet,
  requireAdminMarket,
  toAdminFloatingWidget,
} from "../src/w1/floating-widget.ts";
import {
  ADMIN_CMS_MARKET_REQUIRED_MESSAGE as NEST_MESSAGE,
  requireAdminCmsMarket as nestRequireAdminCmsMarket,
} from "../../api/src/utils/strict-cms-market.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// ----------------------------------------------------------------- the oracle

const MAPPING = new URL("../../api/src/floating-widget/floating-widget.mapping.ts", import.meta.url);
const SERVICE = new URL("../../api/src/floating-widget/floating-widget.service.ts", import.meta.url);

/** The declaration from `start` through the first `end` after it, as Nest wrote it. */
function slice(source: string, start: string, end: string, what: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from === -1 || to === -1) throw new Error(`Nest no longer declares ${what} as expected`);
  return source.slice(from + 1, to + end.length);
}

const mapping = readFileSync(MAPPING, "utf8");
const service = readFileSync(SERVICE, "utf8");

/** Nest's row mapping and rowsOf, evaluated from its source. */
const nest = new Function(
  "parseIsoInstantMs",
  "normalizeFloatingWidgetAppearance",
  "isFloatingWidgetMotion",
  "FLOATING_WIDGET_PRIORITY_MAX",
  `${stripTypeScriptTypes(
    [
      slice(mapping, "\nfunction isoInstantOrEmpty(", "\n}\n", "isoInstantOrEmpty"),
      slice(mapping, "\nfunction stringOrEmpty(", "\n}\n", "stringOrEmpty"),
      slice(mapping, "\nfunction linkOf(", "\n}\n", "linkOf"),
      slice(mapping, "\nexport function toAdminFloatingWidget(", "\n}\n", "toAdminFloatingWidget").replace(/^export /, ""),
      slice(service, "\nfunction rowsOf(", "\n}\n", "rowsOf"),
    ].join("\n"),
  )}\nreturn { rowsOf, toAdminFloatingWidget };`,
)(parseIsoInstantMs, normalizeFloatingWidgetAppearance, isFloatingWidgetMotion, FLOATING_WIDGET_PRIORITY_MAX) as {
  rowsOf: (doc: unknown) => unknown[];
  toAdminFloatingWidget: (row: unknown, index: number) => unknown;
};

const requireFromHere = createRequire(import.meta.url);
const { BadRequestException } = requireFromHere("@nestjs/common") as {
  BadRequestException: new (message: string) => Error;
};

/** Nest's private requireAdminMarket, run with a stand-in `this.countries`; its kernel assertInScope is the same function. */
const methodSource = slice(service, "\n  private async requireAdminMarket(", "\n  }\n", "requireAdminMarket").replace(
  /^ {2}private async requireAdminMarket\(/,
  "async function requireAdminMarket(",
);
const nestRequireAdminMarket = new Function(
  "parseIso2",
  "BadRequestException",
  "ADMIN_CMS_MARKET_REQUIRED_MESSAGE",
  "requireAdminCmsMarket",
  "assertInScope",
  "TH",
  `${stripTypeScriptTypes(methodSource)}\nreturn requireAdminMarket;`,
)(parseIso2, BadRequestException, NEST_MESSAGE, nestRequireAdminCmsMarket, assertInScope, "TH") as (
  this: { countries: { listIso2Codes: () => Promise<readonly string[]> } },
  market: string,
  access: AdminGeoAccess,
) => Promise<string>;

const nestMarket = (market: string, access: AdminGeoAccess, listIso2Codes: () => Promise<readonly string[]>): Promise<string> =>
  nestRequireAdminMarket.call({ countries: { listIso2Codes } }, market, access);

type Answer = { readonly status: 200; readonly text: string } | { readonly status: 500 };

/** What Nest answers for GET /admin/floating-widget/{market} over these set bytes (lean()'s driver defaults: BSON.deserialize). */
function nestAnswer(bytes: Uint8Array, market = "TH"): Answer {
  try {
    const widgets = nest.rowsOf(BSON.deserialize(bytes)).map((row, index) => nest.toAdminFloatingWidget(row, index));
    return { status: 200, text: JSON.stringify({ market, widgets }) };
  } catch {
    return { status: 500 };
  }
}

/** What the port answers for the same market over the database's rows. */
async function portAnswer(market = "TH"): Promise<Answer> {
  try {
    return { status: 200, text: JSON.stringify(await getAdminFloatingWidgetSet(database.sql, market, HQ_ACCESS)) };
  } catch {
    return { status: 500 };
  }
}

type Outcome = { readonly code: string } | { readonly status: number; readonly message: string } | { readonly thrown: string };

/** A market check's outcome: the code, the Nest-style HTTP error, or the loader's own error. */
async function outcomeOf(run: () => Promise<string>): Promise<Outcome> {
  try {
    return { code: await run() };
  } catch (error) {
    const http = error as { getStatus?: () => number; getResponse?: () => { message?: unknown } };
    if (typeof http.getStatus === "function" && typeof http.getResponse === "function") {
      return { status: http.getStatus(), message: String(http.getResponse().message) };
    }
    return { thrown: error instanceof Error ? error.message : String(error) };
  }
}

// -------------------------------------------------------------- the fixtures

const MISSING = Symbol("missing");
const AT = new Date("2026-09-30T00:00:00.000Z");
const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-10-08T00:00:00.000Z");
const STATIC = "https://media.gogocash.co/floating-widget/";
const ANIMATED = "https://media.gogocash.co/floating-widget-animated/";

let oid = 0;
/** A distinct, fixed ObjectId for every document a test writes. */
const nextId = () => new ObjectId(`64f0c0ffee0000000000${(++oid).toString(16).padStart(4, "0")}`);

/** A set document as FloatingWidgetService.replaceSet writes it. */
const set = (key: string, widgets: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  _id: nextId(),
  key,
  market: key,
  widgets,
  createdAt: AT,
  updatedAt: AT,
  __v: 0,
  ...extra,
});

/** A stored widget row as toStoredFloatingWidget writes it. */
const widget = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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

/** The stored row with one field set, or removed when the value is MISSING. */
function widgetWith(field: string, value: unknown): Record<string, unknown> {
  const doc = widget();
  if (value === MISSING) delete doc[field];
  else doc[field] = value;
  return doc;
}

/** The stored row with its link_kind and link set, either of them removed when MISSING. */
function widgetWithLink(kind: unknown, link: unknown): Record<string, unknown> {
  const doc = widget();
  if (kind === MISSING) delete doc.link_kind;
  else doc.link_kind = kind;
  if (link === MISSING) delete doc.link;
  else doc.link = link;
  return doc;
}

/** An appearance with its own __proto__ key, as the driver keeps it. */
function protoAppearance(): Record<string, unknown> {
  const appearance: Record<string, unknown> = { size: 64, shape: "circle", corner: "bottom-right" };
  Object.defineProperty(appearance, "__proto__", { value: 1, enumerable: true, writable: true, configurable: true });
  return appearance;
}

/** Each row shape, as the one element of a TH set's widgets. */
const CORPUS: Array<[string, unknown]> = [
  ["element: text", "text"],
  ["element: 5", 5],
  ["element: true", true],
  ["element: []", []],
  ["element: Date(0)", new Date(0)],
  ["element: /a+b/i", /a+b/i],
  ["element: ObjectId", new ObjectId("64f0c0ffee00000000000fff")],
  ["element: Binary", new Binary(Buffer.from("KH"))],
  ["element: Long past 2^53", Long.fromString("9007199254740993")],
  ["element: Decimal128", new Decimal128("1")],
  ["element: Timestamp", new Timestamp({ t: 1, i: 1 })],
  ["element: Code", new Code("f()")],
  ["element: MinKey", new MinKey()],
  ["element: DBRef-shaped", { $ref: "x", $id: 1, widget_id: "dbref" }],
  ["widget_id: 7", widgetWith("widget_id", 7)],
  ["widget_id: blank", widgetWith("widget_id", "  ")],
  ["widget_id: padded", widgetWith("widget_id", "  padded  ")],
  ["widget_id: Symbol", widgetWith("widget_id", new BSONSymbol("sym"))],
  ["widget_id: missing", widgetWith("widget_id", MISSING)],
  ["enabled: true", widgetWith("enabled", true)],
  ["enabled: false", widgetWith("enabled", false)],
  ["enabled: string true", widgetWith("enabled", "true")],
  ["enabled: 1", widgetWith("enabled", 1)],
  ["enabled: null", widgetWith("enabled", null)],
  ["enabled: missing", widgetWith("enabled", MISSING)],
  ["priority: 0", widgetWith("priority", 0)],
  ["priority: 100", widgetWith("priority", 100)],
  ["priority: 101", widgetWith("priority", 101)],
  ["priority: -1", widgetWith("priority", -1)],
  ["priority: 2.5", widgetWith("priority", 2.5)],
  ["priority: string 10", widgetWith("priority", "10")],
  ["priority: Int32 10", widgetWith("priority", new Int32(10))],
  ["priority: Double 10", widgetWith("priority", new Double(10))],
  ["priority: Double -0", widgetWith("priority", new Double(-0))],
  ["priority: Double NaN", widgetWith("priority", new Double(NaN))],
  ["priority: Double Infinity", widgetWith("priority", new Double(Infinity))],
  ["priority: Long 10", widgetWith("priority", Long.fromNumber(10))],
  ["priority: Long past 2^53", widgetWith("priority", Long.fromString("9007199254740993"))],
  ["priority: Decimal128 10", widgetWith("priority", new Decimal128("10"))],
  ["label: spaced", widgetWith("label", "  spaced  ")],
  ["label: 5", widgetWith("label", 5)],
  ["label: Symbol", widgetWith("label", new BSONSymbol("Songkran"))],
  ["label: NUL", widgetWith("label", "Song\u0000kran")],
  ["label: missing", widgetWith("label", MISSING)],
  ["image_static_url: empty", widgetWith("image_static_url", "")],
  ["image_static_url: 5", widgetWith("image_static_url", 5)],
  ["image_static_url: http", widgetWith("image_static_url", "http://x")],
  ["image_animated_url: empty", widgetWith("image_animated_url", "")],
  ["image_animated_url: null", widgetWith("image_animated_url", null)],
  ["image_animated_url: missing", widgetWith("image_animated_url", MISSING)],
  ["image_animated_url: x", widgetWith("image_animated_url", "x")],
  ["image_animated_url: 5", widgetWith("image_animated_url", 5)],
  ["motion: none", widgetWith("motion", "none")],
  ["motion: bob", widgetWith("motion", "bob")],
  ["motion: pulse", widgetWith("motion", "pulse")],
  ["motion: wiggle", widgetWith("motion", "wiggle")],
  ["motion: spin", widgetWith("motion", "spin")],
  ["motion: Symbol bob", widgetWith("motion", new BSONSymbol("bob"))],
  ["motion: 5", widgetWith("motion", 5)],
  ["motion: missing", widgetWith("motion", MISSING)],
  ["link: app, padded", widgetWithLink("app", "  quest  ")],
  ["link: external URL", widgetWithLink("external", "https://example.com/promo?x=1")],
  ["link: external 5", widgetWithLink("external", 5)],
  ["link: deeplink kind", widgetWithLink("deeplink", "x")],
  ["link: kind and link missing", widgetWithLink(MISSING, MISSING)],
  ["link: Symbol external", widgetWithLink(new BSONSymbol("external"), "https://example.com/promo")],
  ["starts_at: Date", widgetWith("starts_at", START)],
  ["starts_at: year 0000", widgetWith("starts_at", new Date(-62167219200000))],
  ["starts_at: year 20000", widgetWith("starts_at", new Date(Date.UTC(20000, 0, 1)))],
  ["starts_at: +07:00 string", widgetWith("starts_at", "2026-10-01T07:00:00+07:00")],
  ["starts_at: no offset", widgetWith("starts_at", "2026-10-01T00:00:00")],
  ["starts_at: impossible day", widgetWith("starts_at", "2026-02-30T00:00:00Z")],
  ["starts_at: year 0050 string", widgetWith("starts_at", "0050-01-01T00:00:00Z")],
  ["starts_at: number", widgetWith("starts_at", 1)],
  ["starts_at: Timestamp", widgetWith("starts_at", new Timestamp({ t: 1, i: 1 }))],
  ["starts_at: missing", widgetWith("starts_at", MISSING)],
  ["ends_at: Date", widgetWith("ends_at", END)],
  ["ends_at: year 0000", widgetWith("ends_at", new Date(-62167219200000))],
  ["ends_at: year 20000", widgetWith("ends_at", new Date(Date.UTC(20000, 0, 1)))],
  ["ends_at: +07:00 string", widgetWith("ends_at", "2026-10-08T07:00:00+07:00")],
  ["ends_at: no offset", widgetWith("ends_at", "2026-10-08T00:00:00")],
  ["ends_at: impossible day", widgetWith("ends_at", "2026-02-30T00:00:00Z")],
  ["ends_at: year 0050 string", widgetWith("ends_at", "0050-01-01T00:00:00Z")],
  ["ends_at: number", widgetWith("ends_at", 1)],
  ["ends_at: Timestamp", widgetWith("ends_at", new Timestamp({ t: 1, i: 1 }))],
  ["ends_at: missing", widgetWith("ends_at", MISSING)],
  ["appearance: missing", widgetWith("appearance", MISSING)],
  ["appearance: null", widgetWith("appearance", null)],
  ["appearance: circle, bottom-right", widgetWith("appearance", { size: 64, shape: "circle", corner: "bottom-right" })],
  ["appearance: artwork, reordered", widgetWith("appearance", { corner: "top-left", size: 80, shape: "artwork" })],
  ["appearance: Double size", widgetWith("appearance", { size: new Double(80), shape: "circle", corner: "bottom-right" })],
  ["appearance: Long size", widgetWith("appearance", { size: Long.fromNumber(64), shape: "circle", corner: "bottom-right" })],
  ["appearance: size 50", widgetWith("appearance", { size: 50, shape: "circle", corner: "bottom-right" })],
  ["appearance: extra key", widgetWith("appearance", { size: 64, shape: "circle", corner: "bottom-right", extra: 1 })],
  ["appearance: string", widgetWith("appearance", "circle")],
  ["appearance: empty object", widgetWith("appearance", {})],
  ["appearance: array", widgetWith("appearance", [])],
  ["appearance: DBRef-shaped", widgetWith("appearance", { $ref: "x", $id: 1 })],
  ["appearance: __proto__ own key", widgetWith("appearance", protoAppearance())],
];

/** Raw BSON for what BSON.serialize cannot write: an undefined element, a repeated name, bytes the driver refuses. */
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
const bsonEl = (type: number, name: string, payload: Uint8Array) => concat(Uint8Array.of(type), utf8(name), Uint8Array.of(0), payload);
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

// ------------------------------------------------------------------ the tests

let database: AdminDatabase;

beforeAll(async () => {
  database = await adminDatabase();
}, 120_000);

afterAll(async () => {
  await database.close();
});

beforeEach(async () => {
  await database.db.exec("DELETE FROM app_config.floating_widget_sets; DELETE FROM app_config.countries");
});

/** The 3-row TH set of the order test (P10), also the golden suite's TH set and the HTTP spec's H1 body. */
const P10 = [
  widget({
    widget_id: "fw-low",
    enabled: true,
    priority: 10,
    label: "Low",
    image_static_url: `${STATIC}low.webp`,
    image_animated_url: null,
    motion: "none",
    link_kind: "app",
    link: "quest",
  }),
  widget({
    widget_id: "fw-high",
    enabled: false,
    priority: 90,
    label: "High",
    image_static_url: `${STATIC}high.webp`,
    image_animated_url: `${ANIMATED}high.webp`,
    motion: "pulse",
    link_kind: "external",
    link: "https://example.com/high",
  }),
  widget({
    widget_id: "fw-mid",
    enabled: true,
    priority: 50,
    label: "Mid",
    image_static_url: `${STATIC}mid.webp`,
    image_animated_url: null,
    motion: "wiggle",
    link_kind: "app",
    link: "wallet",
    starts_at: new Date("2026-09-01T00:00:00.000Z"),
    ends_at: new Date("2026-09-08T00:00:00.000Z"),
  }),
];

/** The literal body Nest answers for P10: stored order, every row, nothing dropped. */
const P10_ROWS_JSON = [
  '{"widgetId":"fw-low","appearance":{"size":64,"shape":"circle","corner":"bottom-right"},"enabled":true,"priority":10,"label":"Low","imageStaticUrl":"https://media.gogocash.co/floating-widget/low.webp","imageAnimatedUrl":null,"motion":"none","link":{"kind":"app","destination":"quest"},"startsAt":"2026-10-01T00:00:00.000Z","endsAt":"2026-10-08T00:00:00.000Z"}',
  '{"widgetId":"fw-high","appearance":{"size":64,"shape":"circle","corner":"bottom-right"},"enabled":false,"priority":90,"label":"High","imageStaticUrl":"https://media.gogocash.co/floating-widget/high.webp","imageAnimatedUrl":"https://media.gogocash.co/floating-widget-animated/high.webp","motion":"pulse","link":{"kind":"external","url":"https://example.com/high"},"startsAt":"2026-10-01T00:00:00.000Z","endsAt":"2026-10-08T00:00:00.000Z"}',
  '{"widgetId":"fw-mid","appearance":{"size":64,"shape":"circle","corner":"bottom-right"},"enabled":true,"priority":50,"label":"Mid","imageStaticUrl":"https://media.gogocash.co/floating-widget/mid.webp","imageAnimatedUrl":null,"motion":"wiggle","link":{"kind":"app","destination":"wallet"},"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-08T00:00:00.000Z"}',
];
const P10_TEXT = `{"market":"TH","widgets":[${P10_ROWS_JSON.join(",")}]}`;

/** Five rows with a duplicated id, in an order no sort would keep. */
const FIVE = ["fw-dup", "fw-b", "fw-dup", "fw-d", "fw-c"].map((id, index) =>
  widget({ widget_id: id, priority: [10, 1, 30, 2, 3][index], label: `row ${index + 1}` }),
);

describe("the market check (P1-P3)", () => {
  it("P1: the 400 message is Nest's", () => {
    expect(ADMIN_CMS_MARKET_REQUIRED_MESSAGE).toBe(NEST_MESSAGE);
  });

  it("P2: the market check answers as Nest does, for every market, registry and scope, and reads the registry the same number of times", async () => {
    const MARKETS = ["TH", "th", " vN ", "VN", "US", "ZZ", "UK", "THA", "T", "12", "", "  ", "media", "T/H", "T H", "ﬆ", " TH ", "ＴＨ"];
    const REGISTRIES: Array<readonly string[]> = [
      SEEDED_COUNTRY_CODES,
      buildIso3166CountrySeed().map((country) => country.iso2),
      ["VN"],
      ["th", "VN"],
    ];
    const ACCESSES: Array<[string, AdminGeoAccess]> = [
      ["HQ", HQ_ACCESS],
      ["country VN", resolveAccessFromUser({ scope: { kind: "country", countryCodes: ["VN"] } }, [SEA_ADMIN_REGION])],
      ["country empty", resolveAccessFromUser({ scope: { kind: "country", countryCodes: [] } }, [SEA_ADMIN_REGION])],
      ["region sea", resolveAccessFromUser({ scope: { kind: "region", regionIds: ["sea"] } }, [SEA_ADMIN_REGION])],
      ["country GLOBAL", resolveAccessFromUser({ scope: { kind: "country", countryCodes: ["GLOBAL"] } }, [SEA_ADMIN_REGION])],
    ];
    // The oracle is live: a valid market answers its own code.
    expect(await outcomeOf(() => nestMarket("VN", HQ_ACCESS, async () => ["VN"]))).toEqual({ code: "VN" });

    const mismatches: unknown[] = [];
    for (const market of MARKETS) {
      for (const registry of REGISTRIES) {
        for (const [label, access] of ACCESSES) {
          const portReads = { count: 0 };
          const nestReads = { count: 0 };
          const port = await outcomeOf(() =>
            requireAdminMarket(market, access, async () => {
              portReads.count += 1;
              return registry;
            }),
          );
          const oracle = await outcomeOf(() =>
            nestMarket(market, access, async () => {
              nestReads.count += 1;
              return registry;
            }),
          );
          const reads = parseIso2(market) ? 1 : 0;
          if (JSON.stringify(port) !== JSON.stringify(oracle) || portReads.count !== reads || nestReads.count !== reads) {
            mismatches.push({ market, registry: registry.length, label, port, oracle, portReads: portReads.count, nestReads: nestReads.count });
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("P3: a registry read that rejects is that error for TH, and THA answers 400 without a read", async () => {
    const boom = (reads: { count: number }) => async () => {
      reads.count += 1;
      throw new Error("registry down");
    };
    const portReads = { count: 0 };
    const nestReads = { count: 0 };
    expect(await outcomeOf(() => requireAdminMarket("TH", HQ_ACCESS, boom(portReads)))).toEqual({ thrown: "registry down" });
    expect(await outcomeOf(() => nestMarket("TH", HQ_ACCESS, boom(nestReads)))).toEqual({ thrown: "registry down" });
    expect({ port: portReads.count, nest: nestReads.count }).toEqual({ port: 1, nest: 1 });

    const badPort = { count: 0 };
    const badNest = { count: 0 };
    const expected400 = { status: 400, message: ADMIN_CMS_MARKET_REQUIRED_MESSAGE };
    expect(await outcomeOf(() => requireAdminMarket("THA", HQ_ACCESS, boom(badPort)))).toEqual(expected400);
    expect(await outcomeOf(() => nestMarket("THA", HQ_ACCESS, boom(badNest)))).toEqual(expected400);
    expect({ port: badPort.count, nest: badNest.count }).toEqual({ port: 0, nest: 0 });
  });
});

describe("the row mapping, stored as the bridge's JSON cell (P4)", () => {
  it.each(CORPUS)("%s", async (_label, element) => {
    const bytes = BSON.serialize(set("TH", [element]));
    await database.load("floating_widget_sets", bytes);
    expect(await portAnswer()).toEqual(nestAnswer(bytes));
  });
});

describe("the same rows beside an element that forces the array to bytes (P5)", () => {
  it.each(CORPUS)("%s", async (_label, element) => {
    const bytes = BSON.serialize(set("TH", [element, { forceBytes: "\u0000" }]));
    await database.load("floating_widget_sets", bytes);
    const { rows } = await database.db.query<{ bytes: boolean }>(
      "SELECT widgets_ejson IS NULL AS bytes FROM app_config.floating_widget_sets WHERE key = $1",
      ["TH"],
    );
    expect(rows[0]?.bytes).toBe(true);
    expect(await portAnswer()).toEqual(nestAnswer(bytes));
  });
});

describe("whole-document shapes, order and refusals (P6-P10)", () => {
  it("maps each stored row as Nest's toAdminFloatingWidget does, index by index", () => {
    const rows = (BSON.deserialize(BSON.serialize({ widgets: P10 })).widgets as unknown[]) ?? [];
    const port = rows.map((row, index) => toAdminFloatingWidget(row as Parameters<typeof toAdminFloatingWidget>[0], index));
    const oracle = rows.map((row, index) => nest.toAdminFloatingWidget(row, index));
    expect(JSON.stringify(port)).toBe(JSON.stringify(oracle));
  });

  it("P6: widgets missing, null, a string, an object, a number or an empty array gives no rows, as Nest does", async () => {
    const missing: Record<string, unknown> = { ...set("TH", []) };
    delete missing.widgets;
    const shapes: Array<[string, Record<string, unknown>]> = [
      ["missing", missing],
      ["null", set("TH", null)],
      ["string", set("TH", "oops")],
      ["object", set("TH", {})],
      ["number", set("TH", 5)],
      ["empty array", set("TH", [])],
    ];
    const EMPTY = '{"market":"TH","widgets":[]}';
    for (const [label, document] of shapes) {
      await database.db.exec("DELETE FROM app_config.floating_widget_sets");
      const bytes = BSON.serialize(document);
      await database.load("floating_widget_sets", bytes);
      expect({ label, port: await portAnswer() }).toEqual({ label, port: { status: 200, text: EMPTY } });
      expect({ label, nest: nestAnswer(bytes) }).toEqual({ label, nest: { status: 200, text: EMPTY } });
    }
  });

  it("P7: a repeated top-level widgets field keeps its last copy, as the driver does", async () => {
    const head = BSON.serialize({ _id: nextId(), key: "TH", widgets: [widget({ widget_id: "first" })] });
    const tail = BSON.serialize({ widgets: [widget({ widget_id: "second" })] });
    const body = new Uint8Array(head.length + tail.length - 5);
    body.set(head.subarray(0, head.length - 1), 0);
    body.set(tail.subarray(4), head.length - 1);
    new DataView(body.buffer).setInt32(0, body.length, true);
    await database.load("floating_widget_sets", body);
    const port = await portAnswer();
    expect(port).toEqual(nestAnswer(body));
    expect(port.status === 200 ? (JSON.parse(port.text) as { widgets: Array<{ widgetId: string }> }).widgets.map((row) => row.widgetId) : null).toEqual([
      "second",
    ]);
  });

  it("P8: a value the driver refuses is a 500 for the port and for Nest", async () => {
    const refused: Array<[string, Uint8Array]> = [
      ["a regex the engine cannot compile, in the extras", BSON.serialize(set("TH", [widget()], { notes: new BSONRegExp("(", "") }))],
      ["a regex in a widget", BSON.serialize(set("TH", [widget({ tag: new BSONRegExp("[", "i") })]))],
      ["invalid UTF-8 in the extras", withElements(set("TH", [widget()]), bsonEl(0x02, "notes", bsonStr(INVALID_UTF8)))],
      [
        "invalid UTF-8 in a code with scope",
        withElements(
          set("TH", [widget()]),
          bsonEl(0x0f, "notes", codeWithScope("x", bsonDoc(bsonEl(0x02, "k", bsonStr(INVALID_UTF8))))),
        ),
      ],
      ["a null element", BSON.serialize(set("TH", [widget(), null]))],
      [
        "a BSON undefined element",
        withElements(
          { _id: nextId(), key: "TH" },
          bsonEl(0x04, "widgets", bsonDoc(bsonEl(0x03, "0", BSON.serialize(widget())), bsonEl(0x06, "1", new Uint8Array(0)))),
        ),
      ],
    ];
    for (const [label, bytes] of refused) {
      await database.db.exec("DELETE FROM app_config.floating_widget_sets");
      await database.load("floating_widget_sets", bytes);
      expect({ label, port: await portAnswer() }).toEqual({ label, port: { status: 500 } });
      expect({ label, nest: nestAnswer(bytes) }).toEqual({ label, nest: { status: 500 } });
    }
  });

  it("P9: an undefined (0x06) appearance drops the key, as Nest does", async () => {
    const noAppearance = widget();
    delete noAppearance.appearance;
    const bytes = withElements(
      { _id: nextId(), key: "TH" },
      bsonEl(0x04, "widgets", bsonDoc(bsonEl(0x03, "0", withElements(noAppearance, bsonEl(0x06, "appearance", new Uint8Array(0)))))),
    );
    await database.load("floating_widget_sets", bytes);
    const port = await portAnswer();
    expect(port).toEqual(nestAnswer(bytes));
    expect(port.status === 200 && !port.text.includes('"appearance"')).toBe(true);
  });

  it("P10: the stored order, every row and its duplicates, with the literal body Nest answers", async () => {
    await database.load("floating_widget_sets", set("TH", P10));
    expect(await portAnswer()).toEqual({ status: 200, text: P10_TEXT });

    await database.db.exec("DELETE FROM app_config.floating_widget_sets");
    const five = BSON.serialize(set("ID", FIVE));
    await database.load("floating_widget_sets", five);
    const port = await portAnswer("ID");
    expect(port).toEqual(nestAnswer(five, "ID"));
    expect(port.status === 200 ? (JSON.parse(port.text) as { widgets: Array<{ widgetId: string }> }).widgets.map((row) => row.widgetId) : null).toEqual([
      "fw-dup",
      "fw-b",
      "fw-dup",
      "fw-d",
      "fw-c",
    ]);
  });
});
