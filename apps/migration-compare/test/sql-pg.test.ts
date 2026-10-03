import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import pg from "pg";

import { connectPg, connectionStringFromEnv, pgClientConfig } from "../src/sql/pg.ts";
import { SqlError } from "../src/sql/session.ts";

test("a missing or empty variable names the variable only", () => {
  for (const env of [{}, { COMPARE_PG_URL: "" }, { OTHER: "postgres://u:SENTINEL_PW@h/db" }]) {
    assert.throws(
      () => connectionStringFromEnv(env, "COMPARE_PG_URL"),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, "COMPARE_PG_URL is not set");
        assert.ok(!inspect(error).includes("SENTINEL_PW"));
        return true;
      },
    );
  }
});

test("a set variable is returned as is", () => {
  assert.equal(connectionStringFromEnv({ COMPARE_PG_URL: "postgres://h/db" }, "COMPARE_PG_URL"), "postgres://h/db");
});

test("a refused connection rejects with a SqlError that carries neither the password nor the URL", async () => {
  // Port 1 on the loopback interface refuses at once; nothing listens there.
  const url = "postgres://u:SENTINEL_PW@127.0.0.1:1/db";
  let caught: unknown;
  await assert.rejects(
    connectPg(url),
    (error) => {
      caught = error;
      return true;
    },
  );
  assert.ok(caught instanceof SqlError);
  assert.equal(caught.message, "sql-error");
  assert.equal(caught.sqlState, null);
  assert.equal(caught.cause, undefined);
  for (const text of [caught.message, caught.stack ?? "", JSON.stringify(caught), String(caught), inspect(caught, { showHidden: true })]) {
    assert.ok(!text.includes("SENTINEL_PW"), "the password leaked");
    assert.ok(!text.includes(url), "the URL leaked");
    assert.ok(!text.includes("127.0.0.1:1"), "the address leaked");
  }
});

test("the client is read-only by default, named, time-limited and parses int8 and bytea per client", () => {
  const config = pgClientConfig("postgres://h/db");
  assert.equal(config.connectionString, "postgres://h/db");
  assert.equal(config.options, "-c default_transaction_read_only=on");
  assert.equal(config.application_name, "migration-compare");
  assert.equal(config.connectionTimeoutMillis, 10_000);

  const parse = (oid: number) => (config.types as { getTypeParser(oid: number, format?: string): (v: string) => unknown }).getTypeParser(oid, "text");
  assert.equal(parse(20)("9007199254740993"), 9_007_199_254_740_993n);
  assert.equal(parse(20)("7"), 7n);
  const bytes = parse(17)("\\x010203");
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(Buffer.isBuffer(bytes), false, "bytea is a plain Uint8Array, not a Buffer");
  assert.deepEqual([...(bytes as Uint8Array)], [1, 2, 3]);
  // Every other type keeps the driver default (text stays a string).
  assert.equal(parse(25)("x"), "x");

  const writable = pgClientConfig("postgres://h/db", { readOnly: false, applicationName: "compare-test" });
  assert.equal(writable.options, undefined);
  assert.equal(writable.application_name, "compare-test");
});

test("a connection string the driver cannot parse rejects with a value-free SqlError", async () => {
  // The driver parses the string, and reads any sslrootcert or sslcert file it
  // names, while the Client is constructed; nothing of the URL may escape.
  for (const url of [
    "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=verify-full&sslrootcert=/nonexistent/SENTINEL_FILE",
    "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslcert=/nonexistent/SENTINEL_FILE",
    "postgres://u:SENTINEL_PW@[not-a-host/db",
    "postgres://u:SENTINEL_PW@127.0.0.1:SENTINEL_PORT/db",
  ]) {
    let caught: unknown;
    await assert.rejects(connectPg(url), (error) => {
      caught = error;
      return true;
    });
    assert.ok(caught instanceof SqlError, `${url.length}-character URL: not a SqlError`);
    assert.equal(caught.message, "sql-error");
    assert.equal(caught.sqlState, null);
    assert.equal(caught.cause, undefined);
    assert.equal((caught as { path?: unknown }).path, undefined);
    for (const text of [caught.message, caught.stack ?? "", JSON.stringify(caught), String(caught), inspect(caught, { showHidden: true })]) {
      for (const secret of ["SENTINEL_PW", "SENTINEL_FILE", "SENTINEL_PORT", "nonexistent", "not-a-host"]) {
        assert.ok(!text.includes(secret), `${secret} leaked`);
      }
    }
  }
});

test("a read-only session sets default_transaction_read_only after connecting, before any caller statement", async (t) => {
  // A parameter in the connection string overrides the startup option, so the
  // SET after connect is what makes the session read-only. The driver's
  // connect and query are replaced; nothing touches a network.
  const texts: string[] = [];
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "end", async () => {});
  t.mock.method(pg.Client.prototype, "query", async (config: { text: string }) => {
    texts.push(config.text);
    return { rows: [], rowCount: 0 };
  });

  const session = await connectPg("postgres://u@127.0.0.1:1/db?options=-c%20default_transaction_read_only%3Doff");
  await session.query("SELECT 1");
  await session.end();
  assert.deepEqual(texts, ["SET default_transaction_read_only = on", "SELECT 1"]);

  texts.length = 0;
  const writable = await connectPg("postgres://u@127.0.0.1:1/db", { readOnly: false });
  await writable.query("SELECT 2");
  await writable.end();
  assert.deepEqual(texts, ["SELECT 2"]);
});

test("a failed read-only SET ends the session and rejects with its SqlError", async (t) => {
  let ended = 0;
  t.mock.method(pg.Client.prototype, "connect", async () => {});
  t.mock.method(pg.Client.prototype, "end", async () => {
    ended += 1;
  });
  t.mock.method(pg.Client.prototype, "query", async () => {
    throw Object.assign(new Error("permission denied SENTINEL_DETAIL"), { code: "42501", severity: "ERROR" });
  });
  await assert.rejects(connectPg("postgres://u@127.0.0.1:1/db"), (error) => {
    assert.ok(error instanceof SqlError);
    assert.equal(error.message, "sql-error 42501");
    assert.ok(!inspect(error, { showHidden: true }).includes("SENTINEL_DETAIL"));
    return true;
  });
  assert.equal(ended, 1);
});
