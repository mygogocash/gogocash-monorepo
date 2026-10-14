import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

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
  UUID,
} from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
// Nest's own pure code, the oracle for the parity tables below.
import {
  APP_OPEN_POPUP_DURATIONS as NEST_DURATIONS,
  selectActiveAppOpenPopups as nestSelectActive,
  type AppOpenPopup as NestAppOpenPopup,
} from "../../api/src/app-open-popup/app-open-popup.contract.ts";
import { parsePublicCountryQuery as nestParsePublicCountryQuery } from "../../api/src/utils/strict-cms-market.ts";
import { createApp } from "../src/app.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";
import { parsePublicCountryQuery } from "../src/w1/strict-cms-market.ts";

function targetFor(file: string) {
  const result = validateContract(
    JSON.parse(readFileSync(new URL(`../../../packages/db/contracts/code/${file}`, import.meta.url), "utf8")),
  );
  if (!result.ok) throw new Error(`${file} contract invalid`);
  return { model: modelFor(result.contract), schema: "app_config" };
}
const popupSets = targetFor("app_open_popup_sets.json");
const countries = targetFor("countries.json");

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

type Stored = Record<string, unknown> | Uint8Array;
const bytesOf = (document: Stored) => (document instanceof Uint8Array ? document : BSON.serialize(document));

/** Loads Mongo documents (or their raw bytes) exactly as the sync bridge would. */
async function loadInto(ns: string, target: typeof popupSets, documents: Stored[]) {
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, ns, target, toPg(target.model, bytesOf(document)), srcTs);
  }
}
const loadSets = (...documents: Stored[]) => loadInto("gogocash.app_open_popup_sets", popupSets, documents);
const loadCountries = (...documents: Stored[]) => loadInto("gogocash.countries", countries, documents);

// Raw BSON, for what BSON.serialize cannot write: a repeated name, invalid
// UTF-8, a malformed binary, a DBPointer.
const int32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeInt32LE(value);
  return out;
};
const bsonString = (content: Uint8Array | string) =>
  Buffer.concat([int32(Buffer.from(content).length + 1), Buffer.from(content), Buffer.from([0])]);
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

// 12:00 in Bangkok and 13:00 in Singapore: 14 April in both.
const NOW = new Date("2026-04-14T05:00:00.000Z");
// 23:30 on 12 April in Bangkok and Ho Chi Minh, 00:30 on 13 April in Singapore.
const BEFORE_MIDNIGHT = new Date("2026-04-12T16:30:00.000Z");

function appAt(now: Date) {
  return createApp({ now: () => now });
}

async function get(path = "/app-open-popups", options: { now?: Date; client?: SqlClient } = {}) {
  const response = await appAt(options.now ?? NOW).request(path, {}, { sql: options.client ?? sql });
  return { response, text: await response.text() };
}

async function ids(path: string, now?: Date): Promise<string[]> {
  const { response, text } = await get(path, { now });
  expect([path, response.status]).toEqual([path, 200]);
  return JSON.parse(text).popups.map((popup: { id: string }) => popup.id);
}

let nextId = 0x100;
const oid = () => new ObjectId((nextId++).toString(16).padStart(24, "0"));

/** A stored row (snake_case, as Mongoose writes it) that is live on NOW. */
function stored(id: string, extra: Record<string, unknown> = {}) {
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

const legacy = (popups: unknown, extra: Record<string, unknown> = {}) => ({
  _id: oid(),
  key: "default",
  popups,
  createdAt: new Date("2026-04-01T00:00:00.000Z"),
  updatedAt: new Date("2026-04-02T00:00:00.000Z"),
  __v: 0,
  ...extra,
});
const marketSet = (market: unknown, popups: unknown) => ({ _id: oid(), key: market, market, popups });

const SONGKRAN = {
  popup_id: "pop-songkran",
  order: 1,
  image_desktop: "https://cdn.gogocash.co/app-open-popups/songkran-desktop.webp",
  image_mobile: "https://cdn.gogocash.co/app-open-popups/songkran-mobile.webp",
  link: "https://app.gogocash.co/quest",
  duration: "5",
  start_date: "2026-04-13",
  end_forever: false,
  end_date: "2026-04-15",
  enabled: true,
};
const SONGKRAN_WIRE =
  '{"id":"pop-songkran","order":1,' +
  '"imageDesktop":"https://cdn.gogocash.co/app-open-popups/songkran-desktop.webp",' +
  '"imageMobile":"https://cdn.gogocash.co/app-open-popups/songkran-mobile.webp",' +
  '"link":"https://app.gogocash.co/quest","duration":"5","startDate":"2026-04-13",' +
  '"endForever":false,"endDate":"2026-04-15","enabled":true}';

const envelope = (status: number, message: string, path: string) =>
  `{"statusCode":${status},"message":"${message}","timestamp":"${NOW.toISOString()}","path":"${path}"}`;
const serverError = (path: string) => envelope(500, "Internal server error", path);

/** A client whose reads of one table fail. */
const failing = (table: string): SqlClient => ({
  query: (text, params) => (text.includes(table) ? Promise.reject(new Error(`${table} down`)) : sql.query(text, params)),
});

describe("GET /app-open-popups on Workers, byte for byte", () => {
  it("answers Nest's JSON: contract key order, Express's content type, no header Nest does not set", async () => {
    await loadSets(legacy([SONGKRAN, stored("pop-off", { order: 2, enabled: false })]));
    const { response, text } = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBeNull();
    expect(text).toBe(`{"popups":[${SONGKRAN_WIRE}]}`);
  });

  it("serves the same bytes on createApp()'s app, and on Express's non-strict trailing slash", async () => {
    await loadSets(legacy([SONGKRAN]));
    const app = createApp({ now: () => NOW });
    const viaCreateApp = await (await app.request("/app-open-popups", {}, { sql })).text();
    const slash = await get("/app-open-popups/");
    expect(viaCreateApp).toBe(`{"popups":[${SONGKRAN_WIRE}]}`);
    expect(slash.response.status).toBe(200);
    expect(slash.text).toBe(viaCreateApp);
  });

  it("answers an empty list while the table is empty", async () => {
    const { response, text } = await get();
    expect(response.status).toBe(200);
    expect(text).toBe('{"popups":[]}');
  });

  it("answers Nest's not-found envelope for a percent-encoded path, which Express does not match", async () => {
    await loadSets(legacy([SONGKRAN]));
    const encoded = await get("/app-open-popup%73?country=VN");
    expect(encoded.response.status).toBe(404);
    expect(encoded.response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(encoded.text).toBe(
      envelope(404, "Cannot GET /app-open-popup%73?country=VN", "/app-open-popup%73?country=[redacted]"),
    );
    const slash = await get("/%61pp-open-popups/");
    expect(slash.response.status).toBe(404);
    expect(slash.text).toBe(envelope(404, "Cannot GET /%61pp-open-popups/", "/%61pp-open-popups/"));
  });
});

describe("ordering and the cap", () => {
  it("sorts by order (stable on ties) and caps at 3 after filtering, so a hidden popup takes no slot", async () => {
    await loadSets(
      legacy([
        stored("c", { order: 3 }),
        stored("a", { order: 1 }),
        stored("hidden", { order: 1, enabled: false }),
        stored("b", { order: 2 }),
        stored("b2", { order: 2 }),
        stored("d", { order: 4 }),
      ]),
    );
    expect(await ids("/app-open-popups")).toEqual(["a", "b", "b2"]);
  });

  it("puts a missing, zero, negative or non-numeric order at its array position + 1", async () => {
    await loadSets(
      legacy([
        stored("five", { order: 5 }),
        stored("zero", { order: 0 }),
        stored("text", { order: "abc" }),
      ]),
    );
    const { text } = await get();
    expect(JSON.parse(text).popups.map((p: { id: string; order: number }) => [p.id, p.order])).toEqual([
      ["zero", 2],
      ["text", 3],
      ["five", 5],
    ]);
  });
});

describe("missing, null and defaults (lean() applies no schema default)", () => {
  it("fills a missing field the way toContract does", async () => {
    await loadSets(legacy([{ image_mobile: " m.webp " }]));
    const { text } = await get();
    expect(text).toBe(
      '{"popups":[{"id":"pop-1","order":1,"imageDesktop":"","imageMobile":"m.webp","link":"",' +
        '"duration":"5","startDate":"","endForever":true,"endDate":"","enabled":true}]}',
    );
  });

  it("reads an explicit null like a missing field: '' strings, order from position, null !== false", async () => {
    await loadSets(
      legacy([
        stored("first"),
        {
          popup_id: null,
          order: null,
          image_desktop: "d.webp",
          image_mobile: null,
          link: null,
          duration: null,
          start_date: null,
          end_forever: null,
          end_date: null,
          enabled: null,
        },
      ]),
    );
    const popups = JSON.parse((await get()).text).popups;
    expect(popups[1]).toEqual({
      id: "pop-2",
      order: 2,
      imageDesktop: "d.webp",
      imageMobile: "",
      link: "",
      duration: "5",
      startDate: "",
      endForever: true,
      endDate: "",
      enabled: true,
    });
  });

  it("keeps only the known durations and trims every string", async () => {
    await loadSets(
      legacy([
        stored("  three  ", { order: 1, duration: "3", link: "  https://x.test/a  " }),
        stored("close", { order: 2, duration: "until_close" }),
        stored("upper", { order: 3, duration: "UNTIL_CLOSE" }),
      ]),
    );
    const popups = JSON.parse((await get()).text).popups;
    expect(popups.map((p: { id: string; duration: string; link: string }) => [p.id, p.duration])).toEqual([
      ["three", "3"],
      ["close", "until_close"],
      ["upper", "5"],
    ]);
    expect(popups[0].link).toBe("https://x.test/a");
  });

  it("hides a disabled popup and one with no artwork", async () => {
    await loadSets(
      legacy([
        stored("off", { enabled: false }),
        stored("blank", { image_desktop: "   ", image_mobile: "" }),
        stored("desktop-only", { image_mobile: "" }),
      ]),
    );
    expect(await ids("/app-open-popups")).toEqual(["desktop-only"]);
  });

  it("answers [] for a set whose popups are missing, null or not an array", async () => {
    for (const popups of [undefined, null, "str", { popup_id: "x" }, new Int32(3), []]) {
      await db.query("DELETE FROM app_config.app_open_popup_sets");
      const doc: Record<string, unknown> = legacy(popups);
      if (popups === undefined) delete doc.popups;
      await loadSets(doc);
      expect((await get()).text).toBe('{"popups":[]}');
    }
  });

  it("skips non-document entries but keeps their positions for pop-N and order", async () => {
    await loadSets(legacy([new Int32(5), "str", [1], true, new BSONSymbol("s"), { image_mobile: "m.webp" }]));
    const popups = JSON.parse((await get()).text).popups;
    expect(popups.map((p: { id: string; order: number }) => [p.id, p.order])).toEqual([["pop-6", 6]]);
  });
});

describe("a repeated popups name: the driver keeps the last occurrence", () => {
  it("reads [] when the last occurrence is not an array, or an empty one, as Nest does", async () => {
    for (const last of ["str", [], null, new Int32(1)]) {
      await db.query("DELETE FROM app_config.app_open_popup_sets");
      const bytes = withElements(legacy([SONGKRAN]), serialized("popups", last));
      await loadSets(bytes);
      expect(nestAnswer(bytes)).toEqual({ status: 200, text: '{"popups":[]}' });
      expect((await get()).text).toBe('{"popups":[]}');
    }
  });

  it("answers 500 when the last occurrence holds popups (a gap: those bytes are not decoded yet)", async () => {
    const bytes = withElements(legacy([stored("first")]), serialized("popups", [SONGKRAN]));
    await loadSets(bytes);
    // Nest serves the last occurrence; the port says it cannot rather than answer [].
    expect(nestAnswer(bytes)).toEqual({ status: 200, text: `{"popups":[${SONGKRAN_WIRE}]}` });
    const { response, text } = await get();
    expect(response.status).toBe(500);
    expect(text).toBe(serverError("/app-open-popups"));
  });
});

describe("the active window, in the country's timezone", () => {
  it("keeps both ends inclusive and fails closed on a bad or missing end", async () => {
    await loadSets(
      legacy([
        stored("starts-today", { order: 1, start_date: "2026-04-14" }),
        stored("starts-tomorrow", { order: 1, start_date: "2026-04-15" }),
        stored("ends-today", { order: 2, end_forever: false, end_date: "2026-04-14" }),
        stored("ended", { order: 2, end_forever: false, end_date: "2026-04-13" }),
        stored("no-end", { order: 2, end_forever: false, end_date: "" }),
        stored("bad-start", { order: 2, start_date: "14/04/2026" }),
      ]),
    );
    expect(await ids("/app-open-popups")).toEqual(["starts-today", "ends-today"]);
  });

  it("evaluates SG (no SG set, so the Thai set) in Singapore time and VN in Ho Chi Minh time", async () => {
    await loadSets(legacy([SONGKRAN]), marketSet("VN", [SONGKRAN]));
    expect(await ids("/app-open-popups", BEFORE_MIDNIGHT)).toEqual([]);
    expect(await ids("/app-open-popups?country=VN", BEFORE_MIDNIGHT)).toEqual([]);
    expect(await ids("/app-open-popups?country=SG", BEFORE_MIDNIGHT)).toEqual(["pop-songkran"]);
  });

  it("takes a registry timezone over the compiled one, and the compiled one when the registry is down", async () => {
    await loadSets(legacy([SONGKRAN]));
    await loadCountries({ _id: oid(), iso2: "SG", name: "Singapore", timezone: "Asia/Bangkok", locale_ids: ["en"] });
    expect(await ids("/app-open-popups?country=SG", BEFORE_MIDNIGHT)).toEqual([]);
    const { text } = await get("/app-open-popups?country=SG", {
      now: BEFORE_MIDNIGHT,
      client: failing("app_config.countries"),
    });
    expect(JSON.parse(text).popups.map((p: { id: string }) => p.id)).toEqual(["pop-songkran"]);
  });

  it("reads a timezone held as a Binary with a BOM as an unknown zone, which falls back to Bangkok as Nest does", async () => {
    await loadSets(legacy([SONGKRAN]));
    await loadCountries({
      _id: oid(),
      iso2: "SG",
      name: "Singapore",
      timezone: new Binary(Buffer.from("\uFEFFAsia/Singapore", "utf8")),
      locale_ids: ["en"],
    });
    // Singapore time would be 00:30 on 13 April, when the set is live; Bangkok's clock says 23:30 on 12 April.
    expect(await ids("/app-open-popups?country=SG", BEFORE_MIDNIGHT)).toEqual([]);
  });
});

describe("?country, as Express parses it and the ValidationPipe passes it on", () => {
  beforeEach(async () => {
    await loadSets(
      legacy([stored("legacy-th")]),
      marketSet("TH", [stored("named-th")]),
      marketSet("VN", [stored("vn")]),
    );
  });

  it("reads the named TH set for no query, a blank one, TH or th; it wins over the legacy singleton", async () => {
    for (const path of [
      "/app-open-popups",
      "/app-open-popups?country=",
      "/app-open-popups?country",
      "/app-open-popups?country=%20%20",
      "/app-open-popups?country=TH",
      "/app-open-popups?country=th",
    ]) {
      expect(await ids(path)).toEqual(["named-th"]);
    }
  });

  it("falls back to the legacy key 'default' set when no TH set exists, even for an empty TH set", async () => {
    await db.query("DELETE FROM app_config.app_open_popup_sets WHERE market = 'TH'");
    expect(await ids("/app-open-popups")).toEqual(["legacy-th"]);
    await loadSets({ _id: oid(), key: "TH", market: "TH" });
    expect(await ids("/app-open-popups")).toEqual([]);
  });

  it("upper-cases and trims a market: vn, +vn+, %20vn%20", async () => {
    for (const path of ["/app-open-popups?country=vn", "/app-open-popups?country=+vn+", "/app-open-popups?country=%20vn%20"]) {
      expect(await ids(path)).toEqual(["vn"]);
    }
  });

  it("answers [] for an unregistered or malformed code, never Thai art", async () => {
    for (const country of ["ZZ", "THA", "T", "T1", "%E0%B8%97"]) {
      expect(await ids(`/app-open-popups?country=${country}`)).toEqual([]);
    }
  });

  it("answers [] for a registered CMS tenant with no set, and the Thai set for picker chrome (SG)", async () => {
    expect(await ids("/app-open-popups?country=PH")).toEqual([]);
    expect(await ids("/app-open-popups?country=SG")).toEqual(["named-th"]);
    await loadSets(marketSet("SG", [stored("sg")]));
    expect(await ids("/app-open-popups?country=SG")).toEqual(["sg"]);
  });

  it("turns a repeated key into String(array), which is no ISO-2 code", async () => {
    expect(await ids("/app-open-popups?country=VN&country=VN")).toEqual([]);
    expect(await ids("/app-open-popups?country=VN&country=")).toEqual([]);
  });

  it("ignores unknown params (no DTO), and the key is case-sensitive", async () => {
    expect(await ids("/app-open-popups?utm_source=x&country=VN&popups=1")).toEqual(["vn"]);
    expect(await ids("/app-open-popups?Country=VN")).toEqual(["named-th"]);
  });

  it("checks the code against the registry rows: a created country, and a registry without TH", async () => {
    await loadCountries(
      { _id: oid(), iso2: "KR", name: "Korea", timezone: "Asia/Seoul" },
      { _id: oid(), iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" },
    );
    expect(await ids("/app-open-popups?country=KR")).toEqual(["named-th"]);
    await loadSets(marketSet("KR", [stored("kr")]));
    expect(await ids("/app-open-popups?country=KR")).toEqual(["kr"]);
    expect(await ids("/app-open-popups?country=TH")).toEqual([]);
    expect(await ids("/app-open-popups")).toEqual(["named-th"]);
    expect(await ids("/app-open-popups?country=PH")).toEqual([]);
  });

  it("uses the compiled seed codes when the registry cannot be read", async () => {
    const { response, text } = await get("/app-open-popups?country=VN", { client: failing("app_config.countries") });
    expect(response.status).toBe(200);
    expect(JSON.parse(text).popups.map((p: { id: string }) => p.id)).toEqual(["vn"]);
  });

  it("logs the SQLSTATE of a failed registry read and nothing else, then answers from the compiled seed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A driver error's message can carry a relation, a row or a host: none of it may reach the log.
    const refused = Object.assign(new Error("permission denied for function app_config.countries__public_registry (row TH, host db.internal)"), {
      code: "42501",
    });
    const client: SqlClient = {
      query: (text, params) => (text.includes("app_config.countries") ? Promise.reject(refused) : sql.query(text, params)),
    };
    const { response, text } = await get("/app-open-popups?country=VN", { client });
    expect(response.status).toBe(200);
    expect(JSON.parse(text).popups.map((p: { id: string }) => p.id)).toEqual(["vn"]);
    expect(warn.mock.calls).toEqual([["app_open_popups_registry_fallback sqlstate=42501"]]);
    warn.mockRestore();
  });

  it("logs sqlstate=none for a failure that carries no SQLSTATE", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { response, text } = await get("/app-open-popups?country=VN", { client: failing("app_config.countries") });
    expect(response.status).toBe(200);
    expect(JSON.parse(text).popups.map((p: { id: string }) => p.id)).toEqual(["vn"]);
    expect(warn.mock.calls).toEqual([["app_open_popups_registry_fallback sqlstate=none"]]);
    warn.mockRestore();
  });
});

describe("the registry, read the way CountriesService.list() reads it", () => {
  beforeEach(async () => {
    await loadSets(marketSet("VN", [SONGKRAN]), legacy([stored("legacy-th")]));
  });

  it("takes String() of a non-string iso2 and timezone (a symbol, an array) from the extras", async () => {
    await loadCountries(
      { _id: oid(), iso2: new BSONSymbol("VN"), name: "Vietnam", timezone: ["Asia/Singapore"] },
      { _id: oid(), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok" },
    );
    // VN is registered, and its window is read in Singapore time (00:30 on 13 April).
    expect(await ids("/app-open-popups?country=VN", BEFORE_MIDNIGHT)).toEqual(["pop-songkran"]);
    expect(await ids("/app-open-popups?country=VN")).toEqual(["pop-songkran"]);
  });

  it("reads 'null' for an explicit null iso2 and 'undefined' for a missing one, so neither registers", async () => {
    await loadCountries(
      { _id: oid(), iso2: null, name: "Nowhere", timezone: "Asia/Bangkok" },
      { _id: oid(), name: "Missing", timezone: "Asia/Bangkok" },
      { _id: oid(), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok" },
    );
    expect(await ids("/app-open-popups?country=VN")).toEqual([]);
    expect(await ids("/app-open-popups")).toEqual(["legacy-th"]);
  });

  it("keeps a BOM in an iso2 held as a Binary, so the code is not registered (String() of the driver's Binary)", async () => {
    await loadCountries(
      { _id: oid(), iso2: new Binary(Buffer.from([0xef, 0xbb, 0xbf, 0x56, 0x4e])), name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" },
      { _id: oid(), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok" },
    );
    // "\uFEFFVN" is not "VN": no registered code, so the VN set (live on NOW) is not served.
    expect(await ids("/app-open-popups?country=VN")).toEqual([]);
  });

  it("reads the last occurrence of a repeated iso2, which the bridge keeps as bytes", async () => {
    await loadCountries(
      withElements({ _id: oid(), iso2: "XX", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" }, serialized("iso2", "VN")),
    );
    expect(await ids("/app-open-popups?country=VN")).toEqual(["pop-songkran"]);
    expect(await ids("/app-open-popups?country=XX")).toEqual([]);
  });

  it("answers 500 for a repeated iso2 whose last occurrence is not a string (a gap: those bytes are not decoded yet)", async () => {
    await loadCountries(
      withElements({ _id: oid(), iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh" }, serialized("iso2", new Int32(5))),
    );
    const { response, text } = await get("/app-open-popups?country=VN");
    expect(response.status).toBe(500);
    expect(text).toBe(serverError("/app-open-popups?country=[redacted]"));
  });

  it("falls back to the compiled seed where list() throws: a refused document, or a String() that throws", async () => {
    const korea = { _id: oid(), iso2: "KR", name: "Korea", timezone: "Asia/Seoul" };
    for (const registry of [
      [{ ...korea, locale_ids: [new BSONRegExp("(", "")] }],
      [{ ...korea, timezone: { toString: "x" } }],
      [korea, { _id: oid(), iso2: "LA", name: ["n", { toString: 1 }], timezone: "Asia/Vientiane" }],
      [withElements(korea, element(0x02, "note", bsonString(Buffer.from([0xff]))))],
    ]) {
      await db.query("DELETE FROM app_config.countries");
      await loadCountries(...registry);
      // The seed registers VN and not KR.
      expect(await ids("/app-open-popups?country=VN")).toEqual(["pop-songkran"]);
      expect(await ids("/app-open-popups?country=KR")).toEqual([]);
    }
  });
});

describe("Mongo's equality on market and key", () => {
  it("matches an array holding the code or a symbol of it, not a nested array", async () => {
    await loadSets(
      { _id: oid(), key: "VN", market: ["x", "VN"], popups: [stored("vn-array")] },
      { _id: oid(), key: "LA", market: new BSONSymbol("LA"), popups: [stored("la-symbol")] },
      { _id: oid(), key: "MY", market: ["x", new BSONSymbol("MY")], popups: [stored("my-symbol-in-array")] },
      { _id: oid(), key: "PH", market: [["PH"]], popups: [stored("ph-nested")] },
      { _id: oid(), key: ["default"], popups: [stored("legacy-array-key")] },
    );
    expect(await ids("/app-open-popups?country=VN")).toEqual(["vn-array"]);
    expect(await ids("/app-open-popups?country=LA")).toEqual(["la-symbol"]);
    expect(await ids("/app-open-popups?country=MY")).toEqual(["my-symbol-in-array"]);
    expect(await ids("/app-open-popups?country=PH")).toEqual([]);
    expect(await ids("/app-open-popups")).toEqual(["legacy-array-key"]);
  });

  it("matches a legacy key held as a symbol, or as a symbol in an array", async () => {
    for (const key of [new BSONSymbol("default"), ["x", new BSONSymbol("default")]]) {
      await db.query("DELETE FROM app_config.app_open_popup_sets");
      await loadSets({ _id: oid(), key, popups: [stored("legacy-symbol")] }, { _id: oid(), key: "other", popups: [stored("other")] });
      expect(await ids("/app-open-popups")).toEqual(["legacy-symbol"]);
    }
  });

  it("matches a market or key the bridge kept as bytes (beside an irregular extra), as Mongo does", async () => {
    const irregular = element(0x10, "$weird", int32(1));
    await loadSets(
      withElements({ _id: oid(), key: "VN", market: ["x", "VN"], popups: [stored("vn-bytes")] }, irregular),
      withElements({ _id: oid(), key: "LA", market: new BSONSymbol("LA"), popups: [stored("la-bytes")] }, irregular),
      withElements({ _id: oid(), key: "PH", market: [["PH"]], popups: [stored("ph-nested-bytes")] }, irregular),
      withElements({ _id: oid(), key: ["x", new BSONSymbol("default")], popups: [stored("legacy-bytes")] }, irregular),
    );
    expect(await ids("/app-open-popups?country=VN")).toEqual(["vn-bytes"]);
    expect(await ids("/app-open-popups?country=LA")).toEqual(["la-bytes"]);
    expect(await ids("/app-open-popups?country=PH")).toEqual([]);
    expect(await ids("/app-open-popups")).toEqual(["legacy-bytes"]);
  });

  it("matches a repeated market when every occurrence matches, never when none does, and answers 500 when only some do", async () => {
    await loadSets(
      withElements({ _id: oid(), key: "VN", market: "VN", popups: [stored("vn-twice")] }, serialized("market", ["VN"])),
      withElements({ _id: oid(), key: "LA", market: "x", popups: [stored("la-never")] }, serialized("market", "y")),
      withElements({ _id: oid(), key: "PH", market: "PH", popups: [stored("ph-mixed")] }, serialized("market", "x")),
    );
    expect(await ids("/app-open-popups?country=VN")).toEqual(["vn-twice"]);
    expect(await ids("/app-open-popups?country=LA")).toEqual([]);
    // Which occurrence the server compares is not modelled: a gap, not a guess.
    const mixed = await get("/app-open-popups?country=PH");
    expect(mixed.response.status).toBe(500);
    expect(mixed.text).toBe(serverError("/app-open-popups?country=[redacted]"));
  });

  it("takes the lowest id when several sets match (findOne has no sort; see the natural-order gap)", async () => {
    const [low, mid, high, keyLow, keyHigh] = [oid(), oid(), oid(), oid(), oid()];
    // Loaded highest id first, so insertion order cannot decide.
    await loadSets(
      { _id: high, key: "VN", market: "VN", popups: [stored("vn-high")] },
      { _id: mid, key: "VN2", market: ["VN"], popups: [stored("vn-mid")] },
      withElements({ _id: keyHigh, key: "default", popups: [stored("legacy-high")] }, element(0x10, "$weird", int32(1))),
      { _id: keyLow, key: "default", popups: [stored("legacy-low")] },
    );
    expect(await ids("/app-open-popups?country=VN")).toEqual(["vn-mid"]);
    expect(await ids("/app-open-popups")).toEqual(["legacy-low"]);
    // A set the bridge kept as bytes takes its id's place among the others.
    await loadSets(withElements({ _id: low, key: "VN3", market: ["VN"], popups: [stored("vn-low")] }, element(0x10, "$w", int32(1))));
    expect(await ids("/app-open-popups?country=VN")).toEqual(["vn-low"]);
  });
});

describe("failures, through SanitisedExceptionFilter's envelope", () => {
  it("answers 500 for a null popup entry, as toContract's TypeError does, with every query value redacted", async () => {
    await loadSets(marketSet("VN", [stored("vn"), null]));
    const { response, text } = await get("/app-open-popups?country=VN&x=secret");
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(text).toBe(serverError("/app-open-popups?country=[redacted]&x=[redacted]"));
  });

  it("answers 500 when the popup-set read fails", async () => {
    const { response, text } = await get("/app-open-popups", { client: failing("app_open_popup_sets") });
    expect(response.status).toBe(500);
    expect(text).toBe(serverError("/app-open-popups"));
  });

  it("answers 500 for popups the bridge kept only as BSON bytes (a gap: the port cannot decode them)", async () => {
    await loadSets(legacy([{ $weird: 1 }]));
    const { response, text } = await get("/app-open-popups?country=");
    expect(response.status).toBe(500);
    expect(text).toBe(serverError("/app-open-popups?country=[redacted]"));
  });
});

// Nest's private mapping (asTrimmedString, asDuration, toContract and the
// rowsFromDoc method), evaluated from app-open-popup.service.ts itself with
// its types stripped: the service pulls in Nest and Mongoose, so it cannot be
// imported here, and a copy could drift from it. It runs over what lean()
// returns, BSON.deserialize with the driver's defaults (UTF-8 validation on).
const SERVICE = new URL("../../api/src/app-open-popup/app-open-popup.service.ts", import.meta.url);
function nestRowsFromDoc(source: string): (doc: { popups?: unknown } | null) => NestAppOpenPopup[] {
  const slice = (start: string, end: string, what: string) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from === -1 || to === -1) throw new Error(`app-open-popup.service.ts no longer declares ${what} as expected`);
    return source.slice(from + 1, to + end.length);
  };
  const functions = ["asTrimmedString", "asDuration", "toContract"].map((name) =>
    slice(`\nfunction ${name}(`, "\n}\n", `function ${name}`),
  );
  const method = slice("\n  private rowsFromDoc(", "\n  }\n", "rowsFromDoc").replace(/^ {2}private rowsFromDoc\(/, "function rowsFromDoc(");
  const code = stripTypeScriptTypes([...functions, method].join("\n"));
  return new Function("APP_OPEN_POPUP_DURATIONS", `${code}\nreturn rowsFromDoc;`)(NEST_DURATIONS);
}
const nestRows = nestRowsFromDoc(readFileSync(SERVICE, "utf8"));

/** What Nest answers for GET /app-open-popups with this legacy set and no registry rows. */
function nestAnswer(document: Stored): { status: number; text?: string } {
  try {
    const lean = BSON.deserialize(bytesOf(document));
    return { status: 200, text: JSON.stringify({ popups: nestSelectActive(nestRows(lean), NOW, "Asia/Bangkok") }) };
  } catch {
    return { status: 500 };
  }
}

async function expectNestAnswer(label: unknown, document: Stored) {
  await db.query("DELETE FROM app_config.app_open_popup_sets");
  await loadSets(document);
  const expected = nestAnswer(document);
  const { response, text } = await get();
  expect([label, response.status]).toEqual([label, expected.status]);
  if (expected.status === 200) expect([label, text]).toEqual([label, expected.text]);
  return expected.status;
}

describe("parity with Nest's toContract over the driver's values", () => {
  it("evaluates the service's own mapping", () => {
    // Ties keep stored order: Array.prototype.sort is stable.
    expect(nestRows({ popups: [{ popup_id: " a ", order: "2", duration: "3", enabled: false }, 7] })).toEqual([
      {
        id: "a",
        order: 2,
        imageDesktop: "",
        imageMobile: "",
        link: "",
        duration: "3",
        startDate: "",
        endForever: true,
        endDate: "",
        enabled: false,
      },
      {
        id: "pop-2",
        order: 2,
        imageDesktop: "",
        imageMobile: "",
        link: "",
        duration: "5",
        startDate: "",
        endForever: true,
        endDate: "",
        enabled: true,
      },
    ]);
  });

  const cases: [string, unknown][] = [
    // order: Number() of every BSON type the driver can hand over.
    ...(
      [
        new Int32(2), new Double(2.5), new Double(-0), new Double(NaN), new Double(Infinity), Long.fromNumber(7),
        Long.fromString("9007199254740993"), Decimal128.fromString("2.50"), Decimal128.fromString("1E+3"),
        Decimal128.fromString("NaN"), "3", " 4 ", "abc", "", true, false, null, new Date(2),
        new ObjectId("000000000000000000000002"), new ObjectId("00000000000000000001e100"),
        new Binary(Buffer.from("42")), new Binary(Buffer.from("42"), 2), new UUID("31313131-3131-3131-3131-313131313131"),
        new Timestamp({ t: 0, i: 3 }), new Timestamp({ t: 1, i: 3 }), new Code("x"), new Code("x", { a: 1 }),
        new Code("x", { r: new BSONRegExp("(", "") }), new Code("x", { deep: [{ r: new BSONRegExp("a", "ss") }] }),
        new MinKey(), new MaxKey(), new BSONSymbol("2"),
        new BSONRegExp("a", "i"), new BSONRegExp("a", "s"), new BSONRegExp("(", ""), [new Int32(2)], ["3"], [], [[2]],
        [null], [1, 2], [true], [new Date(0)], { a: 1 }, { valueOf: 1 }, { toString: "x" }, [{ toString: "x" }],
        { nested: { r: new BSONRegExp("(", "") } },
      ] as unknown[]
    ).map((order): [string, unknown] => ["order", order]),
    // typeof 'string' on the text fields.
    ...([" padded ", new BSONSymbol(" sym "), new Int32(5), null, ["x"], new Date(0), true] as unknown[]).flatMap(
      (value): [string, unknown][] => [
        ["popup_id", value],
        ["link", value],
        ["image_desktop", value],
        ["start_date", value],
      ],
    ),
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

  // At index 0 the order fallback is 1, which Number(true) also gives; at
  // index 1 it is 2, so each conversion shows on its own.
  for (const position of [0, 1]) {
    it(`answers what Nest answers for each stored value at index ${position}, including its 500s`, async () => {
      let compared = 0;
      for (const [name, value] of cases) {
        const popup = stored(`p-${compared}`, {
          [name]: value,
          // So end_forever: false still has a live end, and a weird image_desktop
          // alone decides nothing.
          end_date: "2026-04-14",
          ...(name === "image_desktop" ? { image_mobile: "" } : {}),
        });
        const before = position === 0 ? [] : [stored("first", { order: 5 })];
        await expectNestAnswer([position, name, value], legacy([...before, popup, stored("second", { order: 2 })]));
        compared += 1;
      }
      expect(compared).toBe(cases.length);
    });
  }

  it("answers what Nest answers for non-document entries and their positions", async () => {
    const document = legacy([new Int32(5), "str", [1], true, new Decimal128("1"), { image_mobile: "m.webp" }]);
    expect(nestAnswer(document).status).toBe(200);
    expect(await expectNestAnswer("non-documents", document)).toBe(200);
  });
});

describe("a document the driver refuses answers 500 wherever the value sits, as Nest's findOne does", () => {
  const objectId = Buffer.alloc(12, 1);
  const subtype2 = (size: number, inner: number, data: string) =>
    element(0x05, "bin", Buffer.concat([int32(size), Buffer.from([2]), int32(inner), Buffer.from(data)]));
  const extras: [string, Uint8Array, number][] = [
    // Kept as canonical text by the bridge.
    ["regex", serialized("other", new BSONRegExp("(", "")), 500],
    ["regex flags s+s", serialized("other", [{ r: new BSONRegExp("a", "ss") }]), 500],
    ["regex in a code scope", serialized("other", new Code("x", { r: new BSONRegExp("(", "") })), 500],
    ["valid regex and scope", serialized("other", [new BSONRegExp("a", "i"), new Code("x", { a: 1 })]), 200],
    ["subtype 2", serialized("other", new Binary(Buffer.from("42"), 2)), 200],
    // Kept as bytes by the bridge.
    ["invalid UTF-8 string", element(0x02, "note", bsonString(Buffer.from([0x41, 0xff]))), 500],
    ["invalid UTF-8 symbol", element(0x0e, "sym", bsonString(Buffer.from([0xff]))), 500],
    ["invalid UTF-8 code", element(0x0d, "js", bsonString(Buffer.from([0xff]))), 500],
    [
      "invalid UTF-8 code with scope",
      element(0x0f, "cws", Buffer.concat([int32(4 + 6 + 5), bsonString(Buffer.from([0xff])), BSON.serialize({})])),
      500,
    ],
    ["invalid UTF-8 DBPointer", element(0x0c, "ptr", Buffer.concat([bsonString(Buffer.from([0xff])), objectId])), 500],
    ["DBPointer", element(0x0c, "ptr", Buffer.concat([bsonString("db.c"), objectId])), 200],
    ["invalid UTF-8 in an array", element(0x04, "list", Buffer.from(BSON.serialize({ 0: "ok" })).fill(0xff, 12, 13)), 500],
    ["regex that compiles once decoded", element(0x0b, "re", Buffer.from([0xff, 0, 0])), 200],
    ["regex that does not", element(0x0b, "re", Buffer.from([0xff, 0x28, 0, 0])), 500],
    ["subtype 2 inner length too long", subtype2(6, 3, "ab"), 500],
    ["subtype 2 inner length too short", subtype2(6, 1, "ab"), 500],
    ["subtype 2 shorter than its length", element(0x05, "bin", Buffer.concat([int32(2), Buffer.from([2]), Buffer.from("ab")])), 500],
    ["subtype 2 in bytes", Buffer.concat([subtype2(6, 2, "ab"), element(0x10, "$w", int32(1))]), 200],
    // Names are decoded without validation.
    ["invalid UTF-8 name", element(0x10, Buffer.from([0x41, 0xff]), int32(1)), 200],
    ["a repeated name", Buffer.concat([serialized("twice", 1), serialized("twice", 2)]), 200],
  ];

  it("outside popups: the extras, as text or as bytes", async () => {
    for (const [label, bytes, status] of extras) {
      expect([label, await expectNestAnswer(label, withElements(legacy([SONGKRAN]), bytes))]).toEqual([label, status]);
    }
  });

  it("inside popups, where the bridge keeps an irregular value as bytes", async () => {
    const invalid = Buffer.from(BSON.serialize(legacy([SONGKRAN, { note: "zz" }])));
    invalid[invalid.indexOf(Buffer.from("zz"))] = 0xff;
    expect(await expectNestAnswer("invalid UTF-8 in popups", new Uint8Array(invalid))).toBe(500);
  });
});

describe("parsePublicCountryQuery", () => {
  it("matches strict-cms-market.ts for every input shape against every registry", () => {
    const inputs = [undefined, "", "  ", "th", "TH", " vn ", "vn", "ZZ", "THA", "T", "VN,VN", "sg", "kr", "Thé", "1A"];
    const registries = [undefined, ["VN"], [], ["KR", "TH"]];
    for (const input of inputs) {
      for (const registered of registries) {
        expect([input, registered, parsePublicCountryQuery(input, registered)]).toEqual([
          input,
          registered,
          nestParsePublicCountryQuery(input, registered),
        ]);
      }
    }
  });
});
