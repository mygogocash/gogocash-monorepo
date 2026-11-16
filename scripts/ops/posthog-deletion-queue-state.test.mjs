import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { MongoClient, ObjectId } from "mongodb";
import ts from "typescript";

import {
  MONGODB_VERSION,
  PINNED_MONGOD_SHA256,
  buildPathFor,
  ensureMongod,
  stageMongod,
  waitForExit,
} from "../mongo-test-replset.mjs";
import {
  UsageError,
  buildPipeline,
  main,
  parseArgs,
  readOnlyDb,
  requireConfirmedTarget,
  runQueueState,
  summarize,
} from "./posthog-deletion-queue-state.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, "posthog-deletion-queue-state.mjs");
const REPO_ROOT = path.resolve(here, "../..");
const DB = "queue_state_test";
const COLL = "posthog_person_deletions";
const NOW = new Date("2026-11-15T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (n, from = NOW) => new Date(from.getTime() - n * DAY);
const json = (text) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);

// Needs no database.

test("a refusal prints no part of the credential or the host, and exits 2", () => {
  const inputs = [
    { uri: "mongodb://bob:p%40ss@h1:1/prod", confirm: "h1:1/other" },
    { uri: "mongodb://bob:Zq99@h1:1", confirm: "h1:1/prod" },
    { uri: "mongodb+srv://bob:Zq77@clu.net/prod", confirm: "clu.net/prod" },
    { uri: "this is not a uri bob:Zq7vKm@h9", confirm: "h9/prod" },
    { uri: "mongodb://bob:Zq55@h1:1/prod", confirm: "" },
    {
      uri: "mongodb://bob:Zq44@h1:1/prod?tlsInsecure=true",
      confirm: "h1:1/prod",
    },
    {
      uri: "mongodb://bob:Zq33@h1:1/prod?tls=true&tlsAllowInvalidCertificates=true",
      confirm: "h1:1/prod",
    },
    {
      uri: "mongodb://bob:Zq22@h1:1/prod?TLSALLOWINVALIDHOSTNAMES=true",
      confirm: "h1:1/prod",
    },
  ];
  for (const { uri, confirm } of inputs) {
    assert.throws(() => requireConfirmedTarget(uri, confirm), UsageError);
    const run = spawnSync(
      process.execPath,
      [SCRIPT, `--confirm-target=${confirm}`],
      {
        encoding: "utf8",
        timeout: 60_000,
        env: { PATH: process.env.PATH, MONGO_URI: uri },
      },
    );
    assert.equal(run.status, 2, `${uri}: ${run.stderr}`);
    for (const fragment of [
      "bob",
      "Zq99",
      "Zq77",
      "Zq7vKm",
      "Zq55",
      "h1",
      "clu.net",
      "p%40ss",
    ])
      assert.ok(
        !run.stdout.includes(fragment) && !run.stderr.includes(fragment),
        `a refusal holds ${fragment}`,
      );
  }
});

test("the typed target must match the string; a matching one is accepted", () => {
  const uri = "mongodb://u:p@B.Example.,a.example:27017/Prod";
  assert.equal(
    requireConfirmedTarget(uri, "a.example,b.example/Prod").database,
    "Prod",
  );
  for (const bad of [
    "a.example,b.example/prod",
    "a.example/Prod",
    "",
    undefined,
  ])
    assert.throws(() => requireConfirmedTarget(uri, bad), UsageError);
});

test("parseArgs takes only its two flags and never echoes an argument", () => {
  assert.deepEqual(parseArgs(["--max-time-ms=5", "--confirm-target=a/b"]), {
    maxTimeMs: 5,
    confirm: "a/b",
  });
  assert.throws(() => parseArgs(["--max-time-ms=0"]), UsageError);
  for (const flag of ["--verbose", "--debug", "--dry-run", "--rows"])
    assert.throws(() => parseArgs([flag]), UsageError);
  assert.throws(
    () => parseArgs(["--drop=secret-arg"]),
    (e) => e instanceof UsageError && !e.message.includes("secret-arg"),
  );
});

test("the one query is an aggregation with maxTimeMS, and it can neither write nor leave an id", async () => {
  const calls = [];
  const rawDb = {
    collection: (name) => ({
      aggregate: (pipeline, options) => {
        calls.push({ name, pipeline, options });
        return { toArray: async () => [] };
      },
    }),
  };
  await readOnlyDb(rawDb, 7777).queueGroups(NOW);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, COLL);
  assert.equal(calls[0].options.maxTimeMS, 7777);
  const text = JSON.stringify(calls[0].pipeline);
  for (const stage of ["$out", "$merge", "$function", "$accumulator", "$where"])
    assert.ok(!text.includes(stage), stage);
  // The first stage keeps no identifier: _id is dropped and only fixed keys remain.
  const [project] = buildPipeline(NOW);
  assert.equal(project.$project._id, 0);
  assert.deepEqual(Object.keys(project.$project).sort(), [
    "_id",
    "attempts",
    "bucket",
    "completed",
    "requested",
    "sent",
  ]);
  for (const field of [
    "distinct_id",
    "user_id_hash",
    "last_error",
    "lease_token",
  ])
    assert.ok(!text.includes(field), `${field} must not be read`);
});

test("summarize of nothing is all zeros and nulls", () => {
  const report = summarize([], NOW);
  assert.equal(report.total, 0);
  assert.deepEqual(report.by_status, {
    pending: 0,
    leased: 0,
    completed: 0,
    failed: 0,
    suppressed: 0,
    other: 0,
  });
  assert.equal(report.waiting.oldest_requested_age_days, null);
  assert.equal(report.done.newest_completed_age_days, null);
  assert.equal(report.rows_without_requested_at, 0);
});

// The structural guard: raw handles live only inside readOnlyDb.

const ALLOWED_IMPORTS = new Set([
  "node:module",
  "node:path",
  "node:url",
  "mongodb",
]);
const WRITE_NAMES = new Set([
  "insertOne",
  "insertMany",
  "updateOne",
  "updateMany",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "bulkWrite",
  "drop",
  "dropDatabase",
  "dropCollection",
  "dropIndex",
  "dropIndexes",
  "rename",
  "createIndex",
  "createIndexes",
  "createCollection",
  "findOneAndUpdate",
  "findOneAndReplace",
  "findOneAndDelete",
  "findAndModify",
  "command",
  "runCommand",
  "watch",
  "startSession",
  "withTransaction",
  "find",
]);
const FORBIDDEN_TEXT = [
  "$out",
  "$merge",
  "$function",
  "$accumulator",
  "$where",
];
const FORBIDDEN_LOG = /\b(verbose|debug)\b/i;

function guardViolations(source) {
  const sf = ts.createSourceFile(
    "s.mjs",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const found = [];
  const fn = (name) =>
    sf.statements.find(
      (n) => ts.isFunctionDeclaration(n) && n.name?.text === name,
    );
  const wrapper = fn("readOnlyDb");
  const mainFn = fn("main");
  if (!wrapper || !mainFn) return ["readOnlyDb or main is missing"];
  const inside = (node, outer) =>
    node.pos >= outer.pos && node.end <= outer.end;
  const visit = (node) => {
    const at = `at ${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    if (ts.isIdentifier(node)) {
      const t = node.text;
      const prop =
        ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
      const key =
        ts.isPropertyAssignment(node.parent) && node.parent.name === node;
      if (!prop && !key) {
        if (t === "rawDb" && !inside(node, wrapper))
          found.push(`rawDb outside wrapper ${at}`);
        if (/^(db|coll|collection)$/.test(t))
          found.push(`raw-looking name ${t} ${at}`);
        if (t === "client" && !inside(node, mainFn))
          found.push(`client outside main ${at}`);
        if (/^(Reflect|eval|Function|Proxy|globalThis|require)$/.test(t))
          found.push(`${t} ${at}`);
        if (t === "MongoClient") {
          const okImport = ts.isImportSpecifier(node.parent);
          const okNew =
            ts.isNewExpression(node.parent) &&
            node.parent.expression === node &&
            inside(node, mainFn);
          if (!okImport && !okNew) found.push(`MongoClient used ${at}`);
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      found.push(`dynamic import ${at}`);
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      /^(rawDb|client)$/.test(node.expression.text)
    )
      found.push(`computed access ${at}`);
    if (ts.isPropertyAccessExpression(node) && WRITE_NAMES.has(node.name.text))
      found.push(`member .${node.name.text} ${at}`);
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const name = node.expression.name.text;
      if (name === "db") {
        const recv = node.expression.expression;
        const arg = node.arguments[0];
        const parent = node.parent;
        if (!(
          ts.isIdentifier(recv) &&
          recv.text === "client" &&
          inside(node, mainFn)
        ))
          found.push(`.db() not on client in main ${at}`);
        else if (!(
          node.arguments.length === 1 && arg.getText() === "target.database"
        ))
          found.push(
            `client.db() with a name not from the parsed string ${at}`,
          );
        else if (!(
          ts.isCallExpression(parent) &&
          parent.expression.getText() === "readOnlyDb"
        ))
          found.push(`client.db() not passed to readOnlyDb ${at}`);
      }
      if (
        inside(node, wrapper) &&
        !["collection", "aggregate", "toArray"].includes(name)
      )
        found.push(`call .${name} in the wrapper ${at}`);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isCallExpression(node.expression) &&
      node.expression.expression.getText() === "createRequire"
    ) {
      const a0 = node.arguments[0];
      if (!(
        a0 &&
        ts.isStringLiteral(a0) &&
        a0.text === "mongodb-connection-string-url"
      ))
        found.push(`createRequire loads an unpinned module ${at}`);
    }
    ts.forEachChild(node, visit);
  };
  for (const st of sf.statements)
    if (
      ts.isImportDeclaration(st) &&
      !ALLOWED_IMPORTS.has(st.moduleSpecifier.text)
    )
      found.push(`import of ${st.moduleSpecifier.text}`);
  visit(sf);
  // Only comments may name the write stages; code may not.
  const code = ts.transpileModule(source, {
    compilerOptions: { removeComments: true, target: ts.ScriptTarget.ESNext },
  }).outputText;
  for (const text of FORBIDDEN_TEXT)
    if (code.includes(text)) found.push(`stage ${text}`);
  if (FORBIDDEN_LOG.test(code)) found.push("a verbose or debug mode");
  return found;
}

test("the script touches the database only through readOnlyDb, with one aggregation", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.deepEqual(guardViolations(source), []);
  assert.match(source, /readPreference: "secondaryPreferred"/);
});

test("the structural guard catches an evasion", () => {
  const source = readFileSync(SCRIPT, "utf8");
  const mutants = [
    [
      /$/,
      '\nexport function leak(conn) { return conn.db("x").dropDatabase(); }\n',
    ],
    [/$/, '\nfunction helper() { return new MongoClient("mongodb://x/y"); }\n'],
    [
      /^import path/m,
      'import { execSync } from "node:child_process";\nimport path',
    ],
    [/client\.db\(target\.database\)/, 'client.db("other")'],
    [/\.aggregate\(buildPipeline\(now\)/, ".deleteMany({}, "],
    [
      /const wholeDays =/,
      "const x = rawDb.collection('a').find();\nconst wholeDays =",
    ],
    [/\$sum: \{ \$cond: \[\{ \$gte/, 'x: "$out", $sum: { $cond: [{ $gte'],
    [/const flatten =/, "const verbose = true;\nconst flatten ="],
  ];
  for (const [from, to] of mutants) {
    assert.ok(from.test(source), `mutant anchor missing: ${from}`);
    assert.notDeepEqual(
      guardViolations(source.replace(from, to)),
      [],
      `not caught: ${to}`,
    );
  }
});

// Needs a local mongod: skipped unless the repo's pinned binary is cached.

const buildPath = buildPathFor({
  platform: process.platform,
  arch: process.arch,
  osRelease: existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "",
});
const cacheRoot = path.resolve(
  process.env.MONGO_TEST_CACHE_DIR || path.join(REPO_ROOT, ".cache", "mongodb"),
);
const haveMongod =
  Boolean(buildPath) && existsSync(path.join(cacheRoot, MONGODB_VERSION));
const skip = haveMongod
  ? false
  : "no cached mongod: run `npm run test:mongo -w gogocash-api` once, or set MONGO_TEST_CACHE_DIR";

let tmp, child, port, root, readerUri;
const passwords = {
  root: randomBytes(12).toString("hex"),
  reader: randomBytes(12).toString("hex"),
};

before(async () => {
  if (skip) return;
  tmp = mkdtempSync(path.join(os.tmpdir(), "queue-state-"));
  const binary = await stageMongod(
    await ensureMongod(buildPath, { cacheRoot, report: () => {} }),
    tmp,
    PINNED_MONGOD_SHA256[buildPath],
  );
  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
  });
  mkdirSync(path.join(tmp, "db"));
  child = spawn(
    binary,
    [
      "--auth",
      "--bind_ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--dbpath",
      path.join(tmp, "db"),
      "--logpath",
      path.join(tmp, "m.log"),
      "--nounixsocket",
      "--wiredTigerCacheSizeGB",
      "0.25",
    ],
    { stdio: "ignore" },
  );
  const exited = waitForExit(child);
  const open = new MongoClient(
    `mongodb://127.0.0.1:${port}/?directConnection=true`,
    {
      serverSelectionTimeoutMS: 30_000,
    },
  );
  await Promise.race([
    open.connect(),
    exited.then(() => Promise.reject(new Error("mongod stopped"))),
  ]);
  await open
    .db("admin")
    .command({ createUser: "root", pwd: passwords.root, roles: ["root"] });
  await open.close();
  root = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, {
    auth: { username: "root", password: passwords.root },
    authSource: "admin",
  });
  await root.connect();
  await root.db("admin").command({
    createUser: "reader",
    pwd: passwords.reader,
    roles: [{ role: "read", db: DB }],
  });
  readerUri = `mongodb://reader:${passwords.reader}@127.0.0.1:${port}/${DB}?authSource=admin&directConnection=true`;
});

after(async () => {
  await root?.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    const stopped = await Promise.race([
      waitForExit(child).then(() => true),
      new Promise((r) => setTimeout(() => r(false), 5000)),
    ]);
    if (!stopped) child.kill("SIGKILL");
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const coll = () => root.db(DB).collection(COLL);
const dropIt = () =>
  coll()
    .drop()
    .catch(() => {});
const seed = (docs) => coll().insertMany(docs);

/** A row with only what the case names, and identifiers that must never print. */
const row = (extra) => ({
  distinct_id: `distinct-${randomBytes(4).toString("hex")}`,
  user_id_hash: randomBytes(16).toString("hex"),
  attempts: 0,
  ...extra,
});

async function reportAt(now) {
  const reader = new MongoClient(readerUri, {
    readPreference: "secondaryPreferred",
  });
  try {
    await reader.connect();
    return json(await runQueueState(readOnlyDb(reader.db(DB), 5000), { now }));
  } finally {
    await reader.close();
  }
}

const runScript = (
  args = [`--confirm-target=127.0.0.1:${port}/${DB}`],
  uri = readerUri,
) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    timeout: 60_000,
    encoding: "utf8",
    env: { PATH: process.env.PATH, MONGO_URI: uri },
  });

test(
  "a database user with only the read role cannot write",
  { skip, timeout: 60_000 },
  async () => {
    const reader = new MongoClient(readerUri);
    try {
      await reader.connect();
      await assert.rejects(reader.db(DB).collection(COLL).insertOne({ x: 1 }), {
        codeName: "Unauthorized",
      });
      await assert.rejects(reader.db(DB).collection(COLL).drop(), {
        codeName: "Unauthorized",
      });
    } finally {
      await reader.close();
    }
  },
);

test(
  "an empty collection reports zeros",
  { skip, timeout: 60_000 },
  async () => {
    await dropIt();
    await root.db(DB).createCollection(COLL);
    const r = await reportAt(NOW);
    assert.equal(r.collection, COLL);
    assert.equal(r.generated_at, NOW.toISOString());
    assert.equal(r.total, 0);
    assert.equal(r.waiting.count, 0);
    assert.equal(r.waiting.oldest_requested_age_days, null);
    assert.equal(r.failed.oldest_requested_age_days, null);
    assert.equal(r.done.oldest_completed_age_days, null);
    assert.equal(r.rows_without_requested_at, 0);
  },
);

test(
  "a missing collection gives the same answer as an empty one, without a throw",
  { skip, timeout: 60_000 },
  async () => {
    await dropIt();
    const missing = await reportAt(NOW);
    await root.db(DB).createCollection(COLL);
    assert.deepEqual(await reportAt(NOW), missing);
    await dropIt();
    const run = runScript();
    assert.equal(run.status, 0, run.stderr);
    assert.equal(json(run.stdout).total, 0);
  },
);

test(
  "a mix of statuses, requests sent or not, attempts and exact 7 and 14 day ages",
  { skip, timeout: 60_000 },
  async () => {
    await dropIt();
    await seed([
      row({
        status: "pending",
        vendor_job_id: "job-a",
        attempts: 3,
        requested_at: daysAgo(20),
      }),
      row({ status: "pending", attempts: 8, requested_at: daysAgo(14) }),
      row({ status: "leased", attempts: 7, requested_at: daysAgo(7) }),
      row({
        status: "leased",
        vendor_job_id: "job-d",
        attempts: 12,
        requested_at: new Date(daysAgo(7).getTime() - 1),
      }),
      row({
        status: "leased",
        vendor_job_id: "job-f",
        attempts: 1,
        requested_at: daysAgo(1),
      }),
      row({ status: "pending", attempts: 0 }),
      row({ status: "failed", attempts: 9, requested_at: daysAgo(30) }),
      row({
        status: "completed",
        vendor_job_id: "job-g",
        requested_at: daysAgo(10),
        completed_at: daysAgo(2),
      }),
      row({
        status: "suppressed",
        requested_at: daysAgo(9),
        completed_at: daysAgo(5),
      }),
      row({ status: "weird-value", requested_at: daysAgo(3) }),
    ]);
    const r = await reportAt(NOW);
    assert.equal(r.total, 10);
    assert.deepEqual(r.by_status, {
      pending: 3,
      leased: 3,
      completed: 1,
      failed: 1,
      suppressed: 1,
      other: 1,
    });
    assert.deepEqual(r.waiting, {
      count: 6,
      oldest_requested_age_days: 20,
      newest_requested_age_days: 1,
      // Strictly more than: exactly 14 and exactly 7 days old do not count.
      older_than_14_days: 1,
      older_than_7_days: 3,
      request_sent: 3,
      request_never_sent: 3,
      max_attempts: 12,
      with_attempts_at_least_8: 2,
    });
    assert.deepEqual(r.failed, { count: 1, oldest_requested_age_days: 30 });
    assert.deepEqual(r.done, {
      count: 2,
      request_sent: 1,
      request_never_sent: 1,
      oldest_completed_age_days: 5,
      newest_completed_age_days: 2,
    });
    assert.equal(r.rows_without_requested_at, 1);
    // The value of an unknown status is never printed.
    assert.ok(!JSON.stringify(r).includes("weird-value"));
  },
);

test(
  "ages are whole days rounded down",
  { skip, timeout: 60_000 },
  async () => {
    await dropIt();
    await seed([
      row({
        status: "pending",
        requested_at: new Date(daysAgo(3).getTime() - 23 * 3_600_000),
      }),
    ]);
    const r = await reportAt(NOW);
    assert.equal(r.waiting.oldest_requested_age_days, 3);
    assert.equal(r.waiting.newest_requested_age_days, 3);
    assert.equal(r.waiting.older_than_7_days, 0);
  },
);

test(
  "a request_at that is not a date counts as missing",
  { skip, timeout: 60_000 },
  async () => {
    await dropIt();
    await seed([
      row({ status: "pending", requested_at: "yesterday" }),
      row({ status: "failed", requested_at: null }),
    ]);
    const r = await reportAt(NOW);
    assert.equal(r.rows_without_requested_at, 2);
    assert.equal(r.waiting.oldest_requested_age_days, null);
  },
);

const MARKERS = {
  distinct: "MARK-DISTINCT-7f3a",
  hash: "MARK-HASH-91bc",
  error: "MARK-ERROR-secret-text",
  lease: "MARK-LEASE-c0de",
  job: "MARK-JOB-4d2e",
};

test(
  "PRIVACY: no identifier, error text, token or ObjectId reaches stdout or stderr",
  { skip, timeout: 60_000 },
  async () => {
    await dropIt();
    const real = new Date();
    const docs = [
      "pending",
      "leased",
      "failed",
      "completed",
      "suppressed",
      "unknown-status",
    ].map((status, i) => ({
      _id: new ObjectId(),
      distinct_id: `${MARKERS.distinct}-${i}`,
      user_id_hash: `${MARKERS.hash}-${i}`,
      last_error: `${MARKERS.error}-${i}`,
      lease_token: `${MARKERS.lease}-${i}`,
      vendor_job_id: `${MARKERS.job}-${i}`,
      status,
      attempts: i,
      requested_at: daysAgo(2 + i, real),
      completed_at: daysAgo(1, real),
    }));
    await seed(docs);
    const ids = docs.map((d) => d._id.toHexString());
    const run = runScript();
    assert.equal(run.status, 0, run.stderr);
    const all = `${run.stdout}\n${run.stderr}`;
    assert.equal(json(run.stdout).total, 6);
    for (const marker of Object.values(MARKERS))
      assert.ok(!all.includes(marker), `output holds ${marker}`);
    for (const id of ids) assert.ok(!all.includes(id), "output holds an _id");
    assert.ok(!/[0-9a-f]{24}/i.test(all), "output holds a 24-character hex id");
    assert.ok(!all.includes("unknown-status") && !all.includes("reader"));
    assert.ok(!all.includes(passwords.reader));
  },
);

test(
  "a run writes nothing: the collection is unchanged",
  { skip, timeout: 60_000 },
  async () => {
    await dropIt();
    await seed([row({ status: "pending", requested_at: new Date() })]);
    const before = await coll().find({}).toArray();
    const run = runScript();
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(await coll().find({}).toArray(), before);
  },
);

test(
  "a failure to connect or log in prints no part of the connection string",
  { skip, timeout: 90_000 },
  async () => {
    const wrongPassword = `mongodb://reader:WrongPw${randomBytes(4).toString("hex")}@127.0.0.1:${port}/${DB}?authSource=admin&directConnection=true`;
    const closed = await new Promise((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const { port: p } = s.address();
        s.close(() => resolve(p));
      });
    });
    const dead = `mongodb://ghostuser:GhostPw${randomBytes(4).toString("hex")}@127.0.0.1:${closed}/${DB}?directConnection=true`;
    for (const [uri, target] of [
      [wrongPassword, `127.0.0.1:${port}/${DB}`],
      [dead, `127.0.0.1:${closed}/${DB}`],
    ]) {
      const run = runScript([`--confirm-target=${target}`], uri);
      assert.equal(run.status, 1, run.stderr);
      const all = `${run.stdout}${run.stderr}`;
      const password = /:\/\/[^:]+:([^@]+)@/.exec(uri)[1];
      for (const fragment of [
        password,
        "reader",
        "ghostuser",
        String(port),
        String(closed),
        "127.0.0.1",
      ])
        assert.ok(!all.includes(fragment), `a failure prints ${fragment}`);
      assert.match(run.stderr, /posthog-deletion-queue-state failed \(/);
    }
  },
);

test(
  "main refuses a mismatched target before it opens a connection",
  { skip, timeout: 60_000 },
  async () => {
    await assert.rejects(
      main(
        ["--confirm-target=x/y"],
        { MONGO_URI: readerUri },
        () => {},
        () => {},
      ),
      UsageError,
    );
  },
);
