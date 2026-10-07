/**
 * The production loader port: COPY through `psql \copy ... FROM pstdin`, and
 * exec/query through one pg client, driven here by a fake psql and a stub
 * client. Nothing in these tests reaches a database.
 *
 * The fake psql is a node script (absolute-path shebang, so no shell sits in
 * between) that records its argv, the names of its environment variables and
 * its stdin into its own directory, then exits 0, prints a psql-style error
 * that quotes a value and exits 1, or exits 0 without reading its input.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { inspect } from "node:util";

import { assertConnectionEnv, clientConfig, psqlPort, type ClientLike } from "../src/ports/psql.ts";
import { PortError } from "../src/ports/types.ts";

const FAKE_VALUE = "fake-secret-4242";
const FAKE_PASSWORD = "fake-password-9191";
const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fakePsql(mode: "ok" | "fail" | "early-exit"): { psql: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "psql-port-"));
  dirs.push(dir);
  const psql = join(dir, "psql");
  const body =
    mode === "early-exit"
      ? ["process.exit(0);"]
      : [
          "const chunks = [];",
          "for await (const chunk of process.stdin) chunks.push(chunk);",
          'writeFileSync(`${dir}/stdin.txt`, Buffer.concat(chunks));',
          mode === "fail"
            ? `process.stderr.write("ERROR:  23505\\nDETAIL:  Key (id)=(${FAKE_VALUE}) already exists.\\n"); process.exit(1);`
            : "process.exit(0);",
        ];
  writeFileSync(
    psql,
    [
      `#!${process.execPath}`,
      'import { writeFileSync } from "node:fs";',
      `const dir = ${JSON.stringify(dir)};`,
      'writeFileSync(`${dir}/argv.json`, JSON.stringify(process.argv.slice(2)));',
      'writeFileSync(`${dir}/env.json`, JSON.stringify(Object.keys(process.env).sort()));',
      ...body,
      "",
    ].join("\n"),
  );
  chmodSync(psql, 0o700);
  return { psql, dir };
}

/** A pg-like client that records what it is asked and never connects anywhere. */
function stubClient(fail?: { code: string; on?: "connect" | "query" }): ClientLike & { calls: unknown[] } {
  const calls: unknown[] = [];
  const driverError = () =>
    Object.assign(new Error(`duplicate key value violates unique constraint (${FAKE_VALUE})`), {
      code: fail!.code,
      detail: `Key (id)=(${FAKE_VALUE}) already exists.`,
    });
  return {
    calls,
    async connect() {
      calls.push("connect");
      if (fail?.on === "connect") throw driverError();
    },
    async query(text: string, values?: unknown[]) {
      calls.push(["query", text, values]);
      if (fail && fail.on !== "connect") throw driverError();
      return { rows: [{ n: "1" }] };
    },
    async end() {
      calls.push("end");
    },
  };
}

async function* from(lines: readonly string[]): AsyncIterable<string> {
  yield* lines;
}

const SOCKET_ENV = {
  PATH: process.env.PATH ?? "",
  PGHOST: "/var/run/postgresql",
  PGUSER: "etl_loader",
  PGDATABASE: "rehearsal",
  PGPASSWORD: FAKE_PASSWORD,
  HOME: "/home/should-not-pass",
  SECRET_TOKEN: "should-not-pass",
};
const TABLE = { schema: "identity", table: 'odd"name' };
const COLUMNS = ["_id", "email", "_extra_bson"];

/** A PortError with this code and SQLSTATE, whose every rendering is value-free. */
function portError(error: unknown, code: string, sqlstate: string | null): true {
  assert.ok(error instanceof PortError, `expected a PortError, got ${String(error)}`);
  assert.equal(error.code, code);
  assert.equal(error.sqlstate, sqlstate);
  const err = error as PortError & Record<string, unknown>;
  for (const text of [String(err), err.message, err.stack ?? "", JSON.stringify(err), inspect(err, { depth: 5 })]) {
    assert.ok(!text.includes(FAKE_VALUE), "the error must not quote a value");
    assert.ok(!text.includes(FAKE_PASSWORD), "the error must not quote the password");
    assert.ok(!text.includes("db.example.invalid"), "the error must not quote the host");
  }
  assert.equal(err.cause, undefined, "the driver error is not chained: its detail quotes values");
  return true;
}

test("copyIn streams the lines to psql \\copy FROM pstdin, with no connection detail on argv", async () => {
  const { psql, dir } = fakePsql("ok");
  const port = await psqlPort({ psql, env: SOCKET_ENV, client: stubClient() });
  assert.equal(port.kind, "psql");
  // Enough bytes to fill the pipe many times over, so backpressure matters.
  const lines = Array.from({ length: 20_000 }, (_, i) => `${i}\tuser-${i}@example.invalid\t\\\\x${"ab".repeat(40)}`);
  const sent = await port.copyIn(TABLE, COLUMNS, from(lines));
  assert.equal(sent, lines.length);
  assert.equal(readFileSync(join(dir, "stdin.txt"), "utf8"), `${lines.join("\n")}\n`);

  const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf8")) as string[];
  assert.deepEqual(argv, [
    "-X",
    "-q",
    "-v",
    "ON_ERROR_STOP=1",
    "-v",
    "VERBOSITY=sqlstate",
    "-v",
    "SHOW_CONTEXT=never",
    "-c",
    '\\copy "identity"."odd""name" ("_id", "email", "_extra_bson") FROM pstdin WITH (FORMAT text)',
  ]);
  const joined = argv.join(" ");
  for (const banned of [SOCKET_ENV.PGHOST, FAKE_PASSWORD, "postgres://", "postgresql://", "host=", "password=", "-h", "-U", "-d"]) {
    assert.ok(!argv.includes(banned) && !joined.includes(`${banned}=`) && !joined.includes(FAKE_PASSWORD), banned);
  }
  assert.ok(!joined.includes(SOCKET_ENV.PGHOST));

  // The child sees PATH and the PG* variables only, with UTF8 as the COPY
  // client encoding whatever the runner's locale.
  // macOS adds __CF_USER_TEXT_ENCODING to every process it launches.
  const names = (JSON.parse(readFileSync(join(dir, "env.json"), "utf8")) as string[]).filter(
    (name) => name !== "__CF_USER_TEXT_ENCODING",
  );
  assert.deepEqual(names, ["PATH", "PGCLIENTENCODING", "PGDATABASE", "PGHOST", "PGPASSWORD", "PGUSER"]);
  await port.close();
});

test("copyIn sends a short source and an empty one", async () => {
  const { psql, dir } = fakePsql("ok");
  const port = await psqlPort({ psql, env: SOCKET_ENV, client: stubClient() });
  assert.equal(await port.copyIn(TABLE, COLUMNS, from(["1\ta\tx", "2\t\\N\t\\N"])), 2);
  assert.equal(readFileSync(join(dir, "stdin.txt"), "utf8"), "1\ta\tx\n2\t\\N\t\\N\n");
  assert.equal(await port.copyIn(TABLE, COLUMNS, from([])), 0);
  assert.equal(readFileSync(join(dir, "stdin.txt"), "utf8"), "");
  await port.close();
});

test("a failed COPY surfaces only its SQLSTATE: the value psql quoted is never echoed", async () => {
  const { psql } = fakePsql("fail");
  const port = await psqlPort({ psql, env: SOCKET_ENV, client: stubClient() });
  const written: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    written.push(String(chunk));
    return (original as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  let caught: unknown;
  try {
    await port.copyIn(TABLE, COLUMNS, from(["1\ta\tx", "1\ta\tx"]));
  } catch (error) {
    caught = error;
  } finally {
    process.stderr.write = original;
  }
  assert.ok(caught, "the COPY must fail");
  portError(caught, "copy-failed", "23505");
  assert.ok(!written.join("").includes(FAKE_VALUE), "psql's stderr is not echoed");
  await port.close();
});

test("a source that fails mid-COPY aborts the COPY instead of committing the lines already sent", async () => {
  const { psql, dir } = fakePsql("ok");
  const port = await psqlPort({ psql, env: SOCKET_ENV, client: stubClient() });
  const boom = Object.assign(new Error("encoder failed"), { code: "transform" });
  async function* failing() {
    yield "1\ta\tx";
    yield "2\tb\ty";
    throw boom;
  }
  await assert.rejects(port.copyIn(TABLE, COLUMNS, failing()), (error) => error === boom);
  // Three columns, so a line of three tabs has one field too many: the COPY
  // statement fails and loads nothing, even if a wrapper hides psql from a
  // signal.
  assert.equal(readFileSync(join(dir, "stdin.txt"), "utf8"), "1\ta\tx\n2\tb\ty\n\t\t\t\n");

  // A raw line break would split a row.
  await assert.rejects(port.copyIn(TABLE, COLUMNS, from(["1\ta\tx", "2\tb\nc\ty"])), (error) =>
    portError(error, "copy-failed", null),
  );
  assert.equal(readFileSync(join(dir, "stdin.txt"), "utf8"), "1\ta\tx\n\t\t\t\n");

  // A line that is exactly \. ends COPY text input early and would commit
  // the lines before it; an encoded backslash is always doubled.
  await assert.rejects(port.copyIn(TABLE, COLUMNS, from(["1\ta\tx", "\\.", "2\tb\ty"])), (error) =>
    portError(error, "copy-failed", null),
  );
  assert.equal(readFileSync(join(dir, "stdin.txt"), "utf8"), "1\ta\tx\n\t\t\t\n");
  await port.close();
});

test("a psql that exits 0 before it reads every line is a failed COPY, not a short one", async () => {
  const { psql } = fakePsql("early-exit");
  const port = await psqlPort({ psql, env: SOCKET_ENV, client: stubClient() });
  const lines = Array.from({ length: 20_000 }, (_, i) => `${i}\tuser-${i}@example.invalid\t\\\\x${"ab".repeat(40)}`);
  await assert.rejects(port.copyIn(TABLE, COLUMNS, from(lines)), (error) => portError(error, "copy-failed", null));
  await port.close();
});

test("a psql that cannot be started fails as copy-failed without a SQLSTATE", async () => {
  const dir = mkdtempSync(join(tmpdir(), "psql-port-missing-"));
  dirs.push(dir);
  const port = await psqlPort({ psql: join(dir, "no-such-psql"), env: SOCKET_ENV, client: stubClient() });
  await assert.rejects(port.copyIn(TABLE, COLUMNS, from(["1\ta\tx"])), (error) => portError(error, "copy-failed", null));
  await port.close();
});

test("a TCP PGHOST without PGSSLMODE=verify-full is refused before any spawn or connect", async () => {
  for (const env of [
    { PATH: "/usr/bin", PGHOST: "db.example.invalid", PGUSER: "etl_loader", PGDATABASE: "rehearsal" },
    { PATH: "/usr/bin", PGHOST: "db.example.invalid", PGUSER: "etl_loader", PGDATABASE: "rehearsal", PGSSLMODE: "require" },
    { PATH: "/usr/bin", PGHOST: "db.example.invalid", PGUSER: "etl_loader", PGDATABASE: "rehearsal", PGSSLMODE: "verify-ca" },
    // A relative path is a host name to libpq, not a socket directory.
    { PATH: "/usr/bin", PGHOST: "var/run/postgresql", PGUSER: "etl_loader", PGDATABASE: "rehearsal" },
    { PATH: "/usr/bin", PGUSER: "etl_loader", PGDATABASE: "rehearsal" },
    { PATH: "/usr/bin", PGHOST: "/var/run/postgresql", PGDATABASE: "rehearsal" },
    { PATH: "/usr/bin", PGHOST: "/var/run/postgresql", PGUSER: "etl_loader" },
    // libpq would send psql to PGHOSTADDR over TCP, without verify-full,
    // while the pg client used the socket: one target only.
    { PATH: "/usr/bin", PGHOST: "/var/run/postgresql", PGHOSTADDR: "192.0.2.10", PGUSER: "etl_loader", PGDATABASE: "rehearsal" },
    {
      PATH: "/usr/bin",
      PGHOST: "db.example.invalid",
      PGHOSTADDR: "192.0.2.10",
      PGUSER: "etl_loader",
      PGDATABASE: "rehearsal",
      PGSSLMODE: "verify-full",
    },
    { PATH: "/usr/bin", PGHOST: "db-a.example.invalid,db-b.example.invalid", PGUSER: "u", PGDATABASE: "d", PGSSLMODE: "verify-full" },
    { PATH: "/usr/bin", PGHOST: "/var/run/postgresql", PGPORT: "70000", PGUSER: "u", PGDATABASE: "d" },
    { PATH: "/usr/bin", PGHOST: "127.0.0.1", PGUSER: "etl_loader", PGDATABASE: "postgres" },
    {
      PATH: "/usr/bin",
      PGHOST: "127.0.0.1",
      PGUSER: "etl_loader",
      PGDATABASE: "postgres",
      MIGRATION_LOADER_LOOPBACK_PLAIN: "1",
      PGSSLMODE: "verify-full",
    },
    {
      PATH: "/usr/bin",
      PGHOST: "db.example.invalid",
      PGUSER: "etl_loader",
      PGDATABASE: "postgres",
      MIGRATION_LOADER_LOOPBACK_PLAIN: "1",
    },
  ]) {
    const { psql, dir } = fakePsql("ok");
    const client = stubClient();
    await assert.rejects(psqlPort({ psql, env, client }), (error) => portError(error, "connection-env", null));
    assert.deepEqual(client.calls, [], "the client is never touched");
    assert.equal(existsSync(join(dir, "argv.json")), false, "psql is never spawned");
    assert.throws(() => assertConnectionEnv(env), (error) => portError(error, "connection-env", null));
  }
  assert.doesNotThrow(() =>
    assertConnectionEnv({ PGHOST: "db.example.invalid", PGUSER: "u", PGDATABASE: "d", PGSSLMODE: "verify-full" }),
  );
  assert.doesNotThrow(() => assertConnectionEnv({ PGHOST: "/var/run/postgresql", PGUSER: "u", PGDATABASE: "d" }));
  assert.doesNotThrow(() =>
    assertConnectionEnv({
      PGHOST: "127.0.0.1",
      PGUSER: "etl_loader",
      PGDATABASE: "postgres",
      MIGRATION_LOADER_LOOPBACK_PLAIN: "1",
    }),
  );
});

test("the client config verifies TLS against PGSSLROOTCERT on TCP, uses no TLS on a socket and keeps every column as text", () => {
  const dir = mkdtempSync(join(tmpdir(), "psql-port-ca-"));
  dirs.push(dir);
  const ca = join(dir, "root.crt");
  writeFileSync(ca, "-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----\n");
  const tcp = clientConfig({
    PGHOST: "db.example.invalid",
    PGPORT: "6543",
    PGUSER: "etl_loader",
    PGDATABASE: "rehearsal",
    PGPASSWORD: FAKE_PASSWORD,
    PGSSLMODE: "verify-full",
    PGSSLROOTCERT: ca,
  });
  assert.equal(tcp.host, "db.example.invalid");
  assert.equal(tcp.port, 6543);
  assert.equal(tcp.user, "etl_loader");
  assert.equal(tcp.database, "rehearsal");
  assert.equal(tcp.password, FAKE_PASSWORD);
  assert.ok(tcp.ssl && typeof tcp.ssl === "object");
  assert.equal(tcp.ssl.rejectUnauthorized, true);
  assert.equal(tcp.ssl.servername, "db.example.invalid");
  assert.equal(String(tcp.ssl.ca), readFileSync(ca, "utf8"));
  assert.ok(!JSON.stringify(tcp).includes(FAKE_PASSWORD), "the password is not enumerable");
  assert.ok(!inspect(tcp).includes(FAKE_PASSWORD));
  // The port's rows are Postgres text or null: int8 (20), float8 (701) and
  // timestamptz (1184) are not parsed into lossy JavaScript values.
  for (const [oid, text] of [
    [20, "9007199254740993"],
    [701, "-0"],
    [1184, "2026-10-03 00:00:00.000001+00"],
  ] as const) {
    assert.equal(tcp.types.getTypeParser(oid)(text), text);
  }

  // libpq's sslrootcert=system means the system roots, which is Node's
  // default store; an unreadable root certificate is a connection-env
  // failure, not a raw fs error.
  const system = clientConfig({
    PGHOST: "db.example.invalid",
    PGUSER: "etl_loader",
    PGDATABASE: "rehearsal",
    PGSSLMODE: "verify-full",
    PGSSLROOTCERT: "system",
  });
  assert.ok(system.ssl && typeof system.ssl === "object");
  assert.equal(system.ssl.rejectUnauthorized, true);
  assert.equal(system.ssl.ca, undefined);
  assert.throws(
    () =>
      clientConfig({
        PGHOST: "db.example.invalid",
        PGUSER: "etl_loader",
        PGDATABASE: "rehearsal",
        PGSSLMODE: "verify-full",
        PGSSLROOTCERT: join(dir, "missing.crt"),
      }),
    (error) => portError(error, "connection-env", null),
  );

  const socket = clientConfig({ PGHOST: "/var/run/postgresql", PGUSER: "postgres", PGDATABASE: "postgres" });
  assert.equal(socket.host, "/var/run/postgresql");
  assert.equal(socket.ssl, false);

  const loopback = clientConfig({
    PGHOST: "127.0.0.1",
    PGPORT: "55432",
    PGUSER: "etl_loader",
    PGDATABASE: "postgres",
    MIGRATION_LOADER_LOOPBACK_PLAIN: "1",
  });
  assert.equal(loopback.host, "127.0.0.1");
  assert.equal(loopback.port, 55432);
  assert.equal(loopback.ssl, false);
});

test("an IP PGHOST needs PGSSLSERVERNAME so Node 26 SNI is a DNS name, not the IP", () => {
  const base = {
    PGHOST: "127.0.0.1",
    PGPORT: "5432",
    PGUSER: "etl_loader",
    PGDATABASE: "postgres",
    PGSSLMODE: "verify-full",
  } as const;
  for (const env of [
    base,
    { ...base, PGSSLSERVERNAME: "127.0.0.1" },
    { ...base, PGSSLSERVERNAME: "::1" },
    { ...base, PGSSLSERVERNAME: "" },
    { ...base, PGSSLSERVERNAME: "a,b.example.invalid" },
  ]) {
    assert.throws(() => assertConnectionEnv(env), (error) => portError(error, "connection-env", null));
  }

  const ipv4 = clientConfig({ ...base, PGSSLSERVERNAME: "localhost" });
  assert.equal(ipv4.host, "127.0.0.1");
  assert.ok(ipv4.ssl && typeof ipv4.ssl === "object");
  assert.equal(ipv4.ssl.rejectUnauthorized, true);
  assert.equal(ipv4.ssl.servername, "localhost");
  assert.doesNotThrow(() => assertConnectionEnv({ ...base, PGSSLSERVERNAME: "localhost" }));

  const ipv6 = clientConfig({
    PGHOST: "::1",
    PGUSER: "etl_loader",
    PGDATABASE: "postgres",
    PGSSLMODE: "verify-full",
    PGSSLSERVERNAME: "localhost",
  });
  assert.equal(ipv6.host, "::1");
  assert.ok(ipv6.ssl && typeof ipv6.ssl === "object");
  assert.equal(ipv6.ssl.servername, "localhost");
});

test("exec and query run through the one injected client and surface only the SQLSTATE", async () => {
  const { psql } = fakePsql("ok");
  const client = stubClient();
  const port = await psqlPort({ psql, env: SOCKET_ENV, client });
  await port.exec("CREATE SCHEMA identity");
  const rows = await port.query("SELECT $1::text AS n", ["1"]);
  assert.deepEqual(rows, [{ n: "1" }]);
  await port.close();
  await port.close();
  assert.deepEqual(client.calls, [
    "connect",
    ["query", "CREATE SCHEMA identity", undefined],
    ["query", "SELECT $1::text AS n", ["1"]],
    "end",
  ]);

  const failing = stubClient({ code: "23505" });
  const port2 = await psqlPort({ psql, env: SOCKET_ENV, client: failing });
  await assert.rejects(port2.exec("CREATE UNIQUE INDEX u ON identity.users (referral_code)"), (error) =>
    portError(error, "exec-failed", "23505"),
  );
  await assert.rejects(port2.query("SELECT 1::text AS n"), (error) => portError(error, "query-failed", "23505"));
  await port2.close();

  // A failed connect is a connection-env failure with the server's SQLSTATE
  // (28P01: password authentication failed), and nothing of its message.
  await assert.rejects(psqlPort({ psql, env: SOCKET_ENV, client: stubClient({ code: "28P01", on: "connect" }) }), (error) =>
    portError(error, "connection-env", "28P01"),
  );
});
