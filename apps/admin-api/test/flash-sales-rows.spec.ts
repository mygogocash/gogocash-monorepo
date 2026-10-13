// W1 S2 op 11, the rows behind GET /admin/flash-sales (src/w1/flash-sales-rows.ts):
// Mongo's order (find(filter).sort({ starts_at: -1, _id: -1 }).limit(200)), the market
// and start rules for held values, the 503 shapes, and the three SQL statements. The
// expected id orders were checked against mongod 8.0.28 (the op 11 plan, sections 4 and 8.2).
// A row's id is shown by its last two hex digits, as the plan writes it.
import { BSON, BSONSymbol, Int32, ObjectId, Timestamp } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { W1_READS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { HQ_ACCESS, type AdminGeoAccess } from "../../../packages/workers-kernel/src/index.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { ADMIN_LIST_LIMIT, ALL_CAMPAIGNS_SQL, MARKETS_CAMPAIGNS_SQL, MARKET_CAMPAIGNS_SQL, SIDE_SCAN_LIMIT } from "../src/w1/flash-sales-rows.ts";
import { listFlashSalesAdmin } from "../src/w1/flash-sales.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const HOUR = 3_600_000;
/** A 24-digit id: the prefix, zeros, then the suffix. */
const oid = (suffix: string, prefix = "65f0") => new ObjectId(prefix + "0".repeat(24 - prefix.length - suffix.length) + suffix);
/** The i-th id of a series, as its hex digits. */
const seriesId = (i: number, prefix = "65f1") => new ObjectId(prefix + i.toString(16).padStart(20, "0"));
/** A 2026 November date (month index 10), in UTC. */
const nov = (date: number, hour = 0) => new Date(Date.UTC(2026, 10, date, hour));
const CREATED = { createdAt: new Date("2026-09-20T00:00:00.000Z"), updatedAt: new Date("2026-09-21T00:00:00.000Z"), __v: new Int32(0) };

/** A TH campaign with no start, unless `fields` gives one; the fields Mongoose writes beside it. */
function campaign(id: ObjectId, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { _id: id, market: "TH", title: `t${id.toHexString().slice(-4)}`, subtitle: null, enabled: true, items: [], ...CREATED, ...fields };
}

/** BSON bytes with one field name renamed to another name of the same length: a repeated name, as bytes can carry. */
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

/** The last two hex digits of each row's id (a DBRef-shaped row has no id, so it reads ""). */
const ids = (campaigns: readonly { readonly id: string }[]) => campaigns.map((campaign) => campaign.id.slice(-2));

/** The access of a country admin with `codes` as the scope and as the resolved set. */
const scoped = (codes: string[]): AdminGeoAccess => ({ scope: { kind: "country", countryCodes: codes }, countrySet: codes }) as AdminGeoAccess;

const count = (text: string, part: string) => text.split(part).length - 1;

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

/** The database's statements, each one recorded with its parameters. */
function capture() {
  const calls: { text: string; params: readonly SqlParam[] }[] = [];
  const sql: SqlClient = {
    query: <Row extends Record<string, unknown>>(text: string, params: readonly SqlParam[] = []) => {
      calls.push({ text, params });
      return database.sql.query<Row>(text, params);
    },
  };
  return { sql, calls };
}

const list = (market?: string, access: AdminGeoAccess = HQ_ACCESS) =>
  listFlashSalesAdmin(database.sql, market === undefined ? {} : { market }, async () => access);

const R1_ROWS = [
  campaign(oid("01"), { starts_at: nov(1) }),
  campaign(oid("02"), { starts_at: nov(2) }),
  campaign(oid("03"), { market: new BSONSymbol("TH"), starts_at: nov(3) }),
  campaign(oid("04"), { market: ["SG", "TH"], starts_at: nov(4) }),
  campaign(oid("05"), { starts_at: new Date(-220_000_000_000_000) }),
  campaign(oid("06"), { starts_at: [nov(20, 12), nov(28)] }),
  campaign(oid("07"), { starts_at: null }),
  campaign(oid("08"), { market: "SG", starts_at: nov(8) }),
  campaign(oid("09")),
  campaign(oid("0a"), { market: [["TH"]], starts_at: nov(10) }),
  campaign(oid("0b"), { market: [], starts_at: nov(12) }),
];

describe("R1-R3: the page, the side, and the market rule for held values", () => {
  it("R1: market=TH takes the typed and the held matches, in Mongo's order", async () => {
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    expect(ids((await list("TH")).campaigns)).toEqual(["06", "04", "03", "02", "01", "05", "09", "07"]);
  });

  it("R2: a scoped admin with no market gets its markets, held arrays included", async () => {
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    expect(ids((await list(undefined, scoped(["SG"]))).campaigns)).toEqual(["08", "04"]);
  });

  it("R3: HQ with no market gets every row, the nested and the empty market included", async () => {
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    expect(ids((await list()).campaigns)).toEqual(["06", "0b", "0a", "08", "04", "03", "02", "01", "05", "09", "07"]);
  });
});

describe("R4: held and out-of-range values, a repeated appearance key, and a root DBRef", () => {
  it("R4: the mapping of each row, in Mongo's order", async () => {
    // The plan writes 9.3e18 for the held starts. That is past int64 (9.22e18), so BSON cannot store it;
    // 9.3e15 is on the same side of every bound (past timestamptz, outside the JS Date range).
    await database.load(
      "flash_sale_campaigns",
      BSON.serialize(campaign(oid("01"), { starts_at: nov(1) })),
      withRawDate(BSON.serialize(campaign(oid("02"), { starts_at: nov(2) })), "starts_at", 8_700_000_000_000_000n),
      withRawDate(BSON.serialize(campaign(oid("03"), { starts_at: nov(3) })), "starts_at", 9_300_000_000_000_000n),
      withRawDate(BSON.serialize(campaign(oid("04"), { starts_at: nov(4) })), "starts_at", -9_300_000_000_000_000n),
      renameField(BSON.serialize(campaign(oid("05"), { starts_at: nov(5), appearance: { presex: "coral", preset: "blue" } })), "presex", "preset"),
      BSON.serialize({ _id: oid("06"), $ref: "x", $id: 1, market: "TH", title: "dbref", starts_at: nov(6) }),
    );
    const { campaigns } = await list("TH");
    expect(ids(campaigns)).toEqual(["03", "02", "", "05", "01", "04"]);
    expect(campaigns[0]).toMatchObject({ startsAt: "" });
    expect(campaigns[1]).toMatchObject({ startsAt: "" });
    expect(campaigns[2]).toEqual({ id: "", market: "", title: "", subtitle: null, startsAt: "", endsAt: "", enabled: false, items: [], createdAt: "", updatedAt: "" });
    expect(campaigns[3]).toMatchObject({ appearance: { preset: "blue" } });
    expect(campaigns[5]).toMatchObject({ startsAt: "" });
  });

  it("R5: two rows with the same start are ordered by the higher _id first", async () => {
    await database.load("flash_sale_campaigns", campaign(oid("a1"), { starts_at: nov(7) }), campaign(oid("a2"), { starts_at: nov(7) }));
    expect(ids((await list("TH")).campaigns)).toEqual(["a2", "a1"]);
  });
});

describe("R6-R8: the 200 cap and the null group", () => {
  it("R6: 205 dated rows answer the 200 latest, i = 204 down to 5", async () => {
    const rows = Array.from({ length: 205 }, (_, i) => campaign(seriesId(i), { starts_at: new Date(Date.UTC(2026, 0, 1) + i * HOUR) }));
    await database.load("flash_sale_campaigns", ...rows);
    const { campaigns } = await list();
    expect(campaigns).toHaveLength(ADMIN_LIST_LIMIT);
    expect(campaigns[0]?.id).toBe(seriesId(204).toHexString());
    expect(campaigns[199]?.id).toBe(seriesId(5).toHexString());
  }, 60_000);

  it("R7: a row with no start and one before 4713 BC do not change the 200", async () => {
    const rows = Array.from({ length: 205 }, (_, i) => campaign(seriesId(i), { starts_at: new Date(Date.UTC(2026, 0, 1) + i * HOUR) }));
    await database.load("flash_sale_campaigns", ...rows, campaign(seriesId(300, "65f2")), campaign(seriesId(301, "65f2"), { starts_at: new Date(-220_000_000_000_000) }));
    const { campaigns } = await list();
    expect(campaigns).toHaveLength(ADMIN_LIST_LIMIT);
    expect(campaigns[0]?.id).toBe(seriesId(204).toHexString());
    expect(campaigns[199]?.id).toBe(seriesId(5).toHexString());
  }, 60_000);

  it("R8: null-start rows fill the cap after the dated ones, the higher _id first, and x1 is cut", async () => {
    const x1 = oid("f1");
    const x2 = oid("f2");
    const dated = (n: number) => Array.from({ length: n }, (_, i) => campaign(seriesId(i), { starts_at: new Date(Date.UTC(2026, 0, 1) + i * HOUR) }));

    await database.load("flash_sale_campaigns", ...dated(199), campaign(x1), campaign(x2, { starts_at: null }));
    const full = (await list()).campaigns;
    expect(full).toHaveLength(ADMIN_LIST_LIMIT);
    expect(full[198]?.id).toBe(seriesId(0).toHexString());
    expect(full[199]?.id).toBe(x2.toHexString());

    await database.db.exec("DELETE FROM app_config.flash_sale_campaigns");
    await database.load("flash_sale_campaigns", ...dated(198), campaign(x1), campaign(x2, { starts_at: null }));
    expect(ids((await list()).campaigns).slice(198)).toEqual(["f2", "f1"]);
  }, 60_000);
});

describe("R9-R13: the shapes that answer 503 rather than a guess", () => {
  const BAD_STARTS: readonly (readonly [string, unknown])[] = [
    ["a string", "2026-12-31"],
    ["a Timestamp", new Timestamp({ t: 1, i: 1 })],
    ["an empty array", []],
    ["a mixed array", ["x", nov(5)]],
  ];

  for (const [label, value] of BAD_STARTS) {
    it(`R9: a matched row whose start is ${label} answers 503 (start-sort-key) for market=TH`, async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await database.load("flash_sale_campaigns", campaign(oid("01"), { starts_at: nov(1) }), campaign(oid("b1"), { starts_at: value }));
      await expect(list("TH")).rejects.toMatchObject({ status: 503 });
      expect(warn).toHaveBeenCalledWith("flash_sale_admin_unportable reason=start-sort-key");
    });

    it(`R10: the same row in market VN is not matched by market=TH (its start is ${label})`, async () => {
      await database.load("flash_sale_campaigns", campaign(oid("01"), { starts_at: nov(1) }), campaign(oid("b1"), { market: "VN", starts_at: value }));
      expect(ids((await list("TH")).campaigns)).toEqual(["01"]);
    });
  }

  it("R11: a repeated starts_at (bytes) answers 503 (duplicate-sort-field)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bytes = renameField(BSON.serialize(campaign(oid("c1"), { starts_at: nov(3), startsxat: nov(4) })), "startsxat", "starts_at", 0x09);
    await database.load("flash_sale_campaigns", bytes);
    await expect(list("TH")).rejects.toMatchObject({ status: 503 });
    expect(warn).toHaveBeenCalledWith("flash_sale_admin_unportable reason=duplicate-sort-field");
  });

  it("R12: a repeated market (bytes) answers 503 for a matching code, is excluded otherwise, and reads its last copy under HQ", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bytes = renameField(BSON.serialize({ _id: oid("c2"), markex: "VN", market: "TH", title: "rep", subtitle: null, enabled: true, items: [], starts_at: nov(5) }), "markex", "market");
    await database.load("flash_sale_campaigns", bytes);
    await expect(list("TH")).rejects.toMatchObject({ status: 503 });
    expect(warn).toHaveBeenCalledWith("flash_sale_admin_unportable reason=duplicate-filter-field");
    expect((await list("SG")).campaigns).toEqual([]);
    const everyone = await list();
    expect(ids(everyone.campaigns)).toEqual(["c2"]);
    expect(everyone.campaigns[0]).toMatchObject({ market: "TH" });
  });

  it("R13: 1,001 null-start rows answer 503 (scan-limit); 1,000 answer the 200 highest ids", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await database.load("flash_sale_campaigns", ...Array.from({ length: SIDE_SCAN_LIMIT + 1 }, (_, i) => campaign(seriesId(i, "65f3"))));
    await expect(list()).rejects.toMatchObject({ status: 503 });
    expect(warn).toHaveBeenCalledWith("flash_sale_admin_unportable reason=scan-limit");

    await database.db.exec("DELETE FROM app_config.flash_sale_campaigns");
    await database.load("flash_sale_campaigns", ...Array.from({ length: SIDE_SCAN_LIMIT }, (_, i) => campaign(seriesId(i, "65f3"))));
    const { campaigns } = await list();
    expect(campaigns).toHaveLength(ADMIN_LIST_LIMIT);
    expect(campaigns[0]?.id).toBe(seriesId(SIDE_SCAN_LIMIT - 1, "65f3").toHexString());
    expect(campaigns[199]?.id).toBe(seriesId(SIDE_SCAN_LIMIT - ADMIN_LIST_LIMIT, "65f3").toHexString());
  }, 120_000);
});

describe("R14-R16: the market that Postgres text cannot hold, the SQL text, and no read for an empty scope", () => {
  it("R14: a held market holding a NUL code is matched, and the statement gets only the text codes", async () => {
    await database.load("flash_sale_campaigns", BSON.serialize({ _id: oid("e1"), market: ["T\u0000H"], title: "nul", subtitle: null, enabled: true, items: [], starts_at: nov(9), ...CREATED }));
    const { sql, calls } = capture();
    const answer = await listFlashSalesAdmin(sql, {}, async () => scoped(["TH", "T\u0000H"]));
    expect(ids(answer.campaigns)).toEqual(["e1"]);
    expect(calls.map((call) => call.text)).toEqual([MARKETS_CAMPAIGNS_SQL]);
    expect(calls[0]?.params).toEqual([["TH"]]);
  });

  it("R15: the three statements carry the collations, the order, the limits and the fidelity columns, and no jsonb copy", () => {
    // W1 S4a: each statement is a definer function's body (packages/db src/ddl/w1-reads.ts); the module sends its call.
    const reads = [W1_READS.flashSaleCampaignsAll, W1_READS.flashSaleCampaignsMarket, W1_READS.flashSaleCampaignsMarkets];
    expect([ALL_CAMPAIGNS_SQL, MARKET_CAMPAIGNS_SQL, MARKETS_CAMPAIGNS_SQL]).toEqual(reads.map((read) => read.call));
    for (const { body: text } of reads) {
      expect(count(text, 'id COLLATE "C" DESC')).toBe(2);
      for (const part of ["ORDER BY starts_at DESC", `LIMIT ${ADMIN_LIST_LIMIT}`, `LIMIT ${SIDE_SCAN_LIMIT + 1}`, "appearance_ejson::text", "items_ejson::text", "_extra_ejson::text", "extract(epoch FROM starts_at)"]) {
        expect(text).toContain(part);
      }
      expect(text).not.toMatch(/\bappearance\b/);
      expect(text).not.toMatch(/\bitems\b/);
      expect(text).not.toMatch(/\b_extra\b/);
    }
    expect(count(W1_READS.flashSaleCampaignsMarket.body, 'market COLLATE "C"')).toBe(2);
    expect(count(W1_READS.flashSaleCampaignsMarkets.body, 'market COLLATE "C"')).toBe(2);
  });

  it("R16: an empty scope, and a scoped admin's out-of-scope market, answer {campaigns: []} with zero statements", async () => {
    const { sql, calls } = capture();
    await expect(listFlashSalesAdmin(sql, {}, async () => scoped([]))).resolves.toEqual({ campaigns: [] });
    await expect(listFlashSalesAdmin(sql, { market: "SG" }, async () => scoped(["TH"]))).resolves.toEqual({ campaigns: [] });
    expect(calls).toEqual([]);
  });
});
