// W1 S4b, end to end: the seven W1 public reads, served by createApp with the
// Worker's own routes over a SqlClient whose every statement runs as
// customer_rw and nothing else. The database is the D1 draft, then packages/db
// roles/roles.sql and the ownership hand-off roles/admin-definer-owner.sql,
// applied in that order as their headers ask. customer_rw holds EXECUTE on the
// ten SECURITY DEFINER public reads (packages/db src/ddl/w1-public-reads.ts)
// and no table, column or sync privilege; public_fn_owner owns those functions
// after the hand-off and reads exactly the columns they declare. So each 200
// below proves both grant sets cover the read, on rows the bridge wrote, and
// each body equals the one the same request gets as the bootstrap superuser.
// A route that answers otherwise points at a grant (a declaration or the
// generated block), never at the route: compare its call with packages/db
// test/definer-reads.pglite.spec.ts. Every value is synthetic.
import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { BSON, Int32, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { modelFor, toPg } from "../../../packages/data-model/src/index.ts";
import { W1_PUBLIC_READS } from "../../../packages/db/src/ddl/w1-public-reads.ts";
import { W1_READS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { validateContract } from "../../../packages/db/src/index.ts";
import { ADMIN_READ_MODEL, PUBLIC_READ_MODEL } from "../../../packages/db/src/roles/admin-definer-grants.ts";
import { applyD1Draft } from "../../../packages/db/src/route-b/apply-draft.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { createBinder } from "../../sync-bridge/src/apply/bind.ts";
import type { SqlQueryable } from "../../sync-bridge/src/sql/client.ts";
import { createApp } from "../src/app.ts";

const ROLES_SQL = readFileSync(new URL("../../../packages/db/roles/roles.sql", import.meta.url), "utf8");
const OWNER_SQL = readFileSync(new URL("../../../packages/db/roles/admin-definer-owner.sql", import.meta.url), "utf8");

const NOW = new Date("2026-10-01T03:04:05.678Z");
const HOUR_MS = 3_600_000;
const oid = (n: number) => new ObjectId(`65e00000000000000000${n.toString(16).padStart(4, "0")}`);
/** Both kill switches on, so the flash sale and the floating widget read the database. */
const FLAGS = { FLASH_SALE_ENABLED: "1", FLOATING_WIDGET_ENABLED: "1" } as const;

/** Requests over the seven routes that together send every public call (test/definer-calls.spec.ts maps each to its calls). */
const REQUESTS = [
  "/countries",
  "/app-open-popups",
  "/app-open-popups?country=SG",
  "/auth/provider-availability?market=TH",
  "/app-chrome?market=TH",
  "/home-layout?market=TH",
  "/flash-sale/current",
  "/floating-widget",
  "/floating-widget?country=SG",
] as const;

/** All customer_rw may run: the public definer calls. */
const PUBLIC_CALLS = new Set(Object.values(W1_PUBLIC_READS).map((read) => read.call));
const ADMIN_CALLS = new Set(Object.values(W1_READS).map((read) => read.call));

let db: PGlite;
let srcTs = 1n;

/** The bridge's write path for one W1 collection: its code contract, the data-model transform, app_config. */
function target(collection: string) {
  const result = validateContract(
    JSON.parse(readFileSync(new URL(`../../../packages/db/contracts/code/${collection}.json`, import.meta.url), "utf8")),
  );
  if (!result.ok) throw new Error(`${collection} contract invalid`);
  return { model: modelFor(result.contract), schema: "app_config" };
}

/** Loads Mongo-shaped documents exactly as the sync bridge would. */
async function load(collection: string, ...documents: Record<string, unknown>[]) {
  const into = target(collection);
  const query = async (text: string, params?: readonly unknown[]) => {
    const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: result.rows.length };
  };
  const bridge: SqlQueryable = { query: query as SqlQueryable["query"] };
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    await binder.writeRows(bridge, `gogocash.${collection}`, into, toPg(into.model, BSON.serialize(document)), srcTs);
  }
}

/** A statement the database refused, with its SQLSTATE (42501 for a missing grant). */
type Refusal = { readonly text: string; readonly code: unknown };

/**
 * The Worker's SqlClient as `role` (null: the bootstrap superuser): each
 * statement runs under SET ROLE, `statements` records it, and `refusals`
 * records each one that failed, so a reader that turns an error into a seed
 * fallback still shows it.
 */
function roleClient(role: string | null): SqlClient & { readonly statements: string[]; readonly refusals: Refusal[] } {
  const statements: string[] = [];
  const refusals: Refusal[] = [];
  let busy = false;
  return {
    statements,
    refusals,
    async query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
      // The role is the session's: two statements at once could run one of them outside it.
      if (busy) throw new Error("customer-rw.spec: two statements at once");
      busy = true;
      statements.push(text);
      try {
        if (role !== null) await db.exec(`SET ROLE ${role}`);
        return { rows: (await db.query<Row>(text, params === undefined ? [] : [...params])).rows };
      } catch (error) {
        refusals.push({ text, code: (error as { code?: unknown }).code });
        throw error;
      } finally {
        if (role !== null) await db.exec("RESET ROLE");
        busy = false;
      }
    },
  };
}

/** Runs one statement as customer_rw. */
async function asCustomerRw(statement: string): Promise<unknown> {
  await db.exec("SET ROLE customer_rw");
  try {
    return await db.query(statement);
  } finally {
    await db.exec("RESET ROLE");
  }
}

const worker = roleClient("customer_rw");
const superuser = roleClient(null);
const app = createApp({ now: () => NOW });

beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  await db.exec(ROLES_SQL);
  await db.exec(OWNER_SQL);

  await load(
    "countries",
    { _id: oid(1), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok", locale_ids: ["en", "th"], payout_rails: ["promptpay"], fee_lane: "THB", updated_at: NOW, updated_by: "seed" },
    { _id: oid(2), iso2: "SG", name: "Singapore", timezone: "Asia/Singapore", locale_ids: ["en"], payout_rails: [], fee_lane: "USD" },
  );
  // No set is named TH, so the TH read falls back to the legacy key 'default'; SG has its own.
  await load("app_open_popup_sets", { _id: oid(3), key: "default", popups: [] }, { _id: oid(4), market: "SG", popups: [] });
  // The base matrix's ios/apple cell and TH's overlay of it.
  await load(
    "auth_provider_availability",
    { _id: oid(5), platform: "ios", provider: "apple", enabled: true },
    { _id: oid(6), platform: "ios", provider: "apple", market: "TH", enabled: false },
  );
  await load("market_app_chrome", { _id: oid(7), market: "TH", slot: "bottom_nav_4", destination: "favorites", updated_at: NOW, updated_by: "ops" });
  await load("market_home_layout", { _id: oid(8), market: "TH", modules: [], updated_at: NOW, updated_by: "ops" });
  // Upcoming within the 12 h lead: answered without the catalogue (a later wave).
  await load("flash_sale_campaigns", {
    _id: oid(9),
    market: "TH",
    title: "Synthetic sale",
    subtitle: null,
    enabled: true,
    items: [],
    starts_at: new Date(NOW.getTime() + HOUR_MS),
    ends_at: new Date(NOW.getTime() + 2 * HOUR_MS),
    createdAt: NOW,
    updatedAt: NOW,
    __v: new Int32(0),
  });
  await load("floating_widget_sets", { _id: oid(10), key: "TH", widgets: [] }, { _id: oid(11), key: "SG", widgets: [] });
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe("the seven W1 public reads, served as customer_rw over the definer hand-off (W1 S4b)", () => {
  for (const path of REQUESTS) {
    it(`${path} answers 200 as customer_rw with the superuser's bytes, sending only public definer calls`, async () => {
      const before = worker.statements.length;
      const response = await app.request(path, {}, { sql: worker, ...FLAGS });
      const text = await response.text();
      expect(response.status, text).toBe(200);
      const reference = await app.request(path, {}, { sql: superuser, ...FLAGS });
      expect(text).toBe(await reference.text());
      const sent = worker.statements.slice(before);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.filter((statement) => !PUBLIC_CALLS.has(statement))).toEqual([]);
    }, 60_000);
  }

  it("sent every public call as customer_rw, never an admin call, and the database refused none of them", () => {
    expect([...new Set(worker.statements)].sort()).toEqual([...PUBLIC_CALLS].sort());
    expect(worker.statements.filter((statement) => ADMIN_CALLS.has(statement))).toEqual([]);
    expect(worker.refusals).toEqual([]);
    expect(superuser.refusals).toEqual([]);
  });
});

describe("customer_rw on its own", () => {
  it("is refused (42501) a W1 table, a column only the admin reads read, the bridge's sync schema and every kind of admin function", async () => {
    for (const probe of [
      `SELECT iso2 FROM app_config.countries`,
      `SELECT updated_by FROM app_config.market_app_chrome`,
      `SELECT "createdAt" FROM app_config.flash_sale_campaigns`,
      `SELECT state FROM sync.checkpoint`,
      `SELECT * FROM app_config.countries__list()`,
      `SELECT * FROM app_config.market_app_chrome__admin_rows()`,
      `SELECT "identity"."admin_session_snapshot"('64f0c0ffee0000000000a001')`,
    ]) {
      await expect(asCustomerRw(probe), probe).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("holds EXECUTE on exactly the ten public entry points, and no table, column, sync or raw privilege", async () => {
    const publicEntryPoints = new Set(PUBLIC_READ_MODEL.functions.filter((fn) => fn.callers.length > 0).map((fn) => fn.signature));
    expect(publicEntryPoints.size).toBe(10);
    for (const fn of [...ADMIN_READ_MODEL.functions, ...PUBLIC_READ_MODEL.functions]) {
      const { rows } = await db.query<{ execute: boolean }>(`SELECT has_function_privilege('customer_rw', $1, 'EXECUTE') AS execute`, [fn.signature]);
      expect(rows[0]!.execute, fn.signature).toBe(publicEntryPoints.has(fn.signature));
    }
    const relations = [...new Set([...ADMIN_READ_MODEL.functions, ...PUBLIC_READ_MODEL.functions].flatMap((fn) => Object.keys(fn.reads)))];
    for (const relation of relations.filter((name) => !name.startsWith("sync."))) {
      const { rows } = await db.query<{ table: boolean; column: boolean }>(
        `SELECT has_table_privilege('customer_rw', $1, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS table,
                has_any_column_privilege('customer_rw', $1, 'SELECT, INSERT, UPDATE, REFERENCES') AS column`,
        [relation],
      );
      expect(rows[0], relation).toEqual({ table: false, column: false });
    }
    const { rows } = await db.query<{ sync: boolean; raw: boolean }>(
      `SELECT has_schema_privilege('customer_rw', 'sync', 'USAGE') AS sync, has_schema_privilege('customer_rw', 'raw', 'USAGE') AS raw`,
    );
    expect(rows[0]).toEqual({ sync: false, raw: false });
  });
});

describe("the ownership hand-off (packages/db roles/admin-definer-owner.sql)", () => {
  it("leaves each public function with public_fn_owner and each admin function with admin_fn_owner", async () => {
    const expected = [
      ...ADMIN_READ_MODEL.functions.map((fn) => ({ signature: fn.signature, owner: ADMIN_READ_MODEL.owner })),
      ...PUBLIC_READ_MODEL.functions.map((fn) => ({ signature: fn.signature, owner: PUBLIC_READ_MODEL.owner })),
    ];
    expect(expected).toHaveLength(27);
    const { rows } = await db.query<{ signature: string; owner: string | null }>(
      `SELECT s.signature, pg_get_userbyid(p.proowner) AS owner
         FROM unnest($1::text[]) WITH ORDINALITY AS s (signature, n)
         LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(s.signature)
        ORDER BY s.n`,
      [expected.map((row) => row.signature)],
    );
    expect(rows).toEqual(expected);
  });
});
