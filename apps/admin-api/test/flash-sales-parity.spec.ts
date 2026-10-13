// W1 S2 op 11, parity with Nest: GET /admin/flash-sales (FlashSaleAdminService.list,
// apps/api/src/flash-sale/flash-sale-admin.service.ts). The filter table and the
// mapping of every stored shape are checked against Nest's own list() and
// toAdminCampaign, run unchanged with their types stripped, over the driver's
// own BSON.deserialize. A change in those Nest files fails P1 and forces a re-port.
import { readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";

import { normalizeFlashSaleAppearance, parseIso2 } from "@gogocash/contracts";
import { Binary, BSON, BSONRegExp, BSONSymbol, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { HQ_ACCESS, isHqCountrySet, type AdminGeoAccess } from "../../../packages/workers-kernel/src/index.ts";
import type { CampaignFilter } from "../src/w1/flash-sales-rows.ts";
import { listFilter, listFlashSalesAdmin, MARKET_INVALID_MESSAGE } from "../src/w1/flash-sales.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const SERVICE = readFileSync(new URL("../../api/src/flash-sale/flash-sale-admin.service.ts", import.meta.url), "utf8");
const ITEMS = readFileSync(new URL("../../api/src/flash-sale/flash-sale-items.ts", import.meta.url), "utf8");
const CONTROLLER = readFileSync(new URL("../../api/src/flash-sale/flash-sale-admin.controller.ts", import.meta.url), "utf8");
const DTO = readFileSync(new URL("../../api/src/flash-sale/dto/flash-sale-campaign.dto.ts", import.meta.url), "utf8");
const MODULE = readFileSync(new URL("../../api/src/flash-sale/flash-sale.module.ts", import.meta.url), "utf8");

/** The text of a Nest file from `start` (without its leading newline) through `end`; throws when Nest no longer has it. */
function slice(source: string, start: string, end: string, what: string): string {
  const from = source.indexOf(start);
  const to = from === -1 ? -1 : source.indexOf(end, from);
  if (from === -1 || to === -1) throw new Error(`Nest no longer declares ${what} as expected`);
  return source.slice(from + 1, to + end.length);
}

type NestHttpError = Error & { getStatus(): number };
const { BadRequestException } = createRequire(import.meta.url)("@nestjs/common") as {
  BadRequestException: new (message: string) => NestHttpError;
};

// The oracle: Nest's list() and the helpers it calls, with their types stripped and the
// Mongoose model replaced by a stand-in that records the filter, sort and limit it was given.
const nestSource = [
  slice(ITEMS, "\nconst OBJECT_ID_HEX = ", ";\n", "OBJECT_ID_HEX"),
  slice(ITEMS, "\nexport function objectIdHex(", "\n}\n", "objectIdHex").replace(/^export /, ""),
  ...["marketOf", "isoOrEmpty", "storedItems", "toAdminCampaign"].map((name) => slice(SERVICE, `\nfunction ${name}(`, "\n}\n", name)),
  slice(SERVICE, "\n  async list(", "\n  }\n", "list").replace(/^ {2}async list\(/, "async function list("),
];
const nest = new Function(
  "Types",
  "normalizeFlashSaleAppearance",
  "parseIso2",
  "BadRequestException",
  "isHqCountrySet",
  "ADMIN_LIST_LIMIT",
  `${stripTypeScriptTypes(nestSource.join("\n"))}\nreturn { list };`,
)({ ObjectId }, normalizeFlashSaleAppearance, parseIso2, BadRequestException, isHqCountrySet, 200) as {
  list(this: unknown, market: string | undefined, access: AdminGeoAccess): Promise<{ campaigns: unknown[] }>;
};

/** Nest's list() over `documents` (what lean() would hand it): its body, and the find, sort and limit it issued. */
async function nestList(market: string | undefined, access: AdminGeoAccess, documents: unknown[]) {
  const calls: unknown[] = [];
  const chain = {
    sort: (sort: unknown) => (calls.push(sort), chain),
    limit: (limit: unknown) => (calls.push(limit), chain),
    lean: () => chain,
    exec: async () => documents,
  };
  const self = { campaignModel: { find: (filter: unknown) => (calls.push(filter), chain) } };
  return { body: await nest.list.call(self, market, access), calls };
}

const collapse = (source: string) => source.replace(/\s+/g, " ");

describe("P1: the Nest sources the port copies still say what it assumes", () => {
  it("pins the list, its sort and limit, the market rule, the guards, the query DTO and the module imports", () => {
    const pins: readonly (readonly [string, string])[] = [
      [SERVICE, "const ADMIN_LIST_LIMIT = 200;"],
      [SERVICE, ".sort({ starts_at: -1, _id: -1 })"],
      [SERVICE, ".limit(ADMIN_LIST_LIMIT)"],
      [SERVICE, "filter.market = { $in: [...access.countrySet] };"],
      [SERVICE, `'${MARKET_INVALID_MESSAGE}'`],
      [CONTROLLER, "@Roles('viewer')"],
      [CONTROLLER, "@RequirePermission('banner:view')"],
      [CONTROLLER, "return this.service.list(query.market, await this.resolveAccess(req));"],
      [CONTROLLER, "@UseGuards(AuthAdminGuard, RolesGuard)"],
      [DTO, "const MAX_MARKET_LENGTH = 8;"],
      [DTO, "export class ListFlashSalesQueryDto"],
      [DTO, "@IsOptional() @IsString() @MaxLength(MAX_MARKET_LENGTH) market?: string;"],
      [MODULE, "AdminScopeModule,"],
      [MODULE, "AdminRoleModule,"],
    ];
    for (const [source, pin] of pins) expect(collapse(source)).toContain(pin);
  });
});

// --- P2: the filter table -------------------------------------------------------------

type Outcome =
  | { readonly kind: "empty" }
  | { readonly kind: "read"; readonly filter: unknown }
  | { readonly kind: "error"; readonly status: number; readonly message: string };

function mongoFilter(filter: CampaignFilter): Record<string, unknown> {
  if (filter.kind === "all") return {};
  if (filter.kind === "market") return { market: filter.code };
  return { market: { $in: [...filter.codes] } };
}

function portOutcome(market: string | undefined, access: AdminGeoAccess): Outcome {
  try {
    const filter = listFilter(market, access);
    return filter === null ? { kind: "empty" } : { kind: "read", filter: mongoFilter(filter) };
  } catch (error) {
    return { kind: "error", status: (error as { status: number }).status, message: (error as Error).message };
  }
}

async function nestOutcome(market: string | undefined, access: AdminGeoAccess): Promise<Outcome> {
  try {
    const { body, calls } = await nestList(market, access, []);
    if (calls.length === 0) {
      expect(body).toEqual({ campaigns: [] });
      return { kind: "empty" };
    }
    expect(calls.slice(1)).toEqual([{ starts_at: -1, _id: -1 }, 200]);
    return { kind: "read", filter: calls[0] };
  } catch (error) {
    const failure = error as Partial<NestHttpError>;
    if (typeof failure.getStatus !== "function") throw error;
    return { kind: "error", status: failure.getStatus(), message: failure.message ?? "" };
  }
}

const MARKETS: readonly (string | undefined)[] = [
  undefined,
  "",
  "  ",
  "TH",
  "th",
  " th ",
  "﻿th",
  "T1",
  "THA",
  "ß",
  "ﬆ",
  "ＴＨ",
  "\u0000",
  "SG",
  "VN",
];

const ACCESSES: readonly (readonly [string, AdminGeoAccess])[] = [
  ["HQ", HQ_ACCESS],
  ["country TH", { scope: { kind: "country", countryCodes: ["TH"] }, countrySet: ["TH"] } as AdminGeoAccess],
  ["country with no codes", { scope: { kind: "country", countryCodes: [] }, countrySet: [] } as AdminGeoAccess],
  ["country TH and SG", { scope: { kind: "country", countryCodes: ["TH", "SG"] }, countrySet: ["TH", "SG"] } as AdminGeoAccess],
  [
    "region resolved to SEA",
    { scope: { kind: "region", regionIds: ["sea"] }, countrySet: ["TH", "VN", "PH", "LA"] } as AdminGeoAccess,
  ],
  ["country INTERNATIONAL", { scope: { kind: "country", countryCodes: ["INTERNATIONAL"] }, countrySet: ["INTERNATIONAL"] } as AdminGeoAccess],
  ["country with a NUL code", { scope: { kind: "country", countryCodes: ["T\u0000H"] }, countrySet: ["T\u0000H"] } as AdminGeoAccess],
];

describe("P2: the filter table, against Nest's list()", () => {
  for (const market of MARKETS) {
    for (const [label, access] of ACCESSES) {
      it(`P2: market ${JSON.stringify(market)} under ${label}`, async () => {
        expect(portOutcome(market, access)).toEqual(await nestOutcome(market, access));
      });
    }
  }
});

// --- P3-P8: the mapping and the refusals, over PGlite ---------------------------------

const MISSING = Symbol("missing");
const HOUR = 3_600_000;
const BASE_START = new Date("2026-10-01T02:00:00.000Z");
const ADMIN_BY = new ObjectId("64f0c0ffee0000000000b002");
const oid = (suffix: string, prefix = "65f0") => new ObjectId(prefix + "0".repeat(24 - prefix.length - suffix.length) + suffix);
const DARK = { accent: "#FF7A82", background: "#000000", text: "#FFFFFF" };
const LIGHT = { accent: "#B71938", background: "#FFFFFF", text: "#000000" };
/** Custom appearance in stored key order: dark, preset, light; palettes in accent, background, text. */
const CUSTOM = { dark: DARK, preset: "custom", light: LIGHT };

/** The base row of the corpus: a TH campaign that starts 2026-10-01 02:00 UTC. */
function baseDoc(): Record<string, unknown> {
  return {
    _id: oid("0a"),
    market: "TH",
    title: "t",
    subtitle: "Sub",
    starts_at: BASE_START,
    ends_at: new Date(BASE_START.getTime() + 3 * HOUR),
    enabled: true,
    items: [],
    created_by: ADMIN_BY,
    updated_by: ADMIN_BY,
    createdAt: new Date("2026-09-20T00:00:00.000Z"),
    updatedAt: new Date("2026-09-21T00:00:00.000Z"),
    __v: new Int32(0),
  };
}

type Entry = {
  readonly name: string;
  readonly doc: Record<string, unknown>;
  /** A date whose stored int64 is set after serialising (a value no JS Date holds). */
  readonly raw?: { readonly field: string; readonly ms: bigint };
  /** A string field renamed after serialising, so the bytes carry a repeated name. */
  readonly rename?: readonly [string, string];
};

function withField(name: string, field: string, value: unknown, raw?: bigint): Entry {
  const doc = baseDoc();
  if (value === MISSING) delete doc[field];
  else doc[field] = value;
  return raw === undefined ? { name, doc } : { name, doc, raw: { field, ms: raw } };
}

function variants(field: string, values: readonly (readonly [string, unknown])[]): Entry[] {
  return values.map(([label, value]) => withField(`${field}: ${label}`, field, value));
}

/** Item variants: each value is the whole `items` array of the base row (see itemWith). */
function itemVariants(label: string, values: readonly (readonly [string, unknown])[]): Entry[] {
  return values.map(([variant, value]) => withField(`${label}: ${variant}`, "items", value));
}

/** One item with `key` set to `value` (or removed, for MISSING). */
function itemWith(key: string, value: unknown): Record<string, unknown>[] {
  const item: Record<string, unknown> = { kind: "offer", position: 0, ref_id: oid("01", "64b0") };
  if (value === MISSING) delete item[key];
  else item[key] = value;
  return [item];
}

/** BSON bytes with one string-typed field name renamed to another name of the same length. */
function renameField(bytes: Uint8Array, from: string, to: string, type = 0x02): Uint8Array {
  if (from.length !== to.length) throw new Error("renameField: the names differ in length");
  const marker = Buffer.from([type, ...Buffer.from(from, "utf8"), 0]);
  const offset = Buffer.from(bytes).indexOf(marker);
  if (offset < 0) throw new Error(`no field ${from}`);
  bytes.set(Buffer.from(to, "utf8"), offset + 1);
  return bytes;
}

/** BSON bytes with a top-level date rewritten to `ms`: a stored date no JS Date can hold. */
function withRawDate(bytes: Uint8Array, field: string, ms: bigint): Uint8Array {
  const marker = Buffer.from([0x09, ...Buffer.from(field, "utf8"), 0]);
  const offset = Buffer.from(bytes).indexOf(marker);
  if (offset < 0) throw new Error(`no date field ${field}`);
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setBigInt64(offset + marker.length, ms, true);
  return bytes;
}

/** BSON bytes with the first byte of `text` set to 0xFF: stored text that is not UTF-8. */
function withInvalidUtf8(bytes: Uint8Array, text: string): Uint8Array {
  const offset = Buffer.from(bytes).indexOf(Buffer.from(text, "utf8"));
  if (offset < 0) throw new Error(`no such text ${text}`);
  bytes[offset] = 0xff;
  return bytes;
}

/** The entry's bytes; `force` adds a NUL-carrying extra (moves the extras to bytes) and, for items, a NUL inside the first item. */
function bytesFor(entry: Entry, force: boolean): Uint8Array {
  const doc: Record<string, unknown> = { ...entry.doc };
  if (force) {
    doc.force = "\u0000";
    const items = doc.items;
    if (Array.isArray(items) && items[0] !== null && typeof items[0] === "object" && !Array.isArray(items[0])) {
      doc.items = [{ ...(items[0] as Record<string, unknown>), nul: "\u0000" }, ...items.slice(1)];
    }
  }
  let bytes = BSON.serialize(doc);
  if (entry.rename !== undefined) bytes = renameField(bytes, entry.rename[0], entry.rename[1]);
  if (entry.raw !== undefined) bytes = withRawDate(bytes, entry.raw.field, entry.raw.ms);
  return bytes;
}

/** Whether `force` put a NUL inside an item (so the items are held in bytes). */
const hasItemElement = (entry: Entry) => {
  const items = entry.doc.items;
  return Array.isArray(items) && items[0] !== null && typeof items[0] === "object" && !Array.isArray(items[0]);
};

/** Whether the first item's position is a Decimal128: the one shape P5 says the port cannot answer when it is read from bytes. */
const decimalPosition = (entry: Entry) => {
  const items = entry.doc.items;
  const first = Array.isArray(items) ? (items[0] as { position?: unknown } | null | undefined) : undefined;
  return first?.position instanceof Decimal128;
};

const FIVE_ITEMS = [
  { kind: "offer", ref_id: oid("01", "64b0"), position: 2 },
  { kind: "coupon", ref_id: oid("02", "64b0"), position: 0 },
  { kind: "offer", ref_id: "64B0000000000000000000AA", position: 1 },
  { ref_id: oid("03", "64b0") },
  { kind: "offer", ref_id: "not-an-id", position: 1 },
];
const SYMBOL_ITEMS = [
  { kind: new BSONSymbol("offer"), position: null },
  { kind: 7, position: "1" },
  { kind: "coupon", position: true },
];

/** The P3/P4 corpus: each value of each field placed on the base row, one document per value. */
const CORPUS: readonly Entry[] = [
  ...variants("appearance", [
    ["missing", MISSING],
    ["null", null],
    ['{preset:"coral"}', { preset: "coral" }],
    ['{preset:"green", x:1}', { preset: "green", x: 1 }],
    ["custom, key order dark, preset, light", CUSTOM],
    ["custom, light text #EEEEEE on #FFFFFF", { dark: DARK, preset: "custom", light: { accent: "#B71938", background: "#FFFFFF", text: "#EEEEEE" } }],
    ['"coral"', "coral"],
    ["[]", []],
    ["{}", {}],
    ['Symbol("coral")', new BSONSymbol("coral")],
  ]),
  { name: "appearance: repeated preset key", doc: { ...baseDoc(), appearance: { presex: "coral", preset: "blue" } }, rename: ["presex", "preset"] },
  ...variants("title", [
    ["padded", "  Padded  "],
    ["empty", ""],
    ["Symbol", new BSONSymbol("Sym")],
    ["number", 5],
    ["null", null],
    ["missing", MISSING],
    ["NUL inside", "Ti\u0000tle"],
  ]),
  ...variants("subtitle", [
    ["spaces", "  "],
    ["empty", ""],
    ["Symbol empty", new BSONSymbol("")],
    ["Symbol x", new BSONSymbol("x")],
    ["number", 5],
    ["null", null],
    ["missing", MISSING],
  ]),
  ...variants("market", [
    ["lower th", "th"],
    ["Symbol TH", new BSONSymbol("TH")],
    ["array SG, TH", ["SG", "TH"]],
    ["number", 5],
    ["null", null],
    ["missing", MISSING],
  ]),
  ...variants("enabled", [
    ["true", true],
    ["false", false],
    ['"true"', "true"],
    ["1", 1],
    ["null", null],
    ["missing", MISSING],
    ["[true]", [true]],
  ]),
  ...(["ends_at", "createdAt", "updatedAt"] as const).flatMap((field) => [
    withField(`${field}: Date`, field, new Date("2026-10-02T00:00:00.000Z")),
    withField(`${field}: before 4713 BC`, field, new Date(-220_000_000_000_000)),
    withField(`${field}: string`, field, "2026-01-01"),
    withField(`${field}: array of a date`, field, [new Date("2026-01-01T00:00:00.000Z")]),
    withField(`${field}: null`, field, null),
    withField(`${field}: missing`, field, MISSING),
    withField(`${field}: raw 8.7e15 ms`, field, new Date(0), 8_700_000_000_000_000n),
    withField(`${field}: raw 9.3e15 ms`, field, new Date(0), 9_300_000_000_000_000n),
  ]),
  ...variants("starts_at", [
    ["Date", new Date("2026-10-05T10:00:00.000Z")],
    ["before 4713 BC", new Date(-220_000_000_000_000)],
    ["array of two dates", [new Date("2026-11-20T12:00:00.000Z"), new Date("2026-11-28T00:00:00.000Z")]],
    ["null", null],
    ["missing", MISSING],
  ]),
  withField("starts_at: raw -9.3e15 ms", "starts_at", new Date(0), -9_300_000_000_000_000n),
  withField("starts_at: raw 8.7e15 ms", "starts_at", new Date(0), 8_700_000_000_000_000n),
  withField("starts_at: raw 9.3e15 ms", "starts_at", new Date(0), 9_300_000_000_000_000n),
  ...variants("items", [
    ["missing", MISSING],
    ["null", null],
    ['"x"', "x"],
    ["[]", []],
    ["[null, 5]", [null, 5]],
    ["five elements", FIVE_ITEMS],
    ["Symbol, 7 and coupon", SYMBOL_ITEMS],
    ["ref_id as an uppercase string", [{ ref_id: "65F1000000000000000000AB" }]],
  ]),
  ...itemVariants("items.ref_id", [
    ["ObjectId", itemWith("ref_id", oid("ab", "65f1"))],
    ["hex with spaces", itemWith("ref_id", " 64b000000000000000000001 ")],
    ["not an id", itemWith("ref_id", "not-an-id")],
    ["number", itemWith("ref_id", 5)],
    ["Symbol of hex", itemWith("ref_id", new BSONSymbol("64b000000000000000000001"))],
    ["missing", itemWith("ref_id", MISSING)],
  ]),
  ...itemVariants("items.kind", [
    ["offer", itemWith("kind", "offer")],
    ["coupon", itemWith("kind", "coupon")],
    ["Symbol", itemWith("kind", new BSONSymbol("offer"))],
    ["number 7", itemWith("kind", 7)],
    ["null", itemWith("kind", null)],
    ["missing", itemWith("kind", MISSING)],
    ["object", itemWith("kind", { a: 1 })],
    ["array", itemWith("kind", [1, "x"])],
    ["Date", itemWith("kind", new Date(0))],
    ["RegExp", itemWith("kind", /a/i)],
  ]),
  ...itemVariants("items.position", [
    ["0", itemWith("position", 0)],
    ["2", itemWith("position", 2)],
    ["-1", itemWith("position", -1)],
    ["1.5", itemWith("position", 1.5)],
    ['"1"', itemWith("position", "1")],
    ['""', itemWith("position", "")],
    ['" "', itemWith("position", " ")],
    ["true", itemWith("position", true)],
    ["null", itemWith("position", null)],
    ["missing", itemWith("position", MISSING)],
    ["NaN", itemWith("position", new Double(Number.NaN))],
    ["Infinity", itemWith("position", new Double(Number.POSITIVE_INFINITY))],
    ["Long 3", itemWith("position", Long.fromNumber(3))],
    ["Decimal128 2", itemWith("position", new Decimal128("2"))],
    ["Date 5 ms", itemWith("position", new Date(5))],
  ]),
];

describe("P3-P8: the mapping and the refusals, against Nest's list() over the same documents", () => {
  let database: AdminDatabase;

  beforeAll(async () => {
    database = await adminDatabase();
  }, 120_000);

  beforeEach(async () => {
    await database.db.exec("DELETE FROM app_config.flash_sale_campaigns");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await database.close();
  });

  const port = (market?: string) => listFlashSalesAdmin(database.sql, market === undefined ? {} : { market }, async () => HQ_ACCESS);

  // P3: the text path. P4: the same documents with a NUL, so the extras and the items sit in bytes.
  for (const entry of CORPUS) {
    it(`P3: text path, ${entry.name}`, async () => {
      const bytes = bytesFor(entry, false);
      await database.load("flash_sale_campaigns", bytes);
      const answer = await port();
      const oracle = await nestList(undefined, HQ_ACCESS, [BSON.deserialize(bytes)]);
      expect(JSON.stringify(answer)).toBe(JSON.stringify(oracle.body));
    });

    it(`P4: bytes path, ${entry.name}`, async () => {
      const bytes = bytesFor(entry, true);
      await database.load("flash_sale_campaigns", bytes);
      const stored = await database.db.query<{ extras_text: boolean; items_text: boolean }>(
        "SELECT _extra_ejson IS NULL AS extras_text, items_ejson IS NULL AS items_text FROM app_config.flash_sale_campaigns",
      );
      expect(stored.rows[0]?.extras_text).toBe(true);
      if (hasItemElement(entry)) expect(stored.rows[0]?.items_text).toBe(true);
      if (decimalPosition(entry)) {
        // P5: a Decimal128 position read from bytes has no text, so the port answers 503 where Nest answers 200.
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(port()).rejects.toMatchObject({ status: 503 });
        expect(warn).toHaveBeenCalledWith("flash_sale_admin_unportable reason=item-position-decimal");
        return;
      }
      const answer = await port();
      const oracle = await nestList(undefined, HQ_ACCESS, [BSON.deserialize(bytes)]);
      expect(JSON.stringify(answer)).toBe(JSON.stringify(oracle.body));
    });
  }

  describe("P5: item shapes Nest prints through a driver class's own properties (503, never a guess)", () => {
    const cases: readonly (readonly [string, Entry, string])[] = [
      ["a Binary element", { name: "binary element", doc: { ...baseDoc(), items: [new Binary(Buffer.from([1, 2, 3]))] } }, "item-element-type"],
      [
        "a kind that is an ObjectId",
        { name: "kind ObjectId", doc: { ...baseDoc(), items: [{ kind: oid("c1"), position: 0, ref_id: oid("01", "64b0") }] } },
        "item-kind-type",
      ],
      [
        "a kind holding an ObjectId",
        { name: "kind holding ObjectId", doc: { ...baseDoc(), items: [{ kind: { a: oid("c2") }, position: 0, ref_id: oid("01", "64b0") }] } },
        "item-kind-type",
      ],
    ];
    for (const [label, entry, reason] of cases) {
      it(`P5: ${label} answers 503 (${reason}), where Nest answers 200`, async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const bytes = bytesFor(entry, false);
        await database.load("flash_sale_campaigns", bytes);
        await expect(port()).rejects.toMatchObject({ status: 503 });
        expect(warn).toHaveBeenCalledWith(`flash_sale_admin_unportable reason=${reason}`);
        await expect(nestList(undefined, HQ_ACCESS, [BSON.deserialize(bytes)])).resolves.toMatchObject({ body: { campaigns: [expect.anything()] } });
      });
    }

    it("P5: a Decimal128 position read from bytes answers 503 (item-position-decimal), where Nest answers 200", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const entry: Entry = { name: "decimal position in bytes", doc: { ...baseDoc(), items: [{ kind: "offer", ref_id: oid("01", "64b0"), position: new Decimal128("2") }] } };
      const bytes = bytesFor(entry, true);
      await database.load("flash_sale_campaigns", bytes);
      await expect(port()).rejects.toMatchObject({ status: 503 });
      expect(warn).toHaveBeenCalledWith("flash_sale_admin_unportable reason=item-position-decimal");
      const oracle = await nestList(undefined, HQ_ACCESS, [BSON.deserialize(bytes)]);
      expect(oracle.body).toEqual({
        campaigns: [expect.objectContaining({ items: [{ kind: "offer", refId: oid("01", "64b0").toHexString() }] })],
      });
    });

    it("P5 control: a Decimal128 position in JSON text ports, equal to Nest", async () => {
      const entry: Entry = { name: "decimal position in text", doc: { ...baseDoc(), items: [{ kind: "offer", ref_id: oid("01", "64b0"), position: new Decimal128("2") }] } };
      const bytes = bytesFor(entry, false);
      await database.load("flash_sale_campaigns", bytes);
      const oracle = await nestList(undefined, HQ_ACCESS, [BSON.deserialize(bytes)]);
      expect(JSON.stringify(await port())).toBe(JSON.stringify(oracle.body));
    });
  });

  describe("P6-P7: refusals of a stored value (500), and rows the answer never decodes", () => {
    it("P6: an invalid UTF-8 title in a returned row is a 500, and Nest's read fails too", async () => {
      const bytes = withInvalidUtf8(BSON.serialize({ ...baseDoc(), title: "badTitle" }), "badTitle");
      expect(() => BSON.deserialize(bytes)).toThrow();
      await database.load("flash_sale_campaigns", bytes);
      const failure = await port().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect((failure as { status?: number }).status).not.toBe(503);
    });

    it("P6: a regular expression the driver cannot compile, in the extras, is a 500", async () => {
      const bytes = BSON.serialize({ ...baseDoc(), notes: new BSONRegExp("(") });
      expect(() => BSON.deserialize(bytes)).toThrow();
      await database.load("flash_sale_campaigns", bytes);
      await expect(port()).rejects.toThrow();
    });

    it("P6: a regular expression the driver cannot compile, inside an item, is a 500", async () => {
      const entry: Entry = {
        name: "regex in item",
        doc: { ...baseDoc(), items: [{ kind: "offer", ref_id: oid("01", "64b0"), position: 0, pattern: new BSONRegExp("(") }] },
      };
      const bytes = bytesFor(entry, false);
      expect(() => BSON.deserialize(bytes)).toThrow();
      await database.load("flash_sale_campaigns", bytes);
      await expect(port()).rejects.toThrow();
    });

    it("P7: an invalid row in market VN is never decoded for market=TH", async () => {
      const bad = withInvalidUtf8(BSON.serialize({ ...baseDoc(), _id: oid("e1"), market: "VN", title: "badTitle" }), "badTitle");
      const good = BSON.serialize({ ...baseDoc(), _id: oid("e2") });
      await database.load("flash_sale_campaigns", bad, good);
      const answer = await port("TH");
      const oracle = await nestList("TH", HQ_ACCESS, [BSON.deserialize(good)]);
      expect(JSON.stringify(answer)).toBe(JSON.stringify(oracle.body));
    });

    it("P7: an invalid row ranked 202nd of the whole table is never decoded, so the answer is the first 200", async () => {
      const docs: Uint8Array[] = [];
      for (let i = 1; i <= 201; i += 1) {
        docs.push(BSON.serialize({ ...baseDoc(), _id: oid(i.toString(16).padStart(20, "0"), "65f1"), starts_at: new Date(BASE_START.getTime() + i * HOUR) }));
      }
      const badId = oid("e0", "65f2");
      docs.push(withInvalidUtf8(BSON.serialize({ ...baseDoc(), _id: badId, starts_at: new Date("2000-01-01T00:00:00.000Z"), title: "badTitle" }), "badTitle"));
      await database.load("flash_sale_campaigns", ...docs);
      const answer = await port();
      expect(answer.campaigns).toHaveLength(200);
      expect(answer.campaigns.map((campaign) => (campaign as { id: string }).id)).not.toContain(badId.toHexString());
    });
  });

  describe("P8: a root DBRef", () => {
    it("P8: a document shaped like a DBRef answers Nest's all-empty object", async () => {
      const bytes = BSON.serialize({ _id: oid("d1"), $ref: "x", $id: 1, market: "TH", title: "dbref", starts_at: BASE_START });
      await database.load("flash_sale_campaigns", bytes);
      const oracle = await nestList(undefined, HQ_ACCESS, [BSON.deserialize(bytes)]);
      expect(JSON.stringify(await port())).toBe(JSON.stringify(oracle.body));
      expect(oracle.body).toEqual({
        campaigns: [
          { id: "", market: "", title: "", subtitle: null, startsAt: "", endsAt: "", enabled: false, items: [], createdAt: "", updatedAt: "" },
        ],
      });
    });
  });
});
