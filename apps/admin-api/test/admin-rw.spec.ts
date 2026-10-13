// W1 S4a gaps 4 and 12, end to end: the eight W1 S2 admin reads, served by
// createAdminApp with the Worker's own ROUTES over a SqlClient whose every
// statement runs as admin_rw and nothing else. The database is the D1 draft
// with the bridge's schemas, then packages/db roles/roles.sql and the
// ownership hand-off roles/admin-definer-owner.sql, applied in that order as
// their headers ask. admin_rw holds EXECUTE on the SECURITY DEFINER entry
// points and no table, column or sync privilege; admin_fn_owner owns every
// function after the hand-off and reads exactly the columns they declare. So
// each 200 below proves both grant sets cover the read, on rows the bridge
// wrote, behind the real freshness gate: a caught-up heartbeat on the
// database clock, nothing withheld, the Worker's own clock. A route that
// answers 500 here points at a grant (a declaration or the generated block),
// never at the route: compare its call with packages/db
// test/definer-reads.pglite.spec.ts. Every value is synthetic.
import { readFileSync } from "node:fs";

import type { PGlite, Transaction } from "@electric-sql/pglite";
import { Int32, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_SESSION_SNAPSHOT_QUERY } from "../../../packages/db/src/ddl/admin-session.ts";
import { W1_READS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { ADMIN_FUNCTION_OWNER, adminOwnedFunctions } from "../../../packages/db/src/roles/admin-definer-grants.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { applyForwardPauseSchema } from "../../sync-bridge/src/apply/ownership.ts";
import { applyReverseSchema } from "../../sync-bridge/src/reverse/schema.ts";
import type { SqlClient as BridgeSqlClient, SqlParam as BridgeSqlParam, SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { ROUTES } from "../src/app.ts";
import { bearer, callAdmin } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const ROLES_SQL = readFileSync(new URL("../../../packages/db/roles/roles.sql", import.meta.url), "utf8");
const OWNER_SQL = readFileSync(new URL("../../../packages/db/roles/admin-definer-owner.sql", import.meta.url), "utf8");

const AT = new Date("2026-10-01T03:04:05.678Z");
const HQ_VIEWER = "66a0000000000000000053cc";
const oid = (n: number) => new ObjectId(`65d00000000000000000${n.toString(16).padStart(4, "0")}`);

/** A path each of the eight W1 S2 reads answers (test/routes.spec.ts lists the ops). */
const W1_PATHS = [
  "/admin/countries",
  "/admin/app-open-popups",
  "/admin/auth-provider-availability",
  "/admin/app-chrome",
  "/admin/home-layout?market=TH",
  "/admin/landing-rails",
  "/admin/flash-sales",
  "/admin/floating-widget/TH",
] as const;

/** All admin_rw may run: the session snapshot and the definer calls (packages/db src/ddl/w1-reads.ts). */
const ALLOWED = new Set([ADMIN_SESSION_SNAPSHOT_QUERY, ...Object.values(W1_READS).map((read) => read.call)]);

/** Every function the hand-off gives admin_fn_owner, from the declarations it is generated from. */
const OWNED = adminOwnedFunctions();

/** The bridge's SqlClient contract over PGlite (as packages/db test/definer-reads.pglite.spec.ts). */
function bridgeClient(db: PGlite): BridgeSqlClient {
  const run = async (on: PGlite | Transaction, text: string, params?: readonly BridgeSqlParam[]) => {
    const result = await on.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
  };
  return {
    query: ((text: string, params?: readonly BridgeSqlParam[]) => run(db, text, params)) as SqlQueryable["query"],
    transaction: (fn) =>
      db.transaction((tx) => fn({ query: ((text: string, params?: readonly BridgeSqlParam[]) => run(tx, text, params)) as SqlQueryable["query"] })),
  };
}

async function asAdminRw<T>(db: PGlite, run: () => Promise<T>): Promise<T> {
  await db.exec("SET ROLE admin_rw");
  try {
    return await run();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** The Worker's SqlClient as admin_rw: each statement runs under SET ROLE admin_rw, and `statements` records it. */
function adminRwClient(db: PGlite): SqlClient & { readonly statements: string[] } {
  const statements: string[] = [];
  let busy = false;
  return {
    statements,
    async query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
      // The role is the session's: two statements at once could run one of them outside admin_rw.
      if (busy) throw new Error("admin-rw.spec: two statements at once");
      busy = true;
      statements.push(text);
      try {
        return await asAdminRw(db, async () => ({ rows: (await db.query<Row>(text, params === undefined ? [] : [...params])).rows }));
      } finally {
        busy = false;
      }
    },
  };
}

let database: AdminDatabase;
let worker: SqlClient & { readonly statements: string[] };

beforeAll(async () => {
  database = await adminDatabase();
  // The snapshot's gap-7 lookups read both tables; they stay empty, so nothing is withheld.
  const bridge = bridgeClient(database.db);
  await applyForwardPauseSchema(bridge);
  await applyReverseSchema(bridge);
  await database.db.exec(ROLES_SQL);
  await database.db.exec(OWNER_SQL);
  worker = adminRwClient(database.db);

  // An HQ viewer: no scope resolves as HQ.
  await database.load("useradmins", {
    _id: new ObjectId(HQ_VIEWER),
    email: `${HQ_VIEWER}@example.test`,
    password: "synthetic-not-a-hash",
    username: HQ_VIEWER,
    role: "viewer",
    session_version: new Int32(0),
  });
  await database.load("countries", {
    _id: oid(1),
    iso2: "TH",
    name: "Thailand",
    timezone: "Asia/Bangkok",
    locale_ids: ["en", "th"],
    payout_rails: ["bank", "promptpay", "crypto"],
    fee_lane: "THB",
    updated_at: AT,
    updated_by: "seed:countries",
  });
  await database.load("market_home_layout", { _id: oid(2), market: "TH", modules: [], updated_at: AT, updated_by: "ops" });
  // The base matrix's ios/google cell and TH's overlay of it.
  await database.load(
    "auth_provider_availability",
    { _id: oid(3), platform: "ios", provider: "google", enabled: true },
    { _id: oid(4), platform: "ios", provider: "google", market: "TH", enabled: false },
  );
  await database.load("app_open_popup_sets", { _id: oid(5), market: "TH", popups: [] });
  await database.load("floating_widget_sets", { _id: oid(6), key: "TH", widgets: [] });
  await database.load("market_app_chrome", { _id: oid(7), market: "TH", slot: "bottom_nav_4", destination: "favorites", updated_at: AT, updated_by: "ops" });
  await database.load("flash_sale_campaigns", {
    _id: oid(8),
    market: "TH",
    title: "Synthetic sale",
    subtitle: null,
    enabled: true,
    items: [],
    starts_at: AT,
    ends_at: new Date(AT.getTime() + 86_400_000),
    createdAt: AT,
    updatedAt: AT,
    __v: new Int32(0),
  });
  // No brands, so the rail read sends no offer lookup.
  await database.load("landingrailconfigs", { _id: oid(9), railId: "top", title: "Top", position: new Int32(1), enabled: true, market: "TH" });
}, 120_000);

afterAll(async () => {
  await database?.close();
});

describe("the eight W1 S2 reads, served as admin_rw over the owner hand-off (W1 S4a gaps 4 and 12)", () => {
  for (const path of W1_PATHS) {
    it(`${path} answers 200, sending the snapshot and then only definer calls`, async () => {
      // The caught-up heartbeat a running bridge writes, on the database clock.
      await database.bridgeGroup();
      const before = worker.statements.length;
      const nowMs = Date.now();
      const response = await callAdmin({ routes: ROUTES, sql: worker, nowMs, path, init: { headers: bearer({ sub: HQ_VIEWER }, nowMs) } });
      expect(response.status, response.text).toBe(200);
      const sent = worker.statements.slice(before);
      expect(sent[0]).toBe(ADMIN_SESSION_SNAPSHOT_QUERY);
      expect(sent.length).toBeGreaterThan(1);
      expect(sent.filter((text) => !ALLOWED.has(text))).toEqual([]);
    }, 60_000);
  }
});

describe("admin_rw on its own", () => {
  it("is refused (42501) a D1 table, the bridge's sync schema and the snapshot's envelope helper", async () => {
    for (const probe of [
      `SELECT iso2 FROM app_config.countries`,
      `SELECT state FROM sync.checkpoint`,
      `SELECT "identity"."admin_session__envelope_has_extras"('\\x0500000000'::bytea)`,
    ]) {
      await expect(asAdminRw(database.db, () => database.db.query(probe)), probe).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("the ownership hand-off (packages/db roles/admin-definer-owner.sql)", () => {
  it(`leaves each of the ${OWNED.length} owned functions with admin_fn_owner`, async () => {
    const signatures = OWNED.map((fn) => fn.signature);
    const { rows } = await database.db.query<{ signature: string; owner: string | null }>(
      `SELECT s.signature, pg_get_userbyid(p.proowner) AS owner
         FROM unnest($1::text[]) WITH ORDINALITY AS s (signature, n)
         LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(s.signature)
        ORDER BY s.n`,
      [signatures],
    );
    expect(rows).toEqual(signatures.map((signature) => ({ signature, owner: ADMIN_FUNCTION_OWNER })));
  });
});
