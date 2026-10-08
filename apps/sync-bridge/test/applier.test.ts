// The shared applier suite on PGlite: one fresh in-memory database per test.
// The registry defaults and the adapters' value-free errors are checked here
// too, since they need no Postgres server.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { HaltError } from "../src/apply/applier.ts";
import {
  createTransformRegistry,
  RegistryError,
} from "../src/apply/transform-registry.ts";
import { SqlError, sqlErrorOf } from "../src/sql/client.ts";
import { createPgSqlClient } from "../src/sql/pg.ts";
import { applierSuite } from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

applierSuite(async () => {
  const db = new PGlite();
  return { sql: pgliteSqlClient(db), close: () => db.close() };
}, "pglite");

const CONTRACTS = new URL("../../../packages/db/contracts/code/", import.meta.url);

test("the default registry: every code contract resolves to a table and a domain", () => {
  const registry = createTransformRegistry();
  const siwe = registry.resolve("gogocash.siwenonces");
  assert.ok(typeof siwe !== "string");
  assert.equal(siwe.schema, "identity");
  assert.equal(siwe.model.table, "siwenonces");
  assert.equal(registry.resolve("gogocash.no_contract_here"), "raw-only");

  const files = readdirSync(CONTRACTS).filter((name) => name.endsWith(".json"));
  assert.ok(files.length > 100);
  for (const name of files) {
    const contract = JSON.parse(readFileSync(new URL(name, CONTRACTS), "utf8"));
    const target = registry.resolve(`gogocash.${contract.namespace.collection}`);
    if (contract.collection_disposition === "exclude-ephemeral") {
      assert.equal(target, "excluded", name);
      continue;
    }
    assert.notEqual(typeof target, "string", name);
  }
  // Without a register the post-image passes through untouched.
  const doc = new Uint8Array([5, 0, 0, 0, 0]);
  assert.equal(registry.dispose("gogocash.siwenonces", doc), doc);
});

test("the registry refuses a malformed namespace and a bad contract directory", () => {
  const registry = createTransformRegistry();
  for (const ns of ["siwenonces", ".siwenonces", "gogocash."]) {
    assert.throws(
      () => registry.resolve(ns),
      (error: unknown) => error instanceof HaltError && error.code === "ns-malformed",
    );
  }
  assert.throws(
    () => createTransformRegistry({ contractsDir: join(tmpdir(), "sync-bridge-no-such-dir") }),
    (error: unknown) => error instanceof RegistryError && error.code === "contracts-unreadable",
  );
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-bad-contract-"));
  try {
    writeFileSync(join(dir, "broken.json"), JSON.stringify({ contract_version: 1 }));
    assert.throws(
      () => createTransformRegistry({ contractsDir: dir }),
      (error: unknown) =>
        error instanceof RegistryError &&
        error.code === "contract-invalid" &&
        error.message === "contract-invalid broken.json",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Every text an error can reach a log through. */
const renderings = (error: unknown) => [
  String(error),
  String((error as Error).stack),
  JSON.stringify(error),
  inspect(error, { depth: 5 }),
];

test("sqlErrorOf keeps the SQLSTATE of a server error and nothing else", () => {
  const SENTINEL = "SENTINEL-sql-detail-value";
  const server = Object.assign(new Error(`duplicate key ${SENTINEL}`), {
    severity: "ERROR",
    code: "23505",
    detail: `Key (nonce)=(${SENTINEL}) already exists.`,
    where: SENTINEL,
  });
  const mapped = sqlErrorOf(server);
  assert.ok(mapped instanceof SqlError);
  assert.equal(mapped.sqlState, "23505");
  assert.equal(mapped.message, "sql-error 23505");
  assert.equal(mapped.cause, undefined);
  assert.equal(mapped.transport, null, "a server error is no transport failure");
  for (const text of renderings(mapped)) assert.ok(!text.includes(SENTINEL));

  // A socket error's code is not a SQLSTATE; nor is a code without a severity.
  assert.equal(sqlErrorOf(Object.assign(new Error("x"), { code: "ECONNREFUSED" })).sqlState, null);
  assert.equal(sqlErrorOf(Object.assign(new Error("x"), { code: "23505" })).sqlState, null);
  assert.equal(sqlErrorOf(Object.assign(new Error("x"), { code: "23505" })).transport, null);
  assert.equal(sqlErrorOf("a string").message, "sql-error");
  assert.equal(sqlErrorOf(mapped), mapped);
});

test("sqlErrorOf keeps a transport failure's code and nothing else: no message, host, address or port (#3020)", () => {
  const HOST = "sentinel-host.internal";
  for (const code of [
    "ECONNREFUSED",
    "ENOTFOUND",
    "ETIMEDOUT",
    "ECONNRESET",
    "EAI_AGAIN",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "CERT_HAS_EXPIRED",
  ]) {
    const driver = Object.assign(new Error(`${code} ${HOST}:5432`), {
      code,
      errno: -1,
      syscall: "connect",
      hostname: HOST,
      address: HOST,
      host: HOST,
      port: 5432,
    });
    const mapped = sqlErrorOf(driver);
    assert.equal(mapped.transport, code);
    assert.equal(mapped.sqlState, null);
    assert.equal(mapped.message, "sql-error", "the message is unchanged: the code is a field of its own");
    assert.equal(mapped.cause, undefined);
    for (const text of renderings(mapped)) {
      assert.ok(!text.includes(HOST), `${code}: the host never leaves the adapter`);
      assert.ok(!text.includes("5432"), `${code}: nor the port`);
    }
  }
  // Anything that is not a code of those shapes is dropped: a message, a
  // lower-case or spaced value, an over-long one, a number.
  for (const code of [`connect ${HOST}`, "econnrefused", "E CONN", `E${"X".repeat(70)}`, "NOT_A_CODE", 42]) {
    assert.equal(sqlErrorOf(Object.assign(new Error("x"), { code })).transport, null, String(code));
  }
  assert.equal(sqlErrorOf(new Error("Connection terminated unexpectedly")).transport, null);
  assert.equal(new SqlError(null).transport, null);
});

test("the pg adapter never echoes the connection string: a refused loopback connection", async () => {
  // A port that was free a moment ago on 127.0.0.1: the connection is
  // refused locally and nothing leaves the machine.
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const PASSWORD = "SENTINELpassword7c1e";
  const USER = "sentineluser";
  const sql = createPgSqlClient({
    connectionString: `postgres://${USER}:${PASSWORD}@127.0.0.1:${port}/sentineldb`,
    applicationName: "sync-bridge-test",
    max: 1,
  });
  try {
    const failures: unknown[] = [];
    for (const attempt of [
      () => sql.query("SELECT 1"),
      () => sql.transaction((tx) => tx.query("SELECT 1")),
    ]) {
      await assert.rejects(attempt(), (error: unknown) => {
        failures.push(error);
        // The pool path gains the transport code; its message is unchanged.
        return (
          error instanceof SqlError &&
          error.sqlState === null &&
          error.message === "sql-error" &&
          error.transport === "ECONNREFUSED"
        );
      });
    }
    for (const error of failures) {
      for (const text of renderings(error)) {
        for (const secret of [PASSWORD, USER, "sentineldb"]) {
          assert.ok(!text.includes(secret), "the adapter error leaks the connection string");
        }
      }
    }
  } finally {
    await sql.end();
  }
});
