// W1 S2 op 11, HTTP through the admin pipeline and the app (createAdminApp with the op's
// route): the answers Nest gives over the wire (status, envelope, HEAD, conditional GET),
// the guards, the scope, and the freshness of the snapshot. Every expected envelope is the
// one Nest's SanitisedExceptionFilter writes: {statusCode, message, timestamp, path}.
import { Int32, ObjectId, Timestamp } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { adminFlashSalesListRoute } from "../src/w1/flash-sales.ts";
import { bearer, callAdmin, SESSION_AND_MAINTENANCE_ENV } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const NOW_MS = Date.parse("2026-10-01T03:04:05.678Z");
const NOW_ISO = new Date(NOW_MS).toISOString();
const VIEWER = "64f0c0ffee0000000000b001";
const DASH_READER = "64f0c0ffee0000000000b005";
const EMPTY_SCOPE = "64f0c0ffee0000000000b009";

const oid = (suffix: string, prefix = "65f0") => new ObjectId(prefix + "0".repeat(24 - prefix.length - suffix.length) + suffix);
const nov = (date: number, hour = 0) => new Date(Date.UTC(2026, 10, date, hour));
const CREATED = { createdAt: new Date("2026-09-20T00:00:00.000Z"), updatedAt: new Date("2026-09-21T00:00:00.000Z"), __v: new Int32(0) };

function campaign(id: ObjectId, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { _id: id, market: "TH", title: `t${id.toHexString().slice(-4)}`, subtitle: null, enabled: true, items: [], ...CREATED, ...fields };
}

/** A set shaped like the rows spec's R1: the HQ answer is 06 0b 0a 08 04 03 02 01 05 09 07. */
const R1_ROWS = [
  campaign(oid("01"), { starts_at: nov(1) }),
  campaign(oid("02"), { starts_at: nov(2) }),
  campaign(oid("03"), { market: "TH", starts_at: nov(3) }),
  campaign(oid("04"), { market: ["SG", "TH"], starts_at: nov(4) }),
  campaign(oid("05"), { starts_at: new Date(-220_000_000_000_000) }),
  campaign(oid("06"), { starts_at: [nov(20, 12), nov(28)] }),
  campaign(oid("07"), { starts_at: null }),
  campaign(oid("08"), { market: "SG", starts_at: nov(8) }),
  campaign(oid("09")),
  campaign(oid("0a"), { market: [["TH"]], starts_at: nov(10) }),
  campaign(oid("0b"), { market: [], starts_at: nov(12) }),
];
const R3_IDS = ["06", "0b", "0a", "08", "04", "03", "02", "01", "05", "09", "07"];

let database: AdminDatabase;

beforeAll(async () => {
  database = await adminDatabase();
}, 120_000);

beforeEach(async () => {
  await database.db.exec("DELETE FROM app_config.flash_sale_campaigns");
  await database.clear("identity.useradmins");
  await database.clear("identity.admin_roles");
  await database.clear("app_config.admin_regions");
  await database.bridgeGroup(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await database.close();
});

/** A useradmins row as Mongoose writes it, for a viewer unless `fields` gives a role and scope. */
async function admin(id: string, fields: Record<string, unknown>) {
  await database.load("useradmins", {
    _id: new ObjectId(id),
    email: `${id}@example.test`,
    password: "synthetic-not-a-hash",
    username: id,
    session_version: new Int32(0),
    ...fields,
  });
}

type CallOptions = {
  readonly sub?: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly env?: Record<string, string>;
};

/** One request through the admin app, signed as `sub` (the viewer by default). */
function call(path: string, options: CallOptions = {}) {
  return callAdmin({
    routes: [adminFlashSalesListRoute],
    sql: database.sql,
    nowMs: NOW_MS,
    path,
    init: { method: options.method ?? "GET", headers: { ...bearer({ sub: options.sub ?? VIEWER }, NOW_MS), ...options.headers } },
    env: options.env,
  });
}

/** The ids (last two hex digits) of a 200 answer's campaigns. */
const idsOf = (text: string) => (JSON.parse(text) as { campaigns: { id: string }[] }).campaigns.map((item) => item.id.slice(-2));

describe("H1-H3: the answer over the wire", () => {
  it("H1: a viewer gets 200 in Nest's order, with a JSON type, a length, a weak ETag and no Cache-Control", async () => {
    await admin(VIEWER, { role: "viewer" });
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    const answer = await call("/admin/flash-sales");
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(answer.headers.get("content-length")).toBe(String(Buffer.byteLength(answer.text)));
    expect(answer.headers.get("etag")).toMatch(/^W\//);
    expect(answer.headers.has("cache-control")).toBe(false);
    expect(idsOf(answer.text)).toEqual(R3_IDS);
  });

  it("H2: HEAD answers 200 with no body, the GET's length and ETag", async () => {
    await admin(VIEWER, { role: "viewer" });
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    const get = await call("/admin/flash-sales");
    const head = await call("/admin/flash-sales", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.text).toBe("");
    expect(head.headers.get("content-length")).toBe(get.headers.get("content-length"));
    expect(head.headers.get("etag")).toBe(get.headers.get("etag"));
  });

  it("H3: If-None-Match with * or with the ETag answers 304 with no body", async () => {
    await admin(VIEWER, { role: "viewer" });
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    const get = await call("/admin/flash-sales");
    const etag = get.headers.get("etag") ?? "";
    const star = await call("/admin/flash-sales", { headers: { "if-none-match": "*" } });
    expect(star.status).toBe(304);
    expect(star.text).toBe("");
    const same = await call("/admin/flash-sales", { headers: { "if-none-match": etag } });
    expect(same.status).toBe(304);
    expect(same.text).toBe("");
  });
});

describe("H4-H5: the 400 envelope, and the guards before any campaign statement", () => {
  const envelopes: readonly (readonly [string, string, string])[] = [
    ["/admin/flash-sales?market=T1", "market must be a two-letter country code.", "/admin/flash-sales?market=[redacted]"],
    ["/admin/flash-sales?extra=1", "property extra should not exist", "/admin/flash-sales?extra=[redacted]"],
    [
      "/admin/flash-sales?market=TH&market=SG",
      "market must be shorter than or equal to 8 characters, market must be a string",
      "/admin/flash-sales?market=[redacted]&market=[redacted]",
    ],
  ];
  for (const [path, message, redacted] of envelopes) {
    it(`H4: ${path} answers 400 with Nest's envelope, the query values redacted`, async () => {
      await admin(VIEWER, { role: "viewer" });
      const answer = await call(path);
      expect(answer.status).toBe(400);
      expect(answer.text).toBe(JSON.stringify({ statusCode: 400, message, timestamp: NOW_ISO, path: redacted }));
      expect(answer.headers.get("content-type")).toBe("application/json; charset=utf-8");
    });
  }

  it("H5: a custom role without banner:view answers 403 and reads no campaign", async () => {
    await admin(DASH_READER, { role: "dash-reader", scope: { kind: "hq" } });
    await database.load("admin_roles", {
      _id: oid("0a", "67f0"),
      roleId: "dash-reader",
      label: "Dash reader",
      system: false,
      permissions: ["dashboard:view"],
      ...CREATED,
    });
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    const before = database.sql.statements.length;
    const answer = await call("/admin/flash-sales", { sub: DASH_READER });
    expect(answer.status).toBe(403);
    expect(JSON.parse(answer.text)).toMatchObject({
      statusCode: 403,
      message: "You don't have permission for this action. Ask an administrator if you need access.",
    });
    expect(database.sql.statements.slice(before).some((text) => text.includes("flash_sale_campaigns"))).toBe(false);
  });
});

describe("H6-H8: the 503 and 500 envelopes, and the scope", () => {
  it("H6: a row whose start is a Timestamp answers 503, and the log line holds the reason only", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await admin(VIEWER, { role: "viewer" });
    await database.load("flash_sale_campaigns", campaign(oid("01"), { starts_at: nov(1) }), campaign(oid("b1"), { starts_at: new Timestamp({ t: 1, i: 1 }) }));
    const answer = await call("/admin/flash-sales");
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.text)).toEqual({ statusCode: 503, message: "Service Unavailable", timestamp: NOW_ISO, path: "/admin/flash-sales" });
    expect(warn).toHaveBeenCalledWith("flash_sale_admin_unportable reason=start-sort-key");
  });

  it("H7: an admin_regions row with no countryCodes answers 500 for ?market=T1 (scope first), and 400 for ?extra=1 (the pipe first)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await admin(VIEWER, { role: "viewer" });
    await database.load("admin_regions", { _id: oid("04", "66f0"), slug: "broken", label: "Broken", ...CREATED });
    const market = await call("/admin/flash-sales?market=T1");
    expect(market.status).toBe(500);
    expect(JSON.parse(market.text)).toMatchObject({ statusCode: 500, message: "Internal server error" });
    const extra = await call("/admin/flash-sales?extra=1");
    expect(extra.status).toBe(400);
    expect(JSON.parse(extra.text)).toMatchObject({ statusCode: 400, message: "property extra should not exist" });
  });

  it("H8: a country admin with no codes answers {campaigns: []} and reads no campaign", async () => {
    await admin(EMPTY_SCOPE, { role: "viewer", scope: { kind: "country", countryCodes: [] } });
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    const before = database.sql.statements.length;
    const answer = await call("/admin/flash-sales", { sub: EMPTY_SCOPE });
    expect(answer.status).toBe(200);
    expect(answer.text).toBe('{"campaigns":[]}');
    expect(database.sql.statements.slice(before).some((text) => text.includes("flash_sale_campaigns"))).toBe(false);
  });
});

describe("H9-H10: maintenance, and the path's case", () => {
  it("H9: the route is served with maintenance mode on, which a GET passes", async () => {
    await admin(VIEWER, { role: "viewer" });
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    const answer = await call("/admin/flash-sales", { env: SESSION_AND_MAINTENANCE_ENV });
    expect(answer.status).toBe(200);
    expect(idsOf(answer.text)).toEqual(R3_IDS);
  });

  it("H10: the path is matched whatever its case and a trailing slash, and answers as H1", async () => {
    await admin(VIEWER, { role: "viewer" });
    await database.load("flash_sale_campaigns", ...R1_ROWS);
    const normal = await call("/admin/flash-sales");
    const shouted = await call("/ADMIN/FLASH-SALES/");
    expect(shouted.status).toBe(200);
    expect(shouted.text).toBe(normal.text);
    expect(idsOf(shouted.text)).toEqual(R3_IDS);
  });
});
