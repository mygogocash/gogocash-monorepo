// G6 least-privilege MongoDB roles (#3015, plan G6), generated from a writer
// map.
//
// WHY. Every consumer reaches MongoDB as the template root user today, so
// nothing can be fenced: a freeze, a Route-B rehearsal or a negative write
// probe needs one identity per consumer whose role allows only the writes that
// consumer makes. This module turns a writer map (which consumer writes or
// reads which collection) into those role definitions.
//
// WHAT IT EMITS. Role definitions only, as a deep-frozen plan with a digest and
// as a mongosh script that applies the plan idempotently (createRole for a
// missing role, updateRole for an existing one). It never emits a login
// identity, a credential or a connection string, and nothing in it deletes.
// Every role lives in the admin database, inherits no role, and holds
// privileges on single collections of one database, with three fixed
// exceptions: listCollections on that database for the application roles
// (their boot index migrations list collections), the change stream of
// bridge_cdc on that database, and find on local.oplog.rs for bridge_cdc. No
// role reaches the cluster or anyResource.
//
// THE INTERIM MAP. Until the D0 writer map (#3029) attributes writes to a
// consumer, writerMapFromContracts gives every committed code contract the
// writers api and worker: both services boot the same AppModule, so both reach
// every collection. Mongoose autoCreate, the boot index migrations that call
// dropIndex (offer.service.ts, involve.service.ts) and the daily check-in
// createCollection are why the application roles hold WRITER_ACTIONS rather
// than plain DML.
//
// OPS-RUN. The interim map names no ops consumer, so gogocash_ops_rw gets its
// collection privileges from the ops-run step manifests instead
// (lib/g6-ops-grants.mjs, passed in as opsGrants): find and update on each
// collection an ops-run DML step writes, never insert, remove or readWrite.
// The ops-run DDL and cluster commands (collMod, replSetResizeOplog,
// setClusterParameter) stay out of gogocash_ops_rw and of this plan; they
// belong to the separate, time-boxed gogocash_ops_ddl role.
//
// VALUE-FREE. Errors name the rule that failed and a position, never a value
// read from the input, so a malformed map cannot leak through an error.

import { createHash } from "node:crypto";

import { loadCodeContracts } from "./writer-map.mjs";

export const G6_PLAN_SCHEMA = "g6-roles/v1";
export const G6_WRITER_MAP_SCHEMA = "g6-writer-map/v1";

/** The role each writer-map consumer receives. */
export const ROLE_BY_CONSUMER = Object.freeze({
  api: "gogocash_api_rw",
  worker: "gogocash_worker_rw",
  ops: "gogocash_ops_rw",
  bridge_reverse: "bridge_reverse",
  ext_mcb: "ext_mcb_writer",
});

/** Collection actions of the API and the worker, which both boot AppModule. */
export const WRITER_ACTIONS = Object.freeze([
  "createCollection",
  "createIndex",
  "dropIndex",
  "find",
  "insert",
  "listIndexes",
  "remove",
  "update",
]);

/** Collection actions of ops, bridge_reverse and an external writer. */
export const DML_ACTIONS = Object.freeze([
  "find",
  "insert",
  "remove",
  "update",
]);

/** Collection actions of a consumer that only reads. */
export const READER_ACTIONS = Object.freeze(["find", "listIndexes"]);

export class G6RoleError extends Error {
  constructor(code, rule) {
    super(`${code}: ${rule}`);
    this.name = "G6RoleError";
    this.code = code;
  }
}

const DATABASE = /^[A-Za-z0-9_-]{1,63}$/;
const SYSTEM_DATABASES = new Set(["admin", "local", "config"]);
const COLLECTION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/;
const BARRIER = "sync_barrier";
const MAP_KEYS = new Set(["schema", "basis", "collections"]);
const ENTRY_KEYS = new Set(["writers", "readers"]);
const CONSUMERS = Object.keys(ROLE_BY_CONSUMER).join(", ");

/** Consumers whose role lists the collections of the database. */
const LISTING_CONSUMERS = new Set(["api", "worker", "ops"]);
const LISTING_ACTIONS = Object.freeze(["listCollections"]);
const WRITES_BY_CONSUMER = Object.freeze({
  api: WRITER_ACTIONS,
  worker: WRITER_ACTIONS,
  ops: DML_ACTIONS,
  bridge_reverse: DML_ACTIONS,
  ext_mcb: DML_ACTIONS,
});
/** Roles every plan holds, even with no privilege, so G6 can fence them all. */
const ALWAYS_EMITTED = Object.freeze([
  "bridge_cdc",
  ROLE_BY_CONSUMER.bridge_reverse,
  ROLE_BY_CONSUMER.api,
  ROLE_BY_CONSUMER.ops,
  ROLE_BY_CONSUMER.worker,
  "ops_barrier",
]);
const KNOWN_ROLES = new Set([
  ...ALWAYS_EMITTED,
  ...Object.values(ROLE_BY_CONSUMER),
]);
const KNOWN_ACTIONS = new Set([
  ...WRITER_ACTIONS,
  ...LISTING_ACTIONS,
  "changeStream",
]);

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isValidDatabase = (database) =>
  typeof database === "string" &&
  DATABASE.test(database) &&
  !SYSTEM_DATABASES.has(database);

/** Throws G6_DATABASE_INVALID unless `database` may hold the G6 roles' privileges. */
export function assertDatabase(database) {
  if (!isValidDatabase(database)) {
    throw new G6RoleError(
      "G6_DATABASE_INVALID",
      "--database must match ^[A-Za-z0-9_-]{1,63}$ and must not be admin, local or config",
    );
  }
}

/**
 * True for a collection a G6 role may hold privileges on: it matches the
 * collection rule, is not a system collection and is not sync_barrier, which
 * belongs to the fixed ops_barrier role.
 */
export function isGrantableCollection(name) {
  return (
    typeof name === "string" &&
    COLLECTION.test(name) &&
    !name.startsWith("system.") &&
    name !== BARRIER
  );
}

/**
 * Validates the ops grants: an array of exactly {collection, actions}, each
 * collection grantable and each actions list a non-empty subset of
 * DML_ACTIONS. Returns [collection, actions] pairs in input order.
 */
function opsGrantsOf(opsGrants) {
  if (!Array.isArray(opsGrants)) {
    throw new G6RoleError(
      "G6_OPS_GRANT_INVALID",
      "opsGrants must be an array of {collection, actions}",
    );
  }
  return opsGrants.map((grant, index) => {
    const where = `ops grant ${index + 1} of ${opsGrants.length}`;
    if (
      !isObject(grant) ||
      Object.keys(grant).sort().join() !== "actions,collection"
    ) {
      throw new G6RoleError(
        "G6_OPS_GRANT_INVALID",
        `${where}: a grant holds exactly a collection and an actions array`,
      );
    }
    if (!isGrantableCollection(grant.collection)) {
      throw new G6RoleError(
        "G6_OPS_GRANT_INVALID",
        `${where}: the collection must match ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$, not start with system. and not be ${BARRIER}`,
      );
    }
    if (
      !Array.isArray(grant.actions) ||
      grant.actions.length === 0 ||
      grant.actions.some((action) => !DML_ACTIONS.includes(action))
    ) {
      throw new G6RoleError(
        "G6_OPS_GRANT_INVALID",
        `${where}: actions must be a non-empty subset of ${DML_ACTIONS.join(", ")}`,
      );
    }
    return [grant.collection, grant.actions];
  });
}

/** Checks one writers or readers list and returns its consumers, deduplicated. */
function consumersOf(list, where, key) {
  if (!Array.isArray(list)) {
    throw new G6RoleError(
      "G6_WRITER_MAP_SCHEMA",
      `${where}: ${key} must be an array of consumer names`,
    );
  }
  for (const consumer of list) {
    if (
      typeof consumer !== "string" ||
      !Object.hasOwn(ROLE_BY_CONSUMER, consumer)
    ) {
      throw new G6RoleError(
        "G6_UNKNOWN_CONSUMER",
        `${where}: ${key} lists a consumer that is not one of ${CONSUMERS}`,
      );
    }
  }
  return [...new Set(list)].sort();
}

/** Validates a writer map; returns [collection, writers, readers] sorted by name. */
function entriesOf(writerMap) {
  if (!isObject(writerMap) || writerMap.schema !== G6_WRITER_MAP_SCHEMA) {
    throw new G6RoleError(
      "G6_WRITER_MAP_SCHEMA",
      `the writer map must be an object whose schema is ${G6_WRITER_MAP_SCHEMA}`,
    );
  }
  if (
    Object.keys(writerMap).some((key) => !MAP_KEYS.has(key)) ||
    !isObject(writerMap.collections) ||
    (writerMap.basis !== undefined && typeof writerMap.basis !== "string")
  ) {
    throw new G6RoleError(
      "G6_WRITER_MAP_SCHEMA",
      "the writer map holds only schema, an optional basis string and a collections object",
    );
  }
  const names = Object.keys(writerMap.collections).sort();
  return names.map((collection, index) => {
    const where = `collection entry ${index + 1} of ${names.length} (sorted by name)`;
    if (collection === BARRIER) {
      throw new G6RoleError(
        "G6_COLLECTION_RESERVED",
        `${where}: ${BARRIER} belongs to the fixed ops_barrier role and cannot be mapped`,
      );
    }
    if (!COLLECTION.test(collection) || collection.startsWith("system.")) {
      throw new G6RoleError(
        "G6_COLLECTION_INVALID",
        `${where}: a collection name must match ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$ and must not start with system.`,
      );
    }
    const entry = writerMap.collections[collection];
    if (
      !isObject(entry) ||
      !Object.hasOwn(entry, "writers") ||
      Object.keys(entry).some((key) => !ENTRY_KEYS.has(key))
    ) {
      throw new G6RoleError(
        "G6_WRITER_MAP_SCHEMA",
        `${where}: an entry holds a writers array and an optional readers array, nothing else`,
      );
    }
    return [
      collection,
      consumersOf(entry.writers, where, "writers"),
      consumersOf(entry.readers ?? [], where, "readers"),
    ];
  });
}

const byResource = (a, b) => {
  if (a.db !== b.db) return a.db < b.db ? -1 : 1;
  if (a.collection !== b.collection)
    return a.collection < b.collection ? -1 : 1;
  return 0;
};

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const digestOf = (schema, database, roles) =>
  createHash("sha256")
    .update(JSON.stringify({ schema, database, roles }))
    .digest("hex")
    .slice(0, 16);

/**
 * The interim writer map: every committed code contract, written by the API and
 * the worker. The basis label says what it is, as the census writer map does.
 */
export function writerMapFromContracts(contracts = loadCodeContracts()) {
  if (!Array.isArray(contracts)) {
    throw new G6RoleError(
      "G6_WRITER_MAP_SCHEMA",
      "the code contracts must be an array",
    );
  }
  const names = contracts.map((contract) => contract?.namespace?.collection);
  if (names.some((name) => typeof name !== "string")) {
    throw new G6RoleError(
      "G6_COLLECTION_INVALID",
      "every code contract must name its collection in namespace.collection",
    );
  }
  return deepFreeze({
    schema: G6_WRITER_MAP_SCHEMA,
    basis: "reachable-from-code-refs",
    collections: Object.fromEntries(
      [...new Set(names)]
        .sort()
        .map((name) => [name, { writers: ["api", "worker"], readers: [] }]),
    ),
  });
}

/**
 * The role plan for one database: deep-frozen, sorted and digested.
 * `opsGrants` (from opsRunGrants in lib/g6-ops-grants.mjs) adds collection
 * privileges to gogocash_ops_rw, as a union with any ops entries of the map.
 */
export function buildRolePlan(writerMap, { database, opsGrants = [] } = {}) {
  assertDatabase(database);
  const entries = entriesOf(writerMap);
  const opsEntries = opsGrantsOf(opsGrants);

  const grants = new Map(ALWAYS_EMITTED.map((role) => [role, new Map()]));
  const grant = (role, db, collection, actions) => {
    if (!grants.has(role)) grants.set(role, new Map());
    const privileges = grants.get(role);
    const key = JSON.stringify([db, collection]);
    const privilege = privileges.get(key) ?? {
      db,
      collection,
      actions: new Set(),
    };
    for (const action of actions) privilege.actions.add(action);
    privileges.set(key, privilege);
  };

  for (const consumer of LISTING_CONSUMERS) {
    grant(ROLE_BY_CONSUMER[consumer], database, "", LISTING_ACTIONS);
  }
  grant("bridge_cdc", database, "", ["changeStream", "find"]);
  grant("bridge_cdc", "local", "oplog.rs", ["find"]);
  grant("ops_barrier", database, BARRIER, ["insert"]);
  for (const [collection, writers, readers] of entries) {
    for (const consumer of writers) {
      grant(
        ROLE_BY_CONSUMER[consumer],
        database,
        collection,
        WRITES_BY_CONSUMER[consumer],
      );
    }
    for (const consumer of readers) {
      grant(ROLE_BY_CONSUMER[consumer], database, collection, READER_ACTIONS);
    }
  }
  for (const [collection, actions] of opsEntries) {
    grant(ROLE_BY_CONSUMER.ops, database, collection, actions);
  }

  const roles = [...grants.keys()].sort().map((role) => ({
    role,
    db: "admin",
    privileges: [...grants.get(role).values()]
      .sort(byResource)
      .map(({ db, collection, actions }) => ({
        resource: { db, collection },
        actions: [...actions].sort(),
      })),
    roles: [],
  }));
  return deepFreeze({
    schema: G6_PLAN_SCHEMA,
    database,
    roles,
    digest: digestOf(G6_PLAN_SCHEMA, database, roles),
  });
}

/**
 * Refuses a plan that is not what buildRolePlan returns: the last gate before
 * a script runs as an administrator, so a hand-edited plan, or one read back
 * from disk and changed, never reaches a server.
 */
function assertPlan(plan) {
  const invalid = (rule) => new G6RoleError("G6_PLAN_INVALID", rule);
  if (!isObject(plan) || plan.schema !== G6_PLAN_SCHEMA) {
    throw invalid(
      `the plan must be an object whose schema is ${G6_PLAN_SCHEMA}`,
    );
  }
  if (!isValidDatabase(plan.database)) {
    throw invalid("the plan database breaks the --database rule");
  }
  if (!Array.isArray(plan.roles))
    throw invalid("the plan roles must be an array");
  for (const role of plan.roles) {
    if (
      !isObject(role) ||
      !KNOWN_ROLES.has(role.role) ||
      role.db !== "admin" ||
      !Array.isArray(role.roles) ||
      role.roles.length !== 0 ||
      !Array.isArray(role.privileges)
    ) {
      throw invalid(
        "every role is a known G6 role in admin and inherits no role",
      );
    }
    for (const privilege of role.privileges) {
      const resource = privilege?.resource;
      const oplog =
        role.role === "bridge_cdc" &&
        resource?.db === "local" &&
        resource?.collection === "oplog.rs";
      if (
        !isObject(privilege) ||
        Object.keys(privilege).join() !== "resource,actions" ||
        !isObject(resource) ||
        Object.keys(resource).join() !== "db,collection" ||
        !(oplog || resource.db === plan.database) ||
        !(
          oplog ||
          resource.collection === "" ||
          COLLECTION.test(resource.collection)
        ) ||
        !Array.isArray(privilege.actions) ||
        privilege.actions.length === 0 ||
        privilege.actions.some((action) => !KNOWN_ACTIONS.has(action))
      ) {
        throw invalid(
          "every privilege names a collection of the plan database and known actions",
        );
      }
    }
  }
  if (plan.digest !== digestOf(plan.schema, plan.database, plan.roles)) {
    throw invalid(
      "the plan digest does not match its content; regenerate the plan",
    );
  }
}

/**
 * The exact commands that apply a plan, in plan order: createRole for a role
 * the server lacks, updateRole (which replaces the privileges) for one it
 * holds. The docs are fresh copies the caller may hand to a driver.
 */
export function roleCommands(plan, existingRoleNames = new Set()) {
  assertPlan(plan);
  const existing =
    existingRoleNames instanceof Set
      ? existingRoleNames
      : new Set(existingRoleNames);
  return plan.roles.map(({ role, privileges }) => ({
    [existing.has(role) ? "updateRole" : "createRole"]: role,
    privileges: structuredClone(privileges),
    roles: [],
  }));
}

/**
 * A mongosh script that applies the plan. It refuses a server that does not
 * hold the plan database (a wrong --database), asks rolesInfo for each role and
 * then sends exactly the command roleCommands builds. A failure stops it with
 * the role name and the server's code only.
 */
export function renderMongoshScript(plan) {
  assertPlan(plan);
  const embedded = JSON.stringify(plan, null, 2);
  return `${[
    `// g6-roles plan digest ${plan.digest} (${G6_PLAN_SCHEMA}), database ${plan.database}`,
    "//",
    "// Generated by scripts/migration/g6-roles.mjs (#3015). Run it with mongosh,",
    "// as an administrator, against the server that holds the database above.",
    "// It defines least-privilege roles in the admin database: createRole for a",
    "// role the server lacks, updateRole (which replaces the privileges) for a",
    "// role it holds. It defines roles only: it creates no login identity, holds",
    "// no credential and deletes nothing, so running it twice is safe.",
    "(function applyG6Roles() {",
    '  "use strict";',
    `  const plan = ${embedded.replace(/\n/g, "\n  ")};`,
    '  const admin = db.getSiblingDB("admin");',
    "  const fail = (what, code) => {",
    '    throw new Error("g6-roles: " + what + " failed, code " + code);',
    "  };",
    "  const run = (what, command) => {",
    "    let reply;",
    "    try {",
    "      reply = admin.runCommand(command);",
    "    } catch (error) {",
    "      fail(what, error && error.code);",
    "    }",
    "    if (!reply || reply.ok !== 1) fail(what, reply && reply.code);",
    "    return reply;",
    "  };",
    '  const listed = run("listDatabases", { listDatabases: 1, nameOnly: true });',
    "  const names = Array.isArray(listed.databases)",
    "    ? listed.databases.map((database) => database.name)",
    "    : [];",
    "  if (!names.includes(plan.database)) {",
    "    throw new Error(",
    '      "g6-roles: the plan database is absent from listDatabases; check --database. Nothing was changed.",',
    "    );",
    "  }",
    "  for (const { role, privileges } of plan.roles) {",
    '    const info = run(role, { rolesInfo: { role, db: "admin" } });',
    '    if (!Array.isArray(info.roles)) fail(role, "(no roles array)");',
    "    const exists = info.roles.some(",
    '      (found) => found.role === role && found.db === "admin",',
    "    );",
    "    const command = exists",
    "      ? { updateRole: role, privileges, roles: [] }",
    "      : { createRole: role, privileges, roles: [] };",
    "    run(role, command);",
    '    print(role + (exists ? " updated" : " created"));',
    "  }",
    "})();",
  ].join("\n")}\n`;
}
