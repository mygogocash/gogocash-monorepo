// The reverse mirror's rejections and HALTED state on PGlite, one fresh
// in-memory database per test (#3016 V3), plus the consumer's maxBatchSize
// checks, which need no database. The two-connection case skips here; the
// pg tier runs it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { createReverseConsumer, ReverseSpecError } from "../src/reverse/consumer.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { accountsNamespace, memoryTarget } from "./support/reverse-consumer-suite.ts";
import { reverseHaltSuite } from "./support/reverse-halt-suite.ts";

reverseHaltSuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    roles: { reverse: "reverse_rw" },
    close: () => db.close(),
  };
}, "pglite");

/** A SqlClient that must never be reached: construction is checked before any query. */
const unreachable: SqlClient = {
  query: () => Promise.reject(new Error("unreachable")),
  transaction: () => Promise.reject(new Error("unreachable")),
};

const make = (options: { batchSize?: number; maxBatchSize?: number }) =>
  createReverseConsumer({ sql: unreachable, target: memoryTarget(), namespaces: [accountsNamespace()], ...options });

test("maxBatchSize is an integer from batchSize to 10_000; the default is 1_000, or batchSize when that is larger", () => {
  for (const [batchSize, maxBatchSize] of [
    [100, 99],
    [1, 0],
    [1, 10_001],
    [1, 1.5],
    [1, Number.NaN],
    [5_000, 1_000],
  ] as const) {
    assert.throws(
      () => make({ batchSize, maxBatchSize }),
      (error: unknown) => error instanceof ReverseSpecError && error.code === "max-batch-size",
      `${batchSize} ${maxBatchSize}`,
    );
  }
  for (const options of [{}, { batchSize: 1, maxBatchSize: 1 }, { batchSize: 1, maxBatchSize: 10_000 }, { batchSize: 5_000 }, { batchSize: 10_000 }]) {
    make(options);
  }
});
