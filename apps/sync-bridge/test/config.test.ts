import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { inspect } from "node:util";

import pg from "pg";

import {
  ConfigError,
  isReverseCommand,
  parseArchiveMeta,
  parseConfig,
  parseReverseConfig,
  parseStatusConfig,
  parseWaitBarrierConfig,
  type ConfigErrorCode,
} from "../src/config.ts";

// Sentinels: none of these may ever appear in an error, a printed config or
// an inspected config. The user names and the parameter value are sentinels
// too.
const PASSWORD = "Sentinel-Pa55word";
const MONGO_USER = "sentinel_mongo_user";
const MONGO_HOST = "sentinel-mongo-host.internal";
const PG_USER = "sentinel_pg_user";
const PG_HOST = "sentinel-pg-host.internal";
const VALUE = "sentinel_param_value";
const SENTINELS = [PASSWORD, MONGO_USER, MONGO_HOST, PG_USER, PG_HOST, VALUE];

const MONGO_URI = `mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}:27017/gogocash?replicaSet=rs0&authSource=admin`;
const PG_BASE = `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:5432/gogocash`;
const PG_URL = `${PG_BASE}?sslmode=verify-full`;
const PG_SSLMODE_MESSAGE = "SYNC_BRIDGE_PG_URL must set sslmode=verify-full, so the server certificate and host name are verified";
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
  // The export bin (A) reads exactly these; the control fields stay null for run.
  assert.equal(run.archiveKey, null);
  assert.equal(run.clearHalt, null);
  assert.equal(run.registerFile, null);
  assert.equal(run.registerStatus, null);
  assert.equal(run.hmacKeyFile, null);
  assert.equal(run.canaryPlanFile, null);
  assert.deepEqual(Object.keys(run).sort(), ["archiveKey", "archiveMetaPath", "clearHalt", "command", "mongo", "pg", "registerStatus"]);
  for (const text of [JSON.stringify(run), inspect(run), inspect(run, { depth: null }), String(run.mongo.fingerprint), String(run.pg.fingerprint)]) {
    for (const sentinel of SENTINELS) assert.ok(!text.includes(sentinel), "a printed config must not carry a connection-string part");
  }

  const init = parseConfig(["init", "--archive-meta", "/evidence/archive.meta.json"], ENV);
  assert.equal(init.command, "init");
  assert.equal(init.archiveMetaPath, "/evidence/archive.meta.json");
  assert.equal(parseConfig(["init", "--archive-meta=/evidence/a.json"], ENV).archiveMetaPath, "/evidence/a.json");
  assert.equal(init.archiveKey, null);
  assert.equal(init.clearHalt, null);
  assert.equal(init.registerFile, null);
});

const REGISTER_SENTINEL = "sentinel-register-dir";
const HMAC_SENTINEL = "sentinel-hmac-dir";

test("a register file is an optional absolute path, never echoed, defaulting to signed", () => {
  const registerFile = `/${REGISTER_SENTINEL}/register.json`;
  const hmacKeyFile = `/${HMAC_SENTINEL}/hmac.key`;
  const config = parseConfig(["run"], {
    ...ENV,
    SYNC_BRIDGE_REGISTER_FILE: registerFile,
    SYNC_BRIDGE_HMAC_KEY_FILE: hmacKeyFile,
  });
  assert.equal(config.registerFile, registerFile);
  assert.equal(config.registerStatus, "signed");
  assert.equal(config.hmacKeyFile, hmacKeyFile);
  assert.deepEqual(Object.keys(config).sort(), ["archiveKey", "archiveMetaPath", "clearHalt", "command", "mongo", "pg", "registerStatus"]);
  for (const text of [JSON.stringify(config), inspect(config), inspect(config, { depth: null }), String(config)]) {
    assert.ok(!text.includes(REGISTER_SENTINEL), "the register path is never printed");
    assert.ok(!text.includes(HMAC_SENTINEL), "the HMAC key path is never printed");
  }
  assert.equal(
    parseConfig(["run"], { ...ENV, SYNC_BRIDGE_REGISTER_FILE: registerFile, SYNC_BRIDGE_REGISTER_STATUS: "any" }).registerStatus,
    "any",
  );
});

test("a relative register or HMAC path, a status other than signed or any, and a half-config are refused, never echoed", () => {
  const registerFile = `/${REGISTER_SENTINEL}/register.json`;
  for (const path of [`${REGISTER_SENTINEL}/register.json`, `./${REGISTER_SENTINEL}/register.json`, `~/${REGISTER_SENTINEL}/register.json`]) {
    const error = refusal(() => parseConfig(["run"], { ...ENV, SYNC_BRIDGE_REGISTER_FILE: path }));
    assert.equal(error.code, "REGISTER_FILE_INVALID", path);
    assert.ok(!error.message.includes(REGISTER_SENTINEL), "the register path is never echoed");
  }
  for (const path of [`${HMAC_SENTINEL}/hmac.key`, `./${HMAC_SENTINEL}/hmac.key`]) {
    const error = refusal(() =>
      parseConfig(["run"], { ...ENV, SYNC_BRIDGE_REGISTER_FILE: registerFile, SYNC_BRIDGE_HMAC_KEY_FILE: path }),
    );
    assert.equal(error.code, "HMAC_KEY_FILE_INVALID", path);
    assert.ok(!error.message.includes(HMAC_SENTINEL), "the HMAC key path is never echoed");
  }
  const status = refusal(() =>
    parseConfig(["run"], { ...ENV, SYNC_BRIDGE_REGISTER_FILE: registerFile, SYNC_BRIDGE_REGISTER_STATUS: "maybe" }),
  );
  assert.equal(status.code, "REGISTER_STATUS_INVALID");
  assert.ok(!status.message.includes("maybe"));

  const statusOnly = refusal(() => parseConfig(["run"], { ...ENV, SYNC_BRIDGE_REGISTER_STATUS: "signed" }));
  assert.equal(statusOnly.code, "REGISTER_FILE_MISSING");
  const hmacOnly = refusal(() => parseConfig(["run"], { ...ENV, SYNC_BRIDGE_HMAC_KEY_FILE: `/${HMAC_SENTINEL}/hmac.key` }));
  assert.equal(hmacOnly.code, "REGISTER_FILE_MISSING");
  assert.ok(!hmacOnly.message.includes(HMAC_SENTINEL));
});

const CANARY_SENTINEL = "sentinel-canary-dir";

test("a canary plan file is an optional absolute path, never echoed", () => {
  const canaryPlanFile = `/${CANARY_SENTINEL}/plan.json`;
  const config = parseConfig(["run"], { ...ENV, SYNC_BRIDGE_CANARY_PLAN_FILE: canaryPlanFile });
  assert.equal(config.canaryPlanFile, canaryPlanFile);
  assert.deepEqual(Object.keys(config).sort(), ["archiveKey", "archiveMetaPath", "clearHalt", "command", "mongo", "pg", "registerStatus"]);
  for (const text of [JSON.stringify(config), inspect(config), inspect(config, { depth: null }), String(config)]) {
    assert.ok(!text.includes(CANARY_SENTINEL), "the canary plan path is never printed");
  }
});

test("a relative canary plan path is refused, never echoed", () => {
  for (const path of [`${CANARY_SENTINEL}/plan.json`, `./${CANARY_SENTINEL}/plan.json`, `~/${CANARY_SENTINEL}/plan.json`]) {
    const error = refusal(() => parseConfig(["run"], { ...ENV, SYNC_BRIDGE_CANARY_PLAN_FILE: path }));
    assert.equal(error.code, "CANARY_PLAN_FILE_INVALID", path);
    assert.ok(!error.message.includes(CANARY_SENTINEL), "the canary plan path is never echoed");
  }
});

const KEY = "mongo/gogocash-prod-2026-10-03T030000Z.archive.gz";
/** The key's UTC stamp in seconds. */
const KEY_S = Date.UTC(2026, 9, 3, 3, 0, 0) / 1000;
/** A label that must never reach an error. */
const KEY_LABEL = "sentinelkeylabel";

test("init takes --archive-key, as a separate value or after =", () => {
  for (const argv of [
    ["init", "--archive-meta", "/m.json", "--archive-key", KEY],
    ["init", `--archive-key=${KEY}`, "--archive-meta=/m.json"],
  ]) {
    const config = parseConfig(argv, ENV);
    assert.equal(config.command, "init");
    assert.equal(config.archiveMetaPath, "/m.json");
    assert.equal(config.archiveKey, KEY);
  }
});

test("--archive-key is refused outside init, twice, empty, or without --archive-meta, and never echoed", () => {
  const key = `mongo/${KEY_LABEL}-2026-10-03T030000Z.archive.gz`;
  for (const argv of [
    ["run", "--archive-key", key],
    ["run", `--archive-key=${key}`],
    ["clear-halt", "--reason", "x", "--operator", "op", "--environment", "preview", "--archive-key", key],
    ["init", "--archive-key", key],
    ["init", "--archive-meta", "/m.json", "--archive-key", key, "--archive-key", key],
    ["init", "--archive-meta", "/m.json", "--archive-key"],
    ["init", "--archive-meta", "/m.json", "--archive-key="],
  ]) {
    const error = refusal(() => parseConfig(argv, ENV));
    assert.equal(error.code, "USAGE", `${argv.length} arguments`);
    assert.ok(!error.message.includes(KEY_LABEL), "the key is never echoed");
  }
});

test("clear-halt takes --reason, --operator and --environment", () => {
  const config = parseConfig(["clear-halt", "--reason", "image-missing", "--operator", "kunanon", "--environment", "preview"], ENV);
  assert.equal(config.command, "clear-halt");
  assert.deepEqual(config.clearHalt, { reason: "image-missing", operator: "kunanon", environment: "preview" });
  assert.equal(config.archiveMetaPath, null);
  assert.equal(config.archiveKey, null);
  const equals = parseConfig(["clear-halt", "--environment=production", "--operator=ops.bot-1", "--reason=ChangeStreamFatalError"], ENV);
  assert.deepEqual(equals.clearHalt, { reason: "ChangeStreamFatalError", operator: "ops.bot-1", environment: "production" });
  // The connection strings stay off the printable surface here too.
  for (const sentinel of SENTINELS) assert.ok(!JSON.stringify(config).includes(sentinel));
});

test("clear-halt takes an optional --confirm-plan-digest of exactly 16 lowercase hex characters", () => {
  const base = ["clear-halt", "--reason", "image-missing", "--operator", "kunanon", "--environment", "production"];
  const config = parseConfig([...base, "--confirm-plan-digest", "0123456789abcdef"], ENV);
  assert.deepEqual(config.clearHalt, {
    reason: "image-missing",
    operator: "kunanon",
    environment: "production",
    confirmPlanDigest: "0123456789abcdef",
  });
  for (const digest of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "0123456789abcdeg", `${PASSWORD}`]) {
    assert.equal(configCode([...base, "--confirm-plan-digest", digest], ENV), "USAGE", digest.length.toString());
    assert.ok(!refusal(() => parseConfig([...base, "--confirm-plan-digest", digest], ENV)).message.includes(PASSWORD));
  }
  assert.equal(configCode([...base, "--confirm-plan-digest", "0123456789abcdef", "--confirm-plan-digest", "0123456789abcdef"], ENV), "USAGE");
  assert.equal(configCode(["run", "--confirm-plan-digest", "0123456789abcdef"], ENV), "USAGE");
});

test("clear-halt refuses a missing, repeated or malformed value without echoing it", () => {
  const ok = { reason: "image-missing", operator: "kunanon", environment: "preview" };
  const argvOf = (values: Record<string, string>) => ["clear-halt", ...Object.entries(values).flatMap(([name, value]) => [`--${name}`, value])];
  const cases: Array<readonly string[]> = [
    argvOf({ operator: ok.operator, environment: ok.environment }),
    argvOf({ reason: ok.reason, environment: ok.environment }),
    argvOf({ reason: ok.reason, operator: ok.operator }),
    [...argvOf(ok), "--reason", "image-missing"],
    argvOf({ ...ok, reason: `${PASSWORD} x` }),
    argvOf({ ...ok, reason: `${MONGO_USER}@example` }),
    argvOf({ ...ok, reason: "x".repeat(65) }),
    argvOf({ ...ok, operator: PG_USER.toUpperCase() }),
    argvOf({ ...ok, operator: `${PG_USER} two` }),
    argvOf({ ...ok, operator: "o".repeat(65) }),
    argvOf({ ...ok, environment: "staging" }),
    [...argvOf(ok), "--archive-meta", "/m.json"],
    [...argvOf(ok), "extra"],
    ["clear-halt", "--reason", "--operator", "kunanon", "--environment", "preview"],
  ];
  for (const argv of cases) {
    assert.equal(configCode(argv, ENV), "USAGE", `${argv.length} arguments`);
    const error = refusal(() => parseConfig(argv, ENV));
    for (const sentinel of [PASSWORD, MONGO_USER, PG_USER, PG_USER.toUpperCase()]) {
      assert.ok(!error.message.includes(sentinel), "a clear-halt value is never echoed");
    }
  }
  // run and init take none of the clear-halt flags.
  for (const argv of [["run", "--reason", "x"], ["init", "--archive-meta", "/m.json", "--operator", "kunanon"]]) {
    assert.equal(configCode(argv, ENV), "USAGE", JSON.stringify(argv));
  }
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

/** The refusal of a Postgres URL, checked value-free; `extra` adds to the environment. */
function pgRefusal(url: string, extra: Record<string, string | undefined> = {}): ConfigError {
  const error = refusal(() => parseConfig(["run"], { ...pgWith(url), ...extra }));
  assertValueFree(error);
  assert.ok(error.message.includes("SYNC_BRIDGE_PG_URL"), "the message names the variable");
  return error;
}

test("a Postgres parameter name is compared as written: a percent- or plus-encoded name is PG_URL_INVALID", () => {
  // node-postgres does not always decode a name: when the URL needs
  // re-encoding first (see the next test) it reads ssl%6Dode literally, finds
  // no sslmode and connects without TLS. The bridge therefore never decodes a
  // name.
  for (const query of [
    "?ssl%6Dode=verify-full",
    "?ssl%6dode=verify-full",
    "?%73slmode=verify-full",
    "?sslmod%65=verify-full",
    "?ssl+mode=verify-full",
    "?sslmode=verify-full&ssl%6Dode=disable",
    "?sslmode=verify-full&sslrootcert%3D=%2Fca.pem",
    "?sslmode=verify-full&ssl%72ootcert=%2Fca.pem",
  ]) {
    const error = pgRefusal(`${PG_BASE}${query}`);
    assert.equal(error.code, "PG_URL_INVALID", `query of ${query.length} characters`);
    assert.match(error.message, /written unencoded/, `query of ${query.length} characters`);
  }
});

test("a Postgres URL node-postgres would re-encode before parsing is PG_URL_INVALID", () => {
  // pg-connection-string 2.14.0 runs encodeURI over a string with a space or
  // a malformed percent escape, which changes how it reads every escape; the
  // URL parser also drops tabs and newlines. The bridge refuses all of these
  // so that it and the driver always read the same string.
  const at = `@${PG_HOST}:5432/gogocash`;
  for (const url of [
    // The reported bypasses: each one reached the driver without TLS.
    `postgresql://${PG_USER}:p q${at}?ssl%6Dode=verify-full`,
    `postgresql://${PG_USER}:p%zz${at}?ssl%6Dode=verify-full`,
    // The same triggers with a plain sslmode.
    `postgresql://${PG_USER}:p q${at}?sslmode=verify-full`,
    `postgresql://${PG_USER}:p%zz${at}?sslmode=verify-full`,
    `postgresql://${PG_USER}:p%4${at}?sslmode=verify-full`,
    `postgresql://${PG_USER}:p%${at}?sslmode=verify-full`,
    `${PG_URL}&sslrootcert=%2Fca.pem%`,
    `${PG_URL}&sslrootcert=%2Fca.pem%a`,
    `${PG_URL}&sslrootcert=%2Fca%2.pem`,
    // Control characters the URL parser would drop or keep.
    `postgresql://${PG_USER}:p\tq${at}?sslmode=verify-full`,
    `${PG_BASE}?ssl\nmode=verify-full`,
    `${PG_BASE}?sslmode=verify-\rfull`,
    `postgresql://${PG_USER}:p\u0000q${at}?sslmode=verify-full`,
    `postgresql://${PG_USER}:p\u007fq${at}?sslmode=verify-full`,
  ]) {
    const error = pgRefusal(url);
    assert.equal(error.code, "PG_URL_INVALID", `URL of ${url.length} characters`);
    assert.match(error.message, /percent-encode/, `URL of ${url.length} characters`);
  }
});

test("sslmode is compared as written: an encoded verify-full is PG_URL_SSLMODE", () => {
  for (const query of [
    "?sslmode=verify%2Dfull",
    "?sslmode=%76erify-full",
    "?sslmode=verify-ful%6C",
    // Values node-postgres decodes to verify-full plus a trailing space.
    "?sslmode=verify-full%20",
    "?sslmode=verify-full+",
    "?sslmode",
    `?sslmode=${VALUE}`,
    // sslmode is checked before any file parameter.
    "?sslrootcert=system",
  ]) {
    const error = pgRefusal(`${PG_BASE}${query}`);
    assert.equal(error.code, "PG_URL_SSLMODE", `query of ${query.length} characters`);
    assert.equal(error.message, PG_SSLMODE_MESSAGE);
  }
});

test("sslrootcert, sslcert and sslkey must be absolute paths: system and relative paths are PG_URL_INVALID", () => {
  // node-postgres opens the named file relative to the working directory;
  // sslrootcert=system means the system trust store only to libpq (psql).
  for (const query of [
    "sslrootcert=system",
    "sslrootcert=ca.pem",
    "sslrootcert=.%2Fca.pem",
    "sslrootcert=..%2Fca.pem",
    "sslrootcert=~%2Fca.pem",
    "sslrootcert=",
    "sslrootcert",
    `sslrootcert=${VALUE}`,
    "sslcert=client.pem",
    "sslkey=client.key",
  ]) {
    for (const url of [`${PG_URL}&${query}`, `${PG_BASE}?${query}&sslmode=verify-full`]) {
      const error = pgRefusal(url);
      assert.equal(error.code, "PG_URL_INVALID", `URL of ${url.length} characters`);
      assert.match(error.message, /relative to the working directory/);
      assert.match(error.message, /sslrootcert=system works only with libpq/);
    }
  }
});

test("NODE_TLS_REJECT_UNAUTHORIZED=0 is PG_TLS_VERIFY_DISABLED: it would turn off certificate checks", () => {
  // With sslmode=verify-full node-postgres passes no rejectUnauthorized to
  // tls.connect, so Node's process-wide default decides, and this variable
  // set to 0 makes that default false.
  const error = pgRefusal(PG_URL, { NODE_TLS_REJECT_UNAUTHORIZED: "0" });
  assert.equal(error.code, "PG_TLS_VERIFY_DISABLED");
  assert.ok(error.message.includes("NODE_TLS_REJECT_UNAUTHORIZED"), "the message names the TLS variable");
  assert.ok(error.message.includes("SYNC_BRIDGE_PG_URL"), "the message names the URL variable");
  for (const value of [undefined, "", "1"]) {
    assert.equal(parseConfig(["run"], { ...ENV, NODE_TLS_REJECT_UNAUTHORIZED: value }).pg.url, PG_URL);
  }
  // argv is still read first, and the Mongo URI before the Postgres URL.
  assert.equal(configCode(["serve"], { ...ENV, NODE_TLS_REJECT_UNAUTHORIZED: "0" }), "USAGE");
  assert.equal(configCode(["run"], { SYNC_BRIDGE_PG_URL: PG_URL, NODE_TLS_REJECT_UNAUTHORIZED: "0" }), "MONGO_URI_MISSING");
});

test("SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS=0 is loopback-only and stays off Object.keys", () => {
  const unset = parseConfig(["run"], ENV);
  assert.equal(unset.preopenMarginSeconds, undefined);
  assert.ok(!Object.keys(unset).includes("preopenMarginSeconds"));
  assert.equal(configCode(["run"], { ...ENV, SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS: "0" }), "PREOPEN_MARGIN_NOT_LOOPBACK");
  assert.equal(configCode(["run"], { ...ENV, SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS: "1" }), "PREOPEN_MARGIN_INVALID");
  assert.equal(configCode(["run"], { ...ENV, SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS: "86400" }), "PREOPEN_MARGIN_INVALID");
  const loopback = parseConfig(["run"], {
    SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:27017/gogocash?replicaSet=rs0",
    SYNC_BRIDGE_PG_URL: "postgresql://localhost:5432/gogocash?sslmode=verify-full",
    SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS: "0",
  });
  assert.equal(loopback.preopenMarginSeconds, 0);
  assert.ok(!Object.keys(loopback).includes("preopenMarginSeconds"));
  assert.ok(!JSON.stringify(loopback).includes("preopenMarginSeconds"));
  const ipv6 = parseConfig(["run"], {
    SYNC_BRIDGE_MONGO_URI: "mongodb://[::1]:27017/gogocash?replicaSet=rs0",
    SYNC_BRIDGE_PG_URL: "postgresql://127.0.0.1:5432/gogocash?sslmode=verify-full",
    SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS: "0",
  });
  assert.equal(ipv6.preopenMarginSeconds, 0);
});

test("a verified Postgres URL with absolute file parameters or a well-formed escape still parses, trimmed", () => {
  const expected = parseConfig(["run"], ENV).pg.fingerprint;
  for (const url of [
    PG_URL,
    `${PG_URL}&sslrootcert=/etc/ssl/ca.pem`,
    `${PG_BASE}?sslrootcert=/etc/ssl/ca.pem&sslmode=verify-full`,
    `${PG_URL}&sslrootcert=%2Fetc%2Fssl%2Fca.pem&sslcert=%2Fc.pem&sslkey=%2Fk.pem&sslnegotiation=direct`,
    // A percent-encoded password is fine: the escapes are well formed.
    `postgresql://${PG_USER}:p%20w%25d@${PG_HOST}:5432/gogocash?sslmode=verify-full`,
  ]) {
    for (const raw of [url, `  ${url}\n`]) {
      const config = parseConfig(["run"], pgWith(raw));
      assert.equal(config.pg.url, url);
      assert.equal(config.pg.fingerprint, expected);
      assert.deepEqual(Object.keys(config.pg), ["fingerprint"]);
    }
  }
});

test("a known connection pooler endpoint is PG_URL_POOLER: the writer lock needs one server session (#3020, #3012)", () => {
  // A transaction pooler runs consecutive statements on different server
  // backends, so the session-level writer lock and its owner marker would not
  // stay with the session that took them. Synthetic hosts only.
  for (const url of [
    // PgBouncer's port (PlanetScale's local and dedicated primary bouncers).
    `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:6432/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}.bouncer1:${PASSWORD}@db.example.com:6432/gogocash?sslmode=verify-full`,
    // A -pooler host label (Neon's pooled endpoint).
    `postgresql://${PG_USER}:${PASSWORD}@ep-sample-123456-pooler.ap-southeast-1.aws.neon.tech/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@EP-SAMPLE-POOLER.example.com:5432/gogocash?sslmode=verify-full`,
    // A pooler label (Supabase's shared pooler).
    `postgresql://${PG_USER}:${PASSWORD}@aws-0-ap-southeast-1.pooler.supabase.com:5432/gogocash?sslmode=verify-full`,
    // A Hyperdrive host, as a Worker binding hands it out.
    `postgresql://${PG_USER}:${PASSWORD}@0123456789abcdef.hyperdrive.local:5432/gogocash?sslmode=verify-full`,
  ]) {
    const error = pgRefusal(url);
    assert.equal(error.code, "PG_URL_POOLER", `URL of ${url.length} characters`);
    assert.match(error.message, /direct connection/);
  }
  // Direct endpoints, and names that merely contain the word, still parse.
  for (const url of [
    PG_URL,
    `postgresql://${PG_USER}:${PASSWORD}@ep-sample-123456.ap-southeast-1.aws.neon.tech/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@poolerdb.example.com:5432/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@pooler-a.example.com:5433/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@[::1]:5432/gogocash?sslmode=verify-full`,
  ]) {
    assert.equal(parseConfig(["run"], pgWith(url)).pg.url, url);
  }
});

let certDir: string;
before(() => {
  certDir = mkdtempSync(join(tmpdir(), "sync-bridge-pg-url-"));
  for (const file of ["ca.pem", "client.pem", "client.key"]) writeFileSync(join(certDir, file), "not a real certificate\n");
});
after(() => rmSync(certDir, { recursive: true, force: true }));

test("every Postgres URL the config accepts reaches node-postgres with TLS on and verification left on", () => {
  // Builds the driver's Client from the URL the way the pool does, without
  // connecting. A URL the config accepts must never reach the driver as
  // plaintext.
  const ca = encodeURIComponent(join(certDir, "ca.pem"));
  const cert = join(certDir, "client.pem");
  const key = encodeURIComponent(join(certDir, "client.key"));
  const at = `@${PG_HOST}:5432/gogocash`;
  const corpus = [
    PG_URL,
    `${PG_URL}&sslrootcert=${ca}`,
    `${PG_BASE}?sslrootcert=${ca}&sslmode=verify-full&sslcert=${cert}&sslkey=${key}`,
    `${PG_URL}&sslnegotiation=direct`,
    `postgresql://${PG_USER}:p%20w%25d${at}?sslmode=verify-full`,
    `${PG_BASE}?ssl%6Dode=verify-full`,
    `postgresql://${PG_USER}:p q${at}?ssl%6Dode=verify-full`,
    `postgresql://${PG_USER}:p%zz${at}?ssl%6Dode=verify-full`,
    `postgresql://${PG_USER}:p%zz${at}?sslmode=verify-full&sslrootcert=${ca}`,
    `${PG_BASE}?sslmode=verify%2Dfull`,
    `postgresql://${PG_USER}:p\tq${at}?sslmode=verify-full`,
    `${PG_URL}&sslrootcert=system`,
    `${PG_URL}&sslrootcert=ca.pem`,
  ];
  let accepted = 0;
  for (const url of corpus) {
    let ok = false;
    try {
      parseConfig(["run"], pgWith(url));
      ok = true;
    } catch (error) {
      assert.ok(error instanceof ConfigError);
    }
    if (!ok) continue;
    accepted += 1;
    const client = new pg.Client({ connectionString: url });
    const ssl: unknown = client.ssl;
    assert.ok(typeof ssl === "object" && ssl !== null, `URL of ${url.length} characters reached the driver without TLS`);
    assert.notEqual((ssl as { rejectUnauthorized?: unknown }).rejectUnauthorized, false);
  }
  assert.equal(accepted, 5, "the five well-formed URLs are accepted");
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
    mode: "archive-oplog",
  });
  // A one-entry oplog: the start is T0.
  assert.deepEqual(parseArchiveMeta(meta({ first_ts: { t: 5, i: 1 }, last_ts: { t: 5, i: 1 } })), {
    startAt: { t: 5, i: 1 },
    t0: { t: 5, i: 1 },
    mode: "archive-oplog",
  });
});

const EMPTY_OPLOG = { entries: 0, first_ts: null, last_ts: null };

test("an empty archive oplog with its key starts at the key's time minus 10 minutes, and T0 is that start (plan §6.1)", () => {
  const start = { t: KEY_S - 600, i: 0 };
  assert.deepEqual(parseArchiveMeta(meta(EMPTY_OPLOG), KEY), { startAt: start, t0: start, mode: "empty-oplog-fallback" });
  // An archive-meta without an entries count is read the same way.
  assert.deepEqual(parseArchiveMeta(meta({ entries: undefined, first_ts: null, last_ts: null }), KEY).startAt, start);
});

test("an empty archive oplog without a key is ARCHIVE_OPLOG_EMPTY, naming --archive-key", () => {
  const error = refusal(() => parseArchiveMeta(meta(EMPTY_OPLOG)));
  assert.equal(error.code, "ARCHIVE_OPLOG_EMPTY");
  assert.match(error.message, /--archive-key/);
});

test("a key with oplog bounds is ARCHIVE_KEY_UNEXPECTED, and the key is never echoed", () => {
  const key = `mongo/${KEY_LABEL}-2026-10-03T030000Z.archive.gz`;
  const error = refusal(() => parseArchiveMeta(meta({ first_ts: { t: 5, i: 1 }, last_ts: { t: 6, i: 1 } }), key));
  assert.equal(error.code, "ARCHIVE_KEY_UNEXPECTED");
  assert.ok(!error.message.includes(KEY_LABEL));
});

test("a key that is not an exact final backup key with a usable time is ARCHIVE_KEY_INVALID, never echoed", () => {
  for (const key of [
    `mongo/.incoming/${KEY_LABEL}-2026-10-03T030000Z.archive.gz`,
    `mongo/${KEY_LABEL}-2026-02-30T030000Z.archive.gz`,
    `mongo/${KEY_LABEL}-2026-10-03T030000Z.archive`,
    `${KEY_LABEL}/x-2026-10-03T030000Z.archive.gz`,
    `mongo/${KEY_LABEL.toUpperCase()}-2026-10-03T030000Z.archive.gz`,
    // Ten minutes before the key's time would be before 1970.
    `mongo/${KEY_LABEL}-1970-01-01T000500Z.archive.gz`,
    "",
  ]) {
    const error = refusal(() => parseArchiveMeta(meta(EMPTY_OPLOG), key));
    assert.equal(error.code, "ARCHIVE_KEY_INVALID", `key of ${key.length} characters`);
    assert.ok(!error.message.includes(KEY_LABEL) && !error.message.includes(KEY_LABEL.toUpperCase()), "the key is never echoed");
  }
});

test("half-empty bounds, or null bounds with entries, are ARCHIVE_META_INVALID with or without a key", () => {
  for (const oplog of [
    { first_ts: null, last_ts: { t: 5, i: 1 } },
    { first_ts: { t: 5, i: 1 }, last_ts: null },
    { entries: 3, first_ts: null, last_ts: null },
  ]) {
    for (const key of [null, KEY]) {
      assert.equal(refusal(() => parseArchiveMeta(meta(oplog), key)).code, "ARCHIVE_META_INVALID", JSON.stringify(oplog));
    }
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

// ---------------------------------------------------------------------------
// The operator commands (#3020): `init --archive-meta -` and `status`.
// ---------------------------------------------------------------------------

test("init takes - for --archive-meta: the archive-meta/v1 line comes from stdin", () => {
  assert.equal(parseConfig(["init", "--archive-meta", "-"], ENV).archiveMetaPath, "-");
  assert.equal(parseConfig(["init", "--archive-meta=-"], ENV).archiveMetaPath, "-");
  assert.equal(parseConfig(["init", "--archive-meta", "-", "--archive-key", KEY], ENV).archiveKey, KEY);
});

function statusCode(argv: readonly string[], env: Record<string, string | undefined>): ConfigErrorCode {
  const error = refusal(() => parseStatusConfig(argv, env));
  assertValueFree(error);
  return error.code;
}

test("status parses with no flags, --json, both waits and --timeout, keeping the connection strings off every printable surface", () => {
  const plain = parseStatusConfig(["status"], ENV);
  assert.equal(plain.command, "status");
  assert.deepEqual(plain.status, { json: false, waitLagZero: false, waitPast: null, timeoutSeconds: null });
  assert.equal(plain.mongo.database, "gogocash");
  assert.equal(plain.mongo.uri, MONGO_URI);
  assert.equal(plain.pg.url, PG_URL);
  assert.equal(plain.mongo.fingerprint, parseConfig(["run"], ENV).mongo.fingerprint);
  for (const text of [JSON.stringify(plain), inspect(plain), inspect(plain, { depth: null })]) {
    for (const sentinel of SENTINELS) assert.ok(!text.includes(sentinel), "a printed status config must not carry a connection-string part");
  }

  const both = parseStatusConfig(["status", "--json", "--wait-lag-zero", "--wait-past", "Timestamp(1700000000, 7)", "--timeout", "600"], ENV);
  assert.deepEqual(both.status, { json: true, waitLagZero: true, waitPast: { t: 1_700_000_000, i: 7 }, timeoutSeconds: 600 });
  // The printed form without the space, the short t:i form, and flag=value.
  assert.deepEqual(parseStatusConfig(["status", "--wait-past", "Timestamp(1700000000,7)", "--timeout", "1"], ENV).status.waitPast, { t: 1_700_000_000, i: 7 });
  assert.deepEqual(parseStatusConfig(["status", "--wait-past=1700000000:0", "--timeout=604800"], ENV).status, {
    json: false,
    waitLagZero: false,
    waitPast: { t: 1_700_000_000, i: 0 },
    timeoutSeconds: 604_800,
  });
  assert.deepEqual(parseStatusConfig(["status", "--timeout", "30", "--wait-lag-zero"], ENV).status, {
    json: false,
    waitLagZero: true,
    waitPast: null,
    timeoutSeconds: 30,
  });
  assert.deepEqual(parseStatusConfig(["status", "--wait-past", "4294967295:4294967295", "--timeout", "5"], ENV).status.waitPast, {
    t: 0xffff_ffff,
    i: 0xffff_ffff,
  });
});

test("status refuses a wait without --timeout, --timeout without a wait, a switch with a value and a malformed value, never echoing it", () => {
  for (const argv of [
    ["status", "--wait-lag-zero"],
    ["status", "--wait-past", "1700000000:1"],
    ["status", "--timeout", "5"],
    ["status", "--json=yes"],
    ["status", "--wait-lag-zero=1", "--timeout", "5"],
    ["status", "--json", "--json"],
    ["status", "--wait-lag-zero", "--wait-lag-zero", "--timeout", "5"],
    ["status", "--wait-lag-zero", "--timeout"],
    ["status", "--wait-lag-zero", "--timeout", "0"],
    ["status", "--wait-lag-zero", "--timeout", "604801"],
    ["status", "--wait-lag-zero", "--timeout", "1.5"],
    ["status", "--wait-lag-zero", "--timeout", "-1"],
    ["status", "--wait-lag-zero", "--timeout", "010"],
    ["status", "--wait-past", "Timestamp(4294967296, 0)", "--timeout", "5"],
    ["status", "--wait-past", "1700000000", "--timeout", "5"],
    ["status", "--wait-past", "Timestamp(1700000000)", "--timeout", "5"],
    ["status", "--wait-past", PASSWORD, "--timeout", "5"],
    ["status", "--wait-past", "1:1", "--wait-past", "1:2", "--timeout", "5"],
    ["status", "--archive-meta", "/m.json"],
    ["status", "--reason", "x"],
    ["status", "extra"],
    ["status", `--${PASSWORD}`],
  ]) {
    assert.equal(statusCode(argv, ENV), "USAGE", JSON.stringify(argv));
  }
  // Before the environment is read, and a connection string is refused unechoed.
  assert.equal(statusCode(["status", "--wait-lag-zero"], {}), "USAGE");
  assert.equal(statusCode(["status", MONGO_URI], ENV), "USAGE");
  assert.equal(statusCode(["status", "--wait-past", PG_URL, "--timeout", "5"], ENV), "USAGE");
  assert.equal(statusCode(["status", "--start", "now"], ENV), "START_NOW_REFUSED");
  // Only status: another command is not parsed here.
  for (const argv of [[], ["run"], ["init", "--archive-meta", "/m.json"]]) assert.equal(statusCode(argv, ENV), "USAGE", JSON.stringify(argv));
});

test("status applies the bridge's environment rules to both targets", () => {
  assert.equal(statusCode(["status"], {}), "MONGO_URI_MISSING");
  assert.equal(statusCode(["status"], mongoWith(`mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}:27017/admin`)), "MONGO_URI_SERVER_DATABASE");
  assert.equal(statusCode(["status"], pgWith(PG_BASE)), "PG_URL_SSLMODE");
  assert.equal(statusCode(["status"], pgWith(`postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:6432/gogocash?sslmode=verify-full`)), "PG_URL_POOLER");
  assert.equal(statusCode(["status"], { ...ENV, NODE_TLS_REJECT_UNAUTHORIZED: "0" }), "PG_TLS_VERIFY_DISABLED");
});

test("parseConfig never takes status or wait-barrier, so main() can never run the bridge for them", () => {
  assert.equal(configCode(["status"], ENV), "USAGE");
  assert.equal(configCode(["status", "--json"], ENV), "USAGE");
  assert.equal(configCode(["wait-barrier"], ENV), "USAGE");
  assert.equal(
    configCode(
      ["wait-barrier", "--id", "barrier-20261004T101500Z-3f9a0c12", "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "gogocash"],
      ENV,
    ),
    "USAGE",
  );
});

// ---------------------------------------------------------------------------
// wait-barrier (#3020 leftover of #3016): PG only, id never printed.
// ---------------------------------------------------------------------------

const BARRIER_ID = "barrier-20261004T101500Z-3f9a0c12";
const WAIT_ARGV = [
  "wait-barrier",
  "--id",
  BARRIER_ID,
  "--operation-time",
  "Timestamp(1700000000, 1)",
  "--timeout",
  "30",
  "--database",
  "gogocash",
] as const;

function waitCode(argv: readonly string[], env: Record<string, string | undefined>): ConfigErrorCode {
  const error = refusal(() => parseWaitBarrierConfig(argv, env));
  assertValueFree(error);
  assert.ok(!error.message.includes(BARRIER_ID), "a wait-barrier refusal must not echo the barrier id");
  return error.code;
}

test("wait-barrier parses the four required flags and --json, keeping the id and the connection string off every printable surface", () => {
  const pgOnly = { SYNC_BRIDGE_PG_URL: PG_URL };
  const plain = parseWaitBarrierConfig([...WAIT_ARGV], pgOnly);
  assert.equal(plain.command, "wait-barrier");
  assert.equal(plain.waitBarrier.json, false);
  assert.equal(plain.waitBarrier.database, "gogocash");
  assert.deepEqual(plain.waitBarrier.clusterTime, { t: 1_700_000_000, i: 1 });
  assert.equal(plain.waitBarrier.timeoutSeconds, 30);
  assert.equal(plain.waitBarrier.id, BARRIER_ID);
  assert.equal(plain.pg.url, PG_URL);
  assert.deepEqual(Object.keys(plain.waitBarrier).sort(), ["clusterTime", "database", "json", "timeoutSeconds"]);
  for (const text of [JSON.stringify(plain), inspect(plain), inspect(plain, { depth: null }), JSON.stringify(plain.waitBarrier)]) {
    assert.ok(!text.includes(BARRIER_ID), "a printed wait-barrier config must not carry the barrier id");
    for (const sentinel of SENTINELS) assert.ok(!text.includes(sentinel), "a printed wait-barrier config must not carry a connection-string part");
  }

  const json = parseWaitBarrierConfig([...WAIT_ARGV, "--json"], pgOnly);
  assert.equal(json.waitBarrier.json, true);
  assert.deepEqual(parseWaitBarrierConfig(["wait-barrier", "--id", BARRIER_ID, "--operation-time", "1700000000:7", "--timeout", "1", "--database", "gogocash"], pgOnly).waitBarrier.clusterTime, {
    t: 1_700_000_000,
    i: 7,
  });
  assert.equal(
    parseWaitBarrierConfig(["wait-barrier", "--id", BARRIER_ID, "--operation-time=Timestamp(1700000000,1)", "--timeout=3600", "--database=gogocash"], pgOnly).waitBarrier.timeoutSeconds,
    3600,
  );
});

test("wait-barrier refuses a missing flag, a malformed value, a server database and a connection string, never echoing it", () => {
  const pgOnly = { SYNC_BRIDGE_PG_URL: PG_URL };
  for (const argv of [
    ["wait-barrier"],
    ["wait-barrier", "--id", BARRIER_ID],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--timeout", "30", "--database", "gogocash"],
    ["wait-barrier", "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "gogocash"],
    ["wait-barrier", "--id", PASSWORD, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "gogocash"],
    ["wait-barrier", "--id", "0123456789abcdef01234567", "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", PASSWORD, "--timeout", "30", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(0, 1)", "--timeout", "30", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "0", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "3601", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "1.5", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "admin"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "local"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "config"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "a.b"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "gogocash", "--json=yes"],
    ["wait-barrier", "--id", BARRIER_ID, "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "gogocash"],
    ["wait-barrier", "--id", BARRIER_ID, "--operation-time", "Timestamp(1700000000, 1)", "--timeout", "30", "--database", "gogocash", "extra"],
    ["wait-barrier", "--archive-meta", "/m.json"],
    ["status"],
    ["run"],
  ]) {
    assert.equal(waitCode(argv, pgOnly), "USAGE", JSON.stringify(argv));
  }
  assert.equal(waitCode([...WAIT_ARGV, PG_URL], pgOnly), "USAGE");
  assert.equal(waitCode(["wait-barrier", "--start", "now", ...WAIT_ARGV.slice(1)], pgOnly), "START_NOW_REFUSED");
  assert.equal(waitCode([...WAIT_ARGV], {}), "PG_URL_MISSING");
  assert.equal(waitCode([...WAIT_ARGV], { SYNC_BRIDGE_MONGO_URI: MONGO_URI }), "PG_URL_MISSING");
  assert.equal(waitCode([...WAIT_ARGV], { SYNC_BRIDGE_PG_URL: PG_BASE }), "PG_URL_SSLMODE");
  assert.equal(
    waitCode([...WAIT_ARGV], { SYNC_BRIDGE_PG_URL: `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:6432/gogocash?sslmode=verify-full` }),
    "PG_URL_POOLER",
  );
});

// ---------------------------------------------------------------------------
// The reverse mirror's commands (#3016): their own targets, the same rules.
// ---------------------------------------------------------------------------

/** A sentinel path: the echo key file's path is never echoed either. */
const KEY_FILE = "/sentinel-key-dir/echo.key";
const REVERSE_ENV = {
  SYNC_BRIDGE_REVERSE_MONGO_URI: MONGO_URI,
  SYNC_BRIDGE_REVERSE_PG_URL: PG_URL,
  SYNC_BRIDGE_ECHO_KEY_FILE: KEY_FILE,
};
const REVERSE_SENTINELS = [...SENTINELS, "sentinel-key-dir"];

function reverseRefusal(argv: readonly string[], env: Record<string, string | undefined>): ConfigError {
  const error = refusal(() => parseReverseConfig(argv, env));
  for (const text of [error.message, String(error), error.stack ?? "", JSON.stringify(error)]) {
    for (const sentinel of REVERSE_SENTINELS) assert.ok(!text.includes(sentinel), `${error.code} must not echo a value or the key path`);
  }
  return error;
}

test("reverse-run reads the reverse targets and the echo key path, keeping all of them off every printable surface", () => {
  const run = parseReverseConfig(["reverse-run"], REVERSE_ENV);
  assert.equal(run.command, "reverse-run");
  assert.equal(run.mongo?.database, "gogocash");
  assert.equal(run.mongo?.uri, MONGO_URI);
  assert.equal(run.pg.url, PG_URL);
  assert.equal(run.echoKeyFile, KEY_FILE);
  // The same rules, so the same target has the same fingerprint as the forward bridge's.
  const forward = parseConfig(["run"], ENV);
  assert.equal(run.mongo?.fingerprint, forward.mongo.fingerprint);
  assert.equal(run.pg.fingerprint, forward.pg.fingerprint);
  assert.deepEqual(Object.keys(run).sort(), ["clearHalt", "command", "mongo", "pg"]);
  for (const text of [JSON.stringify(run), inspect(run), inspect(run, { depth: null })]) {
    for (const sentinel of REVERSE_SENTINELS) assert.ok(!text.includes(sentinel), "a printed reverse config must not carry a value or the key path");
  }
});

test("reverse-init reads SYNC_BRIDGE_REVERSE_PG_URL only: no Mongo target and no echo key", () => {
  const init = parseReverseConfig(["reverse-init"], { SYNC_BRIDGE_REVERSE_PG_URL: PG_URL });
  assert.equal(init.command, "reverse-init");
  assert.equal(init.mongo, null);
  assert.equal(init.echoKeyFile, null);
  assert.equal(init.pg.url, PG_URL);
  assert.equal(reverseRefusal(["reverse-init"], {}).code, "PG_URL_MISSING");
});

test("the reverse commands never read the forward variables, and name their own in every refusal", () => {
  // The forward bridge's credentials alone start nothing: credential separation.
  const missing = reverseRefusal(["reverse-run"], ENV);
  assert.equal(missing.code, "MONGO_URI_MISSING");
  assert.match(missing.message, /^SYNC_BRIDGE_REVERSE_MONGO_URI is not set$/);
  assert.equal(reverseRefusal(["reverse-run"], { ...ENV, SYNC_BRIDGE_REVERSE_MONGO_URI: MONGO_URI }).code, "PG_URL_MISSING");
  for (const [env, code] of [
    [{ ...REVERSE_ENV, SYNC_BRIDGE_REVERSE_MONGO_URI: `mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}:27017/admin` }, "MONGO_URI_SERVER_DATABASE"],
    [{ ...REVERSE_ENV, SYNC_BRIDGE_REVERSE_MONGO_URI: `mongodb://${MONGO_USER}:${PASSWORD}@${MONGO_HOST}:27017` }, "MONGO_URI_NO_DATABASE"],
    [{ ...REVERSE_ENV, SYNC_BRIDGE_REVERSE_PG_URL: PG_BASE }, "PG_URL_SSLMODE"],
    [{ ...REVERSE_ENV, SYNC_BRIDGE_REVERSE_PG_URL: `${PG_URL}&host=${PG_HOST}` }, "PG_URL_INVALID"],
    [{ ...REVERSE_ENV, NODE_TLS_REJECT_UNAUTHORIZED: "0" }, "PG_TLS_VERIFY_DISABLED"],
  ] as const) {
    const error = reverseRefusal(["reverse-run"], env);
    assert.equal(error.code, code);
    assert.match(error.message, /SYNC_BRIDGE_REVERSE_(MONGO_URI|PG_URL)/, code);
    assert.doesNotMatch(error.message.replaceAll("SYNC_BRIDGE_REVERSE_", ""), /SYNC_BRIDGE_(MONGO_URI|PG_URL)/, code);
  }
});

test("a pooler is refused for the reverse Postgres URL exactly as for the forward one (#3016)", () => {
  for (const url of [
    `postgresql://${PG_USER}:${PASSWORD}@${PG_HOST}:6432/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@ep-sample-123456-pooler.ap-southeast-1.aws.neon.tech/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@aws-0-ap-southeast-1.pooler.supabase.com:5432/gogocash?sslmode=verify-full`,
    `postgresql://${PG_USER}:${PASSWORD}@0123456789abcdef.hyperdrive.local:5432/gogocash?sslmode=verify-full`,
  ]) {
    for (const command of ["reverse-init", "reverse-run"]) {
      const error = reverseRefusal([command], { ...REVERSE_ENV, SYNC_BRIDGE_REVERSE_PG_URL: url });
      assert.equal(error.code, "PG_URL_POOLER", `${command}, URL of ${url.length} characters`);
      assert.match(error.message, /^SYNC_BRIDGE_REVERSE_PG_URL names a connection pooler .*direct connection/);
      assert.equal(configCode(["run"], pgWith(url)), "PG_URL_POOLER", "the forward rule is the same");
    }
  }
});

test("a connection string in a reverse command's argv is refused first, unechoed, naming the reverse variables", () => {
  for (const argv of [
    ["reverse-run", MONGO_URI],
    ["reverse-init", PG_URL],
    ["reverse-run", `--x=${PG_URL}`],
  ]) {
    const error = reverseRefusal(argv, {});
    assert.equal(error.code, "USAGE", `${argv.length} arguments`);
    assert.match(error.message, /SYNC_BRIDGE_REVERSE_MONGO_URI and SYNC_BRIDGE_REVERSE_PG_URL only/);
  }
});

test("the reverse commands take no flags, refuse a start point, and refuse every other command", () => {
  for (const argv of [["reverse-run", "extra"], ["reverse-init", "--archive-meta", "/m.json"], ["reverse-run", `--${PASSWORD}`], [], ["run"], ["status"], ["reverse"]]) {
    assert.equal(reverseRefusal(argv, REVERSE_ENV).code, "USAGE", JSON.stringify(argv.length));
  }
  assert.equal(reverseRefusal(["reverse-run", "--start", "now"], REVERSE_ENV).code, "START_NOW_REFUSED");
  // argv before the environment.
  assert.equal(reverseRefusal(["reverse-run", "extra"], {}).code, "USAGE");
});

test("reverse-run needs SYNC_BRIDGE_ECHO_KEY_FILE as an absolute path, never echoed", () => {
  const unset = reverseRefusal(["reverse-run"], { ...REVERSE_ENV, SYNC_BRIDGE_ECHO_KEY_FILE: undefined });
  assert.equal(unset.code, "ECHO_KEY_FILE_MISSING");
  assert.match(unset.message, /^SYNC_BRIDGE_ECHO_KEY_FILE is not set/);
  assert.equal(reverseRefusal(["reverse-run"], { ...REVERSE_ENV, SYNC_BRIDGE_ECHO_KEY_FILE: "  " }).code, "ECHO_KEY_FILE_MISSING");
  for (const path of ["sentinel-key-dir/echo.key", "./sentinel-key-dir/echo.key", "~/sentinel-key-dir/echo.key"]) {
    assert.equal(reverseRefusal(["reverse-run"], { ...REVERSE_ENV, SYNC_BRIDGE_ECHO_KEY_FILE: path }).code, "ECHO_KEY_FILE_INVALID");
  }
});

test("parseConfig never takes a reverse command, so main() can never run one; isReverseCommand names exactly them", () => {
  for (const command of ["reverse-init", "reverse-run"]) {
    assert.equal(configCode([command], { ...ENV, ...REVERSE_ENV }), "USAGE", command);
    assert.equal(isReverseCommand(command), true, command);
  }
  for (const command of ["run", "init", "clear-halt", "status", "reverse", "reverse-status", undefined]) {
    assert.equal(isReverseCommand(command), false, String(command));
  }
});

// reverse-clear-halt (#3016 W2): the forward clear-halt's flags, the reverse reason shape.

const CLEAR = ["reverse-clear-halt", "--reason", "mongo-write-failed.11000", "--operator", "kunanon", "--environment", "preview"];

test("reverse-clear-halt takes --reason <code>[.<detail>], --operator, --environment and an optional --confirm-plan-digest", () => {
  const config = parseReverseConfig(CLEAR, REVERSE_ENV);
  assert.equal(config.command, "reverse-clear-halt");
  assert.deepEqual(config.clearHalt, { reason: "mongo-write-failed.11000", operator: "kunanon", environment: "preview" });
  assert.equal(config.mongo?.uri, MONGO_URI, "the read-only Mongo check needs the target");
  assert.equal(config.echoKeyFile, KEY_FILE, "the re-plan hashes as the consumer does");
  const confirmed = parseReverseConfig(
    ["reverse-clear-halt", "--reason=consumer-state-missing", "--operator=ops.bot-1", "--environment=production", "--confirm-plan-digest", "0123456789abcdef"],
    REVERSE_ENV,
  );
  assert.deepEqual(confirmed.clearHalt, {
    reason: "consumer-state-missing",
    operator: "ops.bot-1",
    environment: "production",
    confirmPlanDigest: "0123456789abcdef",
  });
  for (const reason of ["sql-failed.ECONNRESET", "group-not-pg-owned.profile", "mongo-write-failed.MongoNetworkError", "codec-failed.presence-mismatch"]) {
    assert.equal(parseReverseConfig([...CLEAR.slice(0, 2), reason, ...CLEAR.slice(3)], REVERSE_ENV).clearHalt?.reason, reason);
  }
  for (const text of [JSON.stringify(config), inspect(config, { depth: null })]) {
    for (const sentinel of REVERSE_SENTINELS) assert.ok(!text.includes(sentinel));
  }
  assert.equal(parseReverseConfig(["reverse-run"], REVERSE_ENV).clearHalt, null);
});

test("reverse-clear-halt refuses a missing, repeated or malformed value without echoing it", () => {
  const argvOf = (values: Record<string, string>) => ["reverse-clear-halt", ...Object.entries(values).flatMap(([name, value]) => [`--${name}`, value])];
  const ok = { reason: "mongo-write-failed.11000", operator: "kunanon", environment: "preview" };
  for (const argv of [
    argvOf({ operator: ok.operator, environment: ok.environment }),
    argvOf({ reason: ok.reason, environment: ok.environment }),
    argvOf({ reason: ok.reason, operator: ok.operator }),
    [...argvOf(ok), "--reason", ok.reason],
    // The stored code is lowercase kebab-case, and the detail has the pager's shape.
    argvOf({ ...ok, reason: "MongoWriteFailed" }),
    argvOf({ ...ok, reason: "mongo-write-failed." }),
    argvOf({ ...ok, reason: `mongo-write-failed.${PASSWORD} x` }),
    argvOf({ ...ok, reason: `${MONGO_USER}@example` }),
    argvOf({ ...ok, reason: `x${"y".repeat(64)}` }),
    argvOf({ ...ok, operator: PG_USER.toUpperCase() }),
    argvOf({ ...ok, environment: "staging" }),
    [...argvOf(ok), "--confirm-plan-digest", "0123456789ABCDEF"],
    [...argvOf(ok), "--confirm-plan-digest", PASSWORD],
    [...argvOf(ok), "--archive-meta", "/m.json"],
    [...argvOf(ok), "extra"],
  ]) {
    const error = reverseRefusal(argv, REVERSE_ENV);
    assert.equal(error.code, "USAGE", `${argv.length} arguments`);
    for (const sentinel of [PASSWORD, MONGO_USER, PG_USER.toUpperCase()]) assert.ok(!error.message.includes(sentinel), "a value is never echoed");
  }
  // reverse-run and reverse-init take none of its flags, and the forward clear-halt takes no reverse reason it would misread.
  assert.equal(reverseRefusal(["reverse-run", "--reason", "x"], REVERSE_ENV).code, "USAGE");
  assert.equal(reverseRefusal(["reverse-init", "--operator", "kunanon"], REVERSE_ENV).code, "USAGE");
  assert.equal(configCode(CLEAR, { ...ENV, ...REVERSE_ENV }), "USAGE");
  assert.equal(isReverseCommand("reverse-clear-halt"), true);
  // argv first, then the same environment rules: the echo key too.
  assert.equal(reverseRefusal(CLEAR, { ...REVERSE_ENV, SYNC_BRIDGE_ECHO_KEY_FILE: undefined }).code, "ECHO_KEY_FILE_MISSING");
  assert.equal(reverseRefusal(CLEAR, { ...REVERSE_ENV, SYNC_BRIDGE_REVERSE_MONGO_URI: undefined }).code, "MONGO_URI_MISSING");
});
