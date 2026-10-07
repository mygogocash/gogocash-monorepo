// Contract for the proposed ops DDL role (#3015, plan G6 step 4):
// lib/g6-ops-ddl-role.mjs.
//
// gogocash_ops_rw holds collection DML only. The ops-run steps that change
// collection options or server settings (images-on, images-off,
// oplog-retention) and the read-only checks (images-coverage, oplog-window)
// need cluster and DDL actions instead, which belong to a separate,
// time-boxed role whose credential model is an open founder decision (#3042).
// These tests pin that role: the exact privileges, derived from what the
// ops-run steps and command guard send; disabled by construction (the
// g6-roles/v1 renderers refuse it); no DML on any application collection; and
// a runbook table that lists exactly its actions. Nothing here connects to a
// server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  OPS_DDL_ROLE,
  OPS_DDL_SCHEMA,
  OPS_DDL_STATUS,
  buildOpsDdlRolePlan,
} from "../lib/g6-ops-ddl-role.mjs";
import {
  OPS_RUN_STEP_CLASSES,
  opsRunGrants,
  opsRunGuardWrites,
} from "../lib/g6-ops-grants.mjs";
import {
  G6RoleError,
  WRITER_ACTIONS,
  renderMongoshScript,
  roleCommands,
} from "../lib/g6-roles.mjs";

const DB = "g6db";
const RUNBOOK = new URL(
  "../../../docs/migration/g6-identities.md",
  import.meta.url,
);
const OPS_RUN_COMMANDS = new URL(
  "../../../apps/ops-run/src/commands.ts",
  import.meta.url,
);
const OPS_RUN_STEPS = new URL(
  "../../../apps/ops-run/src/steps/index.ts",
  import.meta.url,
);
const DDL_SECTION = "## The time-boxed ops DDL role (proposed, disabled)";

const CLUSTER_ACTIONS = [
  "getClusterParameter",
  "getCmdLineOpts",
  "listDatabases",
  "replSetGetStatus",
  "replSetResizeOplog",
  "serverStatus",
  "setClusterParameter",
];
const planFor = (database = DB) => buildOpsDdlRolePlan({ database });

/** Whether `privileges` grant `action` on `target` the way the server matches resources. */
function holds(privileges, action, target) {
  return privileges.some(({ resource, actions }) => {
    if (!actions.includes(action)) return false;
    if (target.cluster === true) return resource.cluster === true;
    if (resource.cluster === true) return false;
    const dbMatches = resource.db === target.db || resource.db === "";
    const collectionMatches =
      resource.collection === target.collection ||
      (resource.collection === "" && !target.collection.startsWith("system."));
    return dbMatches && collectionMatches;
  });
}

const sha16 = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

function assertDeepFrozen(value, where = "plan") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${where} is not frozen`);
  for (const [key, child] of Object.entries(value)) {
    assertDeepFrozen(child, `${where}.${key}`);
  }
}

test("the constants are the fixed contract", () => {
  assert.equal(OPS_DDL_SCHEMA, "g6-ops-ddl-role/v1");
  assert.equal(OPS_DDL_ROLE, "gogocash_ops_ddl");
  assert.equal(OPS_DDL_STATUS, "proposed-disabled");
});

test("the role holds exactly the cluster and DDL privileges the ops-run DDL and check steps send", () => {
  const plan = planFor();
  assert.deepEqual(Object.keys(plan), [
    "schema",
    "status",
    "enabled",
    "database",
    "steps",
    "roles",
    "digest",
  ]);
  assert.equal(plan.database, DB);
  assert.deepEqual(plan.roles, [
    {
      role: "gogocash_ops_ddl",
      db: "admin",
      privileges: [
        { resource: { cluster: true }, actions: CLUSTER_ACTIONS },
        {
          resource: { db: "", collection: "" },
          actions: ["listCollections"],
        },
        {
          resource: { db: "config", collection: "system.preimages" },
          actions: ["find"],
        },
        { resource: { db: DB, collection: "" }, actions: ["collMod"] },
        {
          resource: { db: "local", collection: "oplog.rs" },
          actions: ["find"],
        },
      ],
      roles: [],
    },
  ]);
});

test("the privilege order is fixed: the cluster first, then by database and collection", () => {
  const order = (database) =>
    planFor(database).roles[0].privileges.map(({ resource }) =>
      resource.cluster === true
        ? "cluster"
        : `${resource.db}.${resource.collection}`,
    );
  assert.deepEqual(order("aaa"), [
    "cluster",
    ".",
    "aaa.",
    "config.system.preimages",
    "local.oplog.rs",
  ]);
  assert.deepEqual(order("zzz"), [
    "cluster",
    ".",
    "config.system.preimages",
    "local.oplog.rs",
    "zzz.",
  ]);
});

test("the role is proposed and disabled", () => {
  const plan = planFor();
  assert.equal(plan.schema, OPS_DDL_SCHEMA);
  assert.equal(plan.status, OPS_DDL_STATUS);
  assert.equal(plan.enabled, false);
});

test("the plan is deterministic and deep-frozen, and its digest covers schema, status, database and roles", () => {
  const first = planFor();
  const second = planFor();
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.match(first.digest, /^[0-9a-f]{16}$/);
  assert.equal(
    first.digest,
    sha16({
      schema: first.schema,
      status: first.status,
      database: first.database,
      roles: first.roles,
    }),
  );
  assert.notEqual(planFor("other_db").digest, first.digest);
  assertDeepFrozen(first);
  assert.throws(() => {
    first.roles[0].privileges[0].actions.push("insert");
  }, TypeError);
});

test("the database rule refuses with G6_DATABASE_INVALID and never echoes the input", () => {
  const canary = "CANARY_ops_ddl_7f3a";
  const bad = [
    undefined,
    "",
    "admin",
    "local",
    "config",
    `${canary} spaced`,
    `${canary}.dotted`,
    `${canary}$`,
    "a".repeat(64),
    42,
    null,
  ];
  for (const database of bad) {
    assert.throws(
      () => buildOpsDdlRolePlan({ database }),
      (error) =>
        error instanceof G6RoleError &&
        error.code === "G6_DATABASE_INVALID" &&
        !error.message.includes(canary),
      `database ${typeof database}`,
    );
  }
  assert.throws(() => buildOpsDdlRolePlan(), { code: "G6_DATABASE_INVALID" });
});

test("the g6-roles/v1 renderers refuse the plan, so the role is disabled by construction", () => {
  const plan = planFor();
  assert.throws(() => renderMongoshScript(plan), { code: "G6_PLAN_INVALID" });
  assert.throws(() => roleCommands(plan), { code: "G6_PLAN_INVALID" });

  // A copy relabelled as a g6-roles/v1 plan with a matching digest is refused
  // too: gogocash_ops_ddl is not a G6 role, and no G6 role may hold a cluster
  // privilege, even under the name gogocash_ops_rw.
  for (const role of [OPS_DDL_ROLE, "gogocash_ops_rw"]) {
    const roles = [{ ...structuredClone(plan.roles[0]), role }];
    const forged = { schema: "g6-roles/v1", database: DB, roles };
    forged.digest = sha16({ schema: forged.schema, database: DB, roles });
    assert.throws(() => renderMongoshScript(forged), {
      code: "G6_PLAN_INVALID",
    });
    assert.throws(() => roleCommands(forged), { code: "G6_PLAN_INVALID" });
  }
});

test("no privilege holds DML on an application collection, anyResource, or any identity or credential", () => {
  const plan = planFor();
  const { privileges } = plan.roles[0];
  const actions = new Set(privileges.flatMap((privilege) => privilege.actions));
  for (const action of WRITER_ACTIONS.filter((name) => name !== "find")) {
    assert.equal(actions.has(action), false, `the role holds ${action}`);
  }
  for (const action of ["anyAction", "changeStream", "dropCollection"]) {
    assert.equal(actions.has(action), false, `the role holds ${action}`);
  }
  // find only on the two server collections oplog-window reads.
  assert.deepEqual(
    privileges
      .filter((privilege) => privilege.actions.includes("find"))
      .map(({ resource }) => `${resource.db}.${resource.collection}`),
    ["config.system.preimages", "local.oplog.rs"],
  );
  for (const collection of [
    "users",
    "offers",
    ...opsRunGrants().map((grant) => grant.collection),
  ]) {
    for (const action of ["find", "insert", "update", "remove"]) {
      assert.equal(
        holds(privileges, action, { db: DB, collection }),
        false,
        `${action} on ${collection}`,
      );
    }
  }
  for (const { resource } of privileges) {
    const keys = Object.keys(resource).join();
    assert.ok(
      keys === "cluster" || keys === "db,collection",
      `resource keys ${keys}`,
    );
    assert.notEqual(resource.anyResource, true);
  }
  const text = JSON.stringify(plan);
  for (const word of [
    "createUser",
    "grantRolesToUser",
    "pwd",
    "password",
    "mongodb://",
    "mongodb+srv://",
  ]) {
    assert.equal(text.includes(word), false, `the plan contains ${word}`);
  }
});

test("the steps are the ddl and check steps of OPS_RUN_STEP_CLASSES, each a live ops-run step", async () => {
  const plan = planFor();
  const expected = Object.entries(OPS_RUN_STEP_CLASSES)
    .filter(([, stepClass]) => stepClass === "ddl" || stepClass === "check")
    .map(([id]) => id)
    .sort();
  assert.ok(expected.length > 0);
  assert.deepEqual(plan.steps, expected);

  const { registry } = await import(OPS_RUN_STEPS.href);
  for (const id of plan.steps) {
    assert.ok(registry.ids.includes(id), `${id} is not a live ops-run step`);
  }
});

test("every write the ops-run guard allows besides update maps to an action the role holds, and every action is one ops-run can send", async () => {
  const {
    classifyCommand,
    listCollectionsRead,
    oldestPreImageRead,
    oplogEdgeRead,
  } = await import(OPS_RUN_COMMANDS.href);
  const { privileges } = planFor().roles[0];

  // The guard's writes come from its own WRITE_COMMANDS map, not from a list
  // of command names, so a write added there (an admin-level bulkWrite, the
  // findandmodify alias) changes this list and fails the pin below.
  const writes = opsRunGuardWrites().map(
    ({ database, name }) => `${name}@${database}`,
  );
  // classifyCommand agrees with the map for every name in it. The guard
  // allows insert only as the barrier insert, and createRole / updateRole /
  // dropRole only for a g6-roles/v1 plan role, so those are what it classifies.
  const barrierInsert = {
    insert: "sync_barrier",
    documents: [{ _id: "barrier-20261004T101500Z-3f9a0c12", at: new Date(0) }],
  };
  const roleUpsert = (verb) => ({
    [verb]: "gogocash_ops_rw",
    privileges: [],
    roles: [],
  });
  for (const write of writes) {
    const [name, database] = write.split("@");
    const doc =
      name === "insert"
        ? barrierInsert
        : name === "createRole" || name === "updateRole"
          ? roleUpsert(name)
          : name === "dropRole"
            ? { dropRole: "gogocash_ops_rw" }
            : { [name]: "users" };
    assert.equal(classifyCommand(database, doc).kind, "write", write);
  }
  assert.deepEqual(writes.sort(), [
    "collMod@target",
    "createRole@admin",
    "dropRole@admin",
    "insert@target",
    "replSetResizeOplog@admin",
    "setClusterParameter@admin",
    "update@target",
    "updateRole@admin",
  ]);
  // update@target is gogocash_ops_rw's (find and update from the manifests),
  // insert@target the fixed ops_barrier role's (insert on sync_barrier only,
  // lib/g6-roles.mjs), and createRole / updateRole / dropRole on admin the
  // G6 role-plan steps' (break-glass today). Each other write is authorized
  // by the action of the same name: on the cluster for an admin command, on
  // the target collection for collMod.
  const otherRoles = new Set([
    "update@target",
    "insert@target",
    "createRole@admin",
    "updateRole@admin",
    "dropRole@admin",
  ]);
  for (const write of writes.filter((entry) => !otherRoles.has(entry))) {
    const [name, database] = write.split("@");
    const target =
      database === "admin"
        ? { cluster: true }
        : { db: DB, collection: "users" };
    assert.ok(holds(privileges, name, target), `${write} is not covered`);
  }

  // The reverse: the role holds nothing ops-run cannot send.
  const sendable = {
    "{cluster}": (action) => classifyCommand("admin", { [action]: 1 }),
    "{'',''}": (action) => {
      assert.equal(action, "listCollections");
      assert.equal(
        classifyCommand("target", listCollectionsRead()).kind,
        "read",
      );
      return classifyCommand("listed:other_db", listCollectionsRead());
    },
    [`{${DB},''}`]: (action) =>
      classifyCommand("target", {
        [action]: "users",
        changeStreamPreAndPostImages: { enabled: true },
      }),
    "{config,system.preimages}": (action) => {
      assert.equal(action, "find");
      assert.equal(oldestPreImageRead().find, "system.preimages");
      return classifyCommand("config", oldestPreImageRead());
    },
    "{local,oplog.rs}": (action) => {
      assert.equal(action, "find");
      assert.equal(oplogEdgeRead(1).find, "oplog.rs");
      assert.equal(classifyCommand("local", oplogEdgeRead(-1)).kind, "read");
      return classifyCommand("local", oplogEdgeRead(1));
    },
  };
  for (const { resource, actions } of privileges) {
    const key =
      resource.cluster === true
        ? "{cluster}"
        : `{${resource.db || "''"},${resource.collection || "''"}}`;
    assert.ok(Object.hasOwn(sendable, key), `unexpected resource ${key}`);
    for (const action of actions) {
      const verdict = sendable[key](action);
      assert.notEqual(
        verdict.kind,
        "forbidden",
        `${action} on ${key}: ${verdict.reason}`,
      );
    }
  }
});

test("the runbook lists exactly the role's resources and actions", () => {
  const text = readFileSync(RUNBOOK, "utf8");
  const start = text.indexOf(`\n${DDL_SECTION}\n`);
  assert.notEqual(start, -1, `the runbook has no section ${DDL_SECTION}`);
  const end = text.indexOf("\n## ", start + 1);
  const section = text.slice(start, end === -1 ? undefined : end);

  const documented = {};
  for (const line of section.split("\n")) {
    if (!/^\|\s*`\{/.test(line)) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    const resource = cells[1].replaceAll("`", "");
    assert.equal(
      Object.hasOwn(documented, resource),
      false,
      `${resource} is listed twice`,
    );
    documented[resource] = [...cells[2].matchAll(/`([A-Za-z]+)`/g)].map(
      (match) => match[1],
    );
  }

  const label = (resource) =>
    resource.cluster === true
      ? "{ cluster: true }"
      : `{ db: "${resource.db === DB ? "<database>" : resource.db}", collection: "${resource.collection}" }`;
  const expected = Object.fromEntries(
    planFor().roles[0].privileges.map(({ resource, actions }) => [
      label(resource),
      [...actions],
    ]),
  );
  assert.deepEqual(documented, expected);
});

test("the runbook's ops-run grants name every collection an ops-run DML step writes", () => {
  const text = readFileSync(RUNBOOK, "utf8");
  const row = text
    .split("\n")
    .find((line) => line.startsWith("| `gogocash_ops_rw`"));
  assert.ok(row, "the runbook has no gogocash_ops_rw row");
  const grants = opsRunGrants();
  assert.ok(grants.length > 0);
  for (const { collection } of grants) {
    assert.ok(
      row.includes(`\`${collection}\``),
      `the gogocash_ops_rw row does not name ${collection}`,
    );
  }
});
