import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import routeManifest from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import { parseRouteManifestV2 } from "../../../packages/api-contract/src/manifest.ts";
import type { GoldenAdminAuth } from "../../../packages/api-contract-golden/src/index.ts";
import { ADMIN_SESSION_SNAPSHOT_QUERY } from "../../../packages/db/src/ddl/admin-session.ts";
import { ADMIN_SESSION_UNAVAILABLE } from "../../../packages/workers-kernel/src/index.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { createApp } from "../../customer-api/src/app.ts";
import { adminHomeLayoutReadRoute, NAME_A_MARKET } from "../src/w1/home-layout.ts";
import { bearer, callAdmin, SESSION_AND_MAINTENANCE_ENV } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";
import * as F from "./support/home-layout-fixtures.ts";

// GET /admin/home-layout on the read model (W1 S2 op 1), PGlite under the
// approved draft. Each test states the answer the recorded Nest scenario gives
// (test/golden/home-layout.suite.ts); the golden replay proves the bytes.

const ADMIN = "/admin/home-layout";
const VIEWER = F.identityId(1);
const TIMESTAMP = new Date(F.NOW_MS).toISOString();

const FORBIDDEN = "You don't have permission for this action. Ask an administrator if you need access.";
const MCP = "This admin MCP read is not allowlisted.";
const TOKEN_NOT_FOUND = "token not found";

/** Each refused spelling (C20–C35) and the path its 400 envelope carries: the query's keys, values redacted. */
const REFUSED_SPELLINGS: readonly (readonly [string, string])[] = [
  [ADMIN, ADMIN],
  [`${ADMIN}?`, ADMIN],
  [`${ADMIN}?market`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=%20%20`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=THA`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=t1`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=t%00h`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=%zz`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=TH&market=SG`, `${ADMIN}?market=[redacted]&market=[redacted]`],
  [`${ADMIN}?market=th&market=`, `${ADMIN}?market=[redacted]&market=[redacted]`],
  [`${ADMIN}?market[]=th`, `${ADMIN}?market[]=[redacted]`],
  [`${ADMIN}?MARKET=th`, `${ADMIN}?MARKET=[redacted]`],
  [`${ADMIN}?country=th`, `${ADMIN}?country=[redacted]`],
  [`${ADMIN}?market=t+h`, `${ADMIN}?market=[redacted]`],
  [`${ADMIN}?market=%E2%80%8Bth`, `${ADMIN}?market=[redacted]`],
];

/** The two-letter codes of the data-shape cases (D01–D21), lower case as the cases ask them. */
const CODES = ["jp", "vn", "sg", "my", "id", "kh", "tl", "ph", "hk", "gb", "la", "mm", "kr", "au", "lm", "bn", "nz", "cn", "in", "us", "de"];
/** The spellings C01–C11, the same on the public route once its prefix is dropped. */
const SPELLINGS = [
  "?market=th",
  "?market=%20th%20",
  "?market=+th+",
  "?market=%E2%80%83th%0A",
  "?market=%74h",
  "?m%61rket=th",
  "?market=th&foo=bar&foo=baz",
  "?market=zz",
  "?market=%C3%9F",
  "?market=%EF%AC%80",
  "?market=%C4%B1d",
];

/** The bytes-level data sets of U02, each loaded into a database of its own with the recorded identities. */
const DATA_SETS: readonly { readonly name: string; readonly documents: readonly (F.Fixture | Uint8Array)[] }[] = [
  { name: "the recorded scenario", documents: F.HL_MAIN_DOCUMENTS },
  { name: "duplicate modules", documents: [F.DUP_MODULES_LAST, F.DUP_MODULES_FIRST] },
  { name: "symbol and array markets with a NUL sibling", documents: [F.NUL_SYMBOL_MARKET, F.NUL_ARRAY_MARKET] },
  { name: "irregular array names", documents: [F.IRREGULAR_MARKET] },
  { name: "a root DBRef", documents: [F.DBREF_TH, F.DBREF_SG] },
  { name: "invalid UTF-8 in updated_by", documents: [F.INVALID_UTF8_TH] },
  { name: "dates outside the JS range", documents: [F.OUT_OF_RANGE_TH, F.OUT_OF_RANGE_SG] },
];

let database: AdminDatabase;

beforeEach(async () => {
  database = await adminDatabase();
}, 60_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

type Send = {
  readonly path: string;
  /** The identity the request signs as; no Authorization header when absent. */
  readonly sub?: string;
  readonly auth?: Partial<GoldenAdminAuth>;
  readonly method?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly sql?: SqlClient;
};

/** One request through the route alone (createAdminApp), as the identity given, with the clock pinned. */
function send(request: Send) {
  return callAdmin({
    routes: [adminHomeLayoutReadRoute],
    sql: request.sql ?? database.sql,
    nowMs: F.NOW_MS,
    path: request.path,
    init: {
      method: request.method,
      headers: request.sub === undefined ? undefined : bearer({ sub: request.sub, ...request.auth }, F.NOW_MS),
    },
    env: request.env,
  });
}

/** The statements that read the layout table. */
const layoutReads = () => database.sql.statements.filter((text) => text.includes("app_config.market_home_layout"));

/** The recorded identities, their custom role, and (unless told not) the recorded scenario's rows, with a fresh bridge heartbeat. */
async function seed({ layout = true }: { readonly layout?: boolean } = {}) {
  await database.load("useradmins", ...F.IDENTITY_DOCUMENTS);
  await database.load("admin_roles", F.CUSTOM_ROLE_DOCUMENT);
  if (layout) await database.load("market_home_layout", ...F.HL_MAIN_DOCUMENTS);
  await database.bridgeGroup();
}

/** The part of an answer two ports must share: a 200's bytes, or a failure's status and message (its path and timestamp are per request). */
function answerOf(status: number, text: string) {
  if (status === 200) return { status, text };
  return { status, message: (JSON.parse(text) as { message: string }).message };
}

describe("GET /admin/home-layout on the read model", () => {
  it("U01: a viewer reads TH as Nest's body, with the JSON type, a weak ETag and no Cache-Control", async () => {
    await seed();
    const response = await send({ path: `${ADMIN}?market=TH`, sub: VIEWER });
    expect(response.status).toBe(200);
    expect(response.text).toBe(F.TH_BODY);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("etag")).toMatch(/^W\/"/);
    expect(response.headers.get("cache-control")).toBeNull();
  });

  it("U02: admin and customer-api answer the same bytes on the same database, for every data shape, code and spelling", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const targets = [...CODES.map((code) => `?market=${code}`), ...SPELLINGS];
    for (const set of DATA_SETS) {
      const shared = await adminDatabase();
      try {
        await shared.load("useradmins", ...F.IDENTITY_DOCUMENTS);
        await shared.load("market_home_layout", ...set.documents);
        await shared.bridgeGroup();
        const publicApp = createApp({ now: () => new Date(F.NOW_MS) });
        for (const target of targets) {
          const admin = await callAdmin({
            routes: [adminHomeLayoutReadRoute],
            sql: shared.sql,
            nowMs: F.NOW_MS,
            path: `${ADMIN}${target}`,
            init: { headers: bearer({ sub: VIEWER }, F.NOW_MS) },
          });
          const publicResponse = await publicApp.request(`/home-layout${target}`, undefined, { sql: shared.sql });
          const publicText = await publicResponse.text();
          expect(answerOf(admin.status, admin.text), `${set.name}: ${target}`).toEqual(answerOf(publicResponse.status, publicText));
        }
      } finally {
        await shared.close();
      }
    }
  }, 120_000);

  it("U03: every refused spelling answers Nest's 400 envelope after the auth query, and reads no layout row", async () => {
    await seed();
    for (const [path, redacted] of REFUSED_SPELLINGS) {
      database.sql.statements.splice(0);
      const response = await send({ path, sub: VIEWER });
      expect(response.status, path).toBe(400);
      expect(JSON.parse(response.text), path).toEqual({ statusCode: 400, message: NAME_A_MARKET, timestamp: TIMESTAMP, path: redacted });
      expect(database.sql.statements, path).toEqual([ADMIN_SESSION_SNAPSHOT_QUERY]);
    }
  });

  it("U04: the guards answer first: with no token nothing is read, and a refused role, MCP or a custom role without a held row never reaches the 400 or a data read", async () => {
    await seed();
    const none = await send({ path: ADMIN });
    expect(none.status).toBe(401);
    expect((JSON.parse(none.text) as { message: string }).message).toBe(TOKEN_NOT_FOUND);
    expect(database.sql.statements).toEqual([]);

    const emptyRole = await send({ path: `${ADMIN}?market=THA`, sub: F.identityId(11) });
    expect(emptyRole.status).toBe(403);
    expect((JSON.parse(emptyRole.text) as { message: string }).message).toBe(FORBIDDEN);
    expect(layoutReads()).toEqual([]);

    const mcp = await send({
      path: `${ADMIN}?market=TH`,
      sub: F.identityId(4),
      auth: { session_channel: "mcp", session_generation: "mcp-gen-1" },
      env: SESSION_AND_MAINTENANCE_ENV,
    });
    expect(mcp.status).toBe(403);
    expect((JSON.parse(mcp.text) as { message: string }).message).toBe(MCP);

    for (const n of [16, 17]) {
      const custom = await send({ path: `${ADMIN}?market=THA`, sub: F.identityId(n) });
      expect(custom.status, `identity ${n}`).toBe(403);
      expect((JSON.parse(custom.text) as { message: string }).message).toBe(FORBIDDEN);
    }
    expect(layoutReads()).toEqual([]);
  });

  it("U05: no geo-scope is applied: a country, an empty country, an unknown region and a galaxy scope each read TH", async () => {
    await seed();
    for (const n of [20, 21, 23, 25]) {
      const response = await send({ path: `${ADMIN}?market=TH`, sub: F.identityId(n) });
      expect(response.status, `identity ${n}`).toBe(200);
      expect(response.text, `identity ${n}`).toBe(F.TH_BODY);
    }
  });

  it("U06: an empty table answers the compiled layout under the asked code, with no audit keys", async () => {
    await seed({ layout: false });
    for (const [path, code] of [
      [`${ADMIN}?market=th`, "TH"],
      [`${ADMIN}?market=ZZ`, "ZZ"],
    ] as const) {
      const response = await send({ path, sub: VIEWER });
      expect(response.status).toBe(200);
      expect(response.text).toBe(F.compiled(code));
    }
  });

  it("U07: a duplicate market loaded in descending order answers the lowest id, the 'first' row", async () => {
    await database.load("useradmins", ...F.IDENTITY_DOCUMENTS);
    await database.load("market_home_layout", F.HL_DUP_SECOND, F.HL_DUP_FIRST);
    await database.bridgeGroup();
    const response = await send({ path: `${ADMIN}?market=th`, sub: VIEWER });
    expect(response.status).toBe(200);
    expect(response.text).toBe(F.recorded("TH", F.TH_JSON, ',"updated_at":"2026-10-01T03:04:05.678Z","updated_by":"first"'));
  });

  it("U07b: an array market and a string market for one code: the array row (the lower id) answers both codes", async () => {
    await database.load("useradmins", ...F.IDENTITY_DOCUMENTS);
    await database.load("market_home_layout", F.HL_ARRAY_FIRST, F.HL_STRING_SECOND);
    await database.bridgeGroup();
    for (const code of ["VN", "FR"]) {
      const response = await send({ path: `${ADMIN}?market=${code.toLowerCase()}`, sub: VIEWER });
      expect(response.status, code).toBe(200);
      expect(response.text, code).toBe(F.recorded(code, F.TH_JSON, ',"updated_by":"array-first"'));
    }
  });

  it("U08: a failed data read is the 500 envelope, with one logged line that holds neither the token value nor the query value", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await seed();
    const failing: SqlClient = {
      query: ((text: string, params?: readonly SqlParam[]) =>
        text.includes("app_config.market_home_layout") ? Promise.reject(new Error("down")) : database.sql.query(text, params)) as SqlClient["query"],
    };
    const response = await send({ path: `${ADMIN}?market=th&token=s3cret`, sub: VIEWER, sql: failing });
    expect(response.status).toBe(500);
    expect(JSON.parse(response.text)).toEqual({
      statusCode: 500,
      message: "Internal server error",
      timestamp: TIMESTAMP,
      path: `${ADMIN}?market=[redacted]&token=[redacted]`,
    });
    expect(errors).toHaveBeenCalledTimes(1);
    const logged = String(errors.mock.calls[0]?.[0]);
    expect(logged).not.toContain("s3cret");
    expect(logged).not.toContain("=th");
  });

  it("U09: HEAD answers 200 with an empty body, and the trailing-slash and upper-case spellings are served", async () => {
    await seed();
    const head = await send({ path: `${ADMIN}?market=th`, sub: VIEWER, method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.text).toBe("");
    for (const path of [`${ADMIN}/?market=th`, `/ADMIN/HOME-LAYOUT?market=th`]) {
      const response = await send({ path, sub: VIEWER });
      expect(response.status, path).toBe(200);
      expect(response.text, path).toBe(F.TH_BODY);
    }
  });

  it("U10: a bridge heartbeat older than 5 s is AuthAdminGuard's 503, with no layout read", async () => {
    await database.load("useradmins", ...F.IDENTITY_DOCUMENTS);
    await database.load("market_home_layout", ...F.HL_MAIN_DOCUMENTS);
    await database.bridgeGroup(60);
    const response = await send({ path: `${ADMIN}?market=th`, sub: VIEWER });
    expect(response.status).toBe(503);
    expect((JSON.parse(response.text) as { message: string }).message).toBe(ADMIN_SESSION_UNAVAILABLE);
    expect(layoutReads()).toEqual([]);
  });

  it("U11: MAINTENANCE_MODE_ENABLED does not refuse a read: the viewer gets TH with no Retry-After", async () => {
    await seed();
    const response = await send({ path: `${ADMIN}?market=TH`, sub: VIEWER, env: SESSION_AND_MAINTENANCE_ENV });
    expect(response.status).toBe(200);
    expect(response.text).toBe(F.TH_BODY);
    expect(response.headers.get("retry-after")).toBeNull();
  });

  it("U12: the refusal text is Nest's, verbatim, in the service the port ports", () => {
    const service = readFileSync(new URL("../../api/src/home-layout/home-layout.service.ts", import.meta.url), "utf8");
    expect(service).toContain(NAME_A_MARKET);
  });

  it("U13: the manifest row this port serves: viewer only, no permission, not MCP, not role_service, maintenance allow, query market", () => {
    const manifest = parseRouteManifestV2(routeManifest);
    const row = manifest.routes.find((route) => route.op === "GET /admin/home-layout");
    expect(row).toMatchObject({
      registration_index: 288,
      guards: ["AuthAdminGuard", "RolesGuard"],
      roles: ["viewer"],
      maintenance: "allow",
      query: [{ key: "market", type: "String", pipes: [] }],
      admin: { permissions: [], mcp_read: false, role_service: false },
    });
  });
});
