// Contract for mongo-auth-census.mjs (#3030, plan G0-b).
//
// The census reads production MongoDB log lines, so its one hard rule is that
// nothing but a user name, an appName, a mechanism, an auth database, UTC dates
// and counts ever leaves it. Every fixture below is synthetic: documentation
// IP ranges, `.invalid` hosts and canary strings that must never appear in any
// output. Nothing touches the network, Railway or a real database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  SCHEMA,
  mergeDocuments,
  reduceLines,
  renderSummary,
  serialize,
} from "./mongo-auth-census.mjs";

const script = fileURLToPath(
  new URL("./mongo-auth-census.mjs", import.meta.url),
);

// Values that are in the input and must never be in any output.
const CANARIES = [
  "192.0.2.",
  "198.51.100.",
  "2001:db8",
  "51234",
  "27017",
  "canary.railway.internal",
  "mongo-canary.invalid",
  "canary@example.invalid",
  "hunter2-canary",
  "storedKey",
  "SCRAM authentication failed",
  "conn12",
  "conn13",
  "Slow query",
  "customer-canary",
];

const DAY1 = "2026-10-01T09:00:00.000+00:00";
const DAY2 = "2026-10-02T23:59:59.999+00:00";

function mongod({ id, msg, ctx, attr, t = DAY1, c = "ACCESS" }) {
  return JSON.stringify({ t: { $date: t }, s: "I", c, id, ctx, msg, attr });
}

function metadata(ctx, appName, t = DAY1) {
  const doc = {
    driver: { name: "nodejs|Mongoose", version: "6.20.0" },
    os: { type: "Linux", name: "linux", architecture: "x64" },
    platform: "Node.js v26.5.1, LE",
  };
  if (appName !== undefined) doc.application = { name: appName };
  return mongod({
    id: 51800,
    c: "NETWORK",
    msg: "client metadata",
    ctx,
    t,
    attr: {
      remote: "192.0.2.10:51234",
      client: ctx,
      negotiatedCompressors: [],
      doc,
    },
  });
}

function authOk(ctx, user, { t = DAY1, db = "admin", mechanism } = {}) {
  return mongod({
    id: 5286306,
    msg: "Successfully authenticated",
    ctx,
    t,
    attr: {
      client: "192.0.2.10:51234",
      isSpeculative: true,
      isClusterMember: false,
      mechanism: mechanism ?? "SCRAM-SHA-256",
      user,
      db,
      result: 0,
      metrics: { conversation_duration: { micros: 4100, summary: {} } },
      extraInfo: {},
    },
  });
}

function authFailed(ctx, user, { t = DAY1, db = "admin" } = {}) {
  return mongod({
    id: 5286307,
    msg: "Authentication failed",
    ctx,
    t,
    attr: {
      client: "198.51.100.7:51234",
      isSpeculative: false,
      isClusterMember: false,
      mechanism: "SCRAM-SHA-256",
      user,
      db,
      error:
        "AuthenticationFailed: SCRAM authentication failed, storedKey mismatch",
      result: 18,
      metrics: { conversation_duration: { micros: 900, summary: {} } },
      extraInfo: {},
    },
  });
}

// A slow-query line whose command document carries customer values.
const SLOW_QUERY = mongod({
  id: 51803,
  c: "COMMAND",
  msg: "Slow query",
  ctx: "conn12",
  attr: {
    type: "command",
    ns: "test.users",
    command: {
      find: "users",
      filter: { email: "canary@example.invalid", name: "customer-canary" },
      password: "hunter2-canary",
    },
    remote: "192.0.2.10:51234",
    durationMillis: 412,
  },
});

/** `railway logs --json` when Railway keeps the mongod line as the message. */
function railwayWrapped(line) {
  return JSON.stringify({
    message: line,
    severity: "info",
    timestamp: "2026-10-01T09:00:00.123456789Z",
    deploymentId: "canary.railway.internal",
  });
}

/** `railway logs --json` when Railway lifts the JSON fields into attributes. */
function railwayLifted(line) {
  const record = JSON.parse(line);
  return JSON.stringify({
    message: record.msg,
    severity: "info",
    timestamp: "2026-10-01T09:00:00.123456789Z",
    attr: JSON.stringify(record.attr),
    ctx: record.ctx,
    id: String(record.id),
    c: record.c,
  });
}

/** `railway logs --json` when Railway flattens nested attributes to dotted keys. */
function railwayDotted(line) {
  const record = JSON.parse(line);
  const flat = {};
  const walk = (value, prefix) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) {
        walk(child, `${prefix}.${key}`);
      }
    } else {
      flat[prefix] = value;
    }
  };
  walk(record.attr, "attr");
  return JSON.stringify({
    message: record.msg,
    timestamp: "2026-10-01T09:00:00.123456789Z",
    ctx: record.ctx,
    id: record.id,
    ...flat,
    "attr.__proto__.polluted": "hunter2-canary",
  });
}

function assertNoCanary(text) {
  for (const canary of CANARIES) {
    assert.equal(
      text.includes(canary),
      false,
      `output must not contain the input value ${JSON.stringify(canary)}`,
    );
  }
}

function run(args, input) {
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: "utf8",
  });
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "mongo-auth-census-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a successful authentication joins its appName by connection id", () => {
  const doc = reduceLines([
    metadata("conn12", "gogocash-api"),
    authOk("conn12", "app"),
  ]);
  assert.equal(doc.schema, SCHEMA);
  assert.deepEqual(doc.pairs, [
    {
      user: "app",
      db: "admin",
      appName: "gogocash-api",
      mechanism: "SCRAM-SHA-256",
      succeeded: 1,
      failed: 0,
      firstSeen: "2026-10-01",
      lastSeen: "2026-10-01",
    },
  ]);
  assert.deepEqual(doc.lines, {
    total: 2,
    authSucceeded: 1,
    authFailed: 0,
    clientMetadata: 1,
    unattributed: 0,
    other: 0,
    skipped: 0,
  });
  assert.deepEqual(doc.totals, {
    pairs: 1,
    principals: 1,
    failedOnlyPrincipals: 0,
    appNames: 1,
  });
  assert.deepEqual(doc.days, ["2026-10-01"]);
});

test("the join works for Railway-wrapped, Railway-lifted and out-of-order lines", () => {
  const doc = reduceLines([
    // Authentication logged before its metadata line still joins.
    railwayLifted(authOk("conn12", "app")),
    railwayWrapped(metadata("conn12", "gogocash-worker")),
    railwayWrapped(authOk("conn12", "app", { t: DAY2 })),
  ]);
  assert.equal(doc.pairs.length, 1);
  assert.equal(doc.pairs[0].appName, "gogocash-worker");
  assert.equal(doc.pairs[0].succeeded, 2);
  assert.equal(doc.pairs[0].firstSeen, "2026-10-01");
  assert.equal(doc.pairs[0].lastSeen, "2026-10-02");
  assert.deepEqual(doc.days, ["2026-10-01", "2026-10-02"]);
});

test("the join works when Railway flattens attributes to dotted keys", () => {
  const doc = reduceLines([
    railwayDotted(metadata("conn12", "gogocash-api")),
    railwayDotted(authOk("conn12", "app")),
    railwayDotted(authFailed("conn13", "ghost")),
  ]);
  assert.deepEqual(
    doc.pairs.map(({ user, appName, succeeded, failed }) => [
      user,
      appName,
      succeeded,
      failed,
    ]),
    [
      ["app", "gogocash-api", 1, 0],
      ["ghost", "(none)", 0, 1],
    ],
  );
  assert.equal(
    {}.polluted,
    undefined,
    "a dotted key must not reach a prototype",
  );
});

test("a connection id reused after a restart does not inherit the old appName", () => {
  const doc = reduceLines([
    metadata("conn12", "gogocash-api"),
    authOk("conn12", "app"),
    mongod({
      id: 4615611,
      c: "CONTROL",
      msg: "MongoDB starting",
      ctx: "initandlisten",
      attr: { pid: 1, port: 27017, host: "mongo-canary.invalid" },
    }),
    authOk("conn12", "app"),
  ]);
  assert.deepEqual(
    doc.pairs.map(({ appName, succeeded }) => [appName, succeeded]),
    [
      ["(none)", 1],
      ["gogocash-api", 1],
    ],
  );
});

test("an authentication with no appName is reported as (none)", () => {
  const doc = reduceLines([
    authOk("conn12", "backup"),
    metadata("conn13", undefined),
    authOk("conn13", "backup"),
  ]);
  assert.deepEqual(doc.pairs, [
    {
      user: "backup",
      db: "admin",
      appName: "(none)",
      mechanism: "SCRAM-SHA-256",
      succeeded: 2,
      failed: 0,
      firstSeen: "2026-10-01",
      lastSeen: "2026-10-01",
    },
  ]);
});

test("failed authentications are counted separately from successes", () => {
  const doc = reduceLines([
    metadata("conn12", "gogocash-api"),
    authOk("conn12", "app"),
    metadata("conn13", "gogocash-api"),
    authFailed("conn13", "app"),
    authFailed("conn14", "ghost"),
    authFailed("conn15", "ghost", { t: DAY2 }),
  ]);
  assert.deepEqual(
    doc.pairs.map(({ user, appName, succeeded, failed }) => ({
      user,
      appName,
      succeeded,
      failed,
    })),
    [
      { user: "app", appName: "gogocash-api", succeeded: 1, failed: 1 },
      { user: "ghost", appName: "(none)", succeeded: 0, failed: 2 },
    ],
  );
  assert.equal(doc.lines.authSucceeded, 1);
  assert.equal(doc.lines.authFailed, 3);
  // A user that only ever failed is not a principal: it may not exist at all.
  assert.equal(doc.totals.principals, 1);
  assert.equal(doc.totals.failedOnlyPrincipals, 1);
});

test("malformed lines are counted as skipped and never printed", () => {
  const lines = [
    "",
    "plain text from 192.0.2.10:51234 with hunter2-canary",
    '{"t":{"$date":"2026-10-01T09:00:00Z"},"msg":"Successfully authent',
    "[1,2,3]",
    "null",
    railwayWrapped('{"msg":"client metadata","attr":{"remote":"192.0.2.'),
    SLOW_QUERY,
    authOk("conn12", "app"),
  ];
  const doc = reduceLines(lines);
  assert.deepEqual(doc.lines, {
    total: 7,
    authSucceeded: 1,
    authFailed: 0,
    clientMetadata: 0,
    unattributed: 0,
    other: 1,
    skipped: 5,
  });
  const result = run([], `${lines.join("\n")}\n`);
  assert.equal(result.status, 0);
  assertNoCanary(result.stdout);
  assertNoCanary(result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), doc);
});

test("a recognised line it cannot attribute fails the run closed, writing nothing", () => {
  const cases = {
    "an authentication without a user": mongod({
      id: 5286306,
      msg: "Successfully authenticated",
      ctx: "conn12",
    }),
    "a failed authentication whose attributes do not parse": mongod({
      id: 5286307,
      msg: "Authentication failed",
      ctx: "conn13",
      attr: "hunter2-canary 192.0.2.10",
    }),
    "client metadata with no attributes": mongod({
      id: 51800,
      c: "NETWORK",
      msg: "client metadata",
      ctx: "conn12",
    }),
  };
  for (const [name, line] of Object.entries(cases)) {
    const lines = [
      metadata("conn14", "gogocash-api"),
      authOk("conn14", "app"),
      line,
    ];
    assert.equal(reduceLines(lines).lines.unattributed, 1, name);
    const result = run([], `${lines.join("\n")}\n`);
    assert.equal(result.status, 4, name);
    assert.equal(result.stdout, "", name);
    assertNoCanary(result.stderr);
  }
});

test("a stream with no authentication or metadata line fails closed (wrong service)", () => {
  const lines = [
    JSON.stringify({ message: "GET /health 200", timestamp: DAY1 }),
    railwayWrapped(SLOW_QUERY),
    "plain text from 192.0.2.10:51234",
  ];
  const result = run([], `${lines.join("\n")}\n`);
  assert.equal(result.status, 4);
  assert.equal(result.stdout, "");
  assertNoCanary(result.stderr);
});

test("no IP, host, port, connection id, error text or query value reaches any output", (t) => {
  const lines = [
    metadata("conn12", "gogocash-api"),
    authOk("conn12", "app"),
    railwayWrapped(SLOW_QUERY),
    railwayLifted(authFailed("conn13", "app")),
    // Client-controlled labels shaped like a host or a credential are redacted.
    metadata("conn14", "192.0.2.99"),
    authOk("conn14", "app"),
    metadata("conn15", "mongodb://canary.railway.internal:27017"),
    authOk("conn15", "app"),
    authFailed("conn16", "canary@example.invalid"),
    authFailed("conn17", "mongo-canary.invalid:27017"),
    authFailed("conn18", "bidi\u202ehunter2-canary"),
    authOk("conn19", "app", { mechanism: "hunter2-canary" }),
    // Labels only the hostname, IPv6 and localhost rules catch.
    metadata("conn20", "canary.railway.internal"),
    authOk("conn20", "app"),
    metadata("conn21", "2001:db8::1"),
    authOk("conn21", "app"),
    metadata("conn22", "fe80::1"),
    authOk("conn22", "app"),
    metadata("conn23", "localhost"),
    authOk("conn23", "app"),
    authFailed("conn24", "canary.railway.internal"),
    authFailed("conn25", "2001:db8::1"),
    authFailed("conn26", "fe80::1"),
    authFailed("conn27", "localhost"),
  ];
  const extraCanaries = ["fe80::1", "localhost"];
  const assertNoExtraCanary = (text) => {
    for (const canary of extraCanaries)
      assert.equal(text.includes(canary), false, canary);
  };
  const input = `${lines.join("\n")}\n`;
  const reduced = run([], input);
  assert.equal(reduced.status, 0);
  assertNoCanary(reduced.stdout);
  assertNoCanary(reduced.stderr);
  assertNoExtraCanary(reduced.stdout);

  const doc = JSON.parse(reduced.stdout);
  assert.deepEqual(
    [...new Set(doc.pairs.map((pair) => pair.appName))],
    ["(none)", "(redacted)", "gogocash-api"],
  );
  assert.deepEqual(
    [...new Set(doc.pairs.map((pair) => pair.user))],
    ["(redacted)", "app"],
  );
  assert.ok(doc.pairs.some((pair) => pair.mechanism === "(other)"));

  const dir = tempDir(t);
  const pairs = join(dir, "g0b.pairs.json");
  writeFileSync(pairs, reduced.stdout);
  const merged = run(["--merge", pairs], "");
  assert.equal(merged.status, 0);
  assertNoCanary(merged.stdout);
  assertNoExtraCanary(merged.stdout);
  const summary = run(["--summary", pairs], "");
  assert.equal(summary.status, 0);
  assertNoCanary(summary.stdout);
  assertNoCanary(summary.stderr);
  assertNoExtraCanary(summary.stdout);
});

test("--merge and --summary refuse a pairs file edited to carry values or bad totals", (t) => {
  const valid = reduceLines([
    metadata("conn12", "gogocash-api"),
    authOk("conn12", "app"),
    authFailed("conn13", "intruder"),
  ]);
  const edits = {
    "an appName shaped like an IP": (doc) => {
      doc.pairs[0].appName = "192.0.2.10";
    },
    "a user shaped like an email": (doc) => {
      doc.pairs[0].user = "canary@example.invalid";
    },
    "an extra key on a pair": (doc) => {
      doc.pairs[0].remote = "192.0.2.10:51234";
    },
    "an unknown mechanism": (doc) => {
      doc.pairs[0].mechanism = "hunter2-canary";
    },
    "first seen after last seen": (doc) => {
      doc.pairs[0].firstSeen = "2026-10-03";
      doc.pairs[0].lastSeen = "2026-10-01";
    },
    "line totals that do not add up": (doc) => {
      doc.lines.other += 1;
    },
    "unattributed lines": (doc) => {
      doc.lines.unattributed += 1;
      doc.lines.total += 1;
    },
  };
  const dir = tempDir(t);
  for (const [name, edit] of Object.entries(edits)) {
    const doc = structuredClone(valid);
    edit(doc);
    const file = join(dir, "edited.pairs.json");
    writeFileSync(file, serialize(doc));
    for (const mode of ["--merge", "--summary"]) {
      const result = run([mode, file], "");
      assert.equal(result.status, 1, `${mode}: ${name}`);
      assert.equal(result.stdout, "", `${mode}: ${name}`);
      assertNoCanary(result.stderr);
    }
  }
});

test("merge sums counts, widens dates and is independent of file order", (t) => {
  const day1 = reduceLines([
    metadata("conn12", "gogocash-api"),
    authOk("conn12", "app"),
    authFailed("conn13", "ghost"),
    "not json",
  ]);
  const day2 = reduceLines([
    metadata("conn12", "gogocash-api", DAY2),
    authOk("conn12", "app", { t: DAY2 }),
    metadata("conn13", "mongosh 2.5.8", DAY2),
    authOk("conn13", "backup", { t: DAY2 }),
  ]);
  const merged = mergeDocuments([day1, day2]);
  assert.deepEqual(merged.pairs, [
    {
      user: "app",
      db: "admin",
      appName: "gogocash-api",
      mechanism: "SCRAM-SHA-256",
      succeeded: 2,
      failed: 0,
      firstSeen: "2026-10-01",
      lastSeen: "2026-10-02",
    },
    {
      user: "backup",
      db: "admin",
      appName: "mongosh 2.5.8",
      mechanism: "SCRAM-SHA-256",
      succeeded: 1,
      failed: 0,
      firstSeen: "2026-10-02",
      lastSeen: "2026-10-02",
    },
    {
      user: "ghost",
      db: "admin",
      appName: "(none)",
      mechanism: "SCRAM-SHA-256",
      succeeded: 0,
      failed: 1,
      firstSeen: "2026-10-01",
      lastSeen: "2026-10-01",
    },
  ]);
  assert.deepEqual(merged.lines, {
    total: 8,
    authSucceeded: 3,
    authFailed: 1,
    clientMetadata: 3,
    unattributed: 0,
    other: 0,
    skipped: 1,
  });
  assert.deepEqual(merged.totals, {
    pairs: 3,
    principals: 2,
    failedOnlyPrincipals: 1,
    appNames: 3,
  });
  assert.deepEqual(merged.days, ["2026-10-01", "2026-10-02"]);
  assert.equal(
    serialize(mergeDocuments([day2, day1])),
    serialize(merged),
    "merge must not depend on file order",
  );

  const dir = tempDir(t);
  writeFileSync(join(dir, "a.json"), serialize(day1));
  writeFileSync(join(dir, "b.json"), serialize(day2));
  const cli = run(["--merge", join(dir, "b.json"), join(dir, "a.json")], "");
  assert.equal(cli.status, 0);
  assert.equal(cli.stdout, serialize(merged));
});

test("output is deterministic and sorted whatever the input order", () => {
  const lines = [
    metadata("conn12", "zeta"),
    authOk("conn12", "app"),
    metadata("conn13", "alpha"),
    authOk("conn13", "app"),
    authOk("conn14", "backup", { db: "test" }),
    authOk("conn15", "backup", { db: "admin", mechanism: "SCRAM-SHA-1" }),
    authFailed("conn16", "ghost"),
  ];
  const forward = serialize(reduceLines(lines));
  const reversed = serialize(reduceLines([...lines].reverse()));
  assert.equal(forward, reversed);
  assert.equal(forward, serialize(JSON.parse(forward)));
  assert.ok(forward.endsWith("}\n"));
  assert.deepEqual(
    JSON.parse(forward).pairs.map((pair) =>
      [pair.user, pair.db, pair.appName, pair.mechanism].join(" "),
    ),
    [
      "app admin alpha SCRAM-SHA-256",
      "app admin zeta SCRAM-SHA-256",
      "backup admin (none) SCRAM-SHA-1",
      "backup test (none) SCRAM-SHA-256",
      "ghost admin (none) SCRAM-SHA-256",
    ],
  );
});

test("the summary is a markdown table with the counts and the file's SHA-256", (t) => {
  const text = serialize(
    reduceLines([
      metadata("conn12", "nodejs|Mongoose"),
      authOk("conn12", "app"),
      authFailed("conn13", "ghost"),
    ]),
  );
  const summary = renderSummary(text);
  const sha256 = createHash("sha256").update(text).digest("hex");
  assert.match(summary, new RegExp(`SHA-256: \`${sha256}\``));
  assert.match(summary, /Distinct principals \(user and auth database\): 1/);
  assert.match(summary, /Users that only failed: 1/);
  assert.match(
    summary,
    /\| app \| admin \| nodejs\\\|Mongoose \| SCRAM-SHA-256 \| 1 \| 0 \|/,
  );

  const dir = tempDir(t);
  const pairs = join(dir, "g0b.pairs.json");
  writeFileSync(pairs, text);
  const cli = run(["--summary", pairs], "");
  assert.equal(cli.status, 0);
  assert.equal(cli.stdout, summary);

  // A re-formatted file would not match the digest the ledger records.
  writeFileSync(pairs, JSON.stringify(JSON.parse(text)));
  const reformatted = run(["--summary", pairs], "");
  assert.equal(reformatted.status, 1);
  assert.match(reformatted.stderr, /not in canonical form/);
  assert.equal(reformatted.stdout, "");

  // A hand-edited count no longer adds up to the line totals.
  writeFileSync(pairs, text.replace('"succeeded": 1', '"succeeded": 7'));
  for (const args of [
    ["--summary", pairs],
    ["--merge", pairs],
  ]) {
    const edited = run(args, "");
    assert.equal(edited.status, 1);
    assert.match(edited.stderr, /do not add up/);
    assert.equal(edited.stdout, "");
  }
});

test("bad arguments and bad input fail closed without echoing values", (t) => {
  const unknown = run(["--password=hunter2-canary"], "");
  assert.equal(unknown.status, 2);
  assertNoCanary(unknown.stderr);
  assert.equal(unknown.stdout, "");

  assert.equal(run(["--merge"], "").status, 2);
  assert.equal(run(["--summary"], "").status, 2);
  assert.equal(run(["--summary", "a.json", "b.json"], "").status, 2);
  assert.equal(run(["--help"], "").status, 0);

  // No input at all usually means the wrong service, window or login.
  const empty = run([], "");
  assert.equal(empty.status, 3);
  assert.equal(empty.stdout, "");

  const dir = tempDir(t);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{ hunter2-canary 192.0.2.10");
  const merged = run(["--merge", bad], "");
  assert.equal(merged.status, 1);
  assertNoCanary(merged.stderr);
  assert.equal(merged.stdout, "");

  const wrongSchema = join(dir, "wrong.json");
  writeFileSync(wrongSchema, JSON.stringify({ schema: "other", pairs: [] }));
  assert.equal(run(["--merge", wrongSchema], "").status, 1);
  assert.equal(run(["--summary", wrongSchema], "").status, 1);

  const missing = run(["--merge", join(dir, "missing.json")], "");
  assert.equal(missing.status, 1);
});
