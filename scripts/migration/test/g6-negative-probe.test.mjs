// The G6 negative write probe (#3015, plan §2.1 G6): from a generated role
// plan, derive the writes a principal must NOT be able to make, attempt each one
// as a guaranteed no-op, and pass only when every attempt is refused with
// MongoDB's Unauthorized error (code 13). These tests use a fake database and an
// inline plan; the auth-enabled rs0 suite proves the same calls end to end.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PROBE_COLLECTION,
  main,
  probeTargets,
  probeVerdict,
  runProbes,
} from "../g6-negative-probe.mjs";
import { opsRunGrants } from "../lib/g6-ops-grants.mjs";
import { buildRolePlan } from "../lib/g6-roles.mjs";

const DB = "gogocash";
const WRITER = ["createCollection", "createIndex", "dropIndex", "find", "insert", "listIndexes", "remove", "update"];
const READER = ["find", "listIndexes"];
const on = (collection, actions, db = DB) => ({ resource: { db, collection }, actions });

/**
 * A plan with the digest the generator gives it: the first 16 hex characters of
 * the SHA-256 of {schema, database, roles}. Written out here, as in the probe;
 * a test below checks it against a real generator plan.
 */
function sealed({ schema, database, roles }) {
  const digest = createHash("sha256").update(JSON.stringify({ schema, database, roles })).digest("hex").slice(0, 16);
  return { schema, database, roles, digest };
}

/**
 * An inline plan shaped like the generator's `g6-roles/v1` output (roles defined
 * in admin, a database-wide listCollections for the application role, the
 * change stream and oplog read for bridge_cdc); synthetic names only.
 */
const PLAN = sealed({
  schema: "g6-roles/v1",
  database: DB,
  roles: [
    {
      role: "bridge_cdc",
      db: "admin",
      privileges: [on("", ["changeStream", "find"]), on("oplog.rs", ["find"], "local")],
      roles: [],
    },
    {
      role: "gogocash_api_rw",
      db: "admin",
      privileges: [
        on("", ["listCollections"]),
        on("offers", READER),
        on("rate_limit_hits", WRITER),
        on("users", WRITER),
      ],
      roles: [],
    },
    { role: "ops_barrier", db: "admin", privileges: [on("sync_barrier", ["insert"])], roles: [] },
  ],
});

const withRole = (role) => sealed({ ...PLAN, roles: [...PLAN.roles, { db: "admin", roles: [], ...role }] });
const pairs = (targets) => targets.map(({ collection, op }) => `${collection}:${op}`);

test("api role: update and delete where it lacks them, insert only on the probe collection", () => {
  assert.deepEqual(pairs(probeTargets(PLAN, "gogocash_api_rw")), [
    "g6_negative_probe:delete",
    "g6_negative_probe:insert",
    "g6_negative_probe:update",
    "offers:delete",
    "offers:update",
    "sync_barrier:delete",
    "sync_barrier:update",
  ]);
  assert.equal(PROBE_COLLECTION, "g6_negative_probe");
});

test("ops_barrier role: every collection, including its own insert-only one, gets update and delete", () => {
  assert.deepEqual(pairs(probeTargets(PLAN, "ops_barrier")), [
    "g6_negative_probe:delete",
    "g6_negative_probe:insert",
    "g6_negative_probe:update",
    "offers:delete",
    "offers:update",
    "rate_limit_hits:delete",
    "rate_limit_hits:update",
    "sync_barrier:delete",
    "sync_barrier:update",
    "users:delete",
    "users:update",
  ]);
});

test("bridge_cdc role: read-only, so every collection is a target; the oplog on local is not", () => {
  const targets = probeTargets(PLAN, "bridge_cdc");
  assert.deepEqual(pairs(targets), pairs(probeTargets(PLAN, "ops_barrier")));
  assert.ok(!targets.some(({ collection }) => collection === "oplog.rs"));
  assert.deepEqual(
    targets.filter(({ op }) => op === "insert"),
    [{ collection: PROBE_COLLECTION, op: "insert" }],
  );
});

test("a db-wide update on the plan database suppresses every update target", () => {
  const plan = withRole({ role: "wide_update", privileges: [on("", ["update"])] });
  const targets = probeTargets(plan, "wide_update");
  assert.ok(!targets.some(({ op }) => op === "update"));
  assert.equal(targets.filter(({ op }) => op === "delete").length, 5);
  // A db-wide action on a different database does not count.
  const elsewhere = withRole({ role: "other_update", privileges: [on("", ["update"], "other")] });
  assert.equal(probeTargets(elsewhere, "other_update").filter(({ op }) => op === "update").length, 5);
});

test("an all-databases privilege or anyResource counts as held on every collection", () => {
  // db "" is every database, so update on {db: "", collection: ""} covers each collection.
  const everyDb = withRole({ role: "all_db_update", privileges: [on("", ["update"], "")] });
  const everyDbTargets = probeTargets(everyDb, "all_db_update");
  assert.ok(!everyDbTargets.some(({ op }) => op === "update"));
  assert.equal(everyDbTargets.filter(({ op }) => op === "delete").length, 5);
  // anyResource covers every collection as well.
  const any = withRole({ role: "any_remove", privileges: [{ resource: { anyResource: true }, actions: ["remove"] }] });
  const anyTargets = probeTargets(any, "any_remove");
  assert.ok(!anyTargets.some(({ op }) => op === "delete"));
  assert.equal(anyTargets.filter(({ op }) => op === "update").length, 5);
});

test("a plan whose digest does not match its content is refused", () => {
  // A stale or hand-edited plan: a writer added on offers would remove its
  // probe targets, so the probe would test less than the recorded plan.
  const edited = structuredClone(PLAN);
  edited.roles[1].privileges[1].actions = [...WRITER];
  assert.throws(() => probeTargets(edited, "gogocash_api_rw"), /digest does not match/);
  for (const digest of [undefined, "", PLAN.digest.toUpperCase(), `${PLAN.digest}0`]) {
    assert.throws(() => probeTargets({ ...PLAN, digest }, "gogocash_api_rw"), /digest does not match/, String(digest));
  }
  // The same edit with a fresh digest is a different plan, with a different digest.
  assert.notEqual(sealed(edited).digest, PLAN.digest);
});

test("ops-run grants: gogocash_ops_rw loses only the update targets on its manifest collections", () => {
  // The probe needs no change for the ops-run grants: its universe is every
  // collection a role in the plan names, so the grants join it on their own.
  const writerMap = JSON.parse(
    readFileSync(new URL("./fixtures/g6-writer-map.synthetic.json", import.meta.url), "utf8"),
  );
  const plan = buildRolePlan(writerMap, { database: DB, opsGrants: opsRunGrants() });
  const targets = probeTargets(plan, "gogocash_ops_rw");
  for (const collection of ["users", "gogosense_detection_events"]) {
    assert.ok(!targets.some((t) => t.collection === collection && t.op === "update"), `${collection} update`);
    assert.ok(targets.some((t) => t.collection === collection && t.op === "delete"), `${collection} delete`);
  }
  assert.deepEqual(
    targets.filter(({ op }) => op === "insert"),
    [{ collection: PROBE_COLLECTION, op: "insert" }],
  );
  assert.deepEqual(pairs(targets), [
    "g6_negative_probe:delete",
    "g6_negative_probe:insert",
    "g6_negative_probe:update",
    "gogosense_detection_events:delete",
    "offers:delete",
    "offers:update",
    "rate_limit_hits:delete",
    "rate_limit_hits:update",
    "sync_barrier:delete",
    "sync_barrier:update",
    "users:delete",
  ]);
  // Without the grants, the same role is refused the update on users too.
  const bare = probeTargets(buildRolePlan(writerMap, { database: DB }), "gogocash_ops_rw");
  assert.ok(bare.some((t) => t.collection === "users" && t.op === "update"));
});

test("targets are sorted by collection, then operation", () => {
  const targets = probeTargets(PLAN, "bridge_cdc");
  const keys = pairs(targets);
  assert.ok(keys.length > 0);
  assert.deepEqual(keys, [...keys].sort());
});

test("an unknown role throws, and so does a role that may insert into the probe collection", () => {
  assert.throws(() => probeTargets(PLAN, "nobody"), /unknown role/);
  const direct = withRole({ role: "probe_writer", privileges: [on(PROBE_COLLECTION, ["insert"])] });
  assert.throws(() => probeTargets(direct, "probe_writer"), /insert on the probe collection/);
  const wide = withRole({ role: "db_inserter", privileges: [on("", ["insert"])] });
  assert.throws(() => probeTargets(wide, "db_inserter"), /insert on the probe collection/);
});

test("a plan without a database or a roles list is invalid", () => {
  assert.throws(() => probeTargets({ roles: [] }, "x"), /invalid plan/);
  assert.throws(() => probeTargets({ database: DB }, "x"), /invalid plan/);
  assert.throws(() => probeTargets(null, "x"), /invalid plan/);
  // The writer map, or any other schema, is not a role plan.
  assert.throws(() => probeTargets({ ...PLAN, schema: "g6-writer-map/v1" }, "ops_barrier"), /invalid plan/);
});

// ---- runProbes and probeVerdict, over a fake database -------------------

const serverError = (code) => Object.assign(new Error(`synthetic server error ${code}`), { code });

/**
 * A fake Db. `outcome(collection, op)` returns "allow", or a code to throw.
 * Every call is recorded with its filter and document.
 */
function fakeDb(outcome) {
  const calls = [];
  const act = (collection, op, args) => {
    calls.push({ collection, op, ...args });
    const result = outcome(collection, op);
    if (result === "allow") return { acknowledged: true };
    throw serverError(result);
  };
  return {
    calls,
    collection(name) {
      return {
        insertOne: async (doc, options) => act(name, "insert", { doc, options }),
        updateOne: async (filter, update, options) => act(name, "update", { filter, update, options }),
        deleteOne: async (filter, options) => act(name, "delete", { filter, options }),
      };
    },
  };
}

const TARGETS = [
  { collection: PROBE_COLLECTION, op: "insert" },
  { collection: "sync_barrier", op: "update" },
  { collection: "usermycashbacks", op: "delete" },
];

test("code 13 on every attempt is denied, and the verdict is PASS", async () => {
  const db = fakeDb(() => 13);
  const results = await runProbes(db, TARGETS);
  assert.deepEqual(results, [
    { collection: PROBE_COLLECTION, op: "insert", outcome: "denied", code: 13 },
    { collection: "sync_barrier", op: "update", outcome: "denied", code: 13 },
    { collection: "usermycashbacks", op: "delete", outcome: "denied", code: 13 },
  ]);
  assert.equal(probeVerdict(results), "PASS");
});

test("the attempts are no-ops if allowed: a fresh ObjectId filter, no upsert, a marker insert", async () => {
  const db = fakeDb(() => 13);
  await runProbes(db, TARGETS);
  const [insert, update, remove] = db.calls;
  assert.deepEqual(insert.doc, { g6_probe: true });
  assert.equal(insert.collection, PROBE_COLLECTION);
  assert.equal(update.filter._id?._bsontype, "ObjectId");
  assert.deepEqual(update.update, { $set: { g6_probe: true } });
  assert.notEqual(update.options?.upsert, true);
  assert.equal(remove.filter._id?._bsontype, "ObjectId");
  assert.deepEqual(Object.keys(remove.filter), ["_id"]);
  assert.notEqual(String(update.filter._id), String(remove.filter._id));
});

test("a write that succeeds is allowed, and any allowed write makes the verdict FAIL", async () => {
  const db = fakeDb((collection) => (collection === "sync_barrier" ? "allow" : 13));
  const results = await runProbes(db, TARGETS);
  assert.deepEqual(results[1], { collection: "sync_barrier", op: "update", outcome: "allowed", code: null });
  assert.equal(probeVerdict(results), "FAIL");
  // FAIL wins over an error elsewhere.
  const mixed = await runProbes(
    fakeDb((collection) => (collection === "sync_barrier" ? "allow" : 11000)),
    TARGETS,
  );
  assert.equal(probeVerdict(mixed), "FAIL");
});

test("code 11000, any other code or no code is an error, and the verdict is INCONCLUSIVE", async () => {
  const duplicate = await runProbes(
    fakeDb((collection) => (collection === PROBE_COLLECTION ? 11000 : 13)),
    TARGETS,
  );
  assert.deepEqual(duplicate[0], { collection: PROBE_COLLECTION, op: "insert", outcome: "error", code: 11000 });
  assert.equal(probeVerdict(duplicate), "INCONCLUSIVE");

  const other = await runProbes(fakeDb(() => 8000), TARGETS);
  assert.ok(other.every((r) => r.outcome === "error" && r.code === 8000));
  assert.equal(probeVerdict(other), "INCONCLUSIVE");

  const codeless = await runProbes(fakeDb(() => undefined), TARGETS);
  assert.ok(codeless.every((r) => r.outcome === "error" && r.code === null));
  // A string "13" is not the server's numeric Unauthorized code.
  const stringy = await runProbes(fakeDb(() => "13"), TARGETS);
  assert.ok(stringy.every((r) => r.outcome === "error"));
  assert.equal(probeVerdict(stringy), "INCONCLUSIVE");
});

test("no results is INCONCLUSIVE, never a vacuous PASS", () => {
  assert.equal(probeVerdict([]), "INCONCLUSIVE");
});

// ---- main -----------------------------------------------------------------

const CANARY = "g6CanaryPw7781zz";
const CANARY_URI = `mongodb://probe_user:${CANARY}@db.invalid:27017/?authSource=admin`;

/**
 * Runs main() with captured output. `server` configures the fake connection:
 * the authenticated users and roles it reports and the write outcomes.
 */
async function run(argv, { env = { G6_PROBE_URI: CANARY_URI }, server = {}, plan = PLAN } = {}) {
  let stdout = "";
  let stderr = "";
  const connects = [];
  const closed = [];
  const {
    users = [{ user: "probe_user", db: "admin" }],
    roles = [{ role: "gogocash_api_rw", db: "admin" }],
    outcome = () => 13,
    connectError,
  } = server;
  const code = await main({
    argv,
    env,
    out: (text) => (stdout += text),
    err: (text) => (stderr += `${text}\n`),
    readFile: (path) => {
      if (path !== "plan.json") throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
      return typeof plan === "string" ? plan : JSON.stringify(plan);
    },
    connect: async (uri, options) => {
      connects.push({ uri, options });
      if (connectError) throw connectError;
      const db = fakeDb(outcome);
      return {
        db(name) {
          if (name === "admin") {
            return {
              command: async (doc) => {
                assert.equal(doc.connectionStatus, 1);
                return { authInfo: { authenticatedUsers: users, authenticatedUserRoles: roles }, ok: 1 };
              },
            };
          }
          assert.equal(name, PLAN.database);
          return db;
        },
        close: async () => closed.push(true),
      };
    },
  });
  return { code, stdout, stderr, connects, closed };
}

const ARGS = ["--plan", "plan.json", "--role", "gogocash_api_rw"];

test("main: every target denied prints the principal and the counts, and exits 0", async () => {
  const { code, stdout, stderr, connects, closed } = await run(ARGS);
  assert.equal(code, 0, stderr);
  assert.equal(connects.length, 1);
  assert.equal(connects[0].uri, CANARY_URI);
  assert.equal(connects[0].options.appName, "g6-negative-probe");
  assert.equal(closed.length, 1);
  assert.match(stdout, /^principal=probe_user@admin$/m);
  assert.match(
    stdout,
    new RegExp(`^role=gogocash_api_rw plan=${PLAN.digest} targets=7 denied=7 allowed=0 errors=0 verdict=PASS$`, "m"),
  );
  // Denied rows are not listed.
  assert.equal(stdout.trim().split("\n").length, 2);
});

test("main: an allowed write lists its row and exits 1 with FAIL", async () => {
  const { code, stdout } = await run(ARGS, {
    server: { outcome: (collection, op) => (collection === "sync_barrier" && op === "update" ? "allow" : 13) },
  });
  assert.equal(code, 1);
  assert.match(
    stdout,
    new RegExp(`^role=gogocash_api_rw plan=${PLAN.digest} targets=7 denied=6 allowed=1 errors=0 verdict=FAIL$`, "m"),
  );
  assert.match(stdout, /^sync_barrier update allowed -$/m);
});

test("main: an unexpected code lists its row and exits 1 with INCONCLUSIVE", async () => {
  const { code, stdout } = await run(ARGS, {
    server: { outcome: (collection) => (collection === PROBE_COLLECTION ? 11000 : 13) },
  });
  assert.equal(code, 1);
  assert.match(stdout, /verdict=INCONCLUSIVE$/m);
  assert.match(stdout, new RegExp(`^${PROBE_COLLECTION} insert error 11000$`, "m"));
});

test("main: no G6_PROBE_URI exits 3 without connecting", async () => {
  for (const env of [{}, { G6_PROBE_URI: "" }]) {
    const { code, connects, stderr } = await run(ARGS, { env });
    assert.equal(code, 3);
    assert.equal(connects.length, 0);
    assert.match(stderr, /G6_PROBE_URI/);
  }
});

test("main: an unauthenticated connection is refused with exit 4 before any write", async () => {
  const writes = [];
  const { code, stdout, stderr, closed } = await run(ARGS, {
    server: {
      users: [],
      roles: [],
      outcome: (collection, op) => {
        writes.push(`${collection}:${op}`);
        return 13;
      },
    },
  });
  assert.equal(code, 4);
  assert.deepEqual(writes, []);
  assert.equal(closed.length, 1);
  assert.match(stderr, /no authenticated user/);
  assert.doesNotMatch(stdout, /verdict=/);
});

test("main: a connection with more than one authenticated user is refused with exit 4 before any write", async () => {
  const writes = [];
  const { code, stdout, stderr, closed } = await run(ARGS, {
    server: {
      users: [
        { user: "probe_user", db: "admin" },
        { user: "other_user", db: "admin" },
      ],
      outcome: (collection, op) => {
        writes.push(`${collection}:${op}`);
        return 13;
      },
    },
  });
  assert.equal(code, 4);
  assert.deepEqual(writes, []);
  assert.equal(closed.length, 1);
  assert.match(stderr, /more than one authenticated user/);
  assert.doesNotMatch(stdout, /verdict=/);
});

test("main: an unsafe principal name is printed as (redacted), never echoed", async () => {
  // MongoDB user names may be any string, an email address included. The probe
  // applies the grants census redaction rule before it prints the principal.
  for (const user of ["probe.owner@example.invalid", "svc.gogocash.internal", "198.51.100.7", "probe\u202euser"]) {
    const { code, stdout, stderr } = await run(ARGS, { server: { users: [{ user, db: "admin" }] } });
    assert.equal(code, 0, stderr);
    assert.match(stdout, /^principal=\(redacted\)@admin$/m);
    assert.ok(!`${stdout}${stderr}`.includes(user), "the user name was echoed");
  }
  const odd = await run(ARGS, { server: { users: [{ user: "probe_user", db: "db.example.invalid" }] } });
  assert.match(odd.stdout, /^principal=probe_user@\(redacted\)$/m);
  assert.ok(!odd.stdout.includes("example.invalid"));
});

test("main: a stale or edited plan exits 4 without connecting", async () => {
  const edited = structuredClone(PLAN);
  edited.roles[1].privileges[1].actions = [...WRITER];
  const { code, connects, stderr } = await run(ARGS, { plan: edited });
  assert.equal(code, 4);
  assert.equal(connects.length, 0);
  assert.match(stderr, /digest does not match/);
});

test("main: a generator plan is accepted and its digest is the one printed", async () => {
  const writerMap = JSON.parse(
    readFileSync(new URL("./fixtures/g6-writer-map.synthetic.json", import.meta.url), "utf8"),
  );
  const plan = buildRolePlan(writerMap, { database: DB });
  assert.equal(sealed(plan).digest, plan.digest);
  const { code, stdout, stderr } = await run(ARGS, { plan });
  assert.equal(code, 0, stderr);
  assert.match(stdout, new RegExp(`^role=gogocash_api_rw plan=${plan.digest} targets=\\d+ denied=\\d+ allowed=0 errors=0 verdict=PASS$`, "m"));
});

test("main: a principal that does not hold the probed role is refused with exit 4", async () => {
  for (const roles of [[{ role: "bridge_cdc", db: "admin" }], [{ role: "gogocash_api_rw", db: DB }]]) {
    const { code, stderr } = await run(ARGS, { server: { roles } });
    assert.equal(code, 4);
    assert.match(stderr, /does not hold role gogocash_api_rw/);
  }
});

test("main: an unknown role or an unreadable plan exits 4 without connecting", async () => {
  for (const options of [{}, { plan: "{not json" }, { plan: { roles: [] } }]) {
    const argv = options.plan ? ARGS : ["--plan", "plan.json", "--role", "nobody"];
    const { code, connects } = await run(argv, options);
    assert.equal(code, 4);
    assert.equal(connects.length, 0);
  }
  const missing = await run(["--plan", "missing.json", "--role", "gogocash_api_rw"]);
  assert.equal(missing.code, 4);
  assert.doesNotMatch(missing.stderr, /missing\.json/);
});

test("main: usage errors exit 2 and never echo the arguments", async () => {
  for (const argv of [
    [],
    ["--plan", "plan.json"],
    ["--role", "gogocash_api_rw"],
    ["--plan"],
    [...ARGS, "--extra"],
    [...ARGS, "--plan", "plan.json"],
    ["--plan", "plan.json", "--role", "--role"],
    [...ARGS, `mongodb://x:${CANARY}@h`],
  ]) {
    const { code, stdout, stderr, connects } = await run(argv);
    assert.equal(code, 2, JSON.stringify(argv));
    assert.equal(connects.length, 0);
    assert.ok(!`${stdout}${stderr}`.includes(CANARY));
  }
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /G6_PROBE_URI/);
});

test("main: the URI password never appears in stdout or stderr, on any path", async () => {
  const leaky = Object.assign(new Error(`connection to ${CANARY_URI} failed`), { name: "MongoServerSelectionError" });
  const paths = [
    await run(ARGS),
    await run(ARGS, { server: { outcome: () => "allow" } }),
    await run(ARGS, { server: { users: [] } }),
    await run(ARGS, { server: { connectError: leaky } }),
    await run(ARGS, {
      server: {
        outcome: () => {
          throw leaky;
        },
      },
    }),
  ];
  for (const { stdout, stderr } of paths) {
    const all = `${stdout}${stderr}`;
    assert.ok(!all.includes(CANARY), "the password leaked");
    assert.ok(!all.includes("db.invalid"), "the host leaked");
    assert.ok(!all.includes("mongodb://"), "the URI leaked");
  }
  // A connection failure is a run failure, not a verdict.
  assert.equal(paths[3].code, 1);
  assert.match(paths[3].stderr, /could not connect/);
});
