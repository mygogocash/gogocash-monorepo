/**
 * Unit coverage for g6-roles-create and g6-roles-revoke (#3042, #3015): the
 * factories, empty and full plans, value-free output, and the guard's role
 * allowlist. rs0 covers the digest gate and the revoke path on a real server.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { opsRunGrants } from "../../../scripts/migration/lib/g6-ops-grants.mjs";
import { buildPlanLock, buildRolePlan, writerMapFromContracts } from "../../../scripts/migration/lib/g6-roles.mjs";
import { classifyCommand, createCommandGuard, rolesInfoRead } from "../src/commands.ts";
import { createG6RolesCreate, g6RolesCreate } from "../src/steps/g6-roles-create.ts";
import { createG6RolesRevoke, g6RolesRevoke } from "../src/steps/g6-roles-revoke.ts";
import { registry } from "../src/steps/index.ts";
import type { CommandDocument, OpsDb, StepContext } from "../src/types.ts";

interface PlanRole {
  role: string;
  privileges: Array<{ resource: { db: string; collection: string }; actions: string[] }>;
}
interface Plan {
  digest: string;
  roles: PlanRole[];
}

const DATABASE = "g6create_unit";

function planFor(database = DATABASE): Plan {
  return buildRolePlan(writerMapFromContracts(), { database, opsGrants: opsRunGrants() }) as unknown as Plan;
}

function lockFor(database = DATABASE) {
  return buildPlanLock(writerMapFromContracts(), { database, opsGrants: opsRunGrants() });
}

function liveFrom(roles: PlanRole[]) {
  return roles.map((role) => ({
    role: role.role,
    db: "admin",
    privileges: structuredClone(role.privileges),
    roles: [] as unknown[],
    isBuiltin: false,
  }));
}

function fakeServer(reply: () => Record<string, unknown>) {
  const sent: Array<{ database: string; doc: CommandDocument }> = [];
  const inner: OpsDb = {
    async command(database, doc) {
      sent.push({ database, doc });
      const name = Object.keys(doc)[0];
      if (name === "listDatabases") return { ok: 1, databases: [{ name: DATABASE }] };
      if (name === "rolesInfo") return reply();
      return { ok: 1 };
    },
  };
  return { db: createCommandGuard(inner).db, sent };
}

function ctxFor(db: OpsDb): StepContext {
  return { db, database: DATABASE, mode: "dry-run" };
}

test("g6-roles-create and g6-roles-revoke are registered apply steps", () => {
  assert.equal(registry.get("g6-roles-create"), g6RolesCreate);
  assert.equal(registry.get("g6-roles-revoke"), g6RolesRevoke);
  assert.equal(g6RolesCreate.id, "g6-roles-create");
  assert.equal(g6RolesRevoke.id, "g6-roles-revoke");
  assert.equal((g6RolesCreate as { kind?: unknown }).kind, undefined);
  assert.equal((g6RolesRevoke as { kind?: unknown }).kind, undefined);
});

test("create plans every missing role; a matching admin yields an empty change list", async () => {
  const plan = planFor();
  const step = createG6RolesCreate({ lock: lockFor(), opsGrants: opsRunGrants });
  const empty = await step.plan(ctxFor(fakeServer(() => ({ ok: 1, roles: [] })).db));
  assert.equal(empty.plan_digest, plan.digest);
  assert.equal(step.counts(empty).roles_to_create, plan.roles.length);
  assert.equal(step.counts(empty).roles_to_update, 0);
  assert.equal(empty.changes.length, plan.roles.length);
  assert.ok(empty.changes.every((change) => change.action === "create"));

  const matched = await step.plan(ctxFor(fakeServer(() => ({ ok: 1, roles: liveFrom(plan.roles) })).db));
  assert.deepEqual(matched.changes, []);
  assert.equal(step.counts(matched).roles_to_create, 0);
  assert.doesNotMatch(JSON.stringify(matched), /mongodb:\/\/|"pwd"|password/);
});

test("revoke lists present plan roles and leaves unplanned roles alone", async () => {
  const plan = planFor();
  const step = createG6RolesRevoke({ lock: lockFor(), opsGrants: opsRunGrants });
  const live = [
    ...liveFrom(plan.roles.slice(0, 2)),
    { role: "gogocash_ops_ddl", db: "admin", privileges: [], roles: [], isBuiltin: false },
  ];
  const report = await step.plan(ctxFor(fakeServer(() => ({ ok: 1, roles: live })).db));
  assert.deepEqual(
    report.roles_to_drop,
    plan.roles
      .slice(0, 2)
      .map((role) => role.role)
      .sort(),
  );
  assert.ok(!JSON.stringify(report).includes("gogocash_ops_ddl"));
  const empty = await step.plan(ctxFor(fakeServer(() => ({ ok: 1, roles: [] })).db));
  assert.deepEqual(empty.roles_to_drop, []);
});

test("the guard allows plan-role create/update/drop and refuses unplanned names and grant*", () => {
  assert.equal(
    classifyCommand("admin", { createRole: "gogocash_api_rw", privileges: [], roles: [] }).kind,
    "write",
  );
  assert.equal(classifyCommand("admin", { updateRole: "ops_barrier", privileges: [], roles: [] }).kind, "write");
  assert.equal(classifyCommand("admin", { dropRole: "bridge_cdc" }).kind, "write");
  assert.equal(classifyCommand("admin", { createRole: "g6_probe", privileges: [], roles: [] }).kind, "forbidden");
  assert.equal(classifyCommand("admin", { dropRole: "gogocash_ops_ddl" }).kind, "forbidden");
  assert.equal(classifyCommand("admin", { grantRolesToUser: "x", roles: [] }).kind, "forbidden");
  assert.equal(classifyCommand("target", rolesInfoRead()).kind, "forbidden");
});
