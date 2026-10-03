// Contract for the grants census mode of mongo-auth-census.mjs (#3015, G6).
//
// The census reads the raw replies of `usersInfo: {forAllDBs: true}` and
// `rolesInfo: 1, showPrivileges: true, showBuiltinRoles: true`, both run on
// admin, and reports names, role bindings and privileges only. Every fixture is
// synthetic and modelled on a real MongoDB 8.0 reply: EJSON user ids,
// mechanisms, customData carrying a canary email, authentication restrictions
// carrying documentation-range IPs, and built-in roles whose privileges include
// the anyResource and system_buckets entries a real server returns. None of
// those values may appear in any output. Nothing touches a database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { BSON } from "mongodb";

import { buildRolePlan } from "../lib/g6-roles.mjs";
import {
  ALLOWED_BUILTIN_ROLES,
  FORBIDDEN_BUILTIN_ROLES,
  GRANTS_SCHEMA,
  reduceGrants,
  renderGrantsSummary,
  serialize,
} from "../mongo-auth-census.mjs";

const script = fileURLToPath(
  new URL("../mongo-auth-census.mjs", import.meta.url),
);

const CANARY_EMAIL = "canary@example.invalid";
const USER_ID_CANARY = "Y2FuYXJ5LXVzZXJpZC0wMDE=";

// Values that are in the input and must never be in any output.
const CANARIES = [
  CANARY_EMAIL,
  USER_ID_CANARY,
  "192.0.2.",
  "198.51.100.",
  "SCRAM",
  "mechanisms",
  "userId",
  "customData",
  "authenticationRestrictions",
  "$binary",
  "customer-canary",
  "hunter2-canary",
  "storedKey",
  "serverKey",
  "operationTime",
];

// The built-in roles a MongoDB 8.0.28 rolesInfo reply lists on admin.
const BUILTIN_NAMES = [
  "__queryableBackup",
  "__system",
  "backup",
  "clusterAdmin",
  "clusterManager",
  "clusterMonitor",
  "dbAdmin",
  "dbAdminAnyDatabase",
  "dbOwner",
  "directShardOperations",
  "enableSharding",
  "hostManager",
  "read",
  "readAnyDatabase",
  "readWrite",
  "readWriteAnyDatabase",
  "restore",
  "root",
  "searchCoordinator",
  "userAdmin",
  "userAdminAnyDatabase",
];

const READ_LIKE = [
  "changeStream",
  "collStats",
  "dbHash",
  "dbStats",
  "find",
  "killCursors",
  "listCollections",
  "listIndexes",
  "listSearchIndexes",
  "planCacheRead",
];

function priv(db, collection, actions) {
  return { resource: { db, collection }, actions };
}

// Abbreviated from a real 8.0.28 reply. The census judges built-in roles by
// name, so these privileges must not produce privilege violations.
const BACKUP_PRIVILEGES = [
  {
    resource: { anyResource: true },
    actions: ["collStats", "listCollections", "listIndexes", "listSearchIndexes"],
  },
  priv("", "", ["find"]),
  { resource: { system_buckets: "" }, actions: ["find"] },
  {
    resource: { cluster: true },
    actions: [
      "appendOplogNote",
      "getParameter",
      "listDatabases",
      "readBackupFile",
      "serverStatus",
      "setUserWriteBlockMode",
      "useUUID",
    ],
  },
  priv("config", "settings", ["find", "insert", "update"]),
];

function builtinRole(name) {
  let privileges = [priv("admin", "", READ_LIKE)];
  if (name === "backup") privileges = BACKUP_PRIVILEGES;
  if (name === "root" || name === "__system") {
    privileges = [{ resource: { anyResource: true }, actions: ["anyAction"] }];
  }
  return {
    role: name,
    db: "admin",
    isBuiltin: true,
    roles: [],
    inheritedRoles: [],
    privileges,
    inheritedPrivileges: privileges,
  };
}

function binding([role, db]) {
  return { role, db };
}

function customRole(
  name,
  { privileges = [], roles = [], db = "admin", inherited } = {},
) {
  return {
    _id: `${db}.${name}`,
    role: name,
    db,
    privileges,
    roles: roles.map(binding),
    isBuiltin: false,
    inheritedRoles: (inherited ?? roles).map(binding),
    inheritedPrivileges: privileges,
  };
}

function userDoc(name, roles, { db = "admin" } = {}) {
  return {
    _id: `${db}.${name}`,
    userId: { $binary: { base64: USER_ID_CANARY, subType: "04" } },
    user: name,
    db,
    customData: { contact: CANARY_EMAIL, note: "customer-canary" },
    authenticationRestrictions: [
      { clientSource: ["192.0.2.44/32"], serverAddress: ["198.51.100.9"] },
    ],
    roles: roles.map(binding),
    mechanisms: ["SCRAM-SHA-1", "SCRAM-SHA-256"],
  };
}

const CLUSTER_TIME = {
  clusterTime: { $timestamp: { t: 1790000000, i: 1 } },
  signature: {
    hash: { $binary: { base64: USER_ID_CANARY, subType: "00" } },
    keyId: 0,
  },
};

/** Both command replies, deep-copied so a test can corrupt its own copy. */
function replies(users, roles, { builtins = BUILTIN_NAMES } = {}) {
  return structuredClone({
    usersInfo: {
      users,
      ok: 1,
      $clusterTime: CLUSTER_TIME,
      operationTime: { $timestamp: { t: 1790000000, i: 1 } },
    },
    rolesInfo: {
      roles: [...builtins.map(builtinRole), ...roles],
      ok: 1,
      $clusterTime: CLUSTER_TIME,
      operationTime: { $timestamp: { t: 1790000000, i: 1 } },
    },
  });
}

// The roles the G6 role generator (scripts/migration/lib/g6-roles.mjs) emits
// for its synthetic writer map on database g6db, written out by hand: writer
// actions per collection, readers with find and listIndexes, listCollections at
// database level for the application and ops roles, bridge_cdc with
// changeStream and find at database level plus find on local.oplog.rs, an empty
// bridge_reverse, and the ops barrier with insert on one collection. A test
// below checks this list against the generator's real output.
const WRITER = [
  "createCollection",
  "createIndex",
  "dropIndex",
  "find",
  "insert",
  "listIndexes",
  "remove",
  "update",
];
const SLICE_A_ROLES = [
  customRole("gogocash_api_rw", {
    privileges: [
      priv("g6db", "", ["listCollections"]),
      priv("g6db", "offers", ["find", "listIndexes"]),
      priv("g6db", "rate_limit_hits", WRITER),
      priv("g6db", "users", WRITER),
    ],
  }),
  customRole("gogocash_worker_rw", {
    privileges: [
      priv("g6db", "", ["listCollections"]),
      priv("g6db", "offers", WRITER),
      priv("g6db", "users", WRITER),
    ],
  }),
  customRole("bridge_cdc", {
    privileges: [
      priv("g6db", "", ["changeStream", "find"]),
      priv("local", "oplog.rs", ["find"]),
    ],
  }),
  customRole("bridge_reverse"),
  customRole("gogocash_ops_rw", {
    privileges: [priv("g6db", "", ["listCollections"])],
  }),
  customRole("ops_barrier", {
    privileges: [priv("g6db", "sync_barrier", ["insert"])],
  }),
];
const SLICE_A_USERS = [
  userDoc("gogocash_api", [["gogocash_api_rw", "admin"]]),
  userDoc("gogocash_worker", [["gogocash_worker_rw", "admin"]]),
  userDoc("bridge", [
    ["bridge_cdc", "admin"],
    ["bridge_reverse", "admin"],
  ]),
  userDoc("gogocash_ops", [
    ["gogocash_ops_rw", "admin"],
    ["ops_barrier", "admin"],
  ]),
  userDoc("mongo_backup", [["backup", "admin"]]),
];

function userEntry(doc, user, db = "admin") {
  const entry = doc.users.find((row) => row.user === user && row.db === db);
  assert.ok(entry, `user ${user}@${db} is in the census`);
  return entry;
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
    maxBuffer: 64 * 1024 * 1024,
  });
}

function grants(input, args = []) {
  return run(["--grants", ...args], JSON.stringify(input));
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "mongo-grants-census-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the forbidden and allowed built-in role lists are pinned", () => {
  assert.equal(GRANTS_SCHEMA, "mongo-grants-census/v1");
  assert.deepEqual(
    [...FORBIDDEN_BUILTIN_ROLES],
    [
      "__system",
      "clusterAdmin",
      "dbAdmin",
      "dbAdminAnyDatabase",
      "dbOwner",
      "readWrite",
      "readWriteAnyDatabase",
      "restore",
      "root",
      "userAdmin",
      "userAdminAnyDatabase",
    ],
  );
  assert.deepEqual([...ALLOWED_BUILTIN_ROLES], ["backup", "clusterMonitor", "read"]);
  assert.ok(Object.isFrozen(FORBIDDEN_BUILTIN_ROLES));
  assert.ok(Object.isFrozen(ALLOWED_BUILTIN_ROLES));
});

test("the role shapes the G6 generator documents pass with no violation", () => {
  const doc = reduceGrants(replies(SLICE_A_USERS, SLICE_A_ROLES));
  assert.equal(doc.schema, GRANTS_SCHEMA);
  assert.deepEqual(doc.violations, []);
  assert.equal(doc.verdict, "PASS");
  assert.deepEqual(doc.totals, {
    users: 5,
    customRoles: 6,
    violations: 0,
    exemptViolations: 0,
  });
  // Only custom roles are listed, with their privileges in canonical form.
  assert.deepEqual(
    doc.roles.map((role) => `${role.role}@${role.db}`),
    [
      "bridge_cdc@admin",
      "bridge_reverse@admin",
      "gogocash_api_rw@admin",
      "gogocash_ops_rw@admin",
      "gogocash_worker_rw@admin",
      "ops_barrier@admin",
    ],
  );
  assert.deepEqual(doc.roles[0], {
    role: "bridge_cdc",
    db: "admin",
    roles: [],
    privileges: [
      { resource: "g6db.*", actions: ["changeStream", "find"] },
      { resource: "local.oplog.rs", actions: ["find"] },
    ],
  });
  assert.deepEqual(userEntry(doc, "gogocash_api"), {
    user: "gogocash_api",
    db: "admin",
    roles: ["gogocash_api_rw@admin"],
    effectiveRoles: ["gogocash_api_rw@admin"],
    violations: [],
  });
  assert.deepEqual(userEntry(doc, "gogocash_ops").effectiveRoles, [
    "gogocash_ops_rw@admin",
    "ops_barrier@admin",
  ]);
});

test("the generator's real role plan passes and matches the fixture above", () => {
  const writerMap = JSON.parse(
    readFileSync(
      new URL("./fixtures/g6-writer-map.synthetic.json", import.meta.url),
      "utf8",
    ),
  );
  const plan = buildRolePlan(writerMap, { database: "g6db" });
  const generated = plan.roles.map((role) =>
    customRole(role.role, {
      db: role.db,
      privileges: structuredClone(role.privileges),
      roles: role.roles.map(({ role: name, db }) => [name, db]),
    }),
  );
  const fromPlan = reduceGrants(replies(SLICE_A_USERS, generated));
  assert.deepEqual(fromPlan.violations, []);
  assert.equal(fromPlan.verdict, "PASS");
  // Same census bytes: the hand-written fixture is exactly what is generated.
  assert.equal(
    serialize(fromPlan),
    serialize(reduceGrants(replies(SLICE_A_USERS, SLICE_A_ROLES))),
  );
});

test("(a) consumers holding readWrite and restore are each flagged", () => {
  const doc = reduceGrants(
    replies(
      [
        ...SLICE_A_USERS,
        userDoc("consumer", [["readWrite", "g6db"]]),
        userDoc("consumer2", [["restore", "admin"]]),
      ],
      SLICE_A_ROLES,
    ),
  );
  assert.deepEqual(doc.violations, [
    { principal: "consumer@admin", rule: "forbidden-role:readWrite", exempt: false },
    { principal: "consumer2@admin", rule: "forbidden-role:restore", exempt: false },
  ]);
  assert.deepEqual(userEntry(doc, "consumer"), {
    user: "consumer",
    db: "admin",
    roles: ["readWrite@g6db"],
    effectiveRoles: ["readWrite@g6db"],
    violations: ["forbidden-role:readWrite"],
  });
  assert.equal(doc.verdict, "FAIL");
  assert.equal(doc.totals.violations, 2);
});

test("every forbidden built-in is flagged, even when rolesInfo omits built-ins", () => {
  for (const builtins of [BUILTIN_NAMES, []]) {
    const users = FORBIDDEN_BUILTIN_ROLES.map((name, index) =>
      userDoc(`holder${index}`, [[name, "admin"]]),
    );
    const doc = reduceGrants(replies(users, [], { builtins }));
    for (const [index, name] of FORBIDDEN_BUILTIN_ROLES.entries()) {
      assert.deepEqual(userEntry(doc, `holder${index}`).violations, [
        `forbidden-role:${name}`,
      ]);
    }
  }
});

test("(b) a custom role inheriting readWrite is flagged through effectiveRoles", () => {
  const legacy = customRole("legacy_app", {
    privileges: [priv("g6db", "users", ["find"])],
    roles: [["readWrite", "g6db"]],
  });
  // A real reply folds the inherited role's privileges in here; the census
  // judges the inherited built-in by name instead.
  legacy.inheritedPrivileges = [
    ...legacy.privileges,
    priv("g6db", "", [...READ_LIKE, "insert", "remove", "update"]),
  ];
  const wrapper = customRole("legacy_wrapper", {
    roles: [["legacy_app", "admin"]],
    inherited: [
      ["legacy_app", "admin"],
      ["readWrite", "g6db"],
    ],
  });
  const doc = reduceGrants(
    replies(
      [
        userDoc("legacy", [["legacy_app", "admin"]]),
        userDoc("wrapped", [["legacy_wrapper", "admin"]]),
      ],
      [legacy, wrapper],
    ),
  );
  assert.deepEqual(userEntry(doc, "legacy").effectiveRoles, [
    "legacy_app@admin",
    "readWrite@g6db",
  ]);
  assert.deepEqual(userEntry(doc, "legacy").violations, [
    "forbidden-role:readWrite",
  ]);
  assert.deepEqual(userEntry(doc, "wrapped").effectiveRoles, [
    "legacy_app@admin",
    "legacy_wrapper@admin",
    "readWrite@g6db",
  ]);
  assert.deepEqual(userEntry(doc, "wrapped").violations, [
    "forbidden-role:readWrite",
  ]);
  const wrapperRole = doc.roles.find((role) => role.role === "legacy_wrapper");
  assert.deepEqual(wrapperRole.roles, ["legacy_app@admin"]);
});

test("(c) privilege rules: db-wide write, all databases, cluster, anyResource, user admin", () => {
  const cases = [
    [[priv("g6db", "", ["insert"])], ["privilege:db-wide-write"]],
    [[priv("g6db", "", ["listCollections"])], []],
    [[priv("local", "oplog.rs", ["find"])], []],
    [[priv("g6db", "users", WRITER)], []],
    [[priv("", "", ["find", "listCollections"])], []],
    [[priv("", "", ["insert"])], ["privilege:all-databases"]],
    [[priv("", "system.js", ["update"])], ["privilege:all-databases"]],
    [[{ resource: { anyResource: true }, actions: ["find"] }], ["privilege:anyResource"]],
    [
      [
        {
          resource: { cluster: true },
          actions: ["listDatabases", "replSetGetStatus", "serverStatus"],
        },
      ],
      [],
    ],
    [[{ resource: { cluster: true }, actions: ["shutdown"] }], ["privilege:cluster-write"]],
    [[priv("g6db", "users", ["createUser"])], ["privilege:user-admin"]],
    [
      [priv("g6db", "", ["grantRole"])],
      ["privilege:db-wide-write", "privilege:user-admin"],
    ],
    [
      [{ resource: { cluster: true }, actions: ["changePassword"] }],
      ["privilege:cluster-write", "privilege:user-admin"],
    ],
  ];
  const userAdminActions = [
    "changeCustomData",
    "changePassword",
    "createRole",
    "createUser",
    "dropRole",
    "dropUser",
    "grantRole",
    "revokeRole",
    "setAuthenticationRestriction",
  ];
  for (const action of userAdminActions) {
    cases.push([[priv("g6db", "users", [action])], ["privilege:user-admin"]]);
  }
  // The auth catalog: reading it exposes stored credential keys and writing it
  // creates users and roles directly (the reason restore is forbidden), so any
  // action on it is user administration, even a read.
  cases.push(
    [[priv("admin", "system.users", ["insert"])], ["privilege:user-admin"]],
    [[priv("admin", "system.users", ["find"])], ["privilege:user-admin"]],
    [[priv("admin", "system.roles", ["update"])], ["privilege:user-admin"]],
    [[priv("admin", "system.version", ["update"])], ["privilege:user-admin"]],
    [[priv("", "system.users", ["find"])], ["privilege:user-admin"]],
    [
      [priv("", "system.roles", ["insert"])],
      ["privilege:all-databases", "privilege:user-admin"],
    ],
    // Only admin holds the catalog; a same-named collection elsewhere is data.
    [[priv("g6db", "system.users", ["find"])], []],
  );
  // The pinned read actions are reads on every resource kind.
  const reads = [
    "changeStream",
    "collStats",
    "dbHash",
    "dbStats",
    "find",
    "indexStats",
    "killCursors",
    "listCollections",
    "listDatabases",
    "listIndexes",
    "replSetGetStatus",
    "serverStatus",
  ];
  cases.push([
    [
      priv("g6db", "", reads),
      priv("", "", reads),
      { resource: { cluster: true }, actions: reads },
    ],
    [],
  ]);

  const roles = cases.map(([privileges], index) =>
    customRole(`case${index}`, { privileges }),
  );
  const users = cases.map((_, index) =>
    userDoc(`user${index}`, [[`case${index}`, "admin"]]),
  );
  const doc = reduceGrants(replies(users, roles));
  for (const [index, [, expected]] of cases.entries()) {
    assert.deepEqual(
      userEntry(doc, `user${index}`).violations,
      expected,
      `case ${index}`,
    );
  }
  assert.deepEqual(
    doc.roles.find((role) => role.role === "case5").privileges,
    [{ resource: "*.*", actions: ["insert"] }],
  );
  assert.deepEqual(
    doc.roles.find((role) => role.role === "case7").privileges,
    [{ resource: "anyResource", actions: ["find"] }],
  );
  assert.deepEqual(
    doc.roles.find((role) => role.role === "case9").privileges,
    [{ resource: "cluster", actions: ["shutdown"] }],
  );
});

test("(d) an exempt root user passes; without the exemption the verdict fails", () => {
  const input = replies(
    [...SLICE_A_USERS, userDoc("break_glass", [["root", "admin"]])],
    SLICE_A_ROLES,
  );
  const exempt = reduceGrants(input, { exempt: ["break_glass@admin"] });
  assert.deepEqual(exempt.exempt, ["break_glass@admin"]);
  assert.deepEqual(exempt.violations, [
    { principal: "break_glass@admin", rule: "forbidden-role:root", exempt: true },
  ]);
  assert.equal(exempt.verdict, "PASS");
  assert.deepEqual(exempt.totals, {
    users: 6,
    customRoles: 6,
    violations: 1,
    exemptViolations: 1,
  });

  const strict = reduceGrants(input);
  assert.deepEqual(strict.exempt, []);
  assert.equal(strict.violations[0].exempt, false);
  assert.equal(strict.verdict, "FAIL");

  const cli = grants(input, ["--exempt", "break_glass@admin"]);
  assert.equal(cli.status, 0);
  assert.equal(cli.stdout, serialize(exempt));
  const cliStrict = grants(input);
  assert.equal(cliStrict.status, 0, "a census exits 0 even with violations");
  assert.equal(cliStrict.stdout, serialize(strict));

  // Several exemptions, as one flag with many values or a repeated flag.
  const many = reduceGrants(input, {
    exempt: ["break_glass@admin", "spare@admin"],
  });
  assert.equal(
    grants(input, ["--exempt", "spare@admin", "break_glass@admin"]).stdout,
    serialize(many),
  );
  assert.equal(
    grants(input, ["--exempt", "spare@admin", "--exempt", "break_glass@admin"])
      .stdout,
    serialize(many),
  );
});

test("(e) backup, clusterMonitor and read pass; other built-ins are unreviewed", () => {
  const unreviewed = BUILTIN_NAMES.filter(
    (name) =>
      !FORBIDDEN_BUILTIN_ROLES.includes(name) &&
      !ALLOWED_BUILTIN_ROLES.includes(name),
  );
  assert.ok(unreviewed.includes("hostManager"));
  const doc = reduceGrants(
    replies(
      [
        userDoc("mongo_backup", [["backup", "admin"]]),
        userDoc("monitor", [["clusterMonitor", "admin"]]),
        // rolesInfo on admin lists read@admin; read@g6db resolves by name.
        userDoc("reader", [["read", "g6db"]]),
        userDoc("hosts", [["hostManager", "admin"]]),
        ...unreviewed.map((name) => userDoc(`u_${name}`, [[name, "admin"]])),
      ],
      [],
    ),
  );
  for (const name of ["mongo_backup", "monitor", "reader"]) {
    assert.deepEqual(userEntry(doc, name).violations, [], name);
  }
  assert.deepEqual(userEntry(doc, "hosts").violations, [
    "unreviewed-builtin:hostManager",
  ]);
  for (const name of unreviewed) {
    assert.deepEqual(userEntry(doc, `u_${name}`).violations, [
      `unreviewed-builtin:${name}`,
    ]);
  }
});

test("(f) a role missing from rolesInfo is unresolved and fails closed", () => {
  // A custom role defined outside admin is not in an admin rolesInfo reply.
  const parent = customRole("parent_role", {
    roles: [["ghost_parent", "g6db"]],
  });
  const doc = reduceGrants(
    replies(
      [
        userDoc("orphan", [["ghost_role", "g6db"]]),
        userDoc("child", [["parent_role", "admin"]]),
        // Allowed by name, but unresolved when the reply omits built-ins.
        userDoc("mongo_backup", [["backup", "admin"]]),
      ],
      [parent],
      { builtins: [] },
    ),
  );
  assert.deepEqual(userEntry(doc, "orphan").violations, [
    "unresolved-role:ghost_role@g6db",
  ]);
  assert.deepEqual(userEntry(doc, "child").effectiveRoles, [
    "ghost_parent@g6db",
    "parent_role@admin",
  ]);
  assert.deepEqual(userEntry(doc, "child").violations, [
    "unresolved-role:ghost_parent@g6db",
  ]);
  assert.deepEqual(userEntry(doc, "mongo_backup").violations, [
    "unresolved-role:backup@admin",
  ]);
  assert.equal(doc.verdict, "FAIL");
});

test("(g) credentials, a failed reply, no users or an unknown shape exit 4 and write nothing", () => {
  const good = () => replies(SLICE_A_USERS, SLICE_A_ROLES);
  const withCredentials = good();
  withCredentials.usersInfo.users[0].credentials = {
    "SCRAM-SHA-256": {
      iterationCount: 15000,
      salt: USER_ID_CANARY,
      storedKey: "hunter2-canary",
      serverKey: "hunter2-canary",
    },
  };
  const usersNotOk = good();
  usersNotOk.usersInfo.ok = 0;
  const rolesNotOk = good();
  rolesNotOk.rolesInfo.ok = 0;
  const okTrue = good();
  okTrue.usersInfo.ok = true;
  const noUsers = good();
  noUsers.usersInfo.users = [];
  const usersNotArray = good();
  usersNotArray.usersInfo.users = { 0: SLICE_A_USERS[0] };
  const rolesNotArray = good();
  rolesNotArray.rolesInfo.roles = "customer-canary";
  const noRoles = good();
  delete noRoles.usersInfo.users[1].roles;
  const noDb = good();
  delete noDb.usersInfo.users[2].db;
  const noName = good();
  noName.usersInfo.users[3].user = "";
  const bucketResource = good();
  bucketResource.rolesInfo.roles.push(
    customRole("buckets", {
      privileges: [{ resource: { db: "g6db", system_buckets: "x" }, actions: ["find"] }],
    }),
  );
  const dbOnlyResource = good();
  dbOnlyResource.rolesInfo.roles.push(
    customRole("db_only", {
      privileges: [{ resource: { db: "g6db" }, actions: ["find"] }],
    }),
  );
  const clusterFalse = good();
  clusterFalse.rolesInfo.roles.push(
    customRole("cluster_false", {
      privileges: [{ resource: { cluster: false }, actions: ["find"] }],
    }),
  );
  const noUsersInfo = good();
  delete noUsersInfo.usersInfo;
  // "g6db.*" must only ever mean the whole database, so a database or
  // collection literally named "*" is a shape the census refuses.
  const starCollection = good();
  starCollection.rolesInfo.roles.push(
    customRole("star_collection", {
      privileges: [priv("g6db", "*", ["insert"])],
    }),
  );
  const starDatabase = good();
  starDatabase.rolesInfo.roles.push(
    customRole("star_database", {
      privileges: [priv("*", "users", ["find"])],
    }),
  );

  const cases = {
    withCredentials,
    usersNotOk,
    rolesNotOk,
    okTrue,
    noUsers,
    usersNotArray,
    rolesNotArray,
    noRoles,
    noDb,
    noName,
    bucketResource,
    dbOnlyResource,
    clusterFalse,
    noUsersInfo,
    starCollection,
    starDatabase,
  };
  for (const [name, input] of Object.entries(cases)) {
    assert.throws(
      () => reduceGrants(input),
      (error) => error.name === "GrantsShapeError",
      name,
    );
    const cli = grants(input);
    assert.equal(cli.status, 4, name);
    assert.equal(cli.stdout, "", name);
    assert.match(cli.stderr, /nothing was written/, name);
    assertNoCanary(cli.stderr);
  }

  const notJson = run(["--grants"], `{ "usersInfo": ${CANARY_EMAIL} hunter2-canary`);
  assert.equal(notJson.status, 4);
  assert.equal(notJson.stdout, "");
  assertNoCanary(notJson.stderr);

  // stdin is read in full up to a 16 MiB cap; more fails closed.
  const huge = `{"pad": "${"a".repeat(16 * 1024 * 1024)}"}`;
  const tooBig = run(["--grants"], huge);
  assert.equal(tooBig.status, 4);
  assert.equal(tooBig.stdout, "");
  assert.match(tooBig.stderr, /16 MiB/);
});

test("(h) no credential, contact, address or id value reaches any output", (t) => {
  const input = replies(
    [
      ...SLICE_A_USERS,
      userDoc(CANARY_EMAIL, [["readWrite", "g6db"]]),
      userDoc("consumer", [["restore", "admin"]]),
    ],
    SLICE_A_ROLES,
  );
  const doc = reduceGrants(input);
  const text = serialize(doc);
  assertNoCanary(text);
  // An email-shaped user name is reported as (redacted), never echoed.
  assert.ok(doc.users.some((row) => row.user === "(redacted)"));
  for (const row of doc.users) {
    assert.deepEqual(Object.keys(row), [
      "user",
      "db",
      "roles",
      "effectiveRoles",
      "violations",
    ]);
  }

  const cli = grants(input, ["--exempt", "consumer@admin"]);
  assert.equal(cli.status, 0);
  assertNoCanary(cli.stdout);
  assertNoCanary(cli.stderr);
  // The stderr line carries counts only, never a name.
  assert.equal(
    cli.stderr,
    "mongo-auth-census: grants census of 7 users, 6 custom roles, 2 violations (1 exempt), verdict FAIL\n",
  );

  const dir = tempDir(t);
  const file = join(dir, "grants.json");
  writeFileSync(file, cli.stdout);
  const summary = run(["--grants-summary", file], "");
  assert.equal(summary.status, 0);
  assertNoCanary(summary.stdout);
  assertNoCanary(summary.stderr);
  for (const name of ["consumer", "gogocash_api", "bridge_cdc", "(redacted)"]) {
    assert.equal(summary.stdout.includes(name), false, `summary names ${name}`);
  }

  const badExempt = run(
    ["--grants", "--exempt", `${CANARY_EMAIL}@admin`],
    JSON.stringify(input),
  );
  assert.equal(badExempt.status, 2);
  assert.equal(badExempt.stdout, "");
  assertNoCanary(badExempt.stderr);
});

test("(i) output is deterministic and the summary pins the exact bytes", (t) => {
  const users = [
    ...SLICE_A_USERS,
    userDoc("consumer", [
      ["readWrite", "g6db"],
      ["hostManager", "admin"],
    ]),
  ];
  const input = replies(users, SLICE_A_ROLES);
  const shuffled = replies(
    [...users].reverse().map((user) => ({
      ...user,
      roles: [...user.roles].reverse(),
    })),
    [...SLICE_A_ROLES].reverse().map((role) => ({
      ...role,
      privileges: [...role.privileges]
        .reverse()
        .map((entry) => ({ ...entry, actions: [...entry.actions].reverse() })),
    })),
    { builtins: [...BUILTIN_NAMES].reverse() },
  );
  const text = serialize(reduceGrants(input));
  assert.equal(serialize(reduceGrants(shuffled)), text);
  assert.equal(grants(shuffled).stdout, text);
  assert.deepEqual(Object.keys(JSON.parse(text)), [
    "schema",
    "exempt",
    "users",
    "roles",
    "violations",
    "totals",
    "verdict",
  ]);

  const summary = renderGrantsSummary(text);
  const sha256 = createHash("sha256").update(text).digest("hex");
  assert.match(summary, new RegExp(`SHA-256: \`${sha256}\``));
  assert.match(summary, /mongo-grants-census\/v1/);
  assert.match(summary, /Users: 6/);
  assert.match(summary, /Custom roles: 6/);
  assert.match(summary, /Violations: 2 \(exempt 0\)/);
  assert.match(summary, /Verdict: \*\*FAIL\*\*/);

  const dir = tempDir(t);
  const file = join(dir, "grants.json");
  writeFileSync(file, text);
  const cli = run(["--grants-summary", file], "");
  assert.equal(cli.status, 0);
  assert.equal(cli.stdout, summary);

  const refuse = (content, pattern) => {
    writeFileSync(file, content);
    const edited = run(["--grants-summary", file], "");
    assert.equal(edited.status, 1);
    assert.equal(edited.stdout, "");
    assert.match(edited.stderr, pattern);
    assert.throws(() => renderGrantsSummary(content));
  };
  // A re-formatted file would not match the digest the ledger records.
  refuse(JSON.stringify(JSON.parse(text)), /not in canonical form/);
  // A hand-edited verdict, total or exemption no longer matches the users.
  refuse(text.replace('"verdict": "FAIL"', '"verdict": "PASS"'), /not in canonical form/);
  refuse(text.replace('"violations": 2', '"violations": 0'), /not in canonical form/);
  refuse(text.replace('"exempt": false', '"exempt": true'), /not in canonical form/);
  // A log census file is not a grants census file.
  refuse(text.replace(GRANTS_SCHEMA, "mongo-auth-census/v1"), /not a mongo-grants-census\/v1 document/);
  refuse("{ hunter2-canary", /not valid JSON/);
  // An edited name must still be value-free.
  refuse(text.replace('"user": "consumer"', `"user": "${CANARY_EMAIL}"`), /not value-free/);

  // The verdict is PASS only when there is at least one user. A zero-user
  // document claiming PASS is not what --grants would write; the same document
  // saying FAIL is, and summarises as FAIL.
  const zeroUsers = (verdict) =>
    serialize({
      schema: GRANTS_SCHEMA,
      exempt: [],
      users: [],
      roles: [],
      violations: [],
      totals: { users: 0, customRoles: 0, violations: 0, exemptViolations: 0 },
      verdict,
    });
  refuse(zeroUsers("PASS"), /not in canonical form/);
  const zeroSummary = renderGrantsSummary(zeroUsers("FAIL"));
  assert.match(zeroSummary, /Users: 0/);
  assert.match(zeroSummary, /Verdict: \*\*FAIL\*\*/);
});

test("(j) relaxed and canonical Extended JSON replies give the same census", () => {
  // mongosh --json prints a reply as relaxed or canonical Extended JSON. The
  // canonical form wraps every number, so `ok: 1` arrives as
  // {"$numberInt": "1"} (a promoted number), {"$numberDouble": "1.0"} (the
  // server's double) or {"$numberLong": "1"}. Each is the same reply, so each
  // must give the same census bytes as the plain JSON reply.
  const { EJSON } = BSON;
  const withOk = (ok) => {
    const copy = replies(SLICE_A_USERS, SLICE_A_ROLES);
    copy.usersInfo.ok = ok;
    copy.rolesInfo.ok = ok;
    return copy;
  };
  const expected = serialize(reduceGrants(withOk(1)));
  const relaxed = run(["--grants"], EJSON.stringify(withOk(new BSON.Double(1)), { relaxed: true }));
  assert.equal(relaxed.status, 0, relaxed.stderr);
  assert.equal(relaxed.stdout, expected);

  const canonical = [
    ["number", 1, /"ok":\{"\$numberInt":"1"\}/],
    ["Int32", new BSON.Int32(1), /"ok":\{"\$numberInt":"1"\}/],
    ["Double", new BSON.Double(1), /"ok":\{"\$numberDouble":"1\.0"\}/],
    ["Long", BSON.Long.fromNumber(1), /"ok":\{"\$numberLong":"1"\}/],
  ];
  for (const [name, ok, spelling] of canonical) {
    const text = EJSON.stringify(withOk(ok), { relaxed: false });
    // The serializer really wrapped ok, and every other number with it.
    assert.match(text, spelling, name);
    assert.equal(serialize(reduceGrants(JSON.parse(text))), expected, name);
    const cli = run(["--grants"], text);
    assert.equal(cli.status, 0, `${name}: ${cli.stderr}`);
    assert.equal(cli.stdout, expected, name);
    assertNoCanary(cli.stdout);
    assertNoCanary(cli.stderr);
  }
  // A double may also be written without its fractional part.
  assert.equal(serialize(reduceGrants(withOk({ $numberDouble: "1" }))), expected);

  // A wrapper that is not exactly the number 1 is still a reply that is not ok.
  for (const ok of [
    { $numberInt: "0" },
    { $numberDouble: "0.0" },
    { $numberDouble: "1.5" },
    { $numberDouble: "NaN" },
    { $numberLong: "2" },
    { $numberInt: "01" },
    { $numberInt: 1 },
    { $numberInt: "1", extra: true },
    { $numberDecimal: "1" },
    "1",
  ]) {
    const name = JSON.stringify(ok);
    assert.throws(
      () => reduceGrants(withOk(ok)),
      (error) => error.name === "GrantsShapeError" && /not ok: 1/.test(error.message),
      name,
    );
    const cli = grants(withOk(ok));
    assert.equal(cli.status, 4, name);
    assert.equal(cli.stdout, "", name);
  }
});

test("usage errors exit 2, empty stdin exits 3, and help lists the grants modes", () => {
  const input = JSON.stringify(replies(SLICE_A_USERS, SLICE_A_ROLES));
  for (const args of [
    ["--grants", "extra.json"],
    ["--grants", "--exempt"],
    ["--grants", "--exempt", "no-database"],
    ["--grants", "--exempt", "(redacted)@admin"],
    ["--grants", "--exempt", "user@"],
    ["--grants", "--unknown"],
    ["--grants-summary"],
    ["--grants-summary", "a.json", "b.json"],
    ["--grants-summary", "--exempt", "a@admin"],
  ]) {
    const result = run(args, input);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
  }
  for (const empty of ["", " \n\t\n"]) {
    const result = run(["--grants"], empty);
    assert.equal(result.status, 3);
    assert.equal(result.stdout, "");
  }
  const help = run(["--help"], "");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--grants \[--exempt <user@db>\.\.\.\]/);
  assert.match(help.stdout, /--grants-summary <grants\.json>/);
  // The raw replies hold user names and ids, so neither the usage nor the
  // script header suggests saving them to a file: they are piped straight in.
  assert.match(
    help.stdout,
    /<[^>\n]*usersInfo[^>\n]*> \| node scripts\/migration\/mongo-auth-census\.mjs --grants/,
  );
  assert.doesNotMatch(help.stdout, /replies\.json/);
  assert.doesNotMatch(readFileSync(script, "utf8"), /replies\.json/);
});
