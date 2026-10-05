// G6 fenceable identities, end to end on an auth-enabled throwaway replica set
// (#3015, plan §2.1 G6). The suite generates the role plan from the synthetic
// writer map, applies it with the generator's own commands, creates one user per
// role and proves with the negative write probe that every write outside each
// role's map is refused with code 13, while the writes inside it succeed. It
// then reduces the server's real usersInfo and rolesInfo replies with the grants
// census, and runs both tools against a deliberately over-privileged user as the
// negative control. The last two tests run the real ops-run steps as the ops
// identities: (e) the DML steps and their pre-apply dumps as gogocash_ops_rw with
// the ops-run grants, and (f) the DDL and check steps as a user holding the
// proposed, disabled gogocash_ops_ddl role.
//
// Outside the CI glob: it needs a mongod binary (G6_MONGOD_BIN) and starts it
// itself. Run it with
//   G6_MONGOD_BIN=<path to mongod 8.0.28> G6_REQUIRE_MONGO=1 npm run test:g6-rs0
// Everything here is synthetic; the database exists only for this run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

import { BSON } from "mongodb";

import {
  PROBE_COLLECTION,
  main as probeMain,
  probeTargets,
  probeVerdict,
  runProbes,
} from "../../g6-negative-probe.mjs";
import { OPS_DDL_ROLE, buildOpsDdlRolePlan } from "../../lib/g6-ops-ddl-role.mjs";
import { opsRunGrants } from "../../lib/g6-ops-grants.mjs";
import { buildRolePlan } from "../../lib/g6-roles.mjs";
import { reduceGrants, serialize } from "../../mongo-auth-census.mjs";
import { applyRolePlan, g6Rs0Test, startAuthRs0 } from "./g6-auth-harness.mjs";

const DATABASE = "g6_rs0";
const BREAKGLASS = "g6_breakglass@admin";
const SEEDED = ["users", "offers", "rate_limit_hits", "usermycashbacks", "sync_barrier"];
const writerMap = () =>
  JSON.parse(readFileSync(new URL("../fixtures/g6-writer-map.synthetic.json", import.meta.url), "utf8"));
const planOf = () => buildRolePlan(writerMap(), { database: DATABASE });

let started;
/** One mongod for the whole file, started by the first test that needs it. */
const rs0 = () => (started ??= startAuthRs0({ mongodBin: process.env.G6_MONGOD_BIN }));
after(async () => {
  if (started) await started.then((env) => env.stop(), () => {});
});

/** Role name → authenticated client of the user created for it in (b). */
const principals = new Map();

const isUnauthorized = (error) => {
  assert.equal(error?.code, 13, `expected code 13, got ${error?.code}`);
  return true;
};

/**
 * The two replies the founder's census reads, from the live server. With
 * `promoteValues: false` numbers keep their BSON types, as an Extended JSON
 * export of the raw reply does, so `ok` stays the server's double.
 */
async function grantReplies(admin, options = {}) {
  const adminDb = admin.db("admin");
  return {
    usersInfo: await adminDb.command({ usersInfo: { forAllDBs: true } }, options),
    rolesInfo: await adminDb.command({ rolesInfo: 1, showPrivileges: true, showBuiltinRoles: true }, options),
  };
}

/** Runs the probe CLI through main() on an already authenticated client. */
async function runProbeCli(client, plan, role) {
  let stdout = "";
  let stderr = "";
  const code = await probeMain({
    argv: ["--plan", "plan.json", "--role", role],
    // main() requires the variable; the client below is already connected.
    env: { G6_PROBE_URI: "unused-by-the-injected-connect" },
    out: (text) => (stdout += text),
    err: (text) => (stderr += `${text}\n`),
    readFile: () => JSON.stringify(plan),
    // main() closes what connect returns; the suite closes the real client.
    connect: async () => ({ db: (name) => client.db(name), close: async () => {} }),
  });
  return { code, stdout, stderr };
}

g6Rs0Test("(a) negative control: an unauthenticated insert is refused with code 13 on mongod 8.0", async (t) => {
  const env = await rs0();
  const { version } = await env.admin.db("admin").command({ buildInfo: 1 });
  assert.match(version, /^8\.0\./);
  t.diagnostic(`mongod buildInfo.version ${version}`);

  const anonymous = await env.connectAnonymous();
  await assert.rejects(anonymous.db(DATABASE).collection("users").insertOne({ synthetic: true }), isUnauthorized);
  // The probe refuses to run without an authenticated principal.
  const refused = await runProbeCli(anonymous, planOf(), "gogocash_api_rw");
  assert.equal(refused.code, 4);
  assert.match(refused.stderr, /no authenticated user/);
});

g6Rs0Test("(b) every generated role is refused every write outside its map, with code 13", async (t) => {
  const env = await rs0();
  const plan = planOf();
  const db = env.admin.db(DATABASE);
  for (const name of SEEDED) await db.collection(name).insertOne({ synthetic: true, seeded: name });

  const first = await applyRolePlan(env.admin, plan);
  assert.deepEqual(
    first,
    plan.roles.map(({ role }) => ({ role, outcome: "created" })),
  );
  const definitions = async () =>
    (await env.admin.db("admin").command({ rolesInfo: 1, showPrivileges: true })).roles;
  const before = await definitions();
  assert.equal(before.length, plan.roles.length);
  const second = await applyRolePlan(env.admin, plan);
  assert.deepEqual(
    second,
    plan.roles.map(({ role }) => ({ role, outcome: "updated" })),
  );
  assert.deepEqual(await definitions(), before, "a second apply changes nothing");

  for (const { role } of plan.roles) {
    const { client } = await env.createRoleUser(role);
    principals.set(role, client);
    const results = await runProbes(client.db(DATABASE), probeTargets(plan, role));
    const notDenied = results.filter(({ outcome }) => outcome !== "denied");
    assert.equal(probeVerdict(results), "PASS", `${role}: ${JSON.stringify(notDenied)}`);
    assert.ok(results.every(({ code }) => code === 13));
    t.diagnostic(`${role} targets=${results.length} denied=${results.length} code=13`);
  }

  // The CLI path agrees, and prints names and counts only.
  const api = principals.get("gogocash_api_rw");
  const cli = await runProbeCli(api, plan, "gogocash_api_rw");
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(cli.stdout, /^principal=g6u_gogocash_api_rw_[0-9a-f]{6}@admin$/m);
  // The counts line names the digest of the plan that was probed.
  assert.match(
    cli.stdout,
    new RegExp(`^role=gogocash_api_rw plan=${plan.digest} targets=\\d+ denied=\\d+ allowed=0 errors=0 verdict=PASS$`, "m"),
  );
  assert.equal(env.leaks(`${cli.stdout}${cli.stderr}`), false);
  // Probing a role through a principal that does not hold it is refused.
  const mismatch = await runProbeCli(principals.get("ops_barrier"), plan, "gogocash_api_rw");
  assert.equal(mismatch.code, 4);

  // Positive controls: the writes inside each map succeed.
  const updated = await api
    .db(DATABASE)
    .collection("users")
    .updateOne({ seeded: "users" }, { $set: { touched: true } });
  assert.equal(updated.modifiedCount, 1);
  const barrier = await principals
    .get("ops_barrier")
    .db(DATABASE)
    .collection("sync_barrier")
    .insertOne({ synthetic: true, barrier: 1 });
  assert.ok(barrier.insertedId);

  // usermycashbacks has no writer in the map: the api user cannot add to it.
  await assert.rejects(
    api.db(DATABASE).collection("usermycashbacks").insertOne({ synthetic: true }),
    isUnauthorized,
  );
  // No probe marker landed anywhere.
  assert.equal(await db.collection(PROBE_COLLECTION).countDocuments(), 0);
});

g6Rs0Test("(c) the grants census of the live server is value-free and flags only the break-glass root", async () => {
  const env = await rs0();
  assert.ok(principals.size > 0, "(b) created the role users");
  const replies = await grantReplies(env.admin);

  const exempted = reduceGrants(replies, { exempt: [BREAKGLASS] });
  assert.equal(exempted.verdict, "PASS");
  assert.deepEqual(
    exempted.violations.filter(({ exempt }) => !exempt),
    [],
  );
  assert.equal(exempted.totals.users, principals.size + 1);

  const strict = reduceGrants(replies);
  assert.equal(strict.verdict, "FAIL");
  assert.deepEqual(strict.violations, [{ principal: BREAKGLASS, rule: "forbidden-role:root", exempt: false }]);

  // mongosh exports a reply as relaxed or canonical Extended JSON. Both, of the
  // promoted and the raw replies, give the same census bytes; in the canonical
  // raw form ok is the server's double, {"$numberDouble": "1.0"}.
  const raw = await grantReplies(env.admin, { promoteValues: false });
  assert.match(BSON.EJSON.stringify(raw, { relaxed: false }), /"ok":\{"\$numberDouble":"1\.0"\}/);
  for (const source of [replies, raw]) {
    for (const relaxed of [true, false]) {
      const exported = JSON.parse(BSON.EJSON.stringify(source, { relaxed }));
      assert.equal(
        serialize(reduceGrants(exported, { exempt: [BREAKGLASS] })),
        serialize(exempted),
        `relaxed=${relaxed}`,
      );
    }
  }

  for (const doc of [exempted, strict]) {
    const text = serialize(doc);
    for (const word of ["credentials", "mechanisms", "SCRAM", "userId", "storedKey", "serverKey"]) {
      assert.equal(text.includes(word), false, `the census output contains ${word}`);
    }
    assert.equal(env.leaks(text), false, "the census output contains a generated password");
  }
});

g6Rs0Test("(d) negative control: readWrite on the database is allowed by the probe and flagged by the census", async () => {
  const env = await rs0();
  const plan = planOf();
  const { user, client } = await env.createRoleUser("readWrite", DATABASE);

  const results = await runProbes(client.db(DATABASE), probeTargets(plan, "gogocash_api_rw"));
  assert.equal(probeVerdict(results), "FAIL");
  assert.ok(results.every(({ outcome }) => outcome === "allowed"));

  const census = reduceGrants(await grantReplies(env.admin), { exempt: [BREAKGLASS] });
  assert.equal(census.verdict, "FAIL");
  assert.deepEqual(
    census.violations.filter(({ exempt }) => !exempt),
    [{ principal: `${user}@admin`, rule: "forbidden-role:readWrite", exempt: false }],
  );
});

/** The ops-run modules the last two tests drive, loaded through Node type stripping as the ops-run tier runs them. */
async function opsRun() {
  const src = new URL("../../../../apps/ops-run/src/", import.meta.url);
  const [commands, dump, steps, target] = await Promise.all(
    ["commands.ts", "pre-apply-dump.ts", "steps/index.ts", "target.ts"].map((file) => import(new URL(file, src).href)),
  );
  return { ...commands, ...dump, ...steps, ...target };
}

/**
 * An ops-run OpsDb over an already authenticated client, with the handles
 * connectMongo (apps/ops-run/src/target.ts) builds: the target database, admin,
 * local, config, and a `listed:<name>` database only once listedDatabaseName
 * accepts the name. The caller wraps it in createCommandGuard, as main() does.
 */
function opsDbOf(client, { listedDatabaseName }) {
  const handles = {
    target: client.db(DATABASE),
    admin: client.db("admin"),
    local: client.db("local"),
    config: client.db("config"),
  };
  return {
    command: async (database, doc) => {
      const listed = listedDatabaseName(database);
      if (listed !== null) return client.db(listed).command(doc);
      if (!Object.hasOwn(handles, database)) throw new Error("no database handle by that name");
      return handles[database].command(doc);
    },
  };
}

/** apply in the guard's apply phase and back to read, as main() does around step.apply. */
async function applyPhase(guard, step, ctx, plan) {
  guard.setPhase("apply");
  try {
    await step.apply(ctx, plan);
  } finally {
    guard.setPhase("read");
  }
}

g6Rs0Test("(e) gogocash_ops_rw with the ops-run grants runs the real DML steps and their pre-apply dumps with no code 13, and is refused every other write", async (t) => {
  const env = await rs0();
  const ops = await opsRun();
  const plan = buildRolePlan(writerMap(), { database: DATABASE, opsGrants: opsRunGrants() });
  // find and update on the two manifest collections, nothing else beyond listCollections.
  assert.deepEqual(plan.roles.find(({ role }) => role === "gogocash_ops_rw").privileges, [
    { resource: { db: DATABASE, collection: "" }, actions: ["listCollections"] },
    { resource: { db: DATABASE, collection: "gogosense_detection_events" }, actions: ["find", "update"] },
    { resource: { db: DATABASE, collection: "users" }, actions: ["find", "update"] },
  ]);
  // (b) applied the synthetic plan, so every role is replaced in place.
  assert.deepEqual(
    await applyRolePlan(env.admin, plan),
    plan.roles.map(({ role }) => ({ role, outcome: "updated" })),
  );

  // Synthetic documents in the shapes the two manifests match, seeded as the
  // administrator. Every observation time is recent, so no stamped deadline
  // has passed: the backfill arms no TTL deletion, and the collection needs no
  // TTL index for the step to plan, apply and verify.
  const db = env.admin.db(DATABASE);
  const day = 86_400_000;
  const now = Date.now();
  await db.collection("users").insertMany([
    { email: "e1@example.invalid", id_card: "synthetic-id-card-e1" },
    { email: "e2@example.invalid", passport: "synthetic-passport-e2" },
    { email: "e3@example.invalid", id_card: "" },
    { email: "e4@example.invalid" },
  ]);
  await db.collection("gogosense_detection_events").insertMany([
    { matched: false, package_name: "synthetic.package.e1", url: "synthetic-url-e1", observed_at: new Date(now - day) },
    { matched: true, observed_at: new Date(now - 2 * day) },
    { matched: false, notification_text: "synthetic-text-e3", createdAt: new Date(now - day), expires_at: new Date(now + 30 * day) },
    { matched: true, observed_at: new Date(now), expires_at: new Date(now + 30 * day) },
  ]);

  const { client } = await env.createRoleUser("gogocash_ops_rw");
  const inner = opsDbOf(client, ops);
  const dumpRoot = await mkdtemp(join(tmpdir(), "g6-ops-dump-"));
  await chmod(dumpRoot, 0o700);
  const expected = {
    "purge-identity-documents": {
      counts: { documents_matched: 3, documents_with_values: 2 },
      applied: { documents_purged: 3 },
      dumped: ["identity-fields:3"],
      writes: 1,
      replan: { documents_matched: 0, documents_with_values: 0 },
    },
    "backfill-gototrack-detection-retention": {
      counts: {
        documents_to_redact: 2,
        documents_to_stamp: 2,
        documents_expired_on_stamp: 0,
        documents_without_observation_time: 0,
      },
      applied: { documents_redacted: 2, documents_stamped: 2 },
      dumped: ["redaction:2", "stamp:2"],
      writes: 2,
      replan: {
        documents_to_redact: 0,
        documents_to_stamp: 0,
        documents_expired_on_stamp: 0,
        documents_without_observation_time: 0,
      },
    },
  };
  try {
    for (const [id, want] of Object.entries(expected)) {
      // The order main() runs an apply in: plan, the pre-apply dump in the
      // read phase, apply in the apply phase, then verify, the pending
      // deletions and the re-plan in the read phase again.
      const step = ops.registry.get(id);
      const guard = ops.createCommandGuard(inner);
      const ctx = { db: guard.db, database: DATABASE, mode: "apply" };
      const stepPlan = await step.plan(ctx);
      assert.deepEqual(step.counts(stepPlan), want.counts, id);
      const dump = await ops.takePreApplyDump({
        db: guard.db,
        database: DATABASE,
        parts: step.preApplyDump,
        sink: ops.createDirectoryDumpSink(dumpRoot),
        key: `g6-rs0/${id}`,
        retentionDays: 1,
        now: new Date(),
        stepId: id,
        stepVersion: step.version,
        environment: "preview",
        planDigest: "g6-rs0-synthetic",
      });
      assert.deepEqual(
        dump.parts.map(({ name, documents }) => `${name}:${documents}`),
        want.dumped,
        id,
      );
      assert.equal(guard.sent.writes, 0, `${id}: the plan and the dump write nothing`);
      await applyPhase(guard, step, ctx, stepPlan);
      assert.equal(guard.sent.writes, want.writes, id);
      assert.deepEqual(await step.verify(ctx, stepPlan), { ok: true, reasons: [] }, id);
      assert.deepEqual(step.appliedCounts(stepPlan), want.applied, id);
      if (step.pendingDeletions) assert.equal(await step.pendingDeletions(ctx, stepPlan), 0, id);
      assert.deepEqual(step.counts(await step.plan(ctx)), want.replan, id);
      t.diagnostic(`${id} as gogocash_ops_rw: reads=${guard.sent.reads} writes=${guard.sent.writes} dump=${want.dumped.join(",")}`);
    }
    // takePreApplyDump created every directory under the prefix as 0700.
    assert.equal((await stat(join(dumpRoot, "g6-rs0"))).mode & 0o777, 0o700);
  } finally {
    await rm(dumpRoot, { recursive: true, force: true });
  }
  assert.equal(await db.collection("users").countDocuments({ $or: [{ id_card: { $exists: true } }, { passport: { $exists: true } }] }), 0);
  assert.equal(await db.collection("gogosense_detection_events").countDocuments({ expires_at: { $exists: false } }), 0);

  // Every other write is refused with code 13.
  const target = client.db(DATABASE);
  await assert.rejects(target.collection("users").insertOne({ synthetic: true }), isUnauthorized);
  await assert.rejects(target.collection("users").deleteOne({ email: "e4@example.invalid" }), isUnauthorized);
  await assert.rejects(
    target.collection("offers").updateOne({ seeded: "offers" }, { $set: { touched: true } }),
    isUnauthorized,
  );
  const targets = probeTargets(plan, "gogocash_ops_rw");
  for (const collection of ["users", "gogosense_detection_events"]) {
    assert.ok(!targets.some((entry) => entry.collection === collection && entry.op === "update"), collection);
    assert.ok(targets.some((entry) => entry.collection === collection && entry.op === "delete"), collection);
  }
  // (d)'s readWrite control may have left a marker; this probe adds none.
  const markers = await db.collection(PROBE_COLLECTION).countDocuments();
  const results = await runProbes(target, targets);
  assert.equal(probeVerdict(results), "PASS", JSON.stringify(results.filter(({ outcome }) => outcome !== "denied")));
  assert.equal(await db.collection(PROBE_COLLECTION).countDocuments(), markers);
  t.diagnostic(`gogocash_ops_rw targets=${results.length} denied=${results.length} code=13`);
});

g6Rs0Test("(f) mongod 8.0 accepts the proposed gogocash_ops_ddl privileges; a user holding them runs the ops-run DDL and check steps and is refused DML on users with code 13", async (t) => {
  const env = await rs0();
  const ops = await opsRun();
  const ddl = buildOpsDdlRolePlan({ database: DATABASE });
  assert.equal(ddl.enabled, false);
  const [definition] = ddl.roles;
  // The module emits no command for a disabled role; the suite builds the
  // createRole a founder would send after approving it. The server refuses an
  // unknown action name, so its acceptance proves every name on this version.
  const adminDb = env.admin.db("admin");
  await adminDb.command({ createRole: definition.role, privileges: structuredClone(definition.privileges), roles: [] });
  const {
    roles: [stored],
  } = await adminDb.command({ rolesInfo: { role: OPS_DDL_ROLE, db: "admin" }, showPrivileges: true });
  const normalize = (privileges) =>
    privileges
      .map(({ resource, actions }) => JSON.stringify({ resource, actions: [...actions].sort() }))
      .sort();
  assert.deepEqual(normalize(stored.privileges), normalize(definition.privileges));
  assert.deepEqual(stored.roles, []);

  const { client } = await env.createRoleUser(OPS_DDL_ROLE);
  const admin = client.db("admin");
  const parameters = await admin.command({ getClusterParameter: "changeStreamOptions" });
  assert.equal(parameters.ok, 1);
  assert.equal((await admin.command({ replSetGetStatus: 1 })).members.length, 1);
  const collMod = await client
    .db(DATABASE)
    .command({ collMod: "offers", changeStreamPreAndPostImages: { enabled: true } });
  assert.equal(collMod.ok, 1);

  const users = client.db(DATABASE).collection("users");
  await assert.rejects(users.insertOne({ synthetic: true }), isUnauthorized);
  await assert.rejects(users.updateOne({ email: "e4@example.invalid" }, { $set: { touched: true } }), isUnauthorized);
  await assert.rejects(users.deleteOne({ email: "e4@example.invalid" }), isUnauthorized);
  await assert.rejects(users.findOne({}, { projection: { _id: 1 } }), isUnauthorized);

  // The real DDL and check steps, through the command guard, as main() runs them.
  const guard = ops.createCommandGuard(opsDbOf(client, ops));
  const ctx = { db: guard.db, database: DATABASE, mode: "apply" };
  const check = (id, postApply) => ops.registry.get(id).plan({ ...ctx, postApply });
  const before = await check("images-coverage", false);
  assert.equal(before.target_listed, true);
  assert.equal((await check("oplog-window", false)).replica_set_members, 1);
  for (const id of ["oplog-retention", "images-on"]) {
    const step = ops.registry.get(id);
    const stepPlan = await step.plan(ctx);
    await applyPhase(guard, step, ctx, stepPlan);
    assert.deepEqual(await step.verify(ctx, stepPlan), { ok: true, reasons: [] }, id);
  }
  const coverage = ops.registry.get("images-coverage");
  assert.deepEqual(coverage.evaluate(await check("images-coverage", false)).reasons, []);
  const window = ops.registry.get("oplog-window");
  assert.equal(window.evaluate(await check("oplog-window", true)).ok, true, "the G5 config verdict after oplog-retention");
  const imagesOff = ops.registry.get("images-off");
  const offPlan = await imagesOff.plan(ctx);
  await applyPhase(guard, imagesOff, ctx, offPlan);
  assert.deepEqual(await imagesOff.verify(ctx, offPlan), { ok: true, reasons: [] });
  t.diagnostic(`${OPS_DDL_ROLE}: reads=${guard.sent.reads} writes=${guard.sent.writes}; DML on users denied with code 13`);
});
