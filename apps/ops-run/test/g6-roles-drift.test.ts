/**
 * The g6-roles-drift check (#3015, G6 step 5): a read-only comparison of the
 * live custom roles in admin with the g6-roles/v1 plan the image generates
 * from its plan lock and ops-run manifests, and the guard pin on the one
 * command it sends. Every reply here is synthetic, from a fake behind the
 * real guard; the rs0 suite runs it against a real mongod.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";

import { BSON, Double } from "mongodb";

import { opsRunGrants } from "../../../scripts/migration/lib/g6-ops-grants.mjs";
import { buildPlanLock, buildRolePlan, writerMapFromContracts } from "../../../scripts/migration/lib/g6-roles.mjs";
import { CommandRefusedError, classifyCommand, createCommandGuard, rolesInfoRead } from "../src/commands.ts";
import { EXIT, createRegistry, main, type Deps } from "../src/main.ts";
import { createG6RolesDrift, g6RolesDrift, type G6RolesDriftReport } from "../src/steps/g6-roles-drift.ts";
import { registry } from "../src/steps/index.ts";
import type { CheckContext, CommandDocument, DatabaseName, OpsDb } from "../src/types.ts";

const TARGET = "g6db";
const ADDED = "g6_drift_added";
const STEP5 = "G6 step 5: regenerate and re-apply the roles";
const LOCK = JSON.parse(readFileSync(new URL("../../../docs/migration/g6-plan.lock.json", import.meta.url), "utf8")) as {
  database: string;
  plan_digest: string;
  collections: string[];
};

interface Privilege {
  resource: Record<string, unknown>;
  actions: string[];
}
interface LiveRole {
  role: string;
  db: string;
  isBuiltin?: boolean;
  privileges: Privilege[];
  roles: unknown[];
  inheritedRoles?: unknown[];
  inheritedPrivileges?: Privilege[];
}
interface PlanRole {
  role: string;
  privileges: Privilege[];
}

/** The plan the image generates for `database`, as the CLI would print it for the same commit. */
function planFor(database = TARGET): { digest: string; roles: PlanRole[] } {
  return buildRolePlan(writerMapFromContracts(), { database, opsGrants: opsRunGrants() }) as unknown as {
    digest: string;
    roles: PlanRole[];
  };
}

/** The rolesInfo reply of a server whose admin holds exactly `roles`. */
function liveFrom(roles: readonly PlanRole[]): LiveRole[] {
  return roles.map(({ role, privileges }) => ({
    role,
    db: "admin",
    isBuiltin: false,
    privileges: structuredClone(privileges),
    roles: [],
    inheritedRoles: [],
    inheritedPrivileges: structuredClone(privileges),
  }));
}

interface Sent {
  database: DatabaseName;
  doc: CommandDocument;
}

/** A fake server that answers only the check's rolesInfo, behind the real guard. */
function fakeServer(reply: () => unknown) {
  const sent: Sent[] = [];
  const inner: OpsDb = {
    async command(database, doc) {
      sent.push({ database, doc });
      if (Object.keys(doc)[0] === "rolesInfo" && database === "admin") return reply() as Record<string, unknown>;
      throw new Error("fake has no handler for this command");
    },
  };
  const guard = createCommandGuard(inner);
  return { db: guard.db, guard, sent };
}

const ctxFor = (db: OpsDb, database = TARGET): CheckContext => ({ db, database, mode: "dry-run", postApply: false });
const bytesOf = (doc: CommandDocument): Buffer => Buffer.from(BSON.serialize(doc, { ignoreUndefined: false }));
const roleOf = (report: G6RolesDriftReport, name: string) => {
  const role = report.roles.find((entry) => entry.role === name);
  assert.ok(role, `no ${name} in the report`);
  return role;
};

// ---------------------------------------------------------------- the guard pin

test("rolesInfoRead is exactly {rolesInfo: 1, showPrivileges: true}", () => {
  assert.deepEqual(rolesInfoRead(), { rolesInfo: 1, showPrivileges: true });
  assert.equal(Object.keys(rolesInfoRead()).join(), "rolesInfo,showPrivileges");
});

test("the guard allows rolesInfo only as rolesInfoRead() on admin, byte for byte", () => {
  assert.equal(classifyCommand("admin", rolesInfoRead()).kind, "read");
  const refused: Array<[DatabaseName, CommandDocument]> = [
    ["target", rolesInfoRead()],
    ["local", rolesInfoRead()],
    ["config", rolesInfoRead()],
    ["listed:other", rolesInfoRead()],
    ["admin", { rolesInfo: 1 }],
    ["admin", { rolesInfo: 1, showPrivileges: false }],
    ["admin", { rolesInfo: 1, showPrivileges: true, showBuiltinRoles: true }],
    ["admin", { rolesInfo: 1, showPrivileges: true, showAuthenticationRestrictions: true }],
    ["admin", { rolesInfo: { role: "gogocash_api_rw", db: "admin" }, showPrivileges: true }],
    ["admin", { rolesInfo: new Double(1), showPrivileges: true }],
    ["admin", { showPrivileges: true, rolesInfo: 1 }],
  ];
  for (const [database, doc] of refused) {
    const verdict = classifyCommand(database, doc);
    assert.equal(verdict.kind, "forbidden", `${database} ${JSON.stringify(doc)}`);
  }
  // grant* stays off the allowlist. createRole / updateRole / dropRole for a
  // plan role are writes (g6-roles-create / g6-roles-revoke); a bare name or
  // an unplanned role is still forbidden.
  for (const name of ["grantPrivilegesToRole", "revokePrivilegesFromRole", "grantRolesToUser"]) {
    assert.equal(classifyCommand("admin", { [name]: "gogocash_api_rw" }).kind, "forbidden", name);
  }
  assert.equal(classifyCommand("admin", { createRole: "gogocash_api_rw" }).kind, "forbidden");
  assert.equal(classifyCommand("admin", { dropRole: "g6_drift_probe" }).kind, "forbidden");
  assert.equal(
    classifyCommand("admin", { createRole: "gogocash_api_rw", privileges: [], roles: [] }).kind,
    "write",
  );
  assert.equal(classifyCommand("admin", { dropRole: "gogocash_api_rw" }).kind, "write");
});

test("a refused rolesInfo never reaches the server", async () => {
  const server = fakeServer(() => ({ ok: 1, roles: [] }));
  await assert.rejects(server.db.command("admin", { rolesInfo: 1, showPrivileges: true, showBuiltinRoles: true }), CommandRefusedError);
  await assert.rejects(server.db.command("target", rolesInfoRead()), CommandRefusedError);
  assert.deepEqual(server.sent, []);
});

// ---------------------------------------------------------------- the check

test("g6-roles-drift is a registered read-only check with no apply path", () => {
  assert.equal(registry.get("g6-roles-drift"), g6RolesDrift);
  assert.equal(g6RolesDrift.kind, "check");
  assert.equal(g6RolesDrift.id, "g6-roles-drift");
  const fields = g6RolesDrift as unknown as Record<string, unknown>;
  for (const name of ["apply", "verify", "preApplyDump", "requiresPreApplyDump"]) assert.equal(fields[name], undefined, name);
  assert.match(g6RolesDrift.summary, /viewRole/);
});

test("PASS when admin holds exactly the plan: one rolesInfo on admin, the target's plan digest, zero counts", async () => {
  const plan = planFor();
  const server = fakeServer(() => ({ ok: 1, roles: liveFrom(plan.roles) }));
  const report = await g6RolesDrift.plan(ctxFor(server.db));
  assert.deepEqual(server.sent.length, 1);
  assert.equal(server.sent[0]!.database, "admin");
  assert.deepEqual(bytesOf(server.sent[0]!.doc), bytesOf(rolesInfoRead()));
  assert.deepEqual(server.guard.sent, { reads: 1, writes: 0 });

  assert.equal(report.target, TARGET);
  assert.equal(report.plan_schema, "g6-roles/v1");
  assert.equal(report.plan_digest, plan.digest);
  assert.equal(report.lock_database, LOCK.database);
  assert.equal(report.lock_plan_digest, LOCK.plan_digest);
  assert.equal(report.plan_collections, LOCK.collections.length);
  assert.equal(report.live_custom_roles, plan.roles.length);
  assert.equal(report.unplanned_roles, 0);
  assert.deepEqual(
    report.roles.map((role) => role.role),
    plan.roles.map((role) => role.role),
  );
  for (const role of report.roles) {
    assert.deepEqual(role, { role: role.role, present: true, missing_privileges: 0, extra_privileges: 0, missing_collections: [], inherited_roles: 0 });
  }
  assert.deepEqual(g6RolesDrift.evaluate(report), { ok: true, reasons: [], notes: [] });
  assert.deepEqual(g6RolesDrift.counts(report), {
    extra_privileges: 0,
    inherited_roles: 0,
    missing_collections: 0,
    missing_privileges: 0,
    plan_roles: plan.roles.length,
    roles_absent: 0,
    unplanned_roles: 0,
  });
});

test("FAIL after a collection is added to the plan: the api and worker roles lack it, named, with the step-5 note", async () => {
  // The server holds the roles applied from the committed lock; the image's
  // lock then gains a collection, as a merged contract would add one.
  const applied = planFor();
  const contracts = [...LOCK.collections, ADDED].map((collection) => ({ namespace: { collection } }));
  const lock = buildPlanLock(writerMapFromContracts(contracts), { database: LOCK.database, opsGrants: opsRunGrants() });
  const check = createG6RolesDrift({ lock, opsGrants: opsRunGrants });
  const server = fakeServer(() => ({ ok: 1, roles: liveFrom(applied.roles) }));
  const report = await check.plan(ctxFor(server.db));

  assert.equal(report.plan_collections, LOCK.collections.length + 1);
  assert.notEqual(report.plan_digest, applied.digest);
  for (const name of ["gogocash_api_rw", "gogocash_worker_rw"]) {
    const role = roleOf(report, name);
    assert.equal(role.present, true);
    assert.equal(role.missing_privileges, 8, "the eight WRITER_ACTIONS on the new collection");
    assert.deepEqual(role.missing_collections, [ADDED]);
    assert.equal(role.extra_privileges, 0);
  }
  for (const name of ["bridge_cdc", "bridge_reverse", "gogocash_ops_rw", "ops_barrier"]) {
    assert.equal(roleOf(report, name).missing_privileges, 0, name);
  }
  const verdict = check.evaluate(report);
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.reasons, [
    `gogocash_api_rw lacks 8 planned privileges, on 1 collection: ${ADDED}.`,
    `gogocash_worker_rw lacks 8 planned privileges, on 1 collection: ${ADDED}.`,
  ]);
  assert.equal(verdict.notes.length, 1);
  assert.ok(verdict.notes[0]!.startsWith(`${STEP5}:`), verdict.notes[0]);
  assert.equal(check.counts(report).missing_collections, 2);
  assert.equal(check.counts(report).missing_privileges, 16);
});

test("FAIL for an absent role, an extra privilege, a privilege outside the database and an inherited role", async () => {
  const plan = planFor();
  const live = liveFrom(plan.roles).filter((role) => role.role !== "ops_barrier");
  const ops = live.find((role) => role.role === "gogocash_ops_rw")!;
  ops.privileges.push({ resource: { db: TARGET, collection: "users" }, actions: ["insert", "remove"] });
  ops.privileges.push({ resource: { cluster: true }, actions: ["serverStatus"] });
  ops.privileges.push({ resource: { anyResource: true }, actions: ["find"] });
  ops.privileges.push({ resource: { db: "other_db", collection: "" }, actions: ["find"] });
  const cdc = live.find((role) => role.role === "bridge_cdc")!;
  cdc.roles = [{ role: "readAnyDatabase", db: "admin" }];

  const server = fakeServer(() => ({ ok: 1, roles: live }));
  const report = await g6RolesDrift.plan(ctxFor(server.db));
  assert.deepEqual(roleOf(report, "ops_barrier"), {
    role: "ops_barrier",
    present: false,
    missing_privileges: 1,
    extra_privileges: 0,
    missing_collections: ["sync_barrier"],
    inherited_roles: 0,
  });
  assert.equal(roleOf(report, "gogocash_ops_rw").extra_privileges, 5);
  assert.equal(roleOf(report, "bridge_cdc").inherited_roles, 1);
  const verdict = g6RolesDrift.evaluate(report);
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.reasons, [
    "bridge_cdc inherits 1 role; the plan's roles inherit none.",
    "gogocash_ops_rw holds 5 privileges beyond the plan.",
    "ops_barrier is not defined in admin.",
  ]);
  assert.deepEqual(g6RolesDrift.counts(report), {
    extra_privileges: 5,
    inherited_roles: 1,
    missing_collections: 1,
    missing_privileges: 1,
    plan_roles: plan.roles.length,
    roles_absent: 1,
    unplanned_roles: 0,
  });
});

test("a privilege is compared per action: one action short on a planned collection is drift", async () => {
  const plan = planFor();
  const live = liveFrom(plan.roles);
  const api = live.find((role) => role.role === "gogocash_api_rw")!;
  const users = api.privileges.find((privilege) => privilege.resource.collection === "users")!;
  users.actions = users.actions.filter((action) => action !== "remove");
  const report = await g6RolesDrift.plan(ctxFor(fakeServer(() => ({ ok: 1, roles: live })).db));
  assert.equal(roleOf(report, "gogocash_api_rw").missing_privileges, 1);
  assert.deepEqual(roleOf(report, "gogocash_api_rw").missing_collections, ["users"]);
});

test("custom roles outside the plan are counted, never named, and do not change the verdict", async () => {
  const CANARY = "operator_canary_6612";
  const plan = planFor();
  const live: LiveRole[] = [
    ...liveFrom(plan.roles),
    { role: CANARY, db: "admin", privileges: [{ resource: { db: "admin", collection: "" }, actions: ["viewRole"] }], roles: [] },
    { role: "gogocash_ops_ddl", db: "admin", privileges: [{ resource: { cluster: true }, actions: ["serverStatus"] }], roles: [] },
  ];
  const report = await g6RolesDrift.plan(ctxFor(fakeServer(() => ({ ok: 1, roles: live })).db));
  assert.equal(report.unplanned_roles, 2);
  assert.equal(report.live_custom_roles, plan.roles.length + 2);
  const verdict = g6RolesDrift.evaluate(report);
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.notes.length, 1);
  assert.match(verdict.notes[0]!, /^2 custom roles in admin are outside the g6-roles\/v1 plan/);
  assert.ok(!JSON.stringify({ report, verdict }).includes(CANARY), "an unplanned role name reached the report");
});

test("the plan follows the target database: a privilege on the lock's database is extra on another target", async () => {
  const plan = planFor(LOCK.database);
  const report = await g6RolesDrift.plan(ctxFor(fakeServer(() => ({ ok: 1, roles: liveFrom(plan.roles) })).db, "other_target"));
  assert.equal(report.target, "other_target");
  assert.equal(g6RolesDrift.evaluate(report).ok, false);
  assert.ok(roleOf(report, "gogocash_api_rw").extra_privileges > 0);
  assert.ok(roleOf(report, "gogocash_api_rw").missing_privileges > 0);
});

test("halts, without quoting the reply, on a rolesInfo reply it cannot read", async () => {
  const CANARY = "canary-reply-4410";
  const plan = planFor();
  const good = () => liveFrom(plan.roles);
  const replies: unknown[] = [
    { ok: 1 },
    { ok: 1, roles: CANARY },
    { ok: 1, roles: [CANARY] },
    { ok: 1, roles: [{ db: "admin", privileges: [], roles: [] }] },
    { ok: 1, roles: good().map((role, index) => (index === 0 ? { ...role, privileges: CANARY } : role)) },
    { ok: 1, roles: good().map((role, index) => (index === 0 ? { ...role, roles: CANARY } : role)) },
    { ok: 1, roles: good().map((role, index) => (index === 0 ? { ...role, privileges: [{ resource: CANARY, actions: ["find"] }] } : role)) },
    { ok: 1, roles: good().map((role, index) => (index === 0 ? { ...role, privileges: [{ resource: { db: TARGET, collection: "" }, actions: [7] }] } : role)) },
    { ok: 1, roles: [...good(), good()[0]] },
  ];
  for (const reply of replies) {
    await assert.rejects(g6RolesDrift.plan(ctxFor(fakeServer(() => reply).db)), (error: Error) => {
      assert.match(error.message, /the g6-roles-drift check halts/);
      assert.ok(!error.message.includes(CANARY));
      return true;
    });
  }
});

test("refuses a lock that does not match the manifests and the generator it runs with", async () => {
  const server = fakeServer(() => ({ ok: 1, roles: [] }));
  const stale = createG6RolesDrift({ lock: { ...LOCK, plan_digest: "0000000000000000" }, opsGrants: opsRunGrants });
  await assert.rejects(stale.plan(ctxFor(server.db)), { code: "G6_LOCK_STALE" });
  const noGrants = createG6RolesDrift({ lock: LOCK, opsGrants: () => [] });
  await assert.rejects(noGrants.plan(ctxFor(server.db)), { code: "G6_LOCK_STALE" });
  const malformed = createG6RolesDrift({ lock: { schema: "x" }, opsGrants: opsRunGrants });
  await assert.rejects(malformed.plan(ctxFor(server.db)), { code: "G6_LOCK_INVALID" });
  assert.deepEqual(server.sent, [], "nothing is read before the plan is known");
});

test("the generator modules the image ships import only node builtins and each other", () => {
  for (const file of ["g6-roles.mjs", "g6-ops-grants.mjs"]) {
    const source = readFileSync(new URL(`../../../scripts/migration/lib/${file}`, import.meta.url), "utf8");
    const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)].map((match) => match[1]);
    assert.ok(specifiers.length > 0, file);
    for (const specifier of specifiers) {
      assert.ok(specifier!.startsWith("node:") || specifier === "./g6-roles.mjs", `${file} imports ${specifier}`);
    }
    assert.doesNotMatch(source, /\bimport\s*\(/, `${file} must not import dynamically`);
  }
});

// ---------------------------------------------------------------- through main()

async function runCheck(argv: string[], reply: () => unknown) {
  const server = fakeServer(reply);
  let stdout = "";
  let stderr = "";
  let connects = 0;
  const deps: Deps = {
    connect: async () => {
      connects += 1;
      return { command: (database, doc) => server.db.command(database, doc), close: async () => undefined };
    },
    g4: { newestScheduledPass: async () => null },
    now: () => new Date("2026-10-04T00:00:00.000Z"),
    env: { OPS_RUN_MONGO_URI: `mongodb://127.0.0.1:27017/${TARGET}?replicaSet=rs0` },
    steps: createRegistry([g6RolesDrift]),
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr, connects, sent: server.sent };
}

test("main: g6-roles-drift exits 0 on PASS and 6 on drift, with one read and no write; --apply exits 2 before connecting", async () => {
  const plan = planFor();
  const passed = await runCheck(["g6-roles-drift", "--environment", "preview"], () => ({ ok: 1, roles: liveFrom(plan.roles) }));
  assert.equal(passed.code, EXIT.OK, passed.stderr);
  assert.match(passed.stdout, /^ops-run g6-roles-drift v1 \(check\)$/m);
  assert.match(passed.stdout, /^check: PASS$/m);
  assert.match(passed.stdout, new RegExp(`"plan_digest": "${plan.digest}"`));
  assert.match(passed.stdout, /^check: read-only; no write command was sent \(1 read commands\)\.$/m);

  const drifted = liveFrom(plan.roles).map((role) =>
    role.role === "gogocash_api_rw" ? { ...role, privileges: role.privileges.filter((p) => p.resource.collection !== "users") } : role,
  );
  const failed = await runCheck(["g6-roles-drift"], () => ({ ok: 1, roles: drifted }));
  assert.equal(failed.code, EXIT.CHECK_FAILED, failed.stderr);
  assert.match(failed.stdout, /^check: FAIL$/m);
  assert.match(failed.stdout, /^check: gogocash_api_rw lacks 8 planned privileges, on 1 collection: users\.$/m);
  assert.match(failed.stdout, /^check: note: G6 step 5: regenerate and re-apply the roles:/m);
  assert.match(failed.stderr, /g6-roles-drift check FAILED: .* Nothing was written\./);
  assert.deepEqual(
    [...passed.sent, ...failed.sent].map(({ database, doc }) => `${database}:${Object.keys(doc)[0]}`),
    ["admin:rolesInfo", "admin:rolesInfo"],
  );

  const applied = await runCheck(["g6-roles-drift", "--apply", "--operator", "kunanon", "--environment", "preview"], () => ({ ok: 1, roles: [] }));
  assert.equal(applied.code, EXIT.USAGE);
  assert.match(applied.stderr, /Refusing to apply: g6-roles-drift is a read-only check and has no apply/);
  assert.equal(applied.connects, 0);
});
