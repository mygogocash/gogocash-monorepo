// Contract for lib/g6-ops-grants.mjs (#3015, plan G6): the collection
// privileges gogocash_ops_rw needs for the ops-run steps that write a
// collection, derived from the committed ops-run manifests, and the pin that
// keeps them in step with the live ops-run registry and command guard.
//
// The pin imports apps/ops-run/src (Node type stripping; the driver is only
// used to encode BSON, nothing connects). Every other input here is synthetic
// or a temporary directory; nothing touches a database or the network.
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import {
  OPS_RUN_COMMANDS,
  OPS_RUN_DML_ACTIONS,
  OPS_RUN_MANIFESTS,
  OPS_RUN_STEP_CLASSES,
  opsRunCoverageProblems,
  opsRunGrants,
  opsRunGuardWrites,
} from "../lib/g6-ops-grants.mjs";
import { G6RoleError } from "../lib/g6-roles.mjs";

const STEPS_DIR = new URL("../../../apps/ops-run/src/steps/", import.meta.url);

/**
 * Command names for the behavioural cross-check of the parsed guard map:
 * every write command MongoDB 8.0 has that a step might reach for, including
 * the admin-level bulkWrite and the lowercase findandmodify alias. The pin's
 * write list is the guard's own WRITE_COMMANDS map (opsRunGuardWrites); this
 * list only checks that classifyCommand agrees with it.
 */
const WRITE_CANDIDATES = [
  "insert",
  "update",
  "delete",
  "findAndModify",
  "findandmodify",
  "bulkWrite",
  "mapReduce",
  "collMod",
  "replSetResizeOplog",
  "setClusterParameter",
  "create",
  "drop",
  "dropDatabase",
  "createIndexes",
  "dropIndexes",
  "renameCollection",
  "convertToCapped",
  "cloneCollectionAsCapped",
  "emptycapped",
  "createSearchIndexes",
  "updateSearchIndex",
  "dropSearchIndex",
  "applyOps",
  "createRole",
  "updateRole",
  "grantRolesToUser",
];

const writeKey = ({ database, name }) => `${name}@${database}`;

/**
 * A barrier insert as the sync-barrier step sends it: the guard allows insert
 * only into sync_barrier, one {_id, at} document, so classifying
 * `{insert: "users"}` would test the barrier rule instead of the map.
 */
const BARRIER_INSERT = Object.freeze({
  insert: "sync_barrier",
  documents: [{ _id: "barrier-20261004T101500Z-3f9a0c12", at: new Date(0) }],
});

/**
 * The command classified for `name`: the barrier insert for insert, a plan
 * role create/update/drop for those verbs, otherwise `{[name]: "users"}`.
 */
const candidateFor = (name) => {
  if (name === "insert") return BARRIER_INSERT;
  if (name === "createRole" || name === "updateRole") {
    return { [name]: "gogocash_ops_rw", privileges: [], roles: [] };
  }
  if (name === "dropRole") return { dropRole: "gogocash_ops_rw" };
  return { [name]: "users" };
};

/**
 * The live ops-run registry, the writes its command guard allows (read from
 * the guard's WRITE_COMMANDS map), and the writes classifyCommand reports over
 * those names and WRITE_CANDIDATES on the target and admin databases.
 */
async function liveOpsRun() {
  const { registry } = await import("../../../apps/ops-run/src/steps/index.ts");
  const { classifyCommand } =
    await import("../../../apps/ops-run/src/commands.ts");
  const steps = registry.ids.map((id) => registry.get(id));
  const writeCommands = opsRunGuardWrites();
  const names = new Set([
    ...WRITE_CANDIDATES,
    ...writeCommands.map((command) => command.name),
  ]);
  const classified = [];
  for (const database of ["target", "admin"]) {
    for (const name of names) {
      if (classifyCommand(database, candidateFor(name)).kind === "write") {
        classified.push({ database, name });
      }
    }
  }
  return { steps, writeCommands, classified };
}

/** A temporary copy of the guard source, rewritten by `edit`, removed after `use`. */
function withGuardSource(edit, use) {
  const dir = mkdtempSync(join(tmpdir(), "g6-ops-guard-"));
  try {
    const source = readFileSync(OPS_RUN_COMMANDS, "utf8");
    const edited = edit(source);
    assert.notEqual(edited, source, "the synthetic guard edit changed nothing");
    const file = join(dir, "commands.ts");
    writeFileSync(file, edited);
    return use(pathToFileURL(file), file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A temporary manifest directory holding `files`, removed after `use`. */
function withManifests(files, use) {
  const dir = mkdtempSync(join(tmpdir(), "g6-ops-manifests-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(dir, name), content);
    }
    return use(pathToFileURL(`${dir}/`), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("1. the constants: find and update only, and a class for every step", () => {
  assert.deepEqual(OPS_RUN_DML_ACTIONS, ["find", "update"]);
  assert.ok(Object.isFrozen(OPS_RUN_DML_ACTIONS));
  assert.ok(!OPS_RUN_DML_ACTIONS.includes("insert"));
  assert.ok(!OPS_RUN_DML_ACTIONS.includes("remove"));
  assert.ok(Object.isFrozen(OPS_RUN_STEP_CLASSES));
  assert.deepEqual(OPS_RUN_STEP_CLASSES, {
    "backfill-gototrack-detection-retention": "dml",
    "g6-roles-create": "roles",
    "g6-roles-drift": "check",
    "g6-roles-revoke": "roles",
    "images-coverage": "check",
    "images-off": "ddl",
    "images-on": "ddl",
    "oplog-retention": "ddl",
    "oplog-window": "check",
    "preimage-storage": "check",
    "purge-identity-documents": "dml",
    "sync-barrier": "barrier",
  });
  assert.ok(OPS_RUN_MANIFESTS instanceof URL);
  assert.ok(OPS_RUN_MANIFESTS.href.endsWith("/apps/ops-run/manifests/"));
});

test("2. the committed manifests give find and update on users and gogosense_detection_events, deep-frozen and stable", () => {
  const grants = opsRunGrants();
  assert.deepEqual(grants, [
    { collection: "gogosense_detection_events", actions: ["find", "update"] },
    { collection: "users", actions: ["find", "update"] },
  ]);
  for (const frozen of [grants, ...grants, ...grants.map((g) => g.actions)]) {
    assert.ok(Object.isFrozen(frozen));
  }
  assert.equal(JSON.stringify(opsRunGrants()), JSON.stringify(grants));
  assert.deepEqual(opsRunGrants(OPS_RUN_MANIFESTS), grants);
  // One grant per committed manifest ns, read independently of the module.
  const manifestNames = readdirSync(OPS_RUN_MANIFESTS).filter((name) =>
    name.endsWith(".json"),
  );
  const namespaces = manifestNames.map(
    (name) =>
      JSON.parse(readFileSync(new URL(name, OPS_RUN_MANIFESTS), "utf8")).ns,
  );
  assert.deepEqual(
    grants.map((g) => g.collection),
    [...new Set(namespaces)].sort(),
  );
});

test("3. grants are distinct, sorted and ignore files that are not JSON", () => {
  withManifests(
    {
      "b.json": JSON.stringify({ ns: "zeta", extra: 1 }),
      "a.json": JSON.stringify({ ns: "alpha" }),
      "c.json": JSON.stringify({ ns: "zeta" }),
      "notes.txt": "not a manifest",
    },
    (dir) => {
      assert.deepEqual(opsRunGrants(dir), [
        { collection: "alpha", actions: ["find", "update"] },
        { collection: "zeta", actions: ["find", "update"] },
      ]);
    },
  );
  withManifests({}, (dir) => assert.deepEqual(opsRunGrants(dir), []));
  // A plain path, or a URL without its trailing slash, names the same directory.
  withManifests({ "a.json": JSON.stringify({ ns: "alpha" }) }, (url, path) => {
    const expected = [{ collection: "alpha", actions: ["find", "update"] }];
    assert.deepEqual(opsRunGrants(path), expected);
    assert.deepEqual(opsRunGrants(pathToFileURL(path)), expected);
  });
});

test("4. a bad manifest throws G6_OPS_MANIFEST_INVALID and never echoes its content or path", () => {
  const CANARY = "canary-ops-manifest-6071";
  const bad = [
    `{"ns":"${CANARY}`,
    "",
    JSON.stringify([CANARY]),
    JSON.stringify(null),
    JSON.stringify({ collection: CANARY }),
    JSON.stringify({ ns: 42 }),
    JSON.stringify({ ns: "" }),
    JSON.stringify({ ns: `${CANARY} x` }),
    JSON.stringify({ ns: `${CANARY}$` }),
    JSON.stringify({ ns: `.${CANARY}` }),
    JSON.stringify({ ns: `system.${CANARY}` }),
    JSON.stringify({ ns: "sync_barrier" }),
    JSON.stringify({ ns: `${CANARY}`.repeat(10) }),
  ];
  for (const content of bad) {
    withManifests(
      {
        "a.json": JSON.stringify({ ns: "users" }),
        [`${CANARY}.json`]: content,
      },
      (dir, path) => {
        assert.throws(
          () => opsRunGrants(dir),
          (error) => {
            assert.ok(error instanceof G6RoleError, "not a G6RoleError");
            assert.equal(error.code, "G6_OPS_MANIFEST_INVALID");
            assert.ok(error.message.startsWith("G6_OPS_MANIFEST_INVALID: "));
            assert.ok(!error.message.includes(CANARY), "echoed the content");
            assert.ok(!error.message.includes(path), "echoed the path");
            return true;
          },
        );
      },
    );
  }
  const missing = pathToFileURL(join(tmpdir(), `${CANARY}-absent/`));
  assert.throws(
    () => opsRunGrants(missing),
    (error) => {
      assert.equal(error.code, "G6_OPS_MANIFEST_INVALID");
      assert.ok(!error.message.includes(CANARY));
      return true;
    },
  );
});

test("5. THE PIN: every collection an ops-run step writes is granted, no grant is spare, and the guard allows no unmodelled write", async () => {
  const { steps, writeCommands, classified } = await liveOpsRun();
  // Not vacuous: the registry has the classified steps and the guard allows
  // the update the grants model.
  assert.deepEqual(
    steps.map((step) => step.id).sort(),
    Object.keys(OPS_RUN_STEP_CLASSES).sort(),
  );
  assert.ok(
    writeCommands.some(
      ({ database, name }) => database === "target" && name === "update",
    ),
  );
  // The guard's map, read from its source, is exactly the writes the ops
  // roles and G6 role-plan steps model, and classifyCommand agrees with it.
  assert.deepEqual(writeCommands.map(writeKey), [
    "createRole@admin",
    "dropRole@admin",
    "replSetResizeOplog@admin",
    "setClusterParameter@admin",
    "updateRole@admin",
    "collMod@target",
    "insert@target",
    "update@target",
  ]);
  assert.deepEqual(
    classified.map(writeKey).sort(),
    writeCommands.map(writeKey).sort(),
  );
  // insert is ops_barrier's (insert on sync_barrier only): the guard refuses
  // it into any other collection, and on admin.
  const { classifyCommand } =
    await import("../../../apps/ops-run/src/commands.ts");
  for (const collection of ["users", "offers", "system.sync_barrier"]) {
    assert.equal(
      classifyCommand("target", { ...BARRIER_INSERT, insert: collection }).kind,
      "forbidden",
      collection,
    );
  }
  assert.equal(classifyCommand("admin", BARRIER_INSERT).kind, "forbidden");
  assert.deepEqual(
    opsRunCoverageProblems({ steps, grants: opsRunGrants(), writeCommands }),
    [],
  );
});

test("6. each synthetic gap yields exactly one problem", async () => {
  const live = await liveOpsRun();
  const grants = opsRunGrants();
  const purge = live.steps.find((s) => s.id === "purge-identity-documents");
  const problems = (overrides) =>
    opsRunCoverageProblems({
      steps: live.steps,
      grants,
      writeCommands: live.writeCommands,
      ...overrides,
    });

  const cases = [
    [
      "an unclassified step",
      { steps: [...live.steps, { id: "new-step", kind: "check" }] },
      /^step new-step: not classified/,
    ],
    [
      "a dml step writing withdraws",
      {
        steps: [...live.steps, { id: "fake-dml", inputs: { ns: "withdraws" } }],
        classes: { ...OPS_RUN_STEP_CLASSES, "fake-dml": "dml" },
      },
      /^step fake-dml: names withdraws, which no ops grant covers/,
    ],
    [
      "a dml step without inputs",
      {
        steps: live.steps.map((step) =>
          step === purge
            ? { id: step.id, kind: step.kind, preApplyDump: step.preApplyDump }
            : step,
        ),
      },
      /^step purge-identity-documents: a dml step must name its collection/,
    ],
    [
      "an orphan grant",
      {
        grants: [
          ...grants,
          { collection: "withdraws", actions: ["find", "update"] },
        ],
      },
      /^grant withdraws: no dml step names it/,
    ],
    [
      "a grant that lacks update",
      {
        grants: grants.map((g) =>
          g.collection === "users"
            ? { collection: "users", actions: ["find"] }
            : g,
        ),
      },
      /^grant users: lacks update/,
    ],
    [
      "a grant that holds insert",
      {
        grants: grants.map((g) =>
          g.collection === "users"
            ? { collection: "users", actions: ["find", "insert", "update"] }
            : g,
        ),
      },
      /^grant users: holds insert/,
    ],
    [
      "a guard that allows insert on admin",
      {
        writeCommands: [
          ...live.writeCommands,
          { database: "admin", name: "insert" },
        ],
      },
      /^guard: allows insert on admin/,
    ],
    [
      "a guard that allows the barrier insert with no live barrier step",
      {
        steps: live.steps.filter((step) => step.id !== "sync-barrier"),
        classes: Object.fromEntries(
          Object.entries(OPS_RUN_STEP_CLASSES).filter(
            ([id]) => id !== "sync-barrier",
          ),
        ),
      },
      /^guard: allows insert on target, which only a barrier step needs, and none is live/,
    ],
    [
      "a barrier step that names a collection",
      {
        steps: live.steps.map((step) =>
          step.id === "sync-barrier"
            ? { id: step.id, kind: step.kind, inputs: { ns: "users" } }
            : step,
        ),
      },
      /^step sync-barrier: a barrier step names a collection/,
    ],
    [
      "a guard that allows update on admin",
      {
        writeCommands: [
          ...live.writeCommands,
          { database: "admin", name: "update" },
        ],
      },
      /^guard: allows update on admin/,
    ],
    [
      "a guard that allows another target write",
      {
        writeCommands: [
          ...live.writeCommands,
          { database: "target", name: "createIndexes" },
        ],
      },
      /^guard: allows createIndexes on target/,
    ],
    // bulkWrite on admin inserts, updates and deletes across collections on
    // 8.0, and findandmodify is the lowercase alias the server accepts: a guard
    // that allows either is a write the ops roles do not model, wherever it runs.
    [
      "a guard that allows bulkWrite on admin",
      {
        writeCommands: [
          ...live.writeCommands,
          { database: "admin", name: "bulkWrite" },
        ],
      },
      /^guard: allows bulkWrite on admin/,
    ],
    [
      "a guard that allows findandmodify on the target",
      {
        writeCommands: [
          ...live.writeCommands,
          { database: "target", name: "findandmodify" },
        ],
      },
      /^guard: allows findandmodify on target/,
    ],
    [
      "a guard that allows collMod on admin",
      {
        writeCommands: [
          ...live.writeCommands,
          { database: "admin", name: "collMod" },
        ],
      },
      /^guard: allows collMod on admin/,
    ],
    [
      "a class with no live step",
      { classes: { ...OPS_RUN_STEP_CLASSES, "retired-step": "ddl" } },
      /^class retired-step: no live step/,
    ],
    [
      "a dropped class entry",
      {
        classes: Object.fromEntries(
          Object.entries(OPS_RUN_STEP_CLASSES).filter(
            ([id]) => id !== "images-on",
          ),
        ),
      },
      /^step images-on: not classified/,
    ],
    [
      "a ddl step that names a collection",
      {
        steps: live.steps.map((step) =>
          step.id === "images-on"
            ? { id: step.id, kind: step.kind, inputs: { ns: "users" } }
            : step,
        ),
      },
      /^step images-on: a ddl step names a collection/,
    ],
    [
      "a write step classified as a check",
      {
        classes: { ...OPS_RUN_STEP_CLASSES, "oplog-retention": "check" },
      },
      /^step oplog-retention: classified check but its kind is absent/,
    ],
  ];
  for (const [what, overrides, expected] of cases) {
    const found = problems(overrides);
    assert.equal(found.length, 1, `${what}: ${JSON.stringify(found)}`);
    assert.match(found[0], expected, what);
  }

  // Malformed inputs are reported rather than passing vacuously.
  assert.deepEqual(opsRunCoverageProblems({ steps: live.steps, grants }), [
    "writeCommands: must be an array",
  ]);
});

/** The source of a step file with block and line comments removed. */
function codeOf(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .map((line) => line.replace(/\s\/\/\s.*$/, ""))
    .join("\n");
}

test("7. every update command in the ops-run steps targets the manifest ns", () => {
  const files = readdirSync(STEPS_DIR).filter((name) => name.endsWith(".ts"));
  assert.ok(files.length > 0);
  const targets = [];
  for (const name of files) {
    const code = codeOf(readFileSync(new URL(name, STEPS_DIR), "utf8"));
    for (const match of code.matchAll(/\bupdate\s*:\s*([^,}\n]+)/g)) {
      targets.push([name, match[1].trim()]);
    }
  }
  // Not vacuous: each DML step sends its update.
  assert.deepEqual(targets.map(([name]) => name).sort(), [
    "backfill-gototrack-detection-retention.ts",
    "purge-identity-documents.ts",
  ]);
  for (const [name, target] of targets) {
    assert.equal(target, "manifest.ns", `${name} sends an update elsewhere`);
  }
  // The comment filter works: a commented-out update is ignored.
  assert.equal(
    codeOf("// update: other\n/* update: other */\nupdate: manifest.ns,"),
    "\nupdate: manifest.ns,",
  );
});

test("7b. every insert command in the ops-run steps targets sync_barrier, from the sync-barrier step alone", () => {
  const files = readdirSync(STEPS_DIR).filter((name) => name.endsWith(".ts"));
  const targets = [];
  for (const name of files) {
    const code = codeOf(readFileSync(new URL(name, STEPS_DIR), "utf8"));
    for (const match of code.matchAll(/\binsert\s*:\s*([^,}\n]+)/g)) {
      targets.push([name, match[1].trim()]);
    }
  }
  assert.deepEqual(targets, [["sync-barrier.ts", "SYNC_BARRIER_COLLECTION"]]);
});

test("8. opsRunGuardWrites reads the guard's WRITE_COMMANDS map, so a write added there fails the pin", async () => {
  assert.ok(OPS_RUN_COMMANDS instanceof URL);
  assert.ok(OPS_RUN_COMMANDS.href.endsWith("/apps/ops-run/src/commands.ts"));
  const writes = opsRunGuardWrites();
  assert.deepEqual(writes, [
    { database: "admin", name: "createRole" },
    { database: "admin", name: "dropRole" },
    { database: "admin", name: "replSetResizeOplog" },
    { database: "admin", name: "setClusterParameter" },
    { database: "admin", name: "updateRole" },
    { database: "target", name: "collMod" },
    { database: "target", name: "insert" },
    { database: "target", name: "update" },
  ]);
  for (const frozen of [writes, ...writes]) assert.ok(Object.isFrozen(frozen));
  assert.deepEqual(opsRunGuardWrites(OPS_RUN_COMMANDS), writes);

  const { steps } = await liveOpsRun();
  const grants = opsRunGrants();
  const anchor = '  ["setClusterParameter", "admin"],\n';
  // A guard that adds bulkWrite on admin or the findandmodify alias on the
  // target: the parse sees the entry and the pin names it.
  for (const [entry, expected] of [
    ['  ["bulkWrite", "admin"],\n', /^guard: allows bulkWrite on admin/],
    [
      '  ["findandmodify", "target"],\n',
      /^guard: allows findandmodify on target/,
    ],
  ]) {
    withGuardSource(
      (source) => source.replace(anchor, `${anchor}${entry}`),
      (url, path) => {
        for (const file of [url, path]) {
          const found = opsRunCoverageProblems({
            steps,
            grants,
            writeCommands: opsRunGuardWrites(file),
          });
          assert.equal(found.length, 1, JSON.stringify(found));
          assert.match(found[0], expected);
        }
      },
    );
  }
  // A commented-out entry is not a write.
  withGuardSource(
    (source) => source.replace(anchor, `${anchor}  // ["delete", "target"],\n`),
    (url) => assert.deepEqual(opsRunGuardWrites(url), writes),
  );
});

test("9. a guard source the parse cannot read throws G6_OPS_GUARD_INVALID and never echoes its content or path", () => {
  const CANARY = "canaryGuardWrite6072";
  const anchor = '  ["setClusterParameter", "admin"],\n';
  const declaration = /^const WRITE_COMMANDS\b/m;
  const edits = [
    // An entry that is not a ["name", "database"] literal.
    (source) => source.replace(anchor, `${anchor}  [${CANARY}, "admin"],\n`),
    (source) => source.replace(anchor, `${anchor}  ...${CANARY},\n`),
    (source) => source.replace(anchor, `${anchor}  ["${CANARY}", admin],\n`),
    // A later mutation of the map.
    (source) => `${source}\nWRITE_COMMANDS.set("${CANARY}", "admin");\n`,
    // No declaration, or two.
    (source) => source.replace(declaration, `const ${CANARY}_COMMANDS`),
    (source) =>
      `${source}\nconst WRITE_COMMANDS = new Map([["${CANARY}", "admin"]]);\n`,
    // The same write listed twice.
    (source) => source.replace(anchor, `${anchor}${anchor}`),
  ];
  for (const edit of edits) {
    withGuardSource(edit, (url, path) => {
      assert.throws(
        () => opsRunGuardWrites(url),
        (error) => {
          assert.ok(error instanceof G6RoleError, "not a G6RoleError");
          assert.equal(error.code, "G6_OPS_GUARD_INVALID");
          assert.ok(error.message.startsWith("G6_OPS_GUARD_INVALID: "));
          assert.ok(!error.message.includes(CANARY), "echoed the content");
          assert.ok(!error.message.includes(path), "echoed the path");
          return true;
        },
      );
    });
  }
  const missing = pathToFileURL(join(tmpdir(), `${CANARY}-absent.ts`));
  assert.throws(
    () => opsRunGuardWrites(missing),
    (error) => {
      assert.equal(error.code, "G6_OPS_GUARD_INVALID");
      assert.ok(!error.message.includes(CANARY));
      return true;
    },
  );
});
