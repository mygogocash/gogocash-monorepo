// G6 fenceable identities, end to end on an auth-enabled throwaway replica set
// (#3015, plan §2.1 G6). The suite generates the role plan from the synthetic
// writer map, applies it with the generator's own commands, creates one user per
// role and proves with the negative write probe that every write outside each
// role's map is refused with code 13, while the writes inside it succeed. It
// then reduces the server's real usersInfo and rolesInfo replies with the grants
// census, and runs both tools against a deliberately over-privileged user as the
// negative control.
//
// Outside the CI glob: it needs a mongod binary (G6_MONGOD_BIN) and starts it
// itself. Run it with
//   G6_MONGOD_BIN=<path to mongod 8.0.28> G6_REQUIRE_MONGO=1 npm run test:g6-rs0
// Everything here is synthetic; the database exists only for this run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after } from "node:test";

import { BSON } from "mongodb";

import {
  PROBE_COLLECTION,
  main as probeMain,
  probeTargets,
  probeVerdict,
  runProbes,
} from "../../g6-negative-probe.mjs";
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
