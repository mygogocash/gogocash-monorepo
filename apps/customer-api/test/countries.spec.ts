import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { BSON, ObjectId } from "mongodb";
import { beforeEach, describe, expect, it } from "vitest";

// The bridge's own path: Mongo document → data-model toPg → the binder that
// writes D1 rows (apps/sync-bridge), into the approved draft DDL.
import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp } from "../src/app.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";

// Express's own response helpers, as Nest's res.json runs them.
const requireFromHere = createRequire(import.meta.url);
const etag = requireFromHere("etag") as (body: Buffer, options: { weak: boolean }) => string;
const fresh = requireFromHere("fresh") as (
  reqHeaders: Record<string, string | undefined>,
  resHeaders: Record<string, string | undefined>,
) => boolean;

const contract = (() => {
  const result = validateContract(
    JSON.parse(readFileSync(new URL("../../../packages/db/contracts/code/countries.json", import.meta.url), "utf8")),
  );
  if (!result.ok) throw new Error("countries contract invalid");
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

/** Loads Mongo-shaped documents exactly as the sync bridge would. */
async function load(...documents: Record<string, unknown>[]) {
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, "gogocash.countries", target, toPg(target.model, BSON.serialize(document)), srcTs);
  }
}

async function get(path = "/countries", init: RequestInit = {}) {
  const response = await createApp().request(path, init, { sql });
  return { response, text: await response.text() };
}

const at = new Date("2026-10-01T03:04:05.678Z");
const TH = {
  _id: new ObjectId("66f0000000000000000000a1"),
  iso2: "TH",
  name: "Thailand",
  timezone: "Asia/Bangkok",
  locale_ids: ["en", "th"],
  payout_rails: ["promptpay"],
  fee_lane: "THB",
  updated_at: at,
  updated_by: "admin-1",
};

describe("GET /countries query", () => {
  it("orders by byte with COLLATE \"C\": PGlite's default collation is C, so only this pin catches a locale-collated database", () => {
    // Production Postgres may default to a locale collation, where "th" sorts
    // before "TZ"; Mongo compares bytes, where "TZ" comes first.
    const source = readFileSync(new URL("../src/w1/countries.ts", import.meta.url), "utf8");
    expect(source).toMatch(/ORDER BY iso2 COLLATE "C" ASC NULLS FIRST, id COLLATE "C" ASC/);
  });
});

describe("GET /countries on Workers, against the bridge's rows", () => {
  it("answers Nest's JSON byte for byte: key order, ISO dates, Express's content type", async () => {
    await load(TH);
    const { response, text } = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(text).toBe(
      '{"countries":[{"iso2":"TH","name":"Thailand","timezone":"Asia/Bangkok","locale_ids":["en","th"],' +
        '"payout_rails":["promptpay"],"fee_lane":"THB","updated_at":"2026-10-01T03:04:05.678Z","updated_by":"admin-1"}]}',
    );
  });

  it("orders as Mongo's sort({ iso2: 1 }) does: byte order, so upper case before lower", async () => {
    await load(
      { ...TH, _id: new ObjectId("66f0000000000000000000b1"), iso2: "vn" },
      { ...TH, _id: new ObjectId("66f0000000000000000000b2"), iso2: "SG" },
      { ...TH, _id: new ObjectId("66f0000000000000000000b3"), iso2: "ID" },
    );
    const { text } = await get();
    expect(JSON.parse(text).countries.map((country: { iso2: string }) => country.iso2)).toEqual(["ID", "SG", "vn"]);
  });

  it("keeps String()'s difference between a missing field and an explicit null", async () => {
    await load(
      { _id: new ObjectId("66f0000000000000000000c1"), iso2: "MY", name: null, locale_ids: ["en"] },
      { _id: new ObjectId("66f0000000000000000000c2"), iso2: "PH" },
    );
    const { text } = await get();
    const [my, ph] = JSON.parse(text).countries;
    expect(my).toEqual({ iso2: "MY", name: "null", timezone: "undefined", locale_ids: ["en"], payout_rails: [], fee_lane: "USD" });
    expect(ph).toEqual({ iso2: "PH", name: "undefined", timezone: "undefined", locale_ids: [], payout_rails: [], fee_lane: "USD" });
  });

  it("puts a null or missing iso2 first, as Mongo sorts it, and prints it as String() does", async () => {
    await load(
      { ...TH, _id: new ObjectId("66f0000000000000000000d1") },
      { _id: new ObjectId("66f0000000000000000000d2"), iso2: null, name: "No code" },
    );
    const { text } = await get();
    expect(JSON.parse(text).countries.map((country: { iso2: string }) => country.iso2)).toEqual(["null", "TH"]);
  });

  it("filters unknown locales and rails, defaults an unknown fee lane, and drops non-string or non-date audit fields", async () => {
    await load({
      ...TH,
      locale_ids: ["en", "xx-unknown", 7],
      payout_rails: ["promptpay", "carrier-pigeon"],
      fee_lane: "GBP",
      updated_by: 42,
    });
    const country = JSON.parse((await get()).text).countries[0];
    expect(country.locale_ids).toEqual(["en"]);
    expect(country.payout_rails).toEqual(["promptpay"]);
    expect(country.fee_lane).toBe("USD");
    expect(country).not.toHaveProperty("updated_by");
  });

  it("answers the compiled seed list while the table is empty", async () => {
    const { text } = await get();
    const { SEEDED_COUNTRIES } = await import("@gogocash/contracts");
    expect(JSON.parse(text)).toEqual({ countries: JSON.parse(JSON.stringify(SEEDED_COUNTRIES)) });
  });
});

describe("GET /countries as Express's res.json writes it", () => {
  it("sends Content-Length and a weak ETag, and answers HEAD with GET's headers and no body", async () => {
    await load(TH);
    const { response, text } = await get();
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(text)));
    expect(response.headers.get("etag")).toBe(etag(Buffer.from(text), { weak: true }));
    const head = await get("/countries", { method: "HEAD" });
    expect(head.response.status).toBe(200);
    expect(head.text).toBe("");
    expect(head.response.headers.get("etag")).toBe(response.headers.get("etag"));
    expect(head.response.headers.get("content-length")).toBe(response.headers.get("content-length"));
  });

  it("answers a conditional GET as fresh@2 decides: 304 with the ETag and no body for a match", async () => {
    await load(TH);
    const { text } = await get();
    const tag = etag(Buffer.from(text), { weak: true });
    for (const headers of [{ "if-none-match": tag }, { "if-none-match": `"other", ${tag.slice(2)}` }, { "if-none-match": 'W/"0-x"' }]) {
      const { response, text: body } = await get("/countries", { headers });
      const notModified = fresh(headers, { etag: tag });
      expect(response.status).toBe(notModified ? 304 : 200);
      expect(response.headers.get("etag")).toBe(tag);
      expect(body).toBe(notModified ? "" : text);
    }
  });

  it("is matched as Express matches it: any case, one trailing slash, and Nest's 404 otherwise", async () => {
    expect((await get("/COUNTRIES/")).response.status).toBe(200);
    const { response, text } = await get("/countrie%73?x=1");
    expect(response.status).toBe(404);
    expect(JSON.parse(text)).toMatchObject({ statusCode: 404, message: "Cannot GET /countrie%73?x=1", path: "/countrie%73?x=[redacted]" });
  });
});
