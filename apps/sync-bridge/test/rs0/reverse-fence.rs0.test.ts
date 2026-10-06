/**
 * A fence against a db-wide grant (#3018 reverse.fence-db-wide-grant; plan
 * §14.2-B, G6). On an auth-enabled throwaway replica set (the same target
 * bridge-cdc-privileges uses: SYNC_BRIDGE_TEST_MONGOD with --auth, or
 * SYNC_BRIDGE_TEST_AUTH_MONGO_URI), proves two halves of the fence:
 *
 * 1. The grants census flags a database-wide write privilege
 *    (`privilege:db-wide-write`) and stays clean when every custom role is
 *    collection-scoped.
 * 2. A reverse consumer write through a role scoped to another collection
 *    halts as Unauthorized (13), keeps the outbox, pages once, and never
 *    writes the document — including in URI mode (CI), which has no mongod
 *    binary to spawn.
 *
 * Synthetic data only. Passwords stay in this process; nothing prints one.
 */

import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import type { Db, Document, MongoClient } from "mongodb";

import { reduceGrants as reduceGrantsRaw } from "../../../../scripts/migration/mongo-auth-census.mjs";
import type { Alert } from "../../src/ops/types.ts";
import { createReverseConsumer, type ReverseConsumer } from "../../src/reverse/consumer.ts";
import type { MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import { createMongoReverseTarget, type ReverseTarget } from "../../src/reverse/mongo-writer.ts";
import { createReverseRunner, type ReverseRunner, type ReverseStep } from "../../src/reverse/runner.ts";
import { loadReverseState, type ReverseStateRow } from "../../src/reverse/state.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import {
  accountsNamespace,
  ID_A,
  insertAccount,
  outboxSeqs,
  prepareAccounts,
  setOwners,
} from "../support/reverse-consumer-suite.ts";
import { ACCOUNTS_SPEC } from "../support/reverse-enqueue-suite.ts";
import { AUTH_URI, MONGOD, openAuthRs0, type AuthRs0 } from "./replica-set.ts";

const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_MONGO === "1";
/**
 * reduceGrants, typed: mongo-auth-census.mjs is plain JS. The return is the
 * grants document (verdict, violations with principal/rule/exempt).
 */
const reduceGrants = reduceGrantsRaw as (
  input: { readonly usersInfo: Document; readonly rolesInfo: Document },
  options?: { readonly exempt?: readonly string[] },
) => {
  readonly verdict: string;
  readonly violations: readonly { readonly principal: string; readonly rule: string; readonly exempt: boolean }[];
};
const TIMEOUT_MS = 30_000;
const VALUE_RE = /example\.invalid|Synthetic value|xxxxxxxx|yyyyyyyy/;
const BREAKGLASS = "sb_breakglass@admin";
const SCOPED_ROLE = "sb_fence_scoped";
const DB_WIDE_ROLE = "sb_fence_db_wide";

interface Fixture {
  readonly rs: AuthRs0;
  readonly database: string;
}

interface Rig {
  readonly consumer: ReverseConsumer;
  readonly runner: ReverseRunner;
  readonly pages: Alert[];
  readonly reports: string[];
}

async function setUp(): Promise<Fixture> {
  const rs = await openAuthRs0();
  try {
    const database = rs.databaseName("fence");
    const admin = rs.admin.db("admin");
    // Collection-scoped DML: the reverse writer's intended shape.
    await admin.command({
      createRole: SCOPED_ROLE,
      privileges: [{ resource: { db: database, collection: "allowed" }, actions: ["find", "insert", "update", "remove"] }],
      roles: [],
    });
    // Database-wide write: what the census must refuse.
    await admin.command({
      createRole: DB_WIDE_ROLE,
      privileges: [{ resource: { db: database, collection: "" }, actions: ["insert"] }],
      roles: [],
    });
    await rs.admin.db(database).createCollection("allowed");
    await rs.admin.db(database).createCollection("accounts");
    return { rs, database };
  } catch (error) {
    await rs.close();
    throw error;
  }
}

let shared: Promise<Fixture> | null = null;
const fixture = (): Promise<Fixture> => (shared ??= setUp());

if (MONGOD || AUTH_URI) {
  after(async () => {
    if (shared !== null) await shared.then((f) => f.rs.close(), () => undefined);
  });
}

function authTest(name: string, body: (f: Fixture, t: TestContext) => Promise<void>): void {
  if (MONGOD || AUTH_URI) {
    test(name, { timeout: 180_000 }, async (t) => body(await fixture(), t));
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_MONGO=1 but neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_AUTH_MONGO_URI is set.");
    });
  } else {
    test(name, { skip: "neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_AUTH_MONGO_URI is set" }, () => {});
  }
}

async function grantReplies(admin: MongoClient): Promise<{ usersInfo: Document; rolesInfo: Document }> {
  const adminDb = admin.db("admin");
  return {
    usersInfo: await adminDb.command({ usersInfo: { forAllDBs: true } }),
    rolesInfo: await adminDb.command({ rolesInfo: 1, showPrivileges: true, showBuiltinRoles: true }),
  };
}

function targetOf(client: MongoClient): ReverseTarget {
  return createMongoReverseTarget(client, { timeoutMS: TIMEOUT_MS });
}

async function withAccounts(
  db: Db,
  fn: (ctx: { readonly db: Db; readonly ns: string; readonly sql: SqlClient; rig(client: MongoClient): Rig }) => Promise<void>,
): Promise<void> {
  const ns = `${db.databaseName}.accounts`;
  const spec: MirrorSpec = { ...ACCOUNTS_SPEC, ns };
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  try {
    await prepareAccounts(sql, spec);
    await fn({
      db,
      ns,
      sql,
      rig(client) {
        const consumer = createReverseConsumer({ sql, target: targetOf(client), namespaces: [accountsNamespace(spec)] });
        const pages: Alert[] = [];
        const reports: string[] = [];
        let clock = 0;
        const runner = createReverseRunner({
          consumer,
          sql,
          alerts: { async send(alert) { pages.push(alert); } },
          report: (line) => reports.push(line),
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
          random: () => 1,
        });
        return { consumer, runner, pages, reports };
      },
    });
  } finally {
    await pg.close();
  }
}

async function assertHalted(
  ctx: { readonly ns: string; readonly sql: SqlClient },
  r: Rig,
  step: ReverseStep,
  expected: { readonly kind: string; readonly detail: string; readonly seqs: readonly string[] },
): Promise<ReverseStateRow> {
  assert.ok(step.kind === "halted", step.kind);
  assert.equal(step.haltKind, expected.kind);
  assert.equal(step.marked, true);
  const row = await loadReverseState(ctx.sql);
  assert.equal(row.state, "HALTED");
  assert.equal(row.haltCode, "mongo-write-failed");
  assert.equal(row.haltKind, expected.kind);
  assert.equal(row.haltNs, ctx.ns);
  assert.equal(row.haltDetail, expected.detail);
  assert.deepEqual(r.pages, [{ kind: "halt", code: `reverse.mongo-write-failed.${expected.detail}`, ns: ctx.ns }]);
  assert.deepEqual(await outboxSeqs(ctx.sql), expected.seqs, "every row kept");
  assert.doesNotMatch(JSON.stringify({ row, pages: r.pages, reports: r.reports, step }), VALUE_RE);
  return row;
}

authTest(
  "the grants census flags a db-wide write grant and passes when every custom role is collection-scoped",
  async (f) => {
    const dbWide = await f.rs.connectAsRole(DB_WIDE_ROLE);
    const scoped = await f.rs.connectAsRole(SCOPED_ROLE);
    try {
      // The over-grant can write any collection — use a non-accounts name so
      // the Unauthorized (13) half of this fixture still sees an empty accounts.
      await dbWide.db(f.database).collection("probe").insertOne({ probe: 1 });
      // The scoped role writes only its own collection.
      await scoped.db(f.database).collection("allowed").insertOne({ probe: 1 });

      const withWide = reduceGrants(await grantReplies(f.rs.admin), { exempt: [BREAKGLASS] });
      assert.equal(withWide.verdict, "FAIL");
      const wideHits = withWide.violations.filter(
        (v: { readonly rule: string; readonly exempt: boolean }) => v.rule === "privilege:db-wide-write" && !v.exempt,
      );
      assert.ok(wideHits.length >= 1, "at least one principal carries privilege:db-wide-write");

      // Drop the db-wide user so a second census sees only the scoped role.
      const wideUser = wideHits[0]!.principal.split("@")[0]!;
      await f.rs.admin.db("admin").command({ dropUser: wideUser });

      const clean = reduceGrants(await grantReplies(f.rs.admin), { exempt: [BREAKGLASS] });
      assert.equal(
        clean.violations.filter((v: { readonly rule: string; readonly exempt: boolean }) => v.rule === "privilege:db-wide-write" && !v.exempt)
          .length,
        0,
        "collection-scoped roles alone are not a db-wide write",
      );
    } finally {
      await dbWide.close();
      await scoped.close();
    }
  },
);

authTest(
  "a reverse write outside bridge_reverse's collection scope halts as Unauthorized (13) on the auth-enabled rs0",
  async (f) => {
    const writer = await f.rs.connectAsRole(SCOPED_ROLE);
    try {
      // Scope works on the allowed collection, so the refusal below is about scope.
      await writer.db(f.database).collection("allowed").insertOne({ probe: 1 });

      await withAccounts(f.rs.admin.db(f.database), async (ctx) => {
        await setOwners(ctx.sql, { profile: "pg" }, ctx.ns);
        await insertAccount(ctx.sql, ID_A, { displayName: "Synthetic value A" });
        const seqs = await outboxSeqs(ctx.sql);
        const r = ctx.rig(writer);

        await assertHalted(ctx, r, await r.runner.step(), { kind: "rejection", detail: "13", seqs });
        assert.equal(await ctx.db.collection("accounts").countDocuments(), 0);
      });
    } finally {
      await writer.close();
    }
  },
);
