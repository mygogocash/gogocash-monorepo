// Contract for the G6 role generator (#3015): lib/g6-roles.mjs and the
// g6-roles.mjs CLI.
//
// The generator turns a writer map into least-privilege MongoDB role
// definitions and a mongosh script that applies them idempotently. Its hard
// rules: it defines roles only (never a login identity or a credential), no
// role reaches the cluster or anyResource, the only database-wide privileges
// are listCollections for the application roles and the change stream of
// bridge_cdc, and the same map always gives the same bytes and digest. Every
// map here is synthetic or comes from the committed code contracts; nothing
// touches a real database, the network or Railway.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import vm from "node:vm";

import { main } from "../g6-roles.mjs";
import {
  DML_ACTIONS,
  G6_PLAN_SCHEMA,
  G6_WRITER_MAP_SCHEMA,
  G6RoleError,
  READER_ACTIONS,
  ROLE_BY_CONSUMER,
  WRITER_ACTIONS,
  assertDatabase,
  buildRolePlan,
  renderMongoshScript,
  roleCommands,
  writerMapFromContracts,
} from "../lib/g6-roles.mjs";
import { opsRunGrants } from "../lib/g6-ops-grants.mjs";
import { loadCodeContracts } from "../lib/writer-map.mjs";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/g6-writer-map.synthetic.json", import.meta.url),
);
const CLI = fileURLToPath(new URL("../g6-roles.mjs", import.meta.url));
const DB = "g6db";

const synthetic = () => JSON.parse(readFileSync(FIXTURE, "utf8"));
const planFor = (map = synthetic(), database = DB) =>
  buildRolePlan(map, { database });
/** The plan the CLI prints: the map plus the committed ops-run grants. */
const cliPlanFor = (map = synthetic(), database = DB) =>
  buildRolePlan(map, { database, opsGrants: opsRunGrants() });
const roleOf = (plan, name) => {
  const role = plan.roles.find((r) => r.role === name);
  assert.ok(role, `no role ${name} in the plan`);
  return role;
};
const privilege = (collection, actions, db = DB) => ({
  resource: { db, collection },
  actions: [...actions],
});
const LIST_COLLECTIONS = privilege("", ["listCollections"]);
const ALWAYS = [
  "bridge_cdc",
  "bridge_reverse",
  "gogocash_api_rw",
  "gogocash_ops_rw",
  "gogocash_worker_rw",
  "ops_barrier",
];
// Strings that belong to login identities and credentials. Neither the plan
// nor the script may contain any of them.
const FORBIDDEN = [
  "createUser",
  "dropUser",
  "grantRolesToUser",
  "pwd",
  "password",
  "mongodb://",
  "mongodb+srv://",
];

test("the constants are the fixed contract slice C imports", () => {
  assert.equal(G6_PLAN_SCHEMA, "g6-roles/v1");
  assert.equal(G6_WRITER_MAP_SCHEMA, "g6-writer-map/v1");
  assert.deepEqual(ROLE_BY_CONSUMER, {
    api: "gogocash_api_rw",
    worker: "gogocash_worker_rw",
    ops: "gogocash_ops_rw",
    bridge_reverse: "bridge_reverse",
    ext_mcb: "ext_mcb_writer",
  });
  for (const list of [ROLE_BY_CONSUMER, WRITER_ACTIONS, DML_ACTIONS]) {
    assert.ok(Object.isFrozen(list));
  }
  assert.ok(Object.isFrozen(READER_ACTIONS));
  for (const list of [WRITER_ACTIONS, DML_ACTIONS, READER_ACTIONS]) {
    assert.deepEqual([...list], [...list].sort());
  }
});

test("1. gogocash_api_rw holds listCollections, writer actions on what it writes, reader actions on what it reads, nothing else", () => {
  const api = roleOf(planFor(), "gogocash_api_rw");
  assert.deepEqual(api, {
    role: "gogocash_api_rw",
    db: "admin",
    privileges: [
      LIST_COLLECTIONS,
      privilege("offers", READER_ACTIONS),
      privilege("rate_limit_hits", WRITER_ACTIONS),
      privilege("users", WRITER_ACTIONS),
    ],
    roles: [],
  });
  assert.ok(
    !api.privileges.some((p) => p.resource.collection === "usermycashbacks"),
  );
});

test("2. gogocash_worker_rw writes users and offers and holds nothing on rate_limit_hits", () => {
  const worker = roleOf(planFor(), "gogocash_worker_rw");
  assert.deepEqual(worker.privileges, [
    LIST_COLLECTIONS,
    privilege("offers", WRITER_ACTIONS),
    privilege("users", WRITER_ACTIONS),
  ]);
  assert.deepEqual(worker.roles, []);
});

test("3. no role reaches the cluster or anyResource, and database-wide privileges are only listCollections or the bridge_cdc change stream", () => {
  for (const map of [
    synthetic(),
    writerMapFromContracts(loadCodeContracts()),
  ]) {
    const plan = planFor(map);
    assert.deepEqual(
      plan.roles.map((r) => r.role),
      ALWAYS,
    );
    let databaseWide = 0;
    for (const role of plan.roles) {
      assert.equal(role.db, "admin");
      assert.deepEqual(role.roles, [], `${role.role} inherits no role`);
      for (const { resource, actions } of role.privileges) {
        assert.deepEqual(Object.keys(resource), ["db", "collection"]);
        assert.ok(!("cluster" in resource) && !("anyResource" in resource));
        assert.ok(actions.length > 0, `${role.role} holds an empty privilege`);
        if (resource.db === "local") {
          assert.equal(role.role, "bridge_cdc");
          assert.deepEqual(resource, { db: "local", collection: "oplog.rs" });
          continue;
        }
        assert.equal(resource.db, DB);
        if (resource.collection !== "") continue;
        databaseWide += 1;
        assert.deepEqual(
          actions,
          role.role === "bridge_cdc"
            ? ["changeStream", "find"]
            : ["listCollections"],
          `${role.role} holds a database-wide action beyond its fixed one`,
        );
        assert.ok(
          [
            "bridge_cdc",
            "gogocash_api_rw",
            "gogocash_ops_rw",
            "gogocash_worker_rw",
          ].includes(role.role),
          `${role.role} holds a database-wide privilege`,
        );
      }
    }
    assert.equal(databaseWide, 4);
  }
});

test("4. bridge_cdc and ops_barrier are exact; bridge_reverse and gogocash_ops_rw hold only their fixed or empty privileges", () => {
  const plan = planFor();
  assert.deepEqual(roleOf(plan, "bridge_cdc"), {
    role: "bridge_cdc",
    db: "admin",
    privileges: [
      privilege("", ["changeStream", "find"]),
      privilege("oplog.rs", ["find"], "local"),
    ],
    roles: [],
  });
  assert.deepEqual(roleOf(plan, "ops_barrier"), {
    role: "ops_barrier",
    db: "admin",
    privileges: [privilege("sync_barrier", ["insert"])],
    roles: [],
  });
  assert.deepEqual(roleOf(plan, "bridge_reverse").privileges, []);
  assert.deepEqual(roleOf(plan, "gogocash_ops_rw").privileges, [
    LIST_COLLECTIONS,
  ]);
  // Sorted by resource.db first: a database after "local" puts the oplog first.
  assert.deepEqual(
    roleOf(planFor(synthetic(), "zz"), "bridge_cdc").privileges,
    [
      privilege("oplog.rs", ["find"], "local"),
      privilege("", ["changeStream", "find"], "zz"),
    ],
  );
});

test("4b. ops and bridge_reverse get DML actions on the collections they write, and readers get reader actions", () => {
  const map = synthetic();
  map.collections.withdraws = {
    writers: ["ops", "bridge_reverse"],
    readers: ["worker"],
  };
  const plan = planFor(map);
  assert.deepEqual(roleOf(plan, "gogocash_ops_rw").privileges, [
    LIST_COLLECTIONS,
    privilege("withdraws", DML_ACTIONS),
  ]);
  assert.deepEqual(roleOf(plan, "bridge_reverse").privileges, [
    privilege("withdraws", DML_ACTIONS),
  ]);
  assert.deepEqual(
    roleOf(plan, "gogocash_worker_rw").privileges.at(-1),
    privilege("withdraws", READER_ACTIONS),
  );
  // A writer listed as a reader too holds the union, once.
  map.collections.withdraws = { writers: ["ops"], readers: ["ops"] };
  assert.deepEqual(roleOf(planFor(map), "gogocash_ops_rw").privileges, [
    LIST_COLLECTIONS,
    privilege("withdraws", [
      "find",
      "insert",
      "listIndexes",
      "remove",
      "update",
    ]),
  ]);
});

test("5. ext_mcb_writer is absent until a collection lists ext_mcb, then holds DML actions there", () => {
  assert.ok(!planFor().roles.some((r) => r.role === "ext_mcb_writer"));
  const map = synthetic();
  map.collections.x = { writers: ["ext_mcb"] };
  const plan = planFor(map);
  assert.deepEqual(
    plan.roles.map((r) => r.role),
    [...ALWAYS.slice(0, 2), "ext_mcb_writer", ...ALWAYS.slice(2)],
  );
  assert.deepEqual(roleOf(plan, "ext_mcb_writer"), {
    role: "ext_mcb_writer",
    db: "admin",
    privileges: [privilege("x", DML_ACTIONS)],
    roles: [],
  });
});

test("6. the plan is deterministic, deep-frozen and digested", () => {
  const plan = planFor();
  const map = synthetic();
  const shuffled = {
    collections: Object.fromEntries(
      Object.entries(map.collections)
        .reverse()
        .map(([name, entry]) => [
          name,
          Object.fromEntries(
            Object.entries(entry)
              .reverse()
              .map(([key, list]) => [key, [...list].reverse()]),
          ),
        ]),
    ),
    schema: map.schema,
  };
  const again = planFor(shuffled);
  assert.equal(JSON.stringify(again), JSON.stringify(plan));
  assert.equal(JSON.stringify(again, null, 2), JSON.stringify(plan, null, 2));
  assert.equal(again.digest, plan.digest);
  assert.match(plan.digest, /^[0-9a-f]{16}$/);
  assert.deepEqual(Object.keys(plan), [
    "schema",
    "database",
    "roles",
    "digest",
  ]);
  assert.equal(plan.schema, G6_PLAN_SCHEMA);
  assert.equal(plan.database, DB);
  const { schema, database, roles } = plan;
  assert.equal(
    plan.digest,
    createHash("sha256")
      .update(JSON.stringify({ schema, database, roles }))
      .digest("hex")
      .slice(0, 16),
  );

  map.collections.newcomers = { writers: ["api"] };
  assert.notEqual(planFor(map).digest, plan.digest);
  assert.notEqual(planFor(synthetic(), "g6db2").digest, plan.digest);

  for (const frozen of [
    plan,
    plan.roles,
    plan.roles[0],
    plan.roles[0].privileges,
    plan.roles[0].privileges[0],
    plan.roles[0].privileges[0].resource,
    plan.roles[0].privileges[0].actions,
    plan.roles[0].roles,
  ]) {
    assert.ok(Object.isFrozen(frozen));
  }
});

test("7. the interim map from the code contracts lists every contract with writers api and worker", () => {
  const contracts = loadCodeContracts();
  const map = writerMapFromContracts(contracts);
  assert.equal(map.schema, G6_WRITER_MAP_SCHEMA);
  assert.equal(map.basis, "reachable-from-code-refs");
  const names = Object.keys(map.collections);
  assert.equal(names.length, contracts.length);
  assert.deepEqual(
    names,
    contracts.map((c) => c.namespace.collection),
  );
  for (const name of names) {
    assert.deepEqual(map.collections[name], {
      writers: ["api", "worker"],
      readers: [],
    });
  }
  assert.deepEqual(writerMapFromContracts(), map);

  // Hyphenated names (pdpa-consent, data-export-request) pass validation.
  const plan = planFor(map);
  for (const role of ["gogocash_api_rw", "gogocash_worker_rw"]) {
    const { privileges } = roleOf(plan, role);
    assert.equal(privileges.length, contracts.length + 1);
    assert.deepEqual(privileges[0], LIST_COLLECTIONS);
    for (const p of privileges.slice(1)) {
      assert.deepEqual(p.actions, [...WRITER_ACTIONS]);
    }
  }
});

test("8. each validation rule throws its own code and never echoes the value", () => {
  const CANARY = "canary-zq81";
  const withCollections = (collections) => ({
    schema: G6_WRITER_MAP_SCHEMA,
    collections,
  });
  const cases = [
    ["G6_WRITER_MAP_SCHEMA", { ...synthetic(), schema: "g6-writer-map/v2" }],
    ["G6_WRITER_MAP_SCHEMA", { collections: synthetic().collections }],
    ["G6_WRITER_MAP_SCHEMA", null],
    ["G6_WRITER_MAP_SCHEMA", [CANARY]],
    ["G6_WRITER_MAP_SCHEMA", withCollections([CANARY])],
    ["G6_WRITER_MAP_SCHEMA", withCollections({ users: { writers: CANARY } })],
    ["G6_WRITER_MAP_SCHEMA", withCollections({ users: { writer: ["api"] } })],
    ["G6_WRITER_MAP_SCHEMA", { ...synthetic(), [CANARY]: true }],
    ["G6_UNKNOWN_CONSUMER", withCollections({ users: { writers: [CANARY] } })],
    [
      "G6_UNKNOWN_CONSUMER",
      withCollections({ users: { writers: [], readers: ["bridge_cdc"] } }),
    ],
    [
      "G6_UNKNOWN_CONSUMER",
      withCollections({ users: { writers: ["__proto__"] } }),
    ],
    [
      "G6_COLLECTION_INVALID",
      withCollections({ "system.users": { writers: [] } }),
    ],
    [
      "G6_COLLECTION_INVALID",
      withCollections({ [`${CANARY}$`]: { writers: [] } }),
    ],
    ["G6_COLLECTION_INVALID", withCollections({ "": { writers: [] } })],
    ["G6_COLLECTION_INVALID", withCollections({ ".hidden": { writers: [] } })],
    [
      "G6_COLLECTION_INVALID",
      withCollections({ [`a ${CANARY}`]: { writers: [] } }),
    ],
    [
      "G6_COLLECTION_INVALID",
      withCollections({ ["a".repeat(121)]: { writers: [] } }),
    ],
    [
      "G6_COLLECTION_RESERVED",
      withCollections({ sync_barrier: { writers: ["api"] } }),
    ],
  ];
  for (const [code, map] of cases) {
    assert.throws(
      () => planFor(map),
      (error) => {
        assert.ok(error instanceof G6RoleError, `${code}: not a G6RoleError`);
        assert.equal(error.code, code);
        assert.ok(error.message.startsWith(`${code}: `));
        assert.ok(!error.message.includes(CANARY), `${code} echoed its value`);
        return true;
      },
    );
  }
  for (const database of [
    undefined,
    "",
    "admin",
    "local",
    "config",
    "a.b",
    `${CANARY}/x`,
    "d".repeat(64),
    42,
  ]) {
    assert.throws(
      () => buildRolePlan(synthetic(), { database }),
      (error) => {
        assert.ok(error instanceof G6RoleError);
        assert.equal(error.code, "G6_DATABASE_INVALID");
        assert.ok(!error.message.includes(CANARY));
        return true;
      },
    );
  }
  assert.throws(() => buildRolePlan(synthetic()), {
    code: "G6_DATABASE_INVALID",
  });
  // Boundaries that are valid.
  planFor(withCollections({ ["a".repeat(120)]: { writers: ["api"] } }));
  planFor(synthetic(), "d".repeat(63));
});

/**
 * A fake mongosh `db`: the admin database's runCommand records each command (as
 * a main-realm copy) and answers like a server holding `existing` roles.
 */
function fakeServer({ databases = [DB, "admin"], existing = [], fail } = {}) {
  const roles = new Set(existing);
  const calls = [];
  const printed = [];
  const admin = {
    runCommand(command) {
      const copy = JSON.parse(JSON.stringify(command));
      calls.push(copy);
      const name = Object.keys(copy)[0];
      if (fail?.command === name) return fail.reply(copy);
      switch (name) {
        case "listDatabases":
          return { ok: 1, databases: databases.map((d) => ({ name: d })) };
        case "rolesInfo":
          return {
            ok: 1,
            roles: roles.has(copy.rolesInfo.role)
              ? [{ role: copy.rolesInfo.role, db: "admin" }]
              : [],
          };
        case "createRole":
          roles.add(copy.createRole);
          return { ok: 1 };
        case "updateRole":
          return { ok: 1 };
        default:
          return { ok: 0, code: 59 };
      }
    },
  };
  const context = vm.createContext({
    db: {
      getSiblingDB(name) {
        assert.equal(name, "admin");
        return admin;
      },
    },
    print: (...parts) => printed.push(parts.join(" ")),
  });
  return {
    calls,
    printed,
    roles,
    run(script) {
      calls.length = 0;
      printed.length = 0;
      vm.runInContext(script, context);
    },
  };
}
const writes = (calls) =>
  calls.filter((c) => "createRole" in c || "updateRole" in c);

test("9. the mongosh script creates on an empty server, updates on a second run and refuses a database the server lacks", () => {
  const plan = planFor();
  const script = renderMongoshScript(plan);
  const names = plan.roles.map((r) => r.role);
  assert.match(script.split("\n")[0], /^\/\/ /);
  assert.ok(script.split("\n")[0].includes(plan.digest));

  const server = fakeServer();
  server.run(script);
  assert.deepEqual(server.calls[0], { listDatabases: 1, nameOnly: true });
  assert.deepEqual(
    server.calls.filter((c) => "rolesInfo" in c),
    names.map((role) => ({ rolesInfo: { role, db: "admin" } })),
  );
  const created = writes(server.calls);
  assert.deepEqual(created, roleCommands(plan, new Set()));
  assert.ok(created.every((c) => "createRole" in c));
  assert.deepEqual(
    created.map((c) => c.createRole),
    names,
  );
  assert.deepEqual(
    server.printed,
    names.map((role) => `${role} created`),
  );
  assert.deepEqual(
    new Set(server.calls.map((c) => Object.keys(c)[0])),
    new Set(["listDatabases", "rolesInfo", "createRole"]),
  );

  server.run(script);
  const updated = writes(server.calls);
  assert.deepEqual(updated, roleCommands(plan, new Set(names)));
  assert.ok(updated.every((c) => "updateRole" in c));
  assert.deepEqual(
    updated.map((c) => c.privileges),
    created.map((c) => c.privileges),
  );
  assert.deepEqual(
    server.printed,
    names.map((role) => `${role} updated`),
  );

  // A mix: only the roles the server holds are updated.
  const partial = fakeServer({ existing: ["bridge_cdc", "ops_barrier"] });
  partial.run(script);
  assert.deepEqual(
    writes(partial.calls),
    roleCommands(plan, new Set(["bridge_cdc", "ops_barrier"])),
  );

  const elsewhere = fakeServer({ databases: ["admin", "gogocash"] });
  assert.throws(() => elsewhere.run(script), /listDatabases/);
  assert.deepEqual(elsewhere.calls, [{ listDatabases: 1, nameOnly: true }]);
});

test("9b. roleCommands builds exactly createRole or updateRole docs with no inherited roles", () => {
  const plan = planFor();
  const commands = roleCommands(plan, new Set(["gogocash_api_rw"]));
  assert.equal(plan.roles.length, ALWAYS.length);
  assert.equal(commands.length, plan.roles.length);
  for (const [index, role] of plan.roles.entries()) {
    const verb = role.role === "gogocash_api_rw" ? "updateRole" : "createRole";
    assert.deepEqual(commands[index], {
      [verb]: role.role,
      privileges: role.privileges,
      roles: [],
    });
    assert.deepEqual(Object.keys(commands[index]), [
      verb,
      "privileges",
      "roles",
    ]);
    // The docs are the caller's to send: not the frozen plan objects.
    assert.ok(!Object.isFrozen(commands[index].privileges));
  }
});

test("9c. a failed command stops the script with the role name and code only", () => {
  const plan = planFor();
  const script = renderMongoshScript(plan);
  const CANARY = "canary-errmsg-77";
  const replied = fakeServer({
    fail: {
      command: "createRole",
      reply: () => ({
        ok: 0,
        code: 13,
        codeName: "Unauthorized",
        errmsg: CANARY,
      }),
    },
  });
  assert.throws(
    () => replied.run(script),
    (error) => {
      assert.match(String(error.message), /bridge_cdc/);
      assert.match(String(error.message), /\b13\b/);
      assert.ok(!String(error.message).includes(CANARY));
      return true;
    },
  );
  assert.equal(writes(replied.calls).length, 1);
  assert.deepEqual(replied.printed, []);

  // mongosh throws a MongoServerError instead of returning ok: 0.
  const thrown = fakeServer({
    fail: {
      command: "rolesInfo",
      reply: () => {
        throw Object.assign(new Error(CANARY), { code: 11000 });
      },
    },
  });
  assert.throws(
    () => thrown.run(script),
    (error) => {
      assert.match(String(error.message), /bridge_cdc/);
      assert.match(String(error.message), /\b11000\b/);
      assert.ok(!String(error.message).includes(CANARY));
      return true;
    },
  );
  assert.equal(writes(thrown.calls).length, 0);
});

test("9d. a plan that is not the generator's output is refused before rendering", () => {
  const plan = planFor();
  const tampered = JSON.parse(JSON.stringify(plan));
  tampered.roles[0].privileges.push({
    resource: { db: DB, collection: "users" },
    actions: ["insert"],
  });
  for (const bad of [
    tampered,
    { ...plan, schema: "g6-roles/v0" },
    { ...plan, database: "admin" },
    { ...plan, digest: "0".repeat(16) },
    null,
  ]) {
    assert.throws(() => renderMongoshScript(bad), { code: "G6_PLAN_INVALID" });
    assert.throws(() => roleCommands(bad, new Set()), {
      code: "G6_PLAN_INVALID",
    });
  }
  // A plan read back from its own JSON output is accepted.
  const reread = JSON.parse(JSON.stringify(plan, null, 2));
  assert.equal(renderMongoshScript(reread), renderMongoshScript(plan));
});

test("10. neither the plan nor the script holds a login identity, a credential or a URI", () => {
  const map = synthetic();
  map.collections.x = { writers: ["ext_mcb"] };
  for (const plan of [planFor(), planFor(map)]) {
    const json = JSON.stringify(plan, null, 2);
    const script = renderMongoshScript(plan);
    // Not vacuous: the plan has roles and the script applies them.
    assert.ok(plan.roles.length >= ALWAYS.length);
    assert.ok(script.includes("createRole") && script.includes("updateRole"));
    assert.ok(script.includes(plan.digest));
    for (const word of FORBIDDEN) {
      assert.ok(!json.includes(word), `the plan contains ${word}`);
      assert.ok(!script.includes(word), `the script contains ${word}`);
    }
    assert.ok(!/\bdrop/i.test(script.replace(/dropIndex/g, "")));
  }
});

/** Runs main with captured streams and an in-memory file system. */
async function cli(argv, files = {}) {
  let stdout = "";
  let stderr = "";
  const code = await main({
    argv,
    out: (text) => {
      stdout += text;
    },
    err: (text) => {
      stderr += `${text}\n`;
    },
    readFile: (path) => {
      if (Object.hasOwn(files, path)) return files[path];
      if (path === FIXTURE) return readFileSync(FIXTURE, "utf8");
      throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
    },
  });
  return { code, stdout, stderr };
}

test("11. CLI: usage errors exit 2, plan and mongosh formats print the library output", async () => {
  for (const argv of [
    [],
    ["--writer-map", FIXTURE],
    ["--database"],
    ["--database", DB, "--format", "xml"],
    ["--database", DB, "--format"],
    ["--database", DB, "--canary-flag-91"],
    ["--database", DB, "--database", DB],
    ["--database", DB, "stray"],
  ]) {
    const run = await cli(argv);
    assert.equal(run.code, 2, argv.join(" "));
    assert.equal(run.stdout, "");
    assert.ok(!run.stderr.includes("canary-flag-91"));
  }

  const plan = cliPlanFor();
  const asPlan = await cli(["--database", DB, "--writer-map", FIXTURE]);
  assert.equal(asPlan.code, 0);
  assert.equal(asPlan.stdout, `${JSON.stringify(plan, null, 2)}\n`);
  assert.ok(asPlan.stderr.includes(plan.digest));
  assert.equal(
    asPlan.stderr,
    `g6-roles: ${plan.roles.length} roles over 4 collections, ${opsRunGrants().length} ops-run grants, digest ${plan.digest}\n`,
  );

  const asScript = await cli([
    "--format",
    "mongosh",
    "--writer-map",
    FIXTURE,
    "--database",
    DB,
  ]);
  assert.equal(asScript.code, 0);
  assert.equal(asScript.stdout, renderMongoshScript(plan));

  const fromCode = await cli(["--database", DB]);
  assert.equal(fromCode.code, 0);
  assert.equal(
    fromCode.stdout,
    `${JSON.stringify(cliPlanFor(writerMapFromContracts()), null, 2)}\n`,
  );

  const help = await cli(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--database/);
});

test("11b. CLI: invalid input exits 1 and never echoes what it read", async () => {
  const CANARY = "canary-map-5150";
  const inputs = {
    "/tmp/truncated.json": `{"schema":"g6-writer-map/v1","collections":{"${CANARY}":`,
    "/tmp/consumer.json": JSON.stringify({
      schema: G6_WRITER_MAP_SCHEMA,
      collections: { users: { writers: [CANARY] } },
    }),
    "/tmp/collection.json": JSON.stringify({
      schema: G6_WRITER_MAP_SCHEMA,
      collections: { [`${CANARY} x`]: { writers: [] } },
    }),
  };
  for (const path of Object.keys(inputs)) {
    const run = await cli(["--database", DB, "--writer-map", path], inputs);
    assert.equal(run.code, 1, path);
    assert.equal(run.stdout, "");
    assert.ok(run.stderr.length > 0);
    assert.ok(!run.stderr.includes(CANARY), `${path} echoed its content`);
    assert.ok(!run.stderr.includes(path), `${path} echoed its path`);
  }
  const missing = await cli([
    "--database",
    DB,
    "--writer-map",
    "/tmp/none.json",
  ]);
  assert.equal(missing.code, 1);
  assert.ok(!missing.stderr.includes("/tmp/none.json"));

  const database = await cli([
    "--database",
    `${CANARY}.x`,
    "--writer-map",
    FIXTURE,
  ]);
  assert.equal(database.code, 1);
  assert.match(database.stderr, /G6_DATABASE_INVALID/);
  assert.ok(!database.stderr.includes(CANARY));
});

test("11c. CLI: started as a script, it exits with main's code", () => {
  const usage = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  const ok = spawnSync(
    process.execPath,
    [CLI, "--database", DB, "--writer-map", FIXTURE, "--format", "mongosh"],
    { encoding: "utf8" },
  );
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, renderMongoshScript(cliPlanFor()));
});

const OPS_RUN_MANIFEST = (name) =>
  new URL(`../../../apps/ops-run/manifests/${name}.json`, import.meta.url);
const manifestNs = (name) =>
  JSON.parse(readFileSync(OPS_RUN_MANIFEST(name), "utf8")).ns;

test("12. the default CLI plan gives gogocash_ops_rw find and update on every collection an ops-run DML step writes", async () => {
  let stdout = "";
  const code = await main({
    argv: ["--database", DB],
    out: (text) => {
      stdout += text;
    },
    err: () => {},
  });
  assert.equal(code, 0);
  const plan = JSON.parse(stdout);
  const purged = manifestNs("purge-identity-documents");
  const retained = manifestNs("backfill-gototrack-detection-retention");
  assert.equal(purged, "users");
  assert.equal(retained, "gogosense_detection_events");

  const ops = roleOf(plan, "gogocash_ops_rw");
  assert.deepEqual(ops.privileges, [
    LIST_COLLECTIONS,
    privilege(retained, ["find", "update"]),
    privilege(purged, ["find", "update"]),
  ]);
  for (const { actions } of ops.privileges) {
    assert.ok(!actions.includes("insert"), "gogocash_ops_rw holds insert");
    assert.ok(!actions.includes("remove"), "gogocash_ops_rw holds remove");
  }
});

test("12b. opsGrants merge into gogocash_ops_rw on the plan database, as a union with ops writer-map entries", () => {
  const grants = [
    { collection: "users", actions: ["update", "find"] },
    { collection: "gogosense_detection_events", actions: ["find"] },
    { collection: "gogosense_detection_events", actions: ["update"] },
  ];
  const plan = buildRolePlan(synthetic(), { database: DB, opsGrants: grants });
  assert.deepEqual(roleOf(plan, "gogocash_ops_rw").privileges, [
    LIST_COLLECTIONS,
    privilege("gogosense_detection_events", ["find", "update"]),
    privilege("users", ["find", "update"]),
  ]);
  // Only gogocash_ops_rw changes: every other role is the map's.
  const base = planFor();
  for (const role of base.roles) {
    if (role.role === "gogocash_ops_rw") continue;
    assert.deepEqual(roleOf(plan, role.role), role);
  }
  assert.notEqual(plan.digest, base.digest);
  // The default and an explicit empty list are the plan without ops grants.
  assert.equal(
    buildRolePlan(synthetic(), { database: DB, opsGrants: [] }).digest,
    base.digest,
  );

  // A union with the map's ops entries: insert and remove there stay, and
  // find and update from the grant join them once.
  const map = synthetic();
  map.collections.users = { writers: ["api", "worker"], readers: ["ops"] };
  map.collections.withdraws = { writers: ["ops"] };
  const merged = buildRolePlan(map, {
    database: DB,
    opsGrants: [
      { collection: "users", actions: ["update"] },
      { collection: "withdraws", actions: ["find", "update"] },
    ],
  });
  assert.deepEqual(roleOf(merged, "gogocash_ops_rw").privileges, [
    LIST_COLLECTIONS,
    privilege("users", ["find", "listIndexes", "update"]),
    privilege("withdraws", DML_ACTIONS),
  ]);
});

test("12c. each opsGrants rule throws G6_OPS_GRANT_INVALID and never echoes the value", () => {
  const CANARY = "canary-ops-4417";
  for (const opsGrants of [
    null,
    CANARY,
    { collection: "users", actions: ["find"] },
    [CANARY],
    [null],
    [["users", ["find"]]],
    [{ collection: "users" }],
    [{ actions: ["find"] }],
    [{ collection: "users", actions: ["find"], [CANARY]: true }],
    [{ collection: `${CANARY}$`, actions: ["find"] }],
    [{ collection: `system.${CANARY}`, actions: ["find"] }],
    [{ collection: "sync_barrier", actions: ["find"] }],
    [{ collection: "", actions: ["find"] }],
    [{ collection: 42, actions: ["find"] }],
    [{ collection: "users", actions: [] }],
    [{ collection: "users", actions: CANARY }],
    [{ collection: "users", actions: [CANARY] }],
    [{ collection: "users", actions: ["listIndexes"] }],
    [{ collection: "users", actions: ["createIndex"] }],
    [
      { collection: "users", actions: ["find"] },
      { collection: "users", actions: ["dropIndex"] },
    ],
  ]) {
    assert.throws(
      () => buildRolePlan(synthetic(), { database: DB, opsGrants }),
      (error) => {
        assert.ok(error instanceof G6RoleError, "not a G6RoleError");
        assert.equal(error.code, "G6_OPS_GRANT_INVALID");
        assert.ok(error.message.startsWith("G6_OPS_GRANT_INVALID: "));
        assert.ok(!error.message.includes(CANARY), "the rule echoed its value");
        return true;
      },
    );
  }
  // Every DML action is accepted, so a writer-map-shaped ops grant still fits.
  buildRolePlan(synthetic(), {
    database: DB,
    opsGrants: [{ collection: "users", actions: [...DML_ACTIONS] }],
  });
});

test("12d. assertDatabase is the --database rule buildRolePlan applies", () => {
  for (const database of [DB, "d".repeat(63), "gogocash-preview"]) {
    assert.equal(assertDatabase(database), undefined);
  }
  for (const database of [undefined, "", "admin", "local", "config", "a.b"]) {
    assert.throws(() => assertDatabase(database), {
      code: "G6_DATABASE_INVALID",
    });
  }
});

test("12e. CLI: an invalid ops-run manifest exits 1, value-free, and prints nothing on stdout", async () => {
  const CANARY = "canary-manifest-2208";
  const dir = mkdtempSync(join(tmpdir(), "g6-roles-manifests-"));
  try {
    const manifests = pathToFileURL(`${dir}/`);
    for (const content of [
      `{"ns":"${CANARY}`,
      JSON.stringify({ ns: `${CANARY} x` }),
      JSON.stringify({ ns: `system.${CANARY}` }),
    ]) {
      writeFileSync(join(dir, `${CANARY}.json`), content);
      for (const writerMap of [[], ["--writer-map", FIXTURE]]) {
        let stdout = "";
        let stderr = "";
        const code = await main({
          argv: ["--database", DB, ...writerMap],
          out: (text) => {
            stdout += text;
          },
          err: (text) => {
            stderr += `${text}\n`;
          },
          loadOpsGrants: () => opsRunGrants(manifests),
        });
        assert.equal(code, 1);
        assert.equal(stdout, "");
        assert.match(stderr, /^g6-roles: G6_OPS_MANIFEST_INVALID: /);
        assert.ok(!stderr.includes(CANARY), "the CLI echoed a manifest");
        assert.ok(!stderr.includes(dir), "the CLI echoed the manifest path");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // An injected loader whose grants break a rule is refused the same way.
  let stderr = "";
  const code = await main({
    argv: ["--database", DB],
    out: () => {},
    err: (text) => {
      stderr += `${text}\n`;
    },
    loadOpsGrants: () => [{ collection: `${CANARY} x`, actions: ["find"] }],
  });
  assert.equal(code, 1);
  assert.match(stderr, /G6_OPS_GRANT_INVALID/);
  assert.ok(!stderr.includes(CANARY));
});
