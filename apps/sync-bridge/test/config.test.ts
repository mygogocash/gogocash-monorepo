import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import { ConfigError, parseArchiveMeta, parseConfig, type ConfigErrorCode } from "../src/config.ts";

// Sentinels: none of these may ever appear in an error, a printed config or
// an inspected config. The user names are sentinels too.
const PASSWORD = "Sentinel-Pa55word";
const MONGO_USER = "sentinel_mongo_user";
const MONGO_HOST = "sentinel-mongo-host.internal";
const PG_USER = "sentinel_pg_user";
const PG_HOST = "sentinel-pg-host.internal";
const SENTINELS = [PASSWORD, MONGO_USER, MONGO_HOST, PG_USER, PG_HOST];

const MONGO_URI = `mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}:27017/gogocash?replicaSet=rs0&authSource=admin`;
const PG_URL = `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:5432/gogocash?sslmode=verify-full`;
const ENV = { SYNC_BRIDGE_MONGO_URI: MONGO_URI, SYNC_BRIDGE_PG_URL: PG_URL };

function refusal(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ConfigError, `expected a ConfigError, got ${String(error)}`);
    return error;
  }
  assert.fail("expected a ConfigError");
}

function assertValueFree(error: ConfigError): void {
  for (const text of [error.message, String(error), error.stack ?? "", JSON.stringify(error)]) {
    for (const sentinel of SENTINELS) {
      assert.ok(!text.includes(sentinel), `${error.code} must not echo a connection-string part`);
    }
  }
}

function configCode(argv: readonly string[], env: Record<string, string | undefined>): ConfigErrorCode {
  const error = refusal(() => parseConfig(argv, env));
  assertValueFree(error);
  return error.code;
}

const mongoWith = (uri: string) => ({ ...ENV, SYNC_BRIDGE_MONGO_URI: uri });
const pgWith = (url: string) => ({ ...ENV, SYNC_BRIDGE_PG_URL: url });

test("parses run and init, keeping the connection strings off every printable surface", () => {
  const run = parseConfig(["run"], ENV);
  assert.equal(run.command, "run");
  assert.equal(run.archiveMetaPath, null);
  assert.equal(run.mongo.database, "gogocash");
  assert.equal(run.mongo.uri, MONGO_URI);
  assert.equal(run.pg.url, PG_URL);
  assert.deepEqual(Object.keys(run.mongo).sort(), ["database", "fingerprint"]);
  assert.deepEqual(Object.keys(run.pg).sort(), ["fingerprint"]);
  for (const text of [JSON.stringify(run), inspect(run), inspect(run, { depth: null }), String(run.mongo.fingerprint), String(run.pg.fingerprint)]) {
    for (const sentinel of SENTINELS) assert.ok(!text.includes(sentinel), "a printed config must not carry a connection-string part");
  }

  const init = parseConfig(["init", "--archive-meta", "/evidence/archive.meta.json"], ENV);
  assert.equal(init.command, "init");
  assert.equal(init.archiveMetaPath, "/evidence/archive.meta.json");
  assert.equal(parseConfig(["init", "--archive-meta=/evidence/a.json"], ENV).archiveMetaPath, "/evidence/a.json");
});

test("the fingerprints identify the target without naming it", () => {
  const a = parseConfig(["run"], ENV);
  // Credentials, query options and host order do not change the target.
  const same = parseConfig(["run"], {
    SYNC_BRIDGE_MONGO_URI: `mongodb://other:pw@${MONGO_HOST.toUpperCase()}:27017/gogocash`,
    SYNC_BRIDGE_PG_URL: `postgres://other:pw@${PG_HOST}/gogocash?sslmode=verify-full`,
  });
  assert.equal(same.mongo.fingerprint, a.mongo.fingerprint);
  assert.equal(same.pg.fingerprint, a.pg.fingerprint);
  const otherDb = parseConfig(["run"], mongoWith(`mongodb://${MONGO_HOST}:27017/preview?replicaSet=rs0`));
  assert.notEqual(otherDb.mongo.fingerprint, a.mongo.fingerprint);
  const otherHost = parseConfig(["run"], pgWith(`postgresql://u@another-host:5432/gogocash?sslmode=verify-full`));
  assert.notEqual(otherHost.pg.fingerprint, a.pg.fingerprint);
  const hosts = parseConfig(["run"], mongoWith("mongodb://b.example:27017,a.example:27017/gogocash"));
  const reordered = parseConfig(["run"], mongoWith("mongodb://a.example:27017,b.example:27017/gogocash"));
  assert.equal(hosts.mongo.fingerprint, reordered.mongo.fingerprint);
});

test("a Mongo URI must name an application database", () => {
  assert.equal(configCode(["run"], mongoWith("mongodb://h:27017/?replicaSet=rs0")), "MONGO_URI_NO_DATABASE");
  assert.equal(configCode(["run"], mongoWith("mongodb://h:27017")), "MONGO_URI_NO_DATABASE");
  assert.equal(configCode(["run"], mongoWith(`mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}/?replicaSet=rs0`)), "MONGO_URI_NO_DATABASE");
  for (const database of ["admin", "local", "config"]) {
    assert.equal(configCode(["run"], mongoWith(`mongodb://h:27017/${database}`)), "MONGO_URI_SERVER_DATABASE", database);
    assert.equal(
      configCode(["run"], mongoWith(`mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}:27017/${database}?replicaSet=rs0`)),
      "MONGO_URI_SERVER_DATABASE",
    );
  }
});

test("a missing or unreadable Mongo URI is refused without echoing it", () => {
  assert.equal(configCode(["run"], { SYNC_BRIDGE_PG_URL: PG_URL }), "MONGO_URI_MISSING");
  assert.equal(configCode(["run"], mongoWith("  ")), "MONGO_URI_MISSING");
  for (const uri of [
    `http://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}/gogocash`,
    `mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST} bad/gogocash`,
    `mongodb://${MONGO_USER}:${PASSWORD}@/gogocash`,
    `mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}/%E0%A4%A`,
    `mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}/go.go`,
  ]) {
    assert.equal(configCode(["run"], mongoWith(uri)), "MONGO_URI_INVALID");
  }
});

test("the Postgres URL must verify the server certificate and host name", () => {
  assert.equal(configCode(["run"], pgWith(`postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:5432/gogocash`)), "PG_URL_SSLMODE");
  for (const mode of ["require", "verify-ca", "prefer", "disable", "no-verify", "VERIFY-FULL", ""]) {
    assert.equal(
      configCode(["run"], pgWith(`postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:5432/gogocash?sslmode=${mode}`)),
      "PG_URL_SSLMODE",
      mode,
    );
  }
  // node-postgres keeps the last of a repeated parameter, so a second sslmode
  // could quietly downgrade the first.
  assert.equal(
    configCode(["run"], pgWith(`postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:5432/gogocash?sslmode=verify-full&sslmode=disable`)),
    "PG_URL_INVALID",
  );
});

test("a missing or unreadable Postgres URL is refused without echoing it", () => {
  assert.equal(configCode(["run"], { SYNC_BRIDGE_MONGO_URI: MONGO_URI }), "PG_URL_MISSING");
  assert.equal(configCode(["run"], pgWith("")), "PG_URL_MISSING");
  for (const url of [
    `mysql://${PG_USER}:${PASSWORD}@${PG_HOST}/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:5432?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST},second-host/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}/gogocash?sslmode=verify-full&host=${PG_HOST}`,
    `postgresql://${PG_USER}:${PASSWORD}@/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:5432/gogocash?sslmode=verify-full#${PASSWORD}`,
  ]) {
    assert.equal(configCode(["run"], pgWith(url)), "PG_URL_INVALID");
  }
});

test("the bridge never starts at now: any --start is refused", () => {
  for (const argv of [
    ["run", "--start", "now"],
    ["run", "--start=now"],
    ["run", "--start", "Timestamp(1,1)"],
    ["init", "--archive-meta", "/m.json", "--start", "now"],
    ["run", "--start-at-operation-time", "1"],
  ]) {
    assert.equal(configCode(argv, ENV), "START_NOW_REFUSED", JSON.stringify(argv));
  }
  // Even before the environment is read.
  assert.equal(configCode(["run", "--start", "now"], {}), "START_NOW_REFUSED");
});

test("usage errors name a rule, never an argument", () => {
  for (const argv of [
    [],
    ["serve"],
    ["run", "extra"],
    ["run", "--archive-meta", "/m.json"],
    ["init"],
    ["init", "--archive-meta"],
    ["init", "--archive-meta", ""],
    ["init", "--archive-meta", "/a.json", "--archive-meta", "/b.json"],
    ["run", "--unknown"],
    ["run", `--${PASSWORD}`],
  ]) {
    assert.equal(configCode(argv, ENV), "USAGE", JSON.stringify(argv));
  }
  // A connection string in argv is refused before anything else, unechoed.
  assert.equal(configCode(["run", MONGO_URI], ENV), "USAGE");
  assert.equal(configCode(["init", "--archive-meta", PG_URL], ENV), "USAGE");
});

function meta(oplog: Record<string, unknown>): string {
  return JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 3, ...oplog } });
}

test("archive-meta/v1 oplog bounds become the start and T0", () => {
  assert.deepEqual(parseArchiveMeta(meta({ first_ts: { t: 1_700_000_000, i: 4 }, last_ts: { t: 1_700_000_090, i: 1 } })), {
    startAt: { t: 1_700_000_000, i: 4 },
    t0: { t: 1_700_000_090, i: 1 },
  });
  // A one-entry oplog: the start is T0.
  assert.deepEqual(parseArchiveMeta(meta({ first_ts: { t: 5, i: 1 }, last_ts: { t: 5, i: 1 } })), {
    startAt: { t: 5, i: 1 },
    t0: { t: 5, i: 1 },
  });
});

test("an archive with an empty oplog is refused: its fallback is out of scope", () => {
  for (const oplog of [
    { first_ts: null, last_ts: { t: 5, i: 1 } },
    { first_ts: { t: 5, i: 1 }, last_ts: null },
    { entries: 0, first_ts: null, last_ts: null },
  ]) {
    assert.equal(refusal(() => parseArchiveMeta(meta(oplog))).code, "ARCHIVE_OPLOG_EMPTY", JSON.stringify(oplog));
  }
});

test("a malformed archive-meta is refused without echoing its content", () => {
  const cases = [
    `{"schema":"archive-meta/v1","oplog":${PASSWORD}`,
    JSON.stringify({ schema: "archive-meta/v2", oplog: { first_ts: { t: 1, i: 1 }, last_ts: { t: 2, i: 1 } } }),
    JSON.stringify({ schema: "archive-meta/v1" }),
    JSON.stringify([]),
    "null",
    meta({ first_ts: { t: 2, i: 1 }, last_ts: { t: 1, i: 1 } }),
    meta({ first_ts: { t: 1, i: 2 }, last_ts: { t: 1, i: 1 } }),
    meta({ first_ts: { t: -1, i: 1 }, last_ts: { t: 1, i: 1 } }),
    meta({ first_ts: { t: 1.5, i: 1 }, last_ts: { t: 2, i: 1 } }),
    meta({ first_ts: { t: 2 ** 32, i: 1 }, last_ts: { t: 2 ** 32, i: 2 } }),
    meta({ first_ts: { t: "1", i: 1 }, last_ts: { t: 2, i: 1 } }),
    meta({ first_ts: { t: 1 }, last_ts: { t: 2, i: 1 } }),
  ];
  for (const json of cases) {
    const error = refusal(() => parseArchiveMeta(json));
    assert.equal(error.code, "ARCHIVE_META_INVALID", json);
    assert.ok(!error.message.includes(PASSWORD), "the file content is never echoed");
  }
});

test("ConfigError carries its code as a plain field", () => {
  const error = new ConfigError("USAGE", "x");
  assert.equal(error.name, "ConfigError");
  assert.equal(error.code, "USAGE");
  assert.ok(Object.keys(error).includes("code"));
});
