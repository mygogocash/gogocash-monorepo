// W1 S2 op 7 parity with Nest (plan §3.2, spec B). Nest's own code is the
// oracle: its mapping is evaluated from app-open-popup.service.ts with its
// types stripped (as customer-api's spec does), its strict market parser is
// imported, and its source is pinned, so a Nest change fails here and forces a
// re-port. Every value is synthetic.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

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
  UUID,
} from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NestHttpException } from "../../../packages/workers-kernel/src/index.ts";
// Nest's own pure code, the oracle for the mapping below.
import { APP_OPEN_POPUP_DURATIONS as NEST_DURATIONS, type AppOpenPopup as NestAppOpenPopup } from "../../api/src/app-open-popup/app-open-popup.contract.ts";
import { ADMIN_CMS_MARKET_REQUIRED_MESSAGE as NEST_MESSAGE, requireAdminCmsMarket as nestRequireAdminCmsMarket } from "../../api/src/utils/strict-cms-market.ts";
import { ADMIN_CMS_MARKET_REQUIRED_MESSAGE, listAdminAppOpenPopups, requireAdminCmsMarket } from "../src/w1/app-open-popups.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const CONTROLLER_SOURCE = readFileSync(new URL("../../api/src/app-open-popup/app-open-popup-admin.controller.ts", import.meta.url), "utf8");
const SERVICE_SOURCE = readFileSync(new URL("../../api/src/app-open-popup/app-open-popup.service.ts", import.meta.url), "utf8");
const COUNTRIES_SOURCE = readFileSync(new URL("../../api/src/countries/countries.service.ts", import.meta.url), "utf8");
const MANIFEST = JSON.parse(readFileSync(new URL("../../../packages/api-contract/route-manifest.json", import.meta.url), "utf8")) as {
  routes: Record<string, unknown>[];
};

// The source text this port was written against, whitespace collapsed (P5). Pinned from Nest at lane time.
const PIN = {
  controller: "@Get() @Roles('viewer') @ApiOperation({ summary: 'The whole popup set, including disabled and expired entries, ordered.', }) list(@Query('market') market?: string): Promise<AppOpenPopupSetResponse> { return this.service.getAll(market); }",
  readThSet: "private async readThSet(): Promise<AppOpenPopup[]> { const namedTh = await this.setModel.findOne({ market: 'TH' }).lean().exec(); if (namedTh) { return this.rowsFromDoc(namedTh as { popups?: unknown }); } const legacy = await this.setModel .findOne({ key: APP_OPEN_POPUP_SET_KEY }) .lean() .exec(); return this.rowsFromDoc(legacy as { popups?: unknown } | null); }",
  readSetForAdmin: "private async readSetForAdmin(market?: string): Promise<AppOpenPopup[]> { const registered = await this.countries.listIso2Codes(); const parsed = requireAdminCmsMarket(market, registered); if (parsed.kind === 'market') { const doc = await this.setModel .findOne({ market: parsed.code }) .lean() .exec(); return this.rowsFromDoc(doc as { popups?: unknown } | null); } return this.readThSet(); }",
  getAll: "async getAll(market?: string): Promise<AppOpenPopupSetResponse> { return { popups: await this.readSetForAdmin(market) }; }",
  listIso2Codes: "async listIso2Codes(): Promise<readonly string[]> { const { countries } = await this.list(); return countries.map((country) => country.iso2); }",
  list: "async list(): Promise<{ countries: CountryView[] }> { const rows = (await this.entryModel .find() .sort({ iso2: 1 }) .lean() .exec()) as Array< CountryRecord & { updated_at?: Date; updated_by?: string } >; if (rows.length === 0) { return { countries: SEEDED_COUNTRIES.map((country) => ({ ...country })), }; } return { countries: rows.map((row) => ({ iso2: String(row.iso2), name: String(row.name), timezone: String(row.timezone), locale_ids: Array.isArray(row.locale_ids) ? row.locale_ids.filter(isCountryLocaleId) : [], payout_rails: Array.isArray(row.payout_rails) ? row.payout_rails.filter(isCountryPayoutRail) : [], fee_lane: isCountryFeeLane(row.fee_lane) ? row.fee_lane : 'USD', updated_at: row.updated_at instanceof Date ? row.updated_at : undefined, updated_by: typeof row.updated_by === 'string' ? row.updated_by : undefined, })), }; }",
};

// --- Nest's mapping, evaluated from its source (as customer-api's spec copies it) ---

function nestRowsFromDoc(source: string): (doc: { popups?: unknown } | null) => NestAppOpenPopup[] {
  const slice = (start: string, end: string, what: string) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from === -1 || to === -1) throw new Error(`app-open-popup.service.ts no longer declares ${what} as expected`);
    return source.slice(from + 1, to + end.length);
  };
  const functions = ["asTrimmedString", "asDuration", "toContract"].map((name) => slice(`\nfunction ${name}(`, "\n}\n", `function ${name}`));
  const method = slice("\n  private rowsFromDoc(", "\n  }\n", "rowsFromDoc").replace(/^ {2}private rowsFromDoc\(/, "function rowsFromDoc(");
  const code = stripTypeScriptTypes([...functions, method].join("\n"));
  return new Function("APP_OPEN_POPUP_DURATIONS", `${code}\nreturn rowsFromDoc;`)(NEST_DURATIONS);
}
const nestRows = nestRowsFromDoc(SERVICE_SOURCE);

/** Nest's answer for a TH set document: the unfiltered rows, or 500 when the driver or the mapping throws. */
function nestSetAnswer(bytes: Uint8Array): { status: number; text?: string } {
  try {
    return { status: 200, text: JSON.stringify({ popups: nestRows(BSON.deserialize(bytes)) }) };
  } catch {
    return { status: 500 };
  }
}

// --- Fixtures ----------------------------------------------------------------

/** A stored popup (snake_case, as Mongoose writes it): live, with artwork. */
function P(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    popup_id: id,
    order: 1,
    image_desktop: `https://cdn.gogocash.co/app-open-popups/${id}-desktop.webp`,
    image_mobile: `https://cdn.gogocash.co/app-open-popups/${id}-mobile.webp`,
    link: "https://app.gogocash.co/quest",
    duration: "5",
    start_date: "",
    end_forever: true,
    end_date: "",
    enabled: true,
    ...extra,
  };
}

let setSeq = 0x100;
const setId = () => new ObjectId((setSeq++).toString(16).padStart(24, "0"));
const marketSet = (market: string, popups: unknown, extra: Record<string, unknown> = {}) => ({ _id: setId(), key: market, market, popups, ...extra });

// Raw BSON, for what BSON.serialize cannot write (as customer-api's spec builds it).
const int32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeInt32LE(value);
  return out;
};
const bsonString = (content: Uint8Array | string) => Buffer.concat([int32(Buffer.from(content).length + 1), Buffer.from(content), Buffer.from([0])]);
const element = (type: number, name: Uint8Array | string, value: Uint8Array) =>
  Buffer.concat([Buffer.from([type]), Buffer.from(name), Buffer.from([0]), Buffer.from(value)]);
/** { [name]: value } as BSON.serialize writes it, without the document frame. */
function serialized(name: string, value: unknown): Buffer {
  const bytes = Buffer.from(BSON.serialize({ [name]: value }));
  return bytes.subarray(4, bytes.length - 1);
}
/** `document`'s elements followed by `elements`, so a name may repeat. */
function withElements(document: Record<string, unknown>, ...elements: Uint8Array[]): Uint8Array {
  const bytes = Buffer.from(BSON.serialize(document));
  const body = Buffer.concat([bytes.subarray(4, bytes.length - 1), ...elements]);
  return new Uint8Array(Buffer.concat([int32(body.length + 5), body, Buffer.from([0])]));
}

/** Each stored value of a popup field, as the driver hands it over (customer-api's `cases` corpus). */
const CASES: [string, unknown][] = [
  // order: Number() of every BSON type the driver can hand over.
  ...(
    [
      new Int32(2),
      new Double(2.5),
      new Double(-0),
      new Double(NaN),
      new Double(Infinity),
      Long.fromNumber(7),
      Long.fromString("9007199254740993"),
      Decimal128.fromString("2.50"),
      Decimal128.fromString("1E+3"),
      Decimal128.fromString("NaN"),
      "3",
      " 4 ",
      "abc",
      "",
      true,
      false,
      null,
      new Date(2),
      new ObjectId("000000000000000000000002"),
      new ObjectId("00000000000000000001e100"),
      new Binary(Buffer.from("42")),
      new Binary(Buffer.from("42"), 2),
      new UUID("31313131-3131-3131-3131-313131313131"),
      new Timestamp({ t: 0, i: 3 }),
      new Timestamp({ t: 1, i: 3 }),
      new Code("x"),
      new Code("x", { a: 1 }),
      new Code("x", { r: new BSONRegExp("(", "") }),
      new Code("x", { deep: [{ r: new BSONRegExp("a", "ss") }] }),
      new MinKey(),
      new MaxKey(),
      new BSONSymbol("2"),
      new BSONRegExp("a", "i"),
      new BSONRegExp("a", "s"),
      new BSONRegExp("(", ""),
      [new Int32(2)],
      ["3"],
      [],
      [[2]],
      [null],
      [1, 2],
      [true],
      [new Date(0)],
      { a: 1 },
      { valueOf: 1 },
      { toString: "x" },
      [{ toString: "x" }],
      { nested: { r: new BSONRegExp("(", "") } },
    ] as unknown[]
  ).map((order): [string, unknown] => ["order", order]),
  // typeof 'string' on the text fields.
  ...([" padded ", new BSONSymbol(" sym "), new Int32(5), null, ["x"], new Date(0), true] as unknown[]).flatMap((value): [string, unknown][] => [
    ["popup_id", value],
    ["link", value],
    ["image_desktop", value],
    ["start_date", value],
  ]),
  ["start_date", new BSONSymbol("2026-04-13")],
  // The duration allowlist.
  ...(["3", "until_close", " 3", "UNTIL_CLOSE", new BSONSymbol("until_close"), new Int32(3), null, true] as unknown[]).map(
    (value): [string, unknown] => ["duration", value],
  ),
  // !== false.
  ...([false, true, null, new Int32(0), "false", new Double(0)] as unknown[]).flatMap((value): [string, unknown][] => [
    ["enabled", value],
    ["end_forever", value],
  ]),
];

// Driver-refusal extras: each an element the bridge keeps as text or as bytes (customer-api's `extras` corpus).
const objectId = Buffer.alloc(12, 1);
const subtype2 = (size: number, inner: number, data: string) =>
  element(0x05, "bin", Buffer.concat([int32(size), Buffer.from([2]), int32(inner), Buffer.from(data)]));
const EXTRAS: [string, Uint8Array][] = [
  ["regex", serialized("other", new BSONRegExp("(", ""))],
  ["regex flags s+s", serialized("other", [{ r: new BSONRegExp("a", "ss") }])],
  ["regex in a code scope", serialized("other", new Code("x", { r: new BSONRegExp("(", "") }))],
  ["valid regex and scope", serialized("other", [new BSONRegExp("a", "i"), new Code("x", { a: 1 })])],
  ["subtype 2", serialized("other", new Binary(Buffer.from("42"), 2))],
  ["invalid UTF-8 string", element(0x02, "note", bsonString(Buffer.from([0x41, 0xff])))],
  ["invalid UTF-8 symbol", element(0x0e, "sym", bsonString(Buffer.from([0xff])))],
  ["invalid UTF-8 code", element(0x0d, "js", bsonString(Buffer.from([0xff])))],
  ["invalid UTF-8 code with scope", element(0x0f, "cws", Buffer.concat([int32(4 + 6 + 5), bsonString(Buffer.from([0xff])), BSON.serialize({})]))],
  ["invalid UTF-8 DBPointer", element(0x0c, "ptr", Buffer.concat([bsonString(Buffer.from([0xff])), objectId]))],
  ["DBPointer", element(0x0c, "ptr", Buffer.concat([bsonString("db.c"), objectId]))],
  ["invalid UTF-8 in an array", element(0x04, "list", Buffer.from(BSON.serialize({ 0: "ok" })).fill(0xff, 12, 13))],
  ["regex that compiles once decoded", element(0x0b, "re", Buffer.from([0xff, 0, 0]))],
  ["regex that does not", element(0x0b, "re", Buffer.from([0xff, 0x28, 0, 0]))],
  ["subtype 2 inner length too long", subtype2(6, 3, "ab")],
  ["subtype 2 inner length too short", subtype2(6, 1, "ab")],
  ["subtype 2 shorter than its length", element(0x05, "bin", Buffer.concat([int32(2), Buffer.from([2]), Buffer.from("ab")]))],
  ["subtype 2 in bytes", Buffer.concat([subtype2(6, 2, "ab"), element(0x10, "$w", int32(1))])],
  ["invalid UTF-8 name", element(0x10, Buffer.from([0x41, 0xff]), int32(1))],
  ["a repeated name", Buffer.concat([serialized("twice", 1), serialized("twice", 2)])],
];

// --- Harness -----------------------------------------------------------------

let database: AdminDatabase;
beforeEach(async () => {
  database = await adminDatabase();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
}, 60_000);
afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

/** The Worker's answer for the set in the database, as the admin read serves it for the blank market. */
async function workerAnswer(): Promise<{ status: number; text?: string }> {
  try {
    return { status: 200, text: JSON.stringify(await listAdminAppOpenPopups(database.sql, undefined)) };
  } catch (error) {
    return { status: error instanceof NestHttpException ? error.getStatus() : 500 };
  }
}

/** Loads `document` as the only popup set, then checks the Worker answers what Nest answers for the same bytes. */
async function expectNestSet(label: unknown, document: Record<string, unknown> | Uint8Array): Promise<number> {
  await database.db.exec("DELETE FROM app_config.app_open_popup_sets");
  await database.load("app_open_popup_sets", document);
  const bytes = document instanceof Uint8Array ? document : BSON.serialize(document);
  const expected = nestSetAnswer(bytes);
  const actual = await workerAnswer();
  expect([label, actual]).toEqual([label, expected]);
  return expected.status;
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();
/** The source from `start` through `end` (inclusive), or a throw when either is gone. */
function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  if (from === -1) throw new Error(`Nest's source no longer has ${start}`);
  const to = source.indexOf(end, from);
  if (to === -1) throw new Error(`Nest's source no longer ends ${start} with ${end}`);
  return source.slice(from, to + end.length);
}

// --- P1 and P2: Nest's mapping over the driver's values ----------------------

describe("parity with Nest's rowsFromDoc over the driver's values (P1, P2)", () => {
  it("P1: answers what Nest answers for each stored value at index 0 and at index 1, unfiltered", async () => {
    for (const position of [0, 1]) {
      let compared = 0;
      for (const [name, value] of CASES) {
        const popup = P(`p-${compared}`, {
          [name]: value,
          // A live end for end_forever: false, and a weird image_desktop alone decides nothing.
          end_date: "2026-04-14",
          ...(name === "image_desktop" ? { image_mobile: "" } : {}),
        });
        const before = position === 0 ? [] : [P("first", { order: 5 })];
        await expectNestSet([position, name, value], marketSet("TH", [...before, popup, P("second", { order: 2 })]));
        compared += 1;
      }
      expect(compared).toBe(CASES.length);
    }
  });

  it("P1: answers what Nest answers for non-document entries and their positions", async () => {
    await expectNestSet("non-documents", marketSet("TH", [new Int32(5), "str", [1], true, new Decimal128("1"), { image_mobile: "m.webp" }]));
  });

  it("P2: answers what Nest answers for each driver-refusal extra of the set, as text or as bytes", async () => {
    for (const [label, bytes] of EXTRAS) {
      await expectNestSet(label, withElements(marketSet("TH", [P("ok")]), bytes));
    }
  });

  it("P2: answers what Nest answers for an invalid UTF-8 byte inside popups (a 500 on both)", async () => {
    const invalid = Buffer.from(BSON.serialize(marketSet("TH", [P("ok"), { note: "zz" }])));
    invalid[invalid.indexOf(Buffer.from("zz"))] = 0xff;
    expect(await expectNestSet("invalid UTF-8 in popups", new Uint8Array(invalid))).toBe(500);
  });
});

// --- P3 and P4: the strict market parser -------------------------------------

/** The value a call returns, or the status and message of the error it throws. */
function settle(run: () => unknown): unknown {
  try {
    return run();
  } catch (error) {
    return { thrown: (error as Error).message, status: (error as { getStatus(): number }).getStatus() };
  }
}

describe("requireAdminCmsMarket against Nest's (P3, P4)", () => {
  it("P3: returns the same object, or throws Nest's 400 message, for every input and registry", () => {
    const inputs = [undefined, "", "  ", "th", "TH", " vn ", "vn", "ZZ", "THA", "T", "VN,VN", "sg", "kr", "Thé", "1A", " TH ", "\u0000TH", "ß"];
    const registries: (readonly string[] | undefined)[] = [undefined, ["VN"], [], ["KR", "TH"], ["SS"]];
    let refusals = 0;
    for (const input of inputs) {
      for (const registry of registries) {
        const worker = settle(() => requireAdminCmsMarket(input, registry));
        const nest = settle(() => nestRequireAdminCmsMarket(input, registry));
        expect([input, registry, worker]).toEqual([input, registry, nest]);
        if (typeof nest === "object" && nest !== null && "thrown" in nest) {
          expect([input, registry, (nest as { thrown: string; status: number }).status]).toEqual([input, registry, 400]);
          refusals += 1;
        }
      }
    }
    expect(refusals).toBeGreaterThan(0);
  });

  it("P4: the refusal message is Nest's exported constant", () => {
    expect(ADMIN_CMS_MARKET_REQUIRED_MESSAGE).toBe(NEST_MESSAGE);
  });
});

// --- P5: the drift pins -------------------------------------------------------

describe("Nest's source is the one this port was written against (P5)", () => {
  it("P5(i): the controller's list() is a viewer read that passes the market through and nothing else", () => {
    const block = collapse(between(CONTROLLER_SOURCE, "@Get()", "return this.service.getAll(market);\n  }"));
    expect(block).toBe(PIN.controller);
    expect(block).toContain("@Roles('viewer')");
    expect(block).toContain("return this.service.getAll(market);");
    for (const forbidden of ["resolveAccess", "RequirePermission", "@Req", "UseGuards"]) expect(block).not.toContain(forbidden);
  });

  it("P5(ii): getAll, readSetForAdmin and readThSet are as this port reads them", () => {
    expect(collapse(between(SERVICE_SOURCE, "async getAll(market?: string)", "return { popups: await this.readSetForAdmin(market) };\n  }"))).toBe(PIN.getAll);
    expect(collapse(between(SERVICE_SOURCE, "private async readSetForAdmin(", "return this.readThSet();\n  }"))).toBe(PIN.readSetForAdmin);
    expect(collapse(between(SERVICE_SOURCE, "private async readThSet()", "return this.rowsFromDoc(legacy as { popups?: unknown } | null);\n  }"))).toBe(PIN.readThSet);
  });

  it("P5(iii): the registry, listIso2Codes and list, is as this port reads it", () => {
    expect(collapse(between(COUNTRIES_SOURCE, "async listIso2Codes()", "return countries.map((country) => country.iso2);\n  }"))).toBe(PIN.listIso2Codes);
    expect(collapse(between(COUNTRIES_SOURCE, "async list(): Promise<{ countries: CountryView[] }> {", "      })),\n    };\n  }"))).toBe(PIN.list);
  });
});

// --- P6 and P7: the manifest row and the module's imports ---------------------

describe("the manifest row and the module's imports (P6, P7)", () => {
  it("P6: the row for GET /admin/app-open-popups is role-gated to viewer, with no admin permission and no MCP read", () => {
    const row = MANIFEST.routes.find((route) => route.op === "GET /admin/app-open-popups") as Record<string, unknown>;
    const admin = row.admin as Record<string, unknown>;
    expect(row.registration_index).toBe(279);
    expect(row.guards).toEqual(["AuthAdminGuard", "RolesGuard"]);
    expect(row.roles).toEqual(["viewer"]);
    expect(row.maintenance).toBe("allow");
    expect(row.query).toEqual([{ key: "market", type: "String", pipes: [] }]);
    expect(admin.permissions).toEqual([]);
    expect(admin.mcp_read).toBe(false);
    expect(admin.write_operation).toBe(false);
  });

  it("P7: the op-7 module's code imports and calls nothing from the kernel's geo-scope helpers", () => {
    // Comments may name the helpers they leave out (the module's header says so); the code may not.
    const source = readFileSync(new URL("../src/w1/app-open-popups.ts", import.meta.url), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const name of ["clampRequestedMarket", "assertInScope", "resolveAccess"]) expect(code).not.toContain(name);
  });
});
