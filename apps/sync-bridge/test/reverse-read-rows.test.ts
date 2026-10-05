// The reverse reader on PGlite, one fresh in-memory database per test
// (#3016 R1). The shared suite is test/support/reverse-read-rows-suite.ts;
// the pg tier runs it on a real postgres:17.

import { PGlite } from "@electric-sql/pglite";

import { pgliteSqlClient } from "./support/pglite.ts";
import { reverseReadRowsSuite } from "./support/reverse-read-rows-suite.ts";

reverseReadRowsSuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    role: "reverse_reader",
    close: () => db.close(),
  };
}, "pglite");
