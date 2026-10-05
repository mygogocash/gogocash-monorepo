// The proposed, time-boxed ops DDL role gogocash_ops_ddl (#3015, plan G6
// step 4), generated DISABLED.
//
// WHY A SEPARATE ROLE. gogocash_ops_rw holds collection DML only: find and
// update on the collections the ops-run DML steps write (lib/g6-ops-grants.mjs).
// The other ops-run steps change collection options or server settings, or
// read server state: images-on and images-off send collMod, oplog-retention
// sends replSetResizeOplog and setClusterParameter, and the images-coverage
// and oplog-window checks read every database's collection list, the oplog and
// the pre-image collection. Those are cluster and DDL actions. Folding them
// into gogocash_ops_rw would give a standing service credential the power to
// change server retention and every collection's options; keeping them in a
// role of their own lets them be granted for a change window only.
//
// WHY DISABLED. The credential model for these actions is an open founder
// decision (#3042: "a time-boxed DDL/cluster role for ops-run", #3042 S6,
// apps/ops-run/README.md decision 3, the #3177 founder question 3). Until it
// is decided this module only proposes the role: its plan has its own schema
// (g6-ops-ddl-role/v1), says status "proposed-disabled" and enabled false, and
// sits outside the g6-roles/v1 plan, so renderMongoshScript and roleCommands
// in lib/g6-roles.mjs refuse it (an unknown schema, an unknown role and a
// cluster resource each fail their plan check). There is no renderer here, and
// nothing here emits createUser, grantRolesToUser or a credential.
//
// WHERE THE PRIVILEGES COME FROM. Each one is an action the ops-run command
// guard (apps/ops-run/src/commands.ts) lets a DDL or check step send:
//   - the cluster: getClusterParameter, getCmdLineOpts, replSetGetStatus and
//     serverStatus (oplog-retention and oplog-window read the G5 settings),
//     listDatabases (images-coverage, with authorizedDatabases false), and
//     replSetResizeOplog and setClusterParameter (oplog-retention's writes);
//   - collMod on every collection of the target database (images-on and
//     images-off);
//   - listCollections on every database: images-coverage lists every
//     non-system database, and images-on and images-off the target, each with
//     authorizedCollections false;
//   - find on config.system.preimages and local.oplog.rs, the fixed
//     timestamp-only reads of oplog-window.
// hello and ping need no privilege. The role holds no find, insert, update or
// remove on any application collection and no anyResource.
//
// VALUE-FREE AND DETERMINISTIC. The database is checked with the g6-roles
// rule, whose error never echoes the input. The same database always gives the
// same plan, deep-frozen, with a 16-hex digest.

import { createHash } from "node:crypto";

import { OPS_RUN_STEP_CLASSES } from "./g6-ops-grants.mjs";
import { assertDatabase } from "./g6-roles.mjs";

export const OPS_DDL_SCHEMA = "g6-ops-ddl-role/v1";
export const OPS_DDL_ROLE = "gogocash_ops_ddl";
export const OPS_DDL_STATUS = "proposed-disabled";

/** The step classes this role serves; "dml" steps run as gogocash_ops_rw. */
const DDL_STEP_CLASSES = new Set(["check", "ddl"]);

const CLUSTER_ACTIONS = Object.freeze([
  "getClusterParameter",
  "getCmdLineOpts",
  "listDatabases",
  "replSetGetStatus",
  "replSetResizeOplog",
  "serverStatus",
  "setClusterParameter",
]);

const byResource = (a, b) => {
  if (a.resource.db !== b.resource.db) {
    return a.resource.db < b.resource.db ? -1 : 1;
  }
  if (a.resource.collection !== b.resource.collection) {
    return a.resource.collection < b.resource.collection ? -1 : 1;
  }
  return 0;
};

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * The proposed gogocash_ops_ddl role for one database: deep-frozen, disabled,
 * with the ids of the ops-run steps it serves and a digest of the schema,
 * status, database and role definition.
 */
export function buildOpsDdlRolePlan({ database } = {}) {
  assertDatabase(database);
  const steps = Object.keys(OPS_RUN_STEP_CLASSES)
    .filter((id) => DDL_STEP_CLASSES.has(OPS_RUN_STEP_CLASSES[id]))
    .sort();
  const privileges = [
    { resource: { cluster: true }, actions: [...CLUSTER_ACTIONS] },
    ...[
      { resource: { db: database, collection: "" }, actions: ["collMod"] },
      { resource: { db: "", collection: "" }, actions: ["listCollections"] },
      {
        resource: { db: "config", collection: "system.preimages" },
        actions: ["find"],
      },
      { resource: { db: "local", collection: "oplog.rs" }, actions: ["find"] },
    ].sort(byResource),
  ];
  const roles = [{ role: OPS_DDL_ROLE, db: "admin", privileges, roles: [] }];
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        schema: OPS_DDL_SCHEMA,
        status: OPS_DDL_STATUS,
        database,
        roles,
      }),
    )
    .digest("hex")
    .slice(0, 16);
  return deepFreeze({
    schema: OPS_DDL_SCHEMA,
    status: OPS_DDL_STATUS,
    enabled: false,
    database,
    steps,
    roles,
    digest,
  });
}
