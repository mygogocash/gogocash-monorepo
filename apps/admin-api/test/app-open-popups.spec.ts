// W1 S2 op 7, GET /admin/app-open-popups on the admin Worker (plan §3.1, spec
// A). Direct calls to listAdminAppOpenPopups, then HTTP and pipeline cases
// through createAdminApp with the op's own route. The read model is PGlite,
// loaded the way the sync bridge loads it. Expected bodies are Nest's: the
// §2.6 sample for the std seed, and Nest's evaluated rowsFromDoc for odd.
import { readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";

import { BSON, BSONRegExp, BSONSymbol, Binary, Code, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NestHttpException } from "../../../packages/workers-kernel/src/index.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";
// Nest's own constant and duration list: the oracles below.
import { APP_OPEN_POPUP_DURATIONS as NEST_DURATIONS, type AppOpenPopup as NestAppOpenPopup } from "../../api/src/app-open-popup/app-open-popup.contract.ts";
import { adminAppOpenPopupsRoute, listAdminAppOpenPopups } from "../src/w1/app-open-popups.ts";
import { bearer, callAdmin, SESSION_AND_MAINTENANCE_ENV } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const NOW = "2026-10-01T03:04:05.678Z";
const NOW_MS = Date.parse(NOW);
const VIEWER = "64f0c0ffee0000000000a001";
const ADMIN_ORIGIN = "https://admin.gogocash.co";
const CLOCK = JSON.stringify(NOW);
const etagOf = createRequire(import.meta.url)("etag") as (entity: Buffer, options?: { weak?: boolean }) => string;

// --- Fixtures -----------------------------------------------------------------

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
const legacy = (popups: unknown, extra: Record<string, unknown> = {}) => ({ _id: setId(), key: "default", popups, ...extra });
const marketSet = (market: string, popups: unknown, extra: Record<string, unknown> = {}) => ({ _id: setId(), key: market, market, popups, ...extra });

/** A useradmins row as Mongoose writes one: session_version 0 unless given; `fields` (role, scope) as given. */
const admin = (id: string, fields: Record<string, unknown> = {}) => ({
  _id: new ObjectId(id),
  email: `admin-${id}@example.test`,
  password: "synthetic-not-a-hash",
  username: `admin-${id}`,
  session_version: new Int32(0),
  ...fields,
});

/** The std seed: a legacy set, the named TH set and a named VN set. */
const STD_SETS = () => [
  legacy([P("legacy-a", { order: 1 }), P("legacy-b", { order: 2 })]),
  marketSet("TH", [
    P("th-c", { order: 3 }),
    P("th-a", { order: 1 }),
    P("th-off", { order: 2, enabled: false }),
    P("th-b", { order: 2 }),
    P("th-ended", { order: 4, end_forever: false, end_date: "2020-01-01" }),
    P("th-noart", { order: 5, image_desktop: "", image_mobile: "" }),
    P("th-future", { order: 6, start_date: "2099-01-01" }),
  ]),
  marketSet("VN", [P("vn-1")]),
];

/** Nest's answer for the std seed: the §2.6 sample, byte for byte (sorted, the tie th-off before th-b, uncapped). */
const STD_BODY =
  '{"popups":[{"id":"th-a","order":1,"imageDesktop":"https://cdn.gogocash.co/app-open-popups/th-a-desktop.webp","imageMobile":"https://cdn.gogocash.co/app-open-popups/th-a-mobile.webp","link":"https://app.gogocash.co/quest","duration":"5","startDate":"","endForever":true,"endDate":"","enabled":true},' +
  '{"id":"th-off","order":2,"imageDesktop":"https://cdn.gogocash.co/app-open-popups/th-off-desktop.webp","imageMobile":"https://cdn.gogocash.co/app-open-popups/th-off-mobile.webp","link":"https://app.gogocash.co/quest","duration":"5","startDate":"","endForever":true,"endDate":"","enabled":false},' +
  '{"id":"th-b","order":2,"imageDesktop":"https://cdn.gogocash.co/app-open-popups/th-b-desktop.webp","imageMobile":"https://cdn.gogocash.co/app-open-popups/th-b-mobile.webp","link":"https://app.gogocash.co/quest","duration":"5","startDate":"","endForever":true,"endDate":"","enabled":true},' +
  '{"id":"th-c","order":3,"imageDesktop":"https://cdn.gogocash.co/app-open-popups/th-c-desktop.webp","imageMobile":"https://cdn.gogocash.co/app-open-popups/th-c-mobile.webp","link":"https://app.gogocash.co/quest","duration":"5","startDate":"","endForever":true,"endDate":"","enabled":true},' +
  '{"id":"th-ended","order":4,"imageDesktop":"https://cdn.gogocash.co/app-open-popups/th-ended-desktop.webp","imageMobile":"https://cdn.gogocash.co/app-open-popups/th-ended-mobile.webp","link":"https://app.gogocash.co/quest","duration":"5","startDate":"","endForever":false,"endDate":"2020-01-01","enabled":true},' +
  '{"id":"th-noart","order":5,"imageDesktop":"","imageMobile":"","link":"https://app.gogocash.co/quest","duration":"5","startDate":"","endForever":true,"endDate":"","enabled":true},' +
  '{"id":"th-future","order":6,"imageDesktop":"https://cdn.gogocash.co/app-open-popups/th-future-desktop.webp","imageMobile":"https://cdn.gogocash.co/app-open-popups/th-future-mobile.webp","link":"https://app.gogocash.co/quest","duration":"5","startDate":"2099-01-01","endForever":true,"endDate":"","enabled":true}]}';
const VN_1_WIRE =
  '{"id":"vn-1","order":1,"imageDesktop":"https://cdn.gogocash.co/app-open-popups/vn-1-desktop.webp","imageMobile":"https://cdn.gogocash.co/app-open-popups/vn-1-mobile.webp","link":"https://app.gogocash.co/quest","duration":"5","startDate":"","endForever":true,"endDate":"","enabled":true}';
const VN_BODY = `{"popups":[${VN_1_WIRE}]}`;

const envelope = (status: number, message: string, path: string) =>
  `{"statusCode":${status},"message":"${message}","timestamp":${CLOCK},"path":"${path}"}`;
const BAD_MARKET = "market must be TH or a registered country";
const ADMIN_FORBIDDEN = "You don't have permission for this action. Ask an administrator if you need access.";
const UNAVAILABLE = "Admin session verification is temporarily unavailable.";

// --- Nest's mapping, the oracle for the odd seed (as customer-api's spec copies it) ---

const SERVICE = new URL("../../api/src/app-open-popup/app-open-popup.service.ts", import.meta.url);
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
const nestRows = nestRowsFromDoc(readFileSync(SERVICE, "utf8"));

// --- Raw BSON, for what BSON.serialize cannot write (as customer-api's spec builds it) ---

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

/** A client whose reads of one table fail. */
const failing = (table: string, database: AdminDatabase): SqlClient => ({
  query: (text, params) => (text.includes(table) ? Promise.reject(new Error(`${table} down`)) : database.sql.query(text, params)),
});

// --- Harness ------------------------------------------------------------------

let database: AdminDatabase;
beforeEach(async () => {
  database = await adminDatabase();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
}, 60_000);
afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

async function seedStd() {
  await database.load("app_open_popup_sets", ...STD_SETS());
}
async function clearSets() {
  await database.db.exec("DELETE FROM app_config.app_open_popup_sets");
}
async function clearCountries() {
  await database.db.exec("DELETE FROM app_config.countries");
}
/** A viewer row (no scope), the bridge's last group applied just now. */
async function seedViewer(fields: Record<string, unknown> = { role: "viewer" }) {
  await database.load("useradmins", admin(VIEWER, fields));
  await database.bridgeGroup();
}

/** The body as JSON text of a direct call that is served. */
async function served(market?: string): Promise<string> {
  return JSON.stringify(await listAdminAppOpenPopups(database.sql, market));
}

/** The status and message of a direct call that refuses: 500 for any error that is not a Nest exception. */
async function refusal(run: () => Promise<unknown>): Promise<{ status: number; message?: string }> {
  try {
    await run();
  } catch (error) {
    if (error instanceof NestHttpException) return { status: error.getStatus(), message: error.message };
    return { status: 500 };
  }
  throw new Error("expected a refusal, got a served body");
}

/** The status of a direct call: 200 when it serves, else the refusal's status (500 for any other error). */
async function statusOf(run: () => Promise<unknown>): Promise<number> {
  try {
    await run();
    return 200;
  } catch (error) {
    return error instanceof NestHttpException ? error.getStatus() : 500;
  }
}

const idsOf = (text: string) => (JSON.parse(text).popups as { id: string }[]).map((popup) => popup.id);

/** A request as the viewer, with the given path, method, headers and settings. */
function viewerCall(path: string, init: { method?: string; headers?: Record<string, string> } = {}, env?: Readonly<Record<string, string>>) {
  return callAdmin({
    routes: [adminAppOpenPopupsRoute],
    sql: database.sql,
    nowMs: NOW_MS,
    path,
    init: { method: init.method, headers: { ...bearer({ sub: VIEWER, role: "viewer" }, NOW_MS), ...init.headers } },
    env,
  });
}

/** The statements that read a popup set or the country registry. */
function popupReads(): string[] {
  return database.sql.statements.filter((text) => /app_open_popup_sets|app_config\.countries/.test(text));
}

// --- Body and order (direct calls) --------------------------------------------

describe("body and order (direct calls)", () => {
  it("U-B1: serves the std seed as Nest's sorted, uncapped list, with the stable tie", async () => {
    await seedStd();
    expect(await served()).toBe(STD_BODY);
    expect(Buffer.byteLength(STD_BODY)).toBe(1967);
  });

  it("U-B2: serves the named VN set for market VN", async () => {
    await seedStd();
    expect(await served("VN")).toBe(VN_BODY);
  });

  it("U-B3: answers an empty list for an empty table, and 400 for an unregistered market", async () => {
    expect(await served()).toBe('{"popups":[]}');
    expect(await served("TH")).toBe('{"popups":[]}');
    expect(await served("VN")).toBe('{"popups":[]}');
    expect(await refusal(() => listAdminAppOpenPopups(database.sql, "ZZ"))).toEqual({ status: 400, message: BAD_MARKET });
  });

  it("U-B4: sorts the odd seed as Nest does, text for text (every value shape the driver gives)", async () => {
    const odd = marketSet("TH", [
      new Int32(5),
      "str",
      { image_mobile: " m.webp " },
      { popup_id: null, order: null, image_desktop: "d.webp", image_mobile: null, link: null, duration: null, start_date: null, end_forever: null, end_date: null, enabled: null },
      { popup_id: " padded ", order: "2", duration: "3" },
      { order: new Double(2.5), duration: "until_close" },
      { order: 0 },
      { order: -1 },
      { order: "abc" },
      { order: true },
      { duration: "UNTIL_CLOSE", enabled: 0, end_forever: "false" },
      { order: Long.fromNumber(7) },
      { order: Decimal128.fromString("1.5") },
      new BSONSymbol("sym"),
    ]);
    await database.load("app_open_popup_sets", odd);
    const text = await served();
    expect(text).toBe(JSON.stringify({ popups: nestRows(BSON.deserialize(BSON.serialize(odd))) }));
    expect(Buffer.byteLength(text)).toBe(2090);
    const sequence = (JSON.parse(text).popups as { id: string; order: number }[]).map((popup) => [popup.id, popup.order]);
    expect(sequence).toEqual([
      ["pop-1", 1],
      ["pop-10", 1],
      ["pop-13", 1.5],
      ["pop-2", 2],
      ["padded", 2],
      ["pop-6", 2.5],
      ["pop-3", 3],
      ["pop-4", 4],
      ["pop-7", 7],
      ["pop-12", 7],
      ["pop-8", 8],
      ["pop-9", 9],
      ["pop-11", 11],
      ["pop-14", 14],
    ]);
  });

  it("U-B5: a null popup entry is a 500, not a skipped entry", async () => {
    await database.load("app_open_popup_sets", marketSet("TH", [P("ok"), null]));
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, undefined))).status).toBe(500);
  });

  it("U-B6: reads only the chosen branch: VN throws on its null entry, and the default reads the legacy set", async () => {
    await database.load("app_open_popup_sets", marketSet("VN", [P("ok"), null]), legacy([P("l")]));
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, "VN"))).status).toBe(500);
    expect(idsOf(await served())).toEqual(["l"]);
  });

  it("U-B7: answers an empty list for every non-array popups value", async () => {
    const values: { label: string; set: Record<string, unknown> }[] = [
      { label: "a string", set: marketSet("TH", "str") },
      { label: "an object", set: marketSet("TH", { popup_id: "x" }) },
      { label: "an Int32", set: marketSet("TH", new Int32(3)) },
      { label: "null", set: marketSet("TH", null) },
      { label: "missing", set: { _id: setId(), key: "TH", market: "TH" } },
      { label: "an empty array", set: marketSet("TH", []) },
    ];
    for (const { label, set } of values) {
      await clearSets();
      await database.load("app_open_popup_sets", set);
      expect([label, await served()]).toEqual([label, '{"popups":[]}']);
    }
  });

  it("U-B8: returns every entry, ascending by order, with no cap", async () => {
    await database.load("app_open_popup_sets", marketSet("TH", [5, 4, 3, 2, 1].map((order) => P(`p${order}`, { order }))));
    expect(idsOf(await served())).toEqual(["p1", "p2", "p3", "p4", "p5"]);
  });
});

// --- Market branch and the legacy set (direct calls) ---------------------------

describe("market branch and the legacy set (direct calls)", () => {
  const seedBranches = async (withTh = true) => {
    await database.load(
      "app_open_popup_sets",
      legacy([P("legacy-th")]),
      ...(withTh ? [marketSet("TH", [P("named-th")])] : []),
      marketSet("VN", [P("vn")]),
    );
  };

  it("U-M1: a blank, TH or lower-case TH market reads the named TH set", async () => {
    await seedBranches();
    for (const market of [undefined, "", "  ", "TH", "th", " th ", " TH "]) {
      expect([market, idsOf(await served(market))]).toEqual([market, ["named-th"]]);
    }
  });

  it("U-M2: without the named TH set, the default reads the legacy set", async () => {
    await seedBranches(false);
    expect(idsOf(await served())).toEqual(["legacy-th"]);
  });

  it("U-M3: an empty named TH set wins over the legacy set", async () => {
    await clearSets();
    await database.load("app_open_popup_sets", legacy([P("legacy-th")]), { _id: setId(), key: "TH", market: "TH" }, marketSet("VN", [P("vn")]));
    expect(await served()).toBe('{"popups":[]}');
  });

  it("U-M4: a VN market in any case or padding reads the VN set", async () => {
    await seedBranches();
    for (const market of ["VN", "vn", " vn "]) expect(idsOf(await served(market))).toEqual(["vn"]);
  });

  it("U-M5: a registered market with no set answers empty, with no Thai fallback", async () => {
    await seedBranches();
    for (const market of ["PH", "SG", "LA"]) expect(await served(market)).toBe('{"popups":[]}');
  });

  it("U-M6: anything that is not a registered ISO-2 code is a 400", async () => {
    await seedBranches();
    for (const market of ["ZZ", "THA", "T", "1A", "VN,VN", "VN,", "\u0000TH", "ท", "US"]) {
      expect([market, await refusal(() => listAdminAppOpenPopups(database.sql, market))]).toEqual([
        market,
        { status: 400, message: BAD_MARKET },
      ]);
    }
  });

  it("U-M7: the legacy lookup has no market filter, so a legacy set tagged VN serves TH and VN alike", async () => {
    await database.load("app_open_popup_sets", { _id: setId(), key: "default", market: "VN", popups: [P("legacy-vn")] });
    expect(idsOf(await served())).toEqual(["legacy-vn"]);
    expect(idsOf(await served("VN"))).toEqual(["legacy-vn"]);
  });
});

// --- Registry: list(), failing loud (direct calls) -----------------------------

describe("registry: list() fails loud, with no seed fallback (direct calls)", () => {
  beforeEach(async () => {
    await seedStd();
  });

  it("U-R1: the compiled seed codes register only while the table is empty", async () => {
    expect(idsOf(await served("VN"))).toEqual(["vn-1"]);
    for (const market of ["US", "KR"]) expect(await refusal(() => listAdminAppOpenPopups(database.sql, market))).toEqual({ status: 400, message: BAD_MARKET });
  });

  it("U-R2: a non-empty registry is the only list: TH is refused when absent, and KR is served", async () => {
    await clearCountries();
    await database.load(
      "countries",
      { _id: setId(), iso2: "KR", name: "Korea", timezone: "Asia/Seoul" },
      { _id: setId(), iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" },
    );
    await database.load("app_open_popup_sets", marketSet("KR", [P("kr")]));
    expect(idsOf(await served("KR"))).toEqual(["kr"]);
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, "TH"))).status).toBe(400);
    // A blank market is TH whatever the registry holds: the sorted TH set of the std seed.
    expect(idsOf(await served())).toEqual(["th-a", "th-off", "th-b", "th-c", "th-ended", "th-noart", "th-future"]);
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, "PH"))).status).toBe(400);
  });

  it("U-R3: a symbol iso2 is promoted and read as its text", async () => {
    await clearCountries();
    await database.load("countries", { _id: setId(), iso2: new BSONSymbol("VN"), name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" }, { _id: setId(), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok" });
    expect(idsOf(await served("VN"))).toEqual(["vn-1"]);
  });

  it("U-R4: an explicit null or a missing iso2 never registers, so 'null' and 'undefined' are refused", async () => {
    await clearCountries();
    await database.load(
      "countries",
      { _id: setId(), iso2: null, name: "Nowhere", timezone: "Asia/Bangkok" },
      { _id: setId(), name: "Missing", timezone: "Asia/Bangkok" },
      { _id: setId(), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok" },
    );
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, "VN"))).status).toBe(400);
  });

  it("U-R5: a BOM kept in an iso2 held as a Binary leaves the code unregistered", async () => {
    await clearCountries();
    await database.load(
      "countries",
      { _id: setId(), iso2: new Binary(Buffer.from([0xef, 0xbb, 0xbf, 0x56, 0x4e])), name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" },
      { _id: setId(), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok" },
    );
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, "VN"))).status).toBe(400);
  });

  it("U-R6: an unreadable registry is a 500 for every market, because it is read before validation", async () => {
    const down = failing("app_config.countries", database);
    for (const market of [undefined, "VN", "ZZ"]) {
      expect([market, (await refusal(() => listAdminAppOpenPopups(down, market))).status]).toEqual([market, 500]);
    }
  });

  it("U-R7: each registry row list() refuses is a 500, where the public read keeps the seed", async () => {
    const korea = { _id: setId(), iso2: "KR", name: "Korea", timezone: "Asia/Seoul" };
    const registries: (Record<string, unknown> | Uint8Array)[][] = [
      [{ ...korea, locale_ids: [new BSONRegExp("(", "")] }],
      [{ ...korea, timezone: { toString: "x" } }],
      [korea, { _id: setId(), iso2: "LA", name: ["n", { toString: 1 }], timezone: "Asia/Vientiane" }],
      [withElements(korea, element(0x02, "note", bsonString(Buffer.from([0xff]))))],
    ];
    for (const registry of registries) {
      await clearCountries();
      await database.load("countries", ...registry);
      expect((await refusal(() => listAdminAppOpenPopups(database.sql, undefined))).status).toBe(500);
    }
  });

  it("U-R8: a repeated iso2 whose last occurrence is not a string is a 500 (gap D3)", async () => {
    await clearCountries();
    await database.load("countries", withElements({ _id: setId(), iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" }, serialized("iso2", new Int32(5))));
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, "VN"))).status).toBe(500);
  });

  it("U-R9: the code is compared as written: a lower-case registered 'vn' does not register 'VN'", async () => {
    await clearCountries();
    await database.load("countries", { _id: setId(), iso2: "vn", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" });
    for (const market of ["VN", "vn"]) expect((await refusal(() => listAdminAppOpenPopups(database.sql, market))).status).toBe(400);
  });
});

// --- Mongo equality, natural order, failures (direct calls) --------------------

describe("Mongo equality, natural order and failures (direct calls)", () => {
  it("U-E1: a market matches a string in an array, a symbol, or a symbol in an array, never a nested array", async () => {
    await database.load(
      "app_open_popup_sets",
      { _id: setId(), key: "K-VN", market: ["x", "VN"], popups: [P("vn-array")] },
      { _id: setId(), key: "K-LA", market: new BSONSymbol("LA"), popups: [P("la-symbol")] },
      { _id: setId(), key: "K-MY", market: ["x", new BSONSymbol("MY")], popups: [P("my-array")] },
      { _id: setId(), key: "K-PH", market: [["PH"]], popups: [P("ph-nested")] },
    );
    expect(idsOf(await served("VN"))).toEqual(["vn-array"]);
    expect(idsOf(await served("LA"))).toEqual(["la-symbol"]);
    expect(idsOf(await served("MY"))).toEqual(["my-array"]);
    expect(await served("PH")).toBe('{"popups":[]}');
  });

  it("U-E2: a legacy key that is a symbol, or an array holding one, matches as the legacy set", async () => {
    await database.load("app_open_popup_sets", { _id: setId(), key: new BSONSymbol("default"), popups: [P("legacy-sym")] });
    expect(idsOf(await served())).toEqual(["legacy-sym"]);
    await clearSets();
    await database.load("app_open_popup_sets", { _id: setId(), key: ["x", new BSONSymbol("default")], popups: [P("legacy-arr")] });
    expect(idsOf(await served())).toEqual(["legacy-arr"]);
  });

  it("U-E3: the same shapes kept as bytes, with an extra $weird element, read the same", async () => {
    await database.load(
      "app_open_popup_sets",
      withElements({ _id: setId(), key: "K-VN", market: ["x", "VN"], popups: [P("vn-array")] }, serialized("$weird", 1)),
      withElements({ _id: setId(), key: "K-LA", market: new BSONSymbol("LA"), popups: [P("la-symbol")] }, serialized("$weird", 1)),
      withElements({ _id: setId(), key: "K-MY", market: ["x", new BSONSymbol("MY")], popups: [P("my-array")] }, serialized("$weird", 1)),
      withElements({ _id: setId(), key: "K-PH", market: [["PH"]], popups: [P("ph-nested")] }, serialized("$weird", 1)),
    );
    expect(idsOf(await served("VN"))).toEqual(["vn-array"]);
    expect(idsOf(await served("LA"))).toEqual(["la-symbol"]);
    expect(idsOf(await served("MY"))).toEqual(["my-array"]);
    expect(await served("PH")).toBe('{"popups":[]}');
    await clearSets();
    await database.load("app_open_popup_sets", withElements({ _id: setId(), key: new BSONSymbol("default"), popups: [P("legacy-sym")] }, serialized("$weird", 1)));
    expect(idsOf(await served())).toEqual(["legacy-sym"]);
  });

  it("U-E4: a repeated market matches when every occurrence matches, and not when none does", async () => {
    await database.load(
      "app_open_popup_sets",
      withElements({ _id: setId(), key: "K1", market: "VN", popups: [P("vn-twice")] }, serialized("market", "VN")),
      withElements({ _id: setId(), key: "K2", market: "LA", popups: [P("la-twice")] }, serialized("market", "LA")),
    );
    expect(idsOf(await served("VN"))).toEqual(["vn-twice"]);
    expect(idsOf(await served("LA"))).toEqual(["la-twice"]);
    expect(await served("PH")).toBe('{"popups":[]}');
    await clearSets();
    await database.load("app_open_popup_sets", withElements({ _id: setId(), key: "K2", market: "LA", popups: [P("la-twice")] }, serialized("market", "LA")));
    expect(await served("VN")).toBe('{"popups":[]}');
  });

  it("U-E5: with duplicate matches the lowest id wins, whatever the load order (D2)", async () => {
    const high = new ObjectId("64f0c0ffee00000000000ff2");
    const low = new ObjectId("64f0c0ffee00000000000ff1");
    await database.load(
      "app_open_popup_sets",
      { _id: high, key: "VN-high", market: "VN", popups: [P("vn-high")] },
      { _id: low, key: "VN-low", market: "VN", popups: [P("vn-low")] },
      { _id: new ObjectId("64f0c0ffee00000000000fb2"), key: "default", popups: [P("legacy-high")] },
      { _id: new ObjectId("64f0c0ffee00000000000fb1"), key: "default", popups: [P("legacy-low")] },
    );
    expect(idsOf(await served("VN"))).toEqual(["vn-low"]);
    expect(idsOf(await served())).toEqual(["legacy-low"]);
  });

  it("U-E6: a repeated market where only some occurrences match is a 500 (gap)", async () => {
    await database.load("app_open_popup_sets", withElements({ _id: setId(), key: "K3", market: "VN", popups: [P("vn-mixed")] }, serialized("market", "LA")));
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, "VN"))).status).toBe(500);
  });

  it("U-F1: a failed set read is a 500 for a served market, and a refused market never reads the sets", async () => {
    const down = failing("app_open_popup_sets", database);
    expect((await refusal(() => listAdminAppOpenPopups(down, "VN"))).status).toBe(500);
    expect((await refusal(() => listAdminAppOpenPopups(down, undefined))).status).toBe(500);
    expect(await refusal(() => listAdminAppOpenPopups(down, "ZZ"))).toEqual({ status: 400, message: BAD_MARKET });
  });

  it("U-F2: the driver-refusal corpus as the TH set's extras answers as Nest's findOne does (BSON.deserialize throws: 500)", async () => {
    const objectId = Buffer.alloc(12, 1);
    const subtype2 = (size: number, inner: number, data: string) =>
      element(0x05, "bin", Buffer.concat([int32(size), Buffer.from([2]), int32(inner), Buffer.from(data)]));
    const corpus: [string, Uint8Array][] = [
      ["regex", serialized("other", new BSONRegExp("(", ""))],
      ["regex flags s+s", serialized("other", [{ r: new BSONRegExp("a", "ss") }])],
      ["regex in a code scope", serialized("other", new Code("x", { r: new BSONRegExp("(", "") }))],
      ["valid regex and scope", serialized("other", [new BSONRegExp("a", "i"), new Code("x", { a: 1 })])],
      ["subtype 2", serialized("other", new Binary(Buffer.from("42"), 2))],
      ["invalid UTF-8 string", element(0x02, "note", bsonString(Buffer.from([0x41, 0xff])))],
      ["invalid UTF-8 symbol", element(0x0e, "sym", bsonString(Buffer.from([0xff])))],
      ["invalid UTF-8 code", element(0x0d, "js", bsonString(Buffer.from([0xff])))],
      ["invalid UTF-8 DBPointer", element(0x0c, "ptr", Buffer.concat([bsonString(Buffer.from([0xff])), objectId]))],
      ["DBPointer", element(0x0c, "ptr", Buffer.concat([bsonString("db.c"), objectId]))],
      ["regex that does not compile", element(0x0b, "re", Buffer.from([0xff, 0x28, 0, 0]))],
      ["subtype 2 inner length too long", subtype2(6, 3, "ab")],
      ["subtype 2 in bytes", Buffer.concat([subtype2(6, 2, "ab"), element(0x10, "$w", int32(1))])],
      ["invalid UTF-8 name", element(0x10, Buffer.from([0x41, 0xff]), int32(1))],
      ["a repeated name", Buffer.concat([serialized("twice", 1), serialized("twice", 2)])],
    ];
    const nestStatus = (bytes: Uint8Array) => {
      try {
        BSON.deserialize(bytes);
        return 200;
      } catch {
        return 500;
      }
    };
    for (const [label, bytes] of corpus) {
      await clearSets();
      await database.load("app_open_popup_sets", withElements(marketSet("TH", [P("ok")]), bytes));
      const worker = await statusOf(() => listAdminAppOpenPopups(database.sql, undefined));
      expect([label, worker]).toEqual([label, nestStatus(withElements(marketSet("TH", [P("ok")]), bytes))]);
    }
  });

  it("U-F3: a popup entry the bridge keeps as bytes ({ $weird: 1 }) is a 500 (gap)", async () => {
    await database.load("app_open_popup_sets", marketSet("TH", [{ $weird: 1 }]));
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, undefined))).status).toBe(500);
  });

  it("U-F4: a repeated popups name answers its last occurrence, unless that one holds entries (gap)", async () => {
    for (const value of ["str", [], null, new Int32(1)]) {
      await clearSets();
      await database.load("app_open_popup_sets", withElements(marketSet("TH", [P("first")]), serialized("popups", value)));
      expect(await served()).toBe('{"popups":[]}');
    }
    await clearSets();
    await database.load("app_open_popup_sets", withElements(marketSet("TH", [P("first")]), serialized("popups", [P("last")])));
    expect((await refusal(() => listAdminAppOpenPopups(database.sql, undefined))).status).toBe(500);
  });
});

// --- HTTP, through the admin app (viewer web token, the std seed) --------------

describe("HTTP through the admin app", () => {
  beforeEach(async () => {
    await seedStd();
    await seedViewer();
  });

  it("U-H1: serves the body with Express's headers, the weak ETag, and no Cache-Control or X-Powered-By", async () => {
    const response = await viewerCall("/admin/app-open-popups");
    expect(response.status).toBe(200);
    expect(response.text).toBe(STD_BODY);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(STD_BODY)));
    expect(response.headers.get("etag")).toBe(etagOf(Buffer.from(STD_BODY), { weak: true }));
    expect(response.headers.get("cache-control")).toBeNull();
    expect(response.headers.get("x-powered-by")).toBeNull();
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("U-H2: a trailing slash and an upper-case path serve the same bytes; a doubled slash is a 404 envelope", async () => {
    expect((await viewerCall("/admin/app-open-popups/")).text).toBe(STD_BODY);
    expect((await viewerCall("/ADMIN/APP-OPEN-POPUPS")).text).toBe(STD_BODY);
    const missing = await viewerCall("/admin/app-open-popups//");
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.text).statusCode).toBe(404);
  });

  it("U-H3: HEAD answers the GET's status and headers, with an empty body", async () => {
    const response = await viewerCall("/admin/app-open-popups", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.text).toBe("");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(STD_BODY)));
    expect(response.headers.get("etag")).toBe(etagOf(Buffer.from(STD_BODY), { weak: true }));
  });

  it("U-H4: a matching If-None-Match answers 304 with the ETag only", async () => {
    const etag = etagOf(Buffer.from(STD_BODY), { weak: true });
    const response = await viewerCall("/admin/app-open-popups", { headers: { "if-none-match": etag } });
    expect(response.status).toBe(304);
    expect(response.text).toBe("");
    expect(response.headers.get("content-type")).toBeNull();
    expect(response.headers.get("etag")).toBe(etag);
  });

  it("U-H5: a bare, empty or padded market, a key with other case, or a bracketed key is TH; a VN code is VN", async () => {
    for (const path of [
      "/admin/app-open-popups?market",
      "/admin/app-open-popups?market=",
      "/admin/app-open-popups?market=%20%20",
      "/admin/app-open-popups?market=+th+",
      "/admin/app-open-popups?Market=VN",
      "/admin/app-open-popups?market[x]=VN",
    ]) {
      expect([path, (await viewerCall(path)).text]).toEqual([path, STD_BODY]);
    }
    for (const path of ["/admin/app-open-popups?utm=x&market=VN&popups=1", "/admin/app-open-popups?market=v%4E"]) {
      expect([path, (await viewerCall(path)).text]).toEqual([path, VN_BODY]);
    }
  });

  it("U-H6: an unregistered market is a 400 envelope whose path redacts every value", async () => {
    const response = await viewerCall("/admin/app-open-popups?market=ZZ&x=secret");
    expect(response.status).toBe(400);
    expect(response.text).toBe(envelope(400, BAD_MARKET, "/admin/app-open-popups?market=[redacted]&x=[redacted]"));
  });

  it("U-H7: a repeated market, or a bad percent escape, is a 400 whose path redacts every pair", async () => {
    const twice = await viewerCall("/admin/app-open-popups?market=VN&market=VN");
    expect(twice.text).toBe(envelope(400, BAD_MARKET, "/admin/app-open-popups?market=[redacted]&market=[redacted]"));
    const escape = await viewerCall("/admin/app-open-popups?market=%ZZ");
    expect(escape.text).toBe(envelope(400, BAD_MARKET, "/admin/app-open-popups?market=[redacted]"));
  });

  it("U-H8: the admin origin gets CORS headers; a foreign origin is served with none", async () => {
    const allowed = await viewerCall("/admin/app-open-popups", { headers: { origin: ADMIN_ORIGIN } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ADMIN_ORIGIN);
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
    expect(allowed.headers.get("vary")).toContain("Origin");
    const foreign = await viewerCall("/admin/app-open-popups", { headers: { origin: "https://evil.example" } });
    expect(foreign.status).toBe(200);
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
  });
});

// --- Pipeline order, through the app -----------------------------------------

describe("pipeline order on op 7", () => {
  it("U-A1: no token is a 401 before any popup or registry read, even when those reads all fail", async () => {
    await seedStd();
    await seedViewer();
    const broken: SqlClient = { query: () => Promise.reject(new Error("app_config reads fail")) };
    const response = await callAdmin({ routes: [adminAppOpenPopupsRoute], sql: broken, nowMs: NOW_MS, path: "/admin/app-open-popups?market=ZZ" });
    expect(response.status).toBe(401);
    expect(JSON.parse(response.text).message).toBe("token not found");
    expect(popupReads()).toEqual([]);
  });

  it("U-A2: a custom role is a 403 for this op (no @RequirePermission), before any popup or registry read", async () => {
    await seedStd();
    await database.load("admin_roles", { _id: new ObjectId("64f0c0ffee0000000000d001"), roleId: "matrix_custom_role", system: false, permissions: ["banner:view"] });
    await seedViewer({ role: "matrix_custom_role" });
    const response = await callAdmin({
      routes: [adminAppOpenPopupsRoute],
      sql: database.sql,
      nowMs: NOW_MS,
      path: "/admin/app-open-popups?market=ZZ",
      init: { headers: bearer({ sub: VIEWER, role: "matrix_custom_role" }, NOW_MS) },
    });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.text).message).toBe(ADMIN_FORBIDDEN);
    expect(popupReads()).toEqual([]);
  });

  it("U-A3: an MCP token is refused as not allowlisted, with exactly the envelope's four keys, and no read", async () => {
    await seedStd();
    await seedViewer();
    const response = await callAdmin({
      routes: [adminAppOpenPopupsRoute],
      sql: database.sql,
      nowMs: NOW_MS,
      path: "/admin/app-open-popups?market=ZZ",
      init: { headers: bearer({ sub: VIEWER, role: "viewer", session_channel: "mcp", session_generation: "mcp-gen-1" }, NOW_MS) },
      env: SESSION_AND_MAINTENANCE_ENV,
    });
    expect(response.status).toBe(403);
    expect(Object.keys(JSON.parse(response.text))).toEqual(["statusCode", "message", "timestamp", "path"]);
    expect(JSON.parse(response.text).message).toBe("This admin MCP read is not allowlisted.");
    expect(popupReads()).toEqual([]);
  });

  it("U-A4: a native token with the native session on is served the TH set", async () => {
    await seedStd();
    await seedViewer();
    const response = await callAdmin({
      routes: [adminAppOpenPopupsRoute],
      sql: database.sql,
      nowMs: NOW_MS,
      path: "/admin/app-open-popups",
      init: { headers: bearer({ sub: VIEWER, role: "viewer", session_channel: "native", session_generation: "native-gen-1" }, NOW_MS) },
      env: SESSION_AND_MAINTENANCE_ENV,
    });
    expect(response.status).toBe(200);
    expect(response.text).toBe(STD_BODY);
  });

  it("U-A5: each of the ten passing roles is served the same bytes as U-H1", async () => {
    await seedStd();
    const roles: Record<string, unknown>[] = [
      { role: "viewer" },
      { role: "accountant" },
      { role: "support" },
      { role: "editor" },
      { role: "approver" },
      { role: "admin" },
      { role: "superadmin" },
      { role: "super_admin" },
      {},
      { role: null },
    ];
    for (const fields of roles) {
      await database.db.exec("DELETE FROM identity.useradmins");
      await database.load("useradmins", admin(VIEWER, fields));
      await database.bridgeGroup();
      const response = await callAdmin({ routes: [adminAppOpenPopupsRoute], sql: database.sql, nowMs: NOW_MS, path: "/admin/app-open-popups", init: { headers: bearer({ sub: VIEWER }, NOW_MS) } });
      expect([fields, response.status, response.text]).toEqual([fields, 200, STD_BODY]);
    }
  });

  it("U-A6: every scope reads every market, as HQ does (no geo clamp on this op)", async () => {
    await seedStd();
    const bodies = async (scope: Record<string, unknown>) => {
      await database.db.exec("DELETE FROM identity.useradmins");
      await database.load("useradmins", admin(VIEWER, { role: "viewer", scope }));
      await database.bridgeGroup();
      const out: string[] = [];
      for (const path of ["/admin/app-open-popups?market=TH", "/admin/app-open-popups?market=VN"]) {
        const response = await callAdmin({ routes: [adminAppOpenPopupsRoute], sql: database.sql, nowMs: NOW_MS, path, init: { headers: bearer({ sub: VIEWER, role: "viewer" }, NOW_MS) } });
        expect(response.status).toBe(200);
        out.push(response.text);
      }
      return out;
    };
    const hq = await bodies({ kind: "hq" });
    expect(hq).toEqual([STD_BODY, VN_BODY]);
    for (const scope of [
      { kind: "country", countryCodes: ["VN"] },
      { kind: "country", countryCodes: [] },
      { kind: "region", regionIds: ["sea"] },
      { kind: "planet" },
    ]) {
      expect([scope, await bodies(scope)]).toEqual([scope, hq]);
    }
  });

  it("U-A7: a stale bridge (last group more than 5 s old) is the guard's 503 before any popup read", async () => {
    await seedStd();
    await database.load("useradmins", admin(VIEWER, { role: "viewer" }));
    await database.bridgeGroup(60);
    const response = await viewerCall("/admin/app-open-popups");
    expect(response.status).toBe(503);
    expect(JSON.parse(response.text).message).toBe(UNAVAILABLE);
    expect(popupReads()).toEqual([]);
  });

  it("U-A8: maintenance mode does not stop this read: the TH set is served", async () => {
    await seedStd();
    await seedViewer();
    const response = await viewerCall("/admin/app-open-popups", {}, { MAINTENANCE_MODE_ENABLED: "1" });
    expect(response.status).toBe(200);
    expect(response.text).toBe(STD_BODY);
  });
});
