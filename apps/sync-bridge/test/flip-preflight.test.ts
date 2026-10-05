// The flip and rollback preflight on PGlite, one fresh in-memory database
// per test (#3016 V6a), plus the input checks, which need no database, and
// the read-only transaction every check runs in.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  flipPreflight,
  FlipPreflightError,
  type FlipPreflightErrorCode,
  type FlipPreflightInput,
} from "../src/flip/preflight.ts";
import type { SqlClient, SqlQueryable } from "../src/sql/client.ts";
import { flipPreflightSuite } from "./support/flip-preflight-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { ACCOUNTS_NS, ACCOUNTS_SPEC } from "./support/reverse-enqueue-suite.ts";

flipPreflightSuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    roles: { app: "app_rw", bridge: "bridge_rw", owner: "capture_owner", via: "capture_via" },
    close: () => db.close(),
  };
}, "pglite");

/** A SqlClient that must never be reached: the input is checked before any query. */
const unreachable: SqlClient = {
  query: () => Promise.reject(new Error("unreachable")),
  transaction: () => Promise.reject(new Error("unreachable")),
};

const VALID: FlipPreflightInput = {
  specs: [ACCOUNTS_SPEC],
  scope: { to: "pg", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
  appRoles: ["app_rw"],
  barrier: { ok: true },
};

test("the input is refused before any query, naming the part and identifiers only", async () => {
  const cases: readonly (readonly [FlipPreflightErrorCode, Partial<FlipPreflightInput>])[] = [
    ["specs", { specs: [] }],
    ["specs", { specs: [ACCOUNTS_SPEC, ACCOUNTS_SPEC] }],
    ["scope", { scope: { to: "pg", groups: [] } }],
    ["scope", { scope: { to: "both" as "pg", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] } }],
    ["scope", { scope: { to: "pg", groups: [{ ns: ACCOUNTS_NS, group: "ghost" }] } }],
    ["scope", { scope: { to: "pg", groups: [{ ns: "gogocash.unmirrored", group: "core" }] } }],
    ["app-roles", { appRoles: [] }],
    ["app-roles", { appRoles: ["app_rw", ""] }],
    ["barrier", { barrier: undefined as unknown as FlipPreflightInput["barrier"] }],
    ["barrier", { barrier: { ok: "yes" } as unknown as FlipPreflightInput["barrier"] }],
  ];
  for (const [code, overrides] of cases) {
    await assert.rejects(
      flipPreflight(unreachable, { ...VALID, ...overrides }),
      (error: unknown) => error instanceof FlipPreflightError && error.code === code,
      `${code} ${JSON.stringify(overrides)}`,
    );
  }
  // A value-shaped scope entry is not echoed.
  await assert.rejects(
    flipPreflight(unreachable, {
      ...VALID,
      scope: { to: "pg", groups: [{ ns: "secret value@example.invalid", group: "x y" }] },
    }),
    (error: unknown) => error instanceof FlipPreflightError && !error.message.includes("secret"),
  );
});

test("every statement runs in one REPEATABLE READ, READ ONLY transaction", async () => {
  const db = new PGlite();
  try {
    const inner = pgliteSqlClient(db);
    const outside: string[] = [];
    const inside: string[] = [];
    const record = (target: SqlQueryable, log: string[]): SqlQueryable => ({
      query: (text, params) => {
        log.push(text);
        return target.query(text, params);
      },
    });
    const spy: SqlClient = {
      ...record(inner, outside),
      transaction: (fn) => inner.transaction((tx) => fn(record(tx, inside))),
    };
    await db.query("CREATE ROLE app_rw NOLOGIN");
    const result = await flipPreflight(spy, VALID);
    assert.equal(result.ok, false);
    assert.deepEqual(outside, []);
    assert.equal(inside[0], "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    assert.ok(inside.length > 1);
  } finally {
    await db.close();
  }
});
