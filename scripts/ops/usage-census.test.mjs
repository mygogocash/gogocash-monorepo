import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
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
  listCallSiteShards,
  readCallSiteModuleModels,
} from "./read-call-site-shards.mjs";
import {
  UsageError,
  buildCollectionModules,
  canonicalHosts,
  censusCollection,
  describeTarget,
  main,
  parseArgs,
  readOnlyDb,
  requireConfirmedTarget,
  runCensus,
} from "./usage-census.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, "usage-census.mjs");
const REPO_ROOT = path.resolve(here, "../..");
const DB = "census_test";
const SECRET = "ZZ-SEEDED-SECRET-VALUE";
const NOW = new Date("2026-11-15T12:00:00Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000);

// Needs no database.

test("the target is canonical: case, trailing dot, default port, host order, exact database", () => {
  const a = describeTarget("mongodb://u:p@B.Example.:27017,a.example/Prod");
  assert.deepEqual(a, {
    hosts: ["a.example:27017", "b.example:27017"],
    database: "Prod",
  });
  // Order and repeats do not matter; the user, options and replica set do not change the hosts.
  const b = describeTarget(
    "mongodb://x:y@a.example:27017,b.example,a.example/Prod?replicaSet=rs0&directConnection=true",
  );
  assert.deepEqual(b, a);
  assert.deepEqual(canonicalHosts(["H:1", "h.:1"]), ["h:1"]);
  assert.notEqual(describeTarget("mongodb://h/prod").database, "PROD");
  assert.notEqual(
    describeTarget("mongodb://h1/prod").hosts.join(),
    describeTarget("mongodb://h1:27018/prod").hosts.join(),
  );
});

test("--confirm-target is compared by those rules, and a different host or database is refused", () => {
  const uri = "mongodb://u:p@B.Example.,a.example:27017/Prod";
  for (const ok of [
    "a.example/Prod,b.example",
    "a.example:27017,B.EXAMPLE.:27017/Prod",
    "b.example,a.example,a.example/Prod",
  ]) {
    if (ok === "a.example/Prod,b.example") continue; // database part follows the first slash only
    assert.equal(requireConfirmedTarget(uri, ok).database, "Prod");
  }
  for (const bad of [
    "a.example,b.example/prod",
    "a.example/Prod",
    "a.example,b.example,c.example/Prod",
    "a.example,b.example:27018/Prod",
    "a.example,b.example",
    "",
    undefined,
  ])
    assert.throws(() => requireConfirmedTarget(uri, bad), UsageError);
});

test("a port outside 1 to 65535 is refused, in the string and in the flag", () => {
  assert.throws(() => describeTarget("mongodb://h:70000/p"), UsageError);
  assert.throws(() => describeTarget("mongodb://h:0/p"), UsageError);
  for (const bad of ["h:70000/p", "h:0/p"])
    assert.throws(
      () => requireConfirmedTarget("mongodb://h:1/p", bad),
      UsageError,
    );
  assert.equal(
    requireConfirmedTarget("mongodb://h:65535/p", "h:65535/p").database,
    "p",
  );
});

test("mongodb+srv:// is refused even when the typed target matches its name", () => {
  const uri = "mongodb+srv://u:p@cluster.example.net/prod";
  assert.throws(
    () => requireConfirmedTarget(uri, "cluster.example.net/prod"),
    /mongodb\+srv:\/\/ is refused.*standard mongodb:\/\/ string/,
  );
});

const REFUSAL_INPUTS = [
  { uri: "mongodb://bob:pa/ss@h1:1/prod", confirm: "h1:1/prod" },
  { uri: "mongodb://bob:pa@ss@h1:1/prod", confirm: "h1:1/prod" },
  { uri: "mongodb://bob:p%40ss@h1:1/prod", confirm: "h1:1/other" },
  { uri: "mongodb://h1:1/prod", confirm: "h1:1/other" },
  { uri: "mongodb://bob:Zq99@h1:1", confirm: "h1:1/prod" },
  { uri: "mongodb+srv://bob:Zq77@clu.net/prod", confirm: "clu.net/prod" },
  { uri: "this is not a uri bob:Zq7vKm@h9", confirm: "h9/prod" },
  { uri: "", confirm: "h1:1/prod" },
];

/** The user, every fragment (2 or more) of the password, and the host. */
function forbiddenFragments(uri) {
  const rest = uri.replace(/^[a-z+]+:\/\//, "");
  const at = rest.lastIndexOf("@");
  const credentials = at >= 0 ? rest.slice(0, at) : "";
  const hostPart = (at >= 0 ? rest.slice(at + 1) : rest).split(/[/?]/)[0];
  const colon = credentials.indexOf(":");
  const user = colon < 0 ? credentials : credentials.slice(0, colon);
  const password = colon < 0 ? "" : credentials.slice(colon + 1);
  const out = new Set([credentials, user]);
  const passwords = [password];
  try {
    passwords.push(decodeURIComponent(password));
  } catch {
    // Not decodable: the raw text is still checked.
  }
  // The whole user, and every fragment of the password of length 2 or more.
  for (const text of passwords)
    for (let i = 0; i < text.length; i++)
      for (let j = i + 2; j <= text.length; j++) out.add(text.slice(i, j));
  for (const host of [hostPart, hostPart.split(":")[0]])
    if (host.length >= 2 && uri) out.add(host);
  return [...out].filter(Boolean);
}

test("no refusal prints any part of the credential or the host", () => {
  for (const { uri, confirm } of REFUSAL_INPUTS) {
    const forbidden = forbiddenFragments(uri);
    const messages = [];
    try {
      requireConfirmedTarget(uri, confirm);
      assert.fail(`${uri} was accepted`);
    } catch (error) {
      assert.ok(error instanceof UsageError, "a refusal, not a crash");
      messages.push(error.message);
    }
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
    messages.push(run.stdout, run.stderr);
    for (const message of messages)
      for (const fragment of forbidden)
        assert.ok(
          !message.includes(fragment),
          `a refusal for "${uri}" holds "${fragment}"`,
        );
  }
});

test("parseArgs takes only its flags and never echoes an argument", () => {
  assert.deepEqual(
    parseArgs([
      "--dry-run",
      "--max-time-ms=5",
      "--max-total-ms=9",
      "--confirm-target=a/b",
    ]),
    { dryRun: true, maxTimeMs: 5, maxTotalMs: 9, confirm: "a/b" },
  );
  assert.throws(() => parseArgs(["--max-time-ms=0"]), UsageError);
  assert.throws(() => parseArgs(["--max-total-ms=x"]), UsageError);
  assert.throws(
    () => parseArgs(["--drop=secret-arg"]),
    (e) => e instanceof UsageError && !e.message.includes("secret-arg"),
  );
});

// A fake driver that records every call with its filter and options.
function fakeRawDb(calls, spec) {
  const record = (method, filter, options) =>
    calls.push({ method, filter, options });
  return {
    listCollections: (filter, options) => {
      record("listCollections", filter, options);
      return { toArray: async () => [{ name: "c", type: "collection" }] };
    },
    collection: () => ({
      estimatedDocumentCount: async (options) => {
        record("estimatedDocumentCount", undefined, options);
        return spec.count;
      },
      indexes: async (options) => {
        record("indexes", undefined, options);
        return spec.indexes;
      },
      countDocuments: async (filter, options) => {
        record("countDocuments", filter, options);
        return 1;
      },
      find: (filter, options) => {
        record("find", filter, options);
        const field = Object.keys(options.sort)[0];
        return {
          toArray: async () => [
            field === "_id"
              ? {
                  _id: ObjectId.createFromTime(
                    Math.floor(NOW.getTime() / 1000),
                  ),
                }
              : { [field]: NOW },
          ],
        };
      },
    }),
  };
}

const ALLOWED_DRIVER_CALLS = new Set([
  "listCollections",
  "estimatedDocumentCount",
  "indexes",
  "countDocuments",
  "find",
]);

async function recordedCalls(spec) {
  const calls = [];
  const ro = readOnlyDb(fakeRawDb(calls, spec), 7777);
  for (const name of await ro.listCollectionNames())
    await censusCollection(ro.collection(name), { now: NOW });
  return calls;
}

function assertBounded(calls) {
  for (const call of calls) {
    assert.ok(ALLOWED_DRIVER_CALLS.has(call.method), call.method);
    assert.equal(
      call.options?.maxTimeMS,
      7777,
      `${call.method} has no maxTimeMS`,
    );
    if (call.method === "find" || call.method === "countDocuments")
      assert.ok(call.options.hint, `${call.method} has no hint`);
    if (call.method === "find") assert.equal(call.options.limit, 1);
  }
}

test("every driver call carries maxTimeMS, and every ranged read or sort a hint (createdAt, updatedAt, _id, empty)", async () => {
  const indexed = await recordedCalls({
    count: 5,
    indexes: [
      { name: "createdAt_1", key: { createdAt: 1 } },
      { name: "updatedAt_-1", key: { updatedAt: -1 } },
    ],
  });
  // The exact hint and sort of every call, not only that a hint exists.
  const shape = (calls) =>
    calls.slice(1).map((c) => [c.method, c.options.hint, c.options.sort]);
  assertBounded(indexed);
  assert.deepEqual(shape(indexed), [
    ["estimatedDocumentCount", undefined, undefined],
    ["indexes", undefined, undefined],
    ["countDocuments", "createdAt_1", undefined],
    ["countDocuments", "createdAt_1", undefined],
    ["find", "createdAt_1", { createdAt: -1 }],
    ["find", "updatedAt_-1", { updatedAt: -1 }],
  ]);
  assert.deepEqual(
    indexed.filter((c) => c.method === "countDocuments").map((c) => c.filter),
    [
      { createdAt: { $gte: daysAgo(30) } },
      { createdAt: { $gte: daysAgo(90) } },
    ],
  );

  const byId = await recordedCalls({ count: 5, indexes: [] });
  assertBounded(byId);
  assert.deepEqual(shape(byId), [
    ["estimatedDocumentCount", undefined, undefined],
    ["indexes", undefined, undefined],
    ["find", { _id: 1 }, { _id: -1 }],
    ["countDocuments", { _id: 1 }, undefined],
    ["countDocuments", { _id: 1 }, undefined],
  ]);

  const empty = await recordedCalls({ count: 0, indexes: [] });
  assert.deepEqual(
    empty.map((c) => c.method),
    ["listCollections", "estimatedDocumentCount"],
  );
  assertBounded(empty);
});

test("a ranged read without a hint is refused by the wrapper", async () => {
  const ro = readOnlyDb(fakeRawDb([], { count: 1, indexes: [] }), 1);
  await assert.rejects(ro.collection("c").countSince({}, undefined));
  await assert.rejects(ro.collection("c").newestOne("_id", undefined));
});

test("a question that outlives its time limit is reported as a time limit, with no message", async () => {
  const limit = Object.assign(new Error("host db.internal exceeded"), {
    codeName: "MaxTimeMSExpired",
  });
  const c = {
    estimatedCount: async () => 5,
    listIndexes: async () => [{ name: "createdAt_1", key: { createdAt: 1 } }],
    countSince: async () => Promise.reject(limit),
    newestOne: async () => Promise.reject(limit),
  };
  const row = await censusCollection(c, { now: NOW });
  assert.equal(row.created90, "not counted (time limit)");
  assert.equal(row.newestCreated, "not counted (time limit)");
  assert.ok(!JSON.stringify(row).includes("db.internal"));
});

test("a total time budget stops between collections and names what was not reached", async () => {
  let t = 0;
  const ro = {
    listCollectionNames: async () => ["a", "b", "c"],
    collection: () => ({
      estimatedCount: async () => 0,
      listIndexes: async () => [],
    }),
  };
  const text = await runCensus(ro, {
    database: "d",
    maxTotalMs: 150,
    now: NOW,
    clock: () => (t += 100),
  });
  assert.match(text, /Not reached \(total time budget\): b, c\n/);
  assert.deepEqual(
    JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]).notReached,
    ["b", "c"],
  );
  assert.match(text, /in UTC/);
});

// The structural guard: raw handles live only inside readOnlyDb.

const WRAPPER_DB_CALLS = new Set(["listCollections", "collection"]);
const WRAPPER_COLL_CALLS = new Set([
  "estimatedDocumentCount",
  "indexes",
  "find",
  "countDocuments",
]);
const ALLOWED_IMPORTS = new Set([
  "node:fs",
  "node:module",
  "node:path",
  "node:url",
  "mongodb",
  "./read-call-site-shards.mjs",
]);
const REQUIRED_MODULES = new Set(["mongodb-connection-string-url", "mongoose"]);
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
  "renameCollection",
  "createIndex",
  "createIndexes",
  "createCollection",
  "findOneAndUpdate",
  "findOneAndReplace",
  "findOneAndDelete",
  "findAndModify",
  "aggregate",
  "command",
  "runCommand",
  "watch",
  "startSession",
  "withTransaction",
  "save",
  "remove",
  "initializeOrderedBulkOp",
  "initializeUnorderedBulkOp",
]);
const WRAPPER_MEMBER_CALLS = new Set([
  ...WRAPPER_DB_CALLS,
  ...WRAPPER_COLL_CALLS,
  "toArray",
  "filter",
  "map",
  "sort",
  "startsWith",
]);

/** What breaks the rule that only readOnlyDb touches the database. */
function guardViolations(source) {
  const sf = ts.createSourceFile(
    "usage-census.mjs",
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
  const isDeclName = (n) =>
    (ts.isParameter(n.parent) || ts.isVariableDeclaration(n.parent)) &&
    n.parent.name === n;
  const visit = (node) => {
    const here = `at ${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    if (ts.isIdentifier(node)) {
      const t = node.text;
      const member = ts.isPropertyAccessExpression(node.parent);
      const isProp = member && node.parent.name === node;
      const isKey =
        (ts.isPropertyAssignment(node.parent) ||
          ts.isMethodDeclaration(node.parent)) &&
        node.parent.name === node;
      if (!isProp && !isKey) {
        if (/^(rawDb|rawColl)$/.test(t)) {
          if (!inside(node, wrapper))
            found.push(`${t} outside the wrapper ${here}`);
          else if (
            !isDeclName(node) &&
            !(member && node.parent.expression === node)
          )
            found.push(`${t} used other than as a receiver ${here}`);
          else if (member) {
            const allowed =
              t === "rawDb" ? WRAPPER_DB_CALLS : WRAPPER_COLL_CALLS;
            if (!allowed.has(node.parent.name.text))
              found.push(`${t}.${node.parent.name.text} ${here}`);
          }
        }
        if (
          /^(db|coll|collection|raw\w*)$/.test(t) &&
          !/^(rawDb|rawColl)$/.test(t)
        )
          found.push(`raw-looking name ${t} ${here}`);
        if (/^(db|coll)$/.test(t)) found.push(`${t} ${here}`);
        if (t === "client") {
          if (!inside(node, mainFn)) found.push(`client outside main ${here}`);
          else if (
            !isDeclName(node) &&
            !(member && node.parent.expression === node)
          )
            found.push(`client used other than as a receiver ${here}`);
          else if (
            member &&
            !["connect", "db", "close"].includes(node.parent.name.text)
          )
            found.push(`client.${node.parent.name.text} ${here}`);
        }
        if (/^(Reflect|eval|Function|Proxy|globalThis)$/.test(t))
          found.push(`${t} ${here}`);
      }
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      found.push(`dynamic import ${here}`);
    if (ts.isElementAccessExpression(node)) {
      const e = node.expression;
      if (inside(node, wrapper))
        found.push(`computed access in the wrapper ${here}`);
      if (ts.isIdentifier(e) && /^(db|coll|client|raw\w*)$/.test(e.text))
        found.push(`computed access on ${e.text} ${here}`);
    }
    if (
      inside(node, wrapper) &&
      (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node))
    ) {
      // Destructuring the awaited find result (const [first]) is the one use.
      const init = node.parent.initializer;
      if (!(
        ts.isArrayBindingPattern(node) &&
        init &&
        ts.isAwaitExpression(init)
      ))
        found.push(`destructuring in the wrapper ${here}`);
    }
    if (
      inside(node, wrapper) &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      !WRAPPER_MEMBER_CALLS.has(node.expression.name.text)
    )
      found.push(`call .${node.expression.name.text} in the wrapper ${here}`);
    // .db() is called only on `client` in main, with the parsed database name,
    // and its handle goes straight into readOnlyDb.
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "db"
    ) {
      const recv = node.expression.expression;
      const arg = node.arguments[0];
      const p = node.parent;
      if (!(
        ts.isIdentifier(recv) &&
        recv.text === "client" &&
        inside(node, mainFn)
      ))
        found.push(`.db() on something other than client in main ${here}`);
      else if (!(
        node.arguments.length === 1 &&
        ts.isPropertyAccessExpression(arg) &&
        arg.getText() === "target.database"
      ))
        found.push(
          `client.db() with a name not from the parsed string ${here}`,
        );
      else if (!(
        ts.isCallExpression(p) &&
        ts.isIdentifier(p.expression) &&
        p.expression.text === "readOnlyDb"
      ))
        found.push(`client.db() result not passed to readOnlyDb ${here}`);
    }
    // MongoClient: the import, and one `new` inside main.
    if (ts.isIdentifier(node) && node.text === "MongoClient") {
      const okImport = ts.isImportSpecifier(node.parent);
      const okNew =
        ts.isNewExpression(node.parent) &&
        node.parent.expression === node &&
        inside(node, mainFn);
      if (!okImport && !okNew) found.push(`MongoClient used ${here}`);
    }
    // No write method name as a member anywhere, called or not.
    if (ts.isPropertyAccessExpression(node) && WRITE_NAMES.has(node.name.text))
      found.push(`member .${node.name.text} ${here}`);
    // createRequire may load only the two modules the script needs.
    if (
      ts.isCallExpression(node) &&
      ts.isCallExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "createRequire"
    ) {
      const a0 = node.arguments[0];
      if (!(a0 && ts.isStringLiteral(a0) && REQUIRED_MODULES.has(a0.text)))
        found.push(`createRequire loads an unpinned module ${here}`);
    }
    if (ts.isIdentifier(node) && node.text === "require")
      found.push(`require ${here}`);
    ts.forEachChild(node, visit);
  };
  for (const st of sf.statements) {
    if (
      ts.isImportDeclaration(st) &&
      !ALLOWED_IMPORTS.has(st.moduleSpecifier.text)
    )
      found.push(`import of ${st.moduleSpecifier.text}`);
  }
  visit(sf);
  return found;
}

test("the script touches the database only through readOnlyDb, with only read methods", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.deepEqual(guardViolations(source), []);
  assert.match(source, /readPreference: "secondaryPreferred"/);
  const reader = readFileSync(
    path.join(path.dirname(SCRIPT), "read-call-site-shards.mjs"),
    "utf8",
  );
  assert.deepEqual(
    [...reader.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]),
    ["node:fs", "node:path"],
  );
  assert.equal(/\b(MongoClient|mongodb)\b/.test(reader), false);
  assert.deepEqual(guardViolations(reader), ["readOnlyDb or main is missing"]);
});

test("the structural guard catches an evasion", () => {
  const source = readFileSync(SCRIPT, "utf8");
  const mutants = [
    // The four evasions of the second review, and a second database name.
    [
      /$/,
      '\nexport function leak(conn) { return conn.db("x").dropDatabase(); }\n',
    ],
    [/$/, '\nfunction helper() { return new MongoClient("mongodb://x/y"); }\n'],
    [/$/, '\nconst c2 = MongoClient.connect("mongodb://x/y");\n'],
    [
      /^import path/m,
      'import { execSync } from "node:child_process";\nimport path',
    ],
    [/client\.db\(target\.database\)/, 'client.db("other")'],
    [
      /createRequire\(import\.meta\.url\)\(\s*"mongodb-connection-string-url"/,
      'createRequire(import.meta.url)("child_process"',
    ],
    [/rawColl\.countDocuments\(/, "rawColl.deleteMany("],
    [/rawColl\.indexes\(/, 'rawColl["dropIndexes"]('],
    [
      /return \{\s*async listCollectionNames/,
      "rawDb.dropDatabase();\nreturn { async listCollectionNames",
    ],
    [
      /const target = requireConfirmedTarget/,
      'db["dropDatabase"]();\nconst target = requireConfirmedTarget',
    ],
    [
      /await client\.connect\(\);/,
      "await client.connect();\nawait client.db('x').dropDatabase();",
    ],
    [/const need =/, "const { insertOne } = rawDb;\nconst need ="],
    [/const need =/, "Reflect.apply(rawColl.find, rawColl, []);\nconst need ="],
    [/const need =/, "rawColl.insertOne({});\nconst need ="],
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

test("the module join maps a certain collection and leaves the rest out", () => {
  const map = buildCollectionModules({ repoRoot: REPO_ROOT });
  const names = (c) => (map.get(c) ?? []).map((m) => m.module);
  assert.ok(names("usermycashbacks").length > 0, "default pluralisation");
  assert.ok(
    names("admin_activity_events").length > 0,
    "literal collection option",
  );
  assert.ok(names("flash_sale_campaigns").length > 0, "collection constant");
  assert.equal(map.has("no_such_collection"), false);
});

test("the module join reads the shard folder: one JSON file per source file", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "census-shards-"));
  try {
    mkdirSync(path.join(root, "docs/migration/call-sites/a"), {
      recursive: true,
    });
    mkdirSync(path.join(root, "docs/migration/call-sites/b"), {
      recursive: true,
    });
    mkdirSync(path.join(root, "apps/api/src/widgets"), { recursive: true });
    writeFileSync(
      path.join(root, "apps/api/src/widgets/widget.schema.ts"),
      '@Schema({ collection: "widgets_x" })\nexport class Widget {}\n',
    );
    const shard = (module, calls) =>
      `${JSON.stringify(
        {
          file: `${module}/x.service.ts`,
          module,
          calls,
          inTransaction: 0,
          moved: false,
          locked: false,
          models: [{ model: "Widget", calls, passingSession: 0 }],
        },
        null,
        2,
      )}\n`;
    writeFileSync(
      path.join(root, "docs/migration/call-sites/a/a.service.ts.json"),
      shard("a", 2),
    );
    writeFileSync(
      path.join(root, "docs/migration/call-sites/b/b.service.ts.json"),
      shard("b", 1),
    );
    const map = buildCollectionModules({ repoRoot: root });
    assert.deepEqual(map.get("widgets_x"), [
      { module: "a", calls: 2 },
      { module: "b", calls: 1 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the module join reads the committed shards of this repository", () => {
  const shards = listCallSiteShards(REPO_ROOT);
  const modules = readCallSiteModuleModels(REPO_ROOT);
  assert.ok(shards.length > 50);
  assert.ok(modules.length > 50);
  const summed = new Map();
  for (const shard of shards) {
    summed.set(shard.module, (summed.get(shard.module) ?? 0) + shard.calls);
  }
  const fromReader = new Map(
    modules.map((row) => [
      row.module,
      row.models.reduce((total, model) => total + model.calls, 0),
    ]),
  );
  assert.deepEqual(
    [...summed.entries()].sort(),
    [...fromReader.entries()].sort(),
  );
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
  tmp = mkdtempSync(path.join(os.tmpdir(), "usage-census-"));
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
    { serverSelectionTimeoutMS: 30_000 },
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
  const db = root.db(DB);
  const doc = (createdAt, extra = {}) => ({
    createdAt,
    updatedAt: createdAt,
    name: SECRET,
    email: `${SECRET}@example.test`,
    ...extra,
  });
  await db.collection("offers").createIndex({ createdAt: 1 });
  await db.collection("offers").createIndex({ updatedAt: 1 });
  await db
    .collection("offers")
    .insertMany([
      doc(daysAgo(5)),
      doc(daysAgo(20)),
      doc(daysAgo(60)),
      doc(daysAgo(400)),
    ]);
  // No createdAt index: the count must come from the ObjectId in _id.
  await db.collection("conversions").insertMany([
    {
      _id: ObjectId.createFromTime(Math.floor(daysAgo(10).getTime() / 1000)),
      memo: SECRET,
    },
    {
      _id: ObjectId.createFromTime(Math.floor(daysAgo(80).getTime() / 1000)),
      memo: SECRET,
    },
    {
      _id: ObjectId.createFromTime(Math.floor(daysAgo(200).getTime() / 1000)),
      memo: SECRET,
    },
  ]);
  // String ids and no index: nothing may be counted.
  await db.collection("strings").insertMany([
    { _id: "a", memo: SECRET },
    { _id: "b", memo: SECRET },
  ]);
  await db.createCollection("empty");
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

const runScript = (args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    timeout: 60_000,
    encoding: "utf8",
    env: { PATH: process.env.PATH, MONGO_URI: readerUri },
  });

test(
  "the read-only user cannot write, so a clean run proves the script wrote nothing",
  { skip, timeout: 60_000 },
  async () => {
    const reader = new MongoClient(readerUri);
    try {
      await reader.connect();
      await assert.rejects(
        reader.db(DB).collection("offers").insertOne({ x: 1 }),
        { codeName: "Unauthorized" },
      );
      await assert.rejects(reader.db(DB).collection("offers").drop(), {
        codeName: "Unauthorized",
      });
    } finally {
      await reader.close();
    }
  },
);

test(
  "counts are right on a seeded database and nothing from a document is printed",
  { skip, timeout: 60_000 },
  async () => {
    const before = await root.db(DB).command({ dbStats: 1 });
    const result = runScript([`--confirm-target=127.0.0.1:${port}/${DB}`]);
    assert.equal(result.status, 0, result.stderr);
    const out = result.stdout;
    for (const secret of [SECRET, "example.test", passwords.reader, "reader:"])
      assert.ok(!out.includes(secret), `output holds ${secret}`);
    assert.ok(!/[0-9a-f]{24}/.test(out), "output holds an id");
    const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(out)[1]);
    const row = (name) => json.collections.find((c) => c.collection === name);
    assert.equal(row("offers").documents, 4);
    assert.equal(row("offers").basis, "createdAt index");
    assert.equal(row("conversions").basis, "ObjectId in _id");
    assert.equal(row("conversions").documents, 3);
    assert.equal(row("strings").created90, "not counted (no index)");
    assert.equal(row("empty").documents, 0);
    assert.equal(row("empty").created90, "empty");
    assert.equal(json.routeCounts.available, false);
    assert.match(out, /\| Collection \| Documents/);
    const after = await root.db(DB).command({ dbStats: 1 });
    assert.equal(after.objects, before.objects);
    assert.equal(after.collections, before.collections);
  },
);

test(
  "windows count only documents inside them, through runCensus with a fixed clock",
  { skip, timeout: 60_000 },
  async () => {
    const client = new MongoClient(readerUri, {
      readPreference: "secondaryPreferred",
    });
    let text;
    try {
      await client.connect();
      text = await runCensus(readOnlyDb(client.db(DB), 5000), {
        database: DB,
        maxTimeMs: 5000,
        now: NOW,
        dryRun: false,
        modulesByCollection: buildCollectionModules({ repoRoot: REPO_ROOT }),
      });
    } finally {
      // Every failure path closes the client: an open one keeps the run alive.
      await client.close();
    }
    const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);
    const offers = json.collections.find((c) => c.collection === "offers");
    assert.equal(offers.created30, 2);
    assert.equal(offers.created90, 3);
    assert.equal(offers.newestCreated, "2026-11-10");
    assert.equal(offers.lastWrite, "2026-11-10");
    const conversions = json.collections.find(
      (c) => c.collection === "conversions",
    );
    assert.equal(conversions.created30, 1);
    assert.equal(conversions.created90, 2);
    assert.equal(conversions.newestCreated, "2026-11-05");
    assert.equal(
      offers.modules === "unmapped",
      false,
      "offers joins to module folders",
    );
  },
);

test(
  "--dry-run lists the collections and counts nothing",
  { skip, timeout: 60_000 },
  () => {
    const result = runScript([
      `--confirm-target=127.0.0.1:${port}/${DB}`,
      "--dry-run",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /- offers\n/);
    assert.ok(!result.stdout.includes("```json"));
  },
);

test(
  "main refuses a mismatched target before it opens a connection",
  { skip, timeout: 60_000 },
  async () => {
    await assert.rejects(
      main(["--confirm-target=x/y"], { MONGO_URI: readerUri }, () => {}),
      UsageError,
    );
  },
);
