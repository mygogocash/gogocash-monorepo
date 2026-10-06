// The process the kill tests SIGKILL in the middle of a transaction. It
// prepares a database, commits KILL_GROUP_1, then kills itself from one of
// the applier's hooks while applying KILL_GROUP_2:
//
//   afterRowsWritten  after the group's rows, raw.docs and unmapped event are
//                     written and before its checkpoint update (the default);
//   beforeCommit      after every write of the group, the checkpoint update
//                     and the checkpoint_history row included, and before
//                     COMMIT.
//
//   node test/support/kill-child.ts <dir> [cut]   a file-backed PGlite in <dir>
//   node test/support/kill-child.ts --pg [cut]    the database named by
//                                                 SYNC_BRIDGE_KILL_PG_URL (never argv)
//
// Exit code 3 means the kill never happened; 2 means a bad invocation.

import { PGlite } from "@electric-sql/pglite";

import { createApplier } from "../../src/apply/applier.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { createPgSqlClient } from "../../src/sql/pg.ts";
import {
  KILL_GROUP_1,
  KILL_GROUP_2,
  prepareDatabase,
  testRegistry,
} from "./applier-suite.ts";
import { pgliteSqlClient } from "./pglite.ts";

const target = process.argv[2];
const cut = process.argv[3] ?? "afterRowsWritten";
if (cut !== "afterRowsWritten" && cut !== "beforeCommit") process.exit(2);

let sql: SqlClient;
if (target === "--pg") {
  const url = process.env.SYNC_BRIDGE_KILL_PG_URL;
  if (url === undefined || url === "") process.exit(2);
  sql = createPgSqlClient({ connectionString: url, applicationName: "sync-bridge-kill-child" });
} else if (target !== undefined && target !== "") {
  sql = pgliteSqlClient(new PGlite(target));
} else {
  process.exit(2);
}

await prepareDatabase(sql);
let armed = false;
const killHere = async () => {
  if (armed) process.kill(process.pid, "SIGKILL");
};
const applier = createApplier({
  sql,
  registry: testRegistry(),
  hooks: cut === "afterRowsWritten" ? { afterRowsWritten: killHere } : { beforeCommit: killHere },
});
await applier.apply(KILL_GROUP_1);
armed = true;
await applier.apply(KILL_GROUP_2);
process.exit(3);
