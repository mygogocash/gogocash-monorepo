// The g6-roles-drift check (#3015, G6 step 5) on a real replica set, through
// the CLI path (main(), the real registry and connectMongo). The server's
// roles are applied from a plan that lacks the lock's newest collection, as
// they would be after a contract added it: the check FAILs naming that
// collection, PASSes once the current plan is re-applied, and FAILs again on
// a privilege granted out of band. It sends one rolesInfo on admin per run
// and no write, and the guard refuses every other rolesInfo form and every
// role command before it reaches the server.
//
// The last test needs an auth-enabled mongod, so it reuses the G6 harness
// (scripts/migration/test/rs0/g6-auth-harness.mjs, loaded only when it runs)
// and is gated like the G6 suite: skipped without G6_MONGOD_BIN, a failure
// without it under G6_REQUIRE_MONGO=1. It runs the check as an operator who
// holds only viewRole on admin, and proves that a user without viewRole (the
// generated gogocash_ops_rw) is refused the read with code 13. Everything
// here is synthetic.

import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";

import type { Db, MongoClient } from "mongodb";

import { opsRunGrants } from "../../../../scripts/migration/lib/g6-ops-grants.mjs";
import { buildRolePlan, roleCommands, writerMapFromContracts } from "../../../../scripts/migration/lib/g6-roles.mjs";
import { CommandRefusedError, rolesInfoRead } from "../../src/commands.ts";
import { EXIT, main, type Deps } from "../../src/main.ts";
import { registry } from "../../src/steps/index.ts";
import { listedDatabaseName } from "../../src/target.ts";
import type { CommandDocument, DatabaseName, OpsConnection } from "../../src/types.ts";
import { DRY, openRs0, rs0Test } from "./harness.ts";

interface PlanRole {
  role: string;
  privileges: unknown[];
}
interface Plan {
  digest: string;
  roles: PlanRole[];
}

const lockCollections = (): string[] => Object.keys((writerMapFromContracts() as { collections: Record<string, unknown> }).collections);

/** The plan for `database` over `collections` (default: every contract), with the committed ops-run grants. */
function planOver(database: string, collections: readonly string[] = lockCollections()): Plan {
  const map = writerMapFromContracts(collections.map((collection) => ({ namespace: { collection } })));
  return buildRolePlan(map, { database, opsGrants: opsRunGrants() }) as unknown as Plan;
}

async function dropRoles(admin: Db, names: readonly string[]): Promise<void> {
  const { roles } = (await admin.command({ rolesInfo: 1 })) as { roles: Array<{ role: string }> };
  for (const { role } of roles) if (names.includes(role)) await admin.command({ dropRole: role });
}

const lacks = (role: string, collection: string) =>
  new RegExp(`^check: ${role} lacks 8 planned privileges, on 1 collection: ${collection}\\.$`, "m");

rs0Test("g6-roles-drift on rs0: FAIL after a collection is added to the plan, PASS once re-applied, FAIL on an extra privilege; one rolesInfo per run, no write", async () => {
  const rs0 = await openRs0("opsrun_g6drift");
  const admin = rs0.client.db("admin");
  const collections = lockCollections();
  const newest = collections.at(-1)!;
  const plan = planOver(rs0.database);
  const names = plan.roles.map(({ role }) => role);
  // A crashed earlier run of this suite may have left the G6 roles behind.
  await dropRoles(admin, names);
  try {
    const older = planOver(rs0.database, collections.slice(0, -1));
    for (const command of roleCommands(older)) await admin.command(command as CommandDocument);

    const before = rs0.calls.length;
    const drift = await rs0.run(["g6-roles-drift", ...DRY]);
    assert.equal(drift.code, EXIT.CHECK_FAILED, drift.stderr);
    assert.match(drift.stdout, /^check: FAIL$/m);
    assert.match(drift.stdout, lacks("gogocash_api_rw", newest));
    assert.match(drift.stdout, lacks("gogocash_worker_rw", newest));
    assert.match(drift.stdout, new RegExp(`"plan_digest": "${plan.digest}"`));
    assert.match(drift.stdout, /^check: note: G6 step 5: regenerate and re-apply the roles:/m);
    assert.match(drift.stdout, /"missing_collections":2,"missing_privileges":16/);
    assert.deepEqual(rs0.calls.slice(before), [{ database: "admin", command: "rolesInfo" }]);

    // updateRole from the current plan, as the generated mongosh script does.
    for (const command of roleCommands(plan, new Set(names))) await admin.command(command as CommandDocument);
    const passed = await rs0.run(["g6-roles-drift", ...DRY]);
    assert.equal(passed.code, EXIT.OK, passed.stderr);
    assert.match(passed.stdout, /^check: PASS$/m);
    assert.match(passed.stdout, /^check: read-only; no write command was sent \(1 read commands\)\.$/m);

    await admin.command({
      grantPrivilegesToRole: "gogocash_ops_rw",
      privileges: [{ resource: { db: rs0.database, collection: "users" }, actions: ["insert"] }],
    });
    const extra = await rs0.run(["g6-roles-drift", ...DRY]);
    assert.equal(extra.code, EXIT.CHECK_FAILED, extra.stderr);
    assert.match(extra.stdout, /^check: gogocash_ops_rw holds 1 privilege beyond the plan\.$/m);
    assert.deepEqual(rs0.writesSent(), [], "the check never sends a write");

    // Any other rolesInfo form, and every role command, stops at the guard.
    const ctx = rs0.ctx();
    const refused: Array<[DatabaseName, CommandDocument]> = [
      ["admin", { rolesInfo: 1 }],
      ["admin", { rolesInfo: 1, showPrivileges: true, showAuthenticationRestrictions: true }],
      ["admin", { rolesInfo: 1, showPrivileges: true, showBuiltinRoles: true }],
      ["target", rolesInfoRead()],
      ["admin", { createRole: "g6_drift_probe", privileges: [], roles: [] }],
      ["admin", { updateRole: "gogocash_ops_rw", privileges: [], roles: [] }],
      ["admin", { grantPrivilegesToRole: "gogocash_ops_rw", privileges: [] }],
      ["admin", { dropRole: "gogocash_ops_rw" }],
    ];
    for (const [database, doc] of refused) {
      await assert.rejects(ctx.db.command(database, doc), CommandRefusedError, `${database} ${Object.keys(doc).join(",")}`);
    }
    const probe = (await admin.command({ rolesInfo: "g6_drift_probe" })) as { roles: unknown[] };
    const kept = (await admin.command({ rolesInfo: "gogocash_ops_rw" })) as { roles: unknown[] };
    assert.deepEqual(probe.roles, [], "the refused createRole created nothing");
    assert.equal(kept.roles.length, 1, "the refused dropRole dropped nothing");
  } finally {
    await dropRoles(admin, names);
    await rs0.close();
  }
});

// ---------------------------------------------------------------- as an operator with viewRole, with auth

const G6_MONGOD = process.env.G6_MONGOD_BIN;
const G6_REQUIRED = process.env.G6_REQUIRE_MONGO === "1";
const DATABASE = "g6drift_auth";
const VIEWER = "g6_drift_viewer";

interface AuthRs0 {
  port: number;
  admin: MongoClient;
  createRoleUser(role: string): Promise<{ user: string; client: MongoClient }>;
  leaks(text: string): boolean;
  stop(): Promise<void>;
}

interface G6Harness {
  startAuthRs0(options: { mongodBin: string }): Promise<AuthRs0>;
  applyRolePlan(admin: MongoClient, plan: unknown): Promise<Array<{ role: string; outcome: string }>>;
}

/** Registered like the G6 suite's tests: run with G6_MONGOD_BIN, a failure without it under G6_REQUIRE_MONGO=1, else skipped. */
function authTest(name: string, body: (t: TestContext) => Promise<void>): void {
  if (G6_MONGOD) {
    test(name, { timeout: 180_000 }, body);
  } else if (G6_REQUIRED) {
    test(name, () => assert.fail("G6_REQUIRE_MONGO=1 but G6_MONGOD_BIN is not set."));
  } else {
    test(name, { skip: "G6_MONGOD_BIN is not set" }, () => {});
  }
}

/** main() as bin/ops-run.ts runs it, over a client already authenticated as the role's user. */
async function runAs(client: MongoClient, port: number, argv: string[]) {
  const handles: Record<string, Db> = {
    target: client.db(DATABASE),
    admin: client.db("admin"),
    local: client.db("local"),
    config: client.db("config"),
  };
  const sent: string[] = [];
  const connection: OpsConnection = {
    command: async (database: DatabaseName, doc) => {
      sent.push(`${database}:${Object.keys(doc)[0] ?? ""}`);
      const listed = listedDatabaseName(database);
      if (listed !== null) return client.db(listed).command(doc);
      return handles[database]!.command(doc);
    },
    // The suite closes the client.
    close: async () => undefined,
  };
  let stdout = "";
  let stderr = "";
  const deps: Deps = {
    connect: async () => connection,
    g4: { newestScheduledPass: async () => ({ runId: "rs0-drill-1", finishedAt: new Date(Date.now() - 60_000) }) },
    now: () => new Date(),
    // Parsed for the fingerprint and database only; the client above is already connected.
    env: { OPS_RUN_MONGO_URI: `mongodb://127.0.0.1:${port}/${DATABASE}?directConnection=true` },
    steps: registry,
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr, sent };
}

const isUnauthorized = (error: unknown) => {
  assert.equal((error as { code?: unknown }).code, 13, `expected code 13, got ${(error as { code?: unknown }).code}`);
  return true;
};

authTest("g6-roles-drift as an operator holding only viewRole on admin, on an auth-enabled mongod: FAIL after a collection is added, PASS once re-applied; without viewRole the read is refused with code 13", async (t) => {
  const harness = (await import(new URL("../../../../scripts/migration/test/rs0/g6-auth-harness.mjs", import.meta.url).href)) as G6Harness;
  const env = await harness.startAuthRs0({ mongodBin: G6_MONGOD! });
  try {
    const collections = lockCollections();
    const newest = collections.at(-1)!;
    const plan = planOver(DATABASE);
    await harness.applyRolePlan(env.admin, planOver(DATABASE, collections.slice(0, -1)));
    await env.admin.db(DATABASE).collection("users").insertOne({ synthetic: true });
    // The privilege the check needs and no G6 role holds: a G6 plan change for the founder.
    await env.admin.db("admin").command({
      createRole: VIEWER,
      privileges: [{ resource: { db: "admin", collection: "" }, actions: ["viewRole"] }],
      roles: [],
    });
    const viewer = await env.createRoleUser(VIEWER);

    const drift = await runAs(viewer.client, env.port, ["g6-roles-drift", ...DRY]);
    assert.equal(drift.code, EXIT.CHECK_FAILED, drift.stderr);
    assert.match(drift.stdout, lacks("gogocash_api_rw", newest));
    assert.match(drift.stdout, lacks("gogocash_worker_rw", newest));
    assert.match(drift.stdout, /^check: note: 1 custom role in admin is outside the g6-roles\/v1 plan/m);
    assert.deepEqual(drift.sent, ["admin:rolesInfo"]);

    const outcomes = await harness.applyRolePlan(env.admin, plan);
    assert.ok(outcomes.every(({ outcome }) => outcome === "updated"));
    const passed = await runAs(viewer.client, env.port, ["g6-roles-drift", ...DRY]);
    assert.equal(passed.code, EXIT.OK, passed.stderr);
    assert.match(passed.stdout, /^check: PASS$/m);
    assert.match(passed.stdout, new RegExp(`"plan_digest": "${plan.digest}"`));

    // gogocash_ops_rw holds no viewRole: the one read is refused, so the check halts and writes nothing.
    const ops = await env.createRoleUser("gogocash_ops_rw");
    await assert.rejects(ops.client.db("admin").command(rolesInfoRead()), isUnauthorized);
    const refused = await runAs(ops.client, env.port, ["g6-roles-drift", ...DRY]);
    assert.equal(refused.code, EXIT.UNEXPECTED, refused.stderr);
    assert.match(refused.stderr, /^ops-run: plan failed before any write: MongoServerError \(Unauthorized\)$/m);
    assert.deepEqual(refused.sent, ["admin:rolesInfo"]);

    for (const text of [drift.stdout, drift.stderr, passed.stdout, refused.stdout, refused.stderr]) {
      assert.equal(env.leaks(text), false, "a generated secret reached the output");
    }
    t.diagnostic(`g6-roles-drift: viewRole operator FAIL then PASS (plan ${plan.digest}); gogocash_ops_rw refused with code 13`);
  } finally {
    await env.stop();
  }
});
