// W1 S5 kit: the database phases (design D1-D14). The session is a fake that
// answers each read by its trailing marker (/* q:name */). Writes are recorded,
// not executed. The real pg runner refuses under node --test, and this file
// never spawns the CLI.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { READ_MODELS } from "../../../packages/db/src/roles/admin-definer-grants.ts";
import { SNAPSHOT_QUERY } from "../../../packages/db/src/roles/role-diff.ts";
import { buildPlan } from "../w1-s5/plan.mjs";
import { runDb } from "../w1-s5/db.mjs";
import * as runners from "../w1-s5/runners.mjs";
import { main } from "../w1-s5-preview.mjs";
import { fingerprintOf } from "../w1-s5/credential.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const TARGET = "9449821c14a17f7a";
/** The opening line of the role snapshot query (packages/db/src/roles/role-diff.ts). */
const SNAPSHOT_QUERY_MARK = "-- role-diff snapshot v1";
const CONN = ["postgresql://fixture_user.k660wozwfvzq:", ["sentinel", "fixture", "pw"].join("-"), "@aws-ap-southeast-1-2.pg.psdb.cloud:5432/postgres?sslmode=verify-full"].join("");
const SENTINEL = ["sentinel", "fixture", "pw"].join("-");
test("a caller fingerprint cannot open a foreign origin or branch through either S5 database command", async () => {
  const pinned = { host: "aws-ap-southeast-1-2.pg.psdb.cloud", port: 5432, database: "postgres", user: "fixture_user.k660wozwfvzq" };
  for (const patch of [
    { host: "alias.example.test" },
    { database: "gogocash-preview" },
    { user: "fixture_user.otherbranch" },
    { user: "fixture_user" },
    { user: "fixture_user.k660wozwfvzq.extra" },
  ]) {
    const origin = { ...pinned, ...patch };
    const conn = `postgresql://${origin.user}:${SENTINEL}@${origin.host}:5432/${origin.database}?sslmode=verify-full`;
    for (const command of [["db", "--preflight"], ["roles-diff"]]) {
      let opens = 0;
      const h = harness({ isTTY: false, stdin: () => conn });
      const code = await main([...command, "--expect-target", fingerprintOf(origin), "--conn-stdin"], h.io, {
        pg: async () => { opens += 1; return fakeSession(); },
      });
      assert.equal(opens, 0, "target refusal must precede every database connection");
      assert.equal(code, 2);
      assert.ok(!h.stderr().includes(SENTINEL));
    }
  }
});
const readRepo = (relative) => readFileSync(join(ROOT, relative), "utf8");
const md5 = (text) => createHash("md5").update(text, "utf8").digest("hex");

const DRAFT_TEXTS = {
  "packages/db/ddl/draft/admin-session.sql": "SELECT 'draft:admin-session';\n",
  "packages/db/ddl/draft/w1-reads.sql": "SELECT 'draft:w1-reads';\n",
  "packages/db/ddl/draft/w1-public-reads.sql": "SELECT 'draft:w1-public-reads';\n",
};
const ROLES_TEXT = readRepo("packages/db/roles/roles.sql");
const HANDOFF_TEXT = readRepo("packages/db/roles/admin-definer-owner.sql");
const readFile = (relative) => DRAFT_TEXTS[relative] ?? readRepo(relative);
const planFor = () => buildPlan({ draft: "definers", expectTarget: TARGET, readFile });

const OWNER_OF = new Map();
const MD5_OF = new Map();
for (const model of READ_MODELS) {
  for (const def of model.functions) {
    OWNER_OF.set(def.signature, model.owner);
    MD5_OF.set(def.signature, md5(def.body));
  }
}
const ownerOf = (sig) => OWNER_OF.get(sig);

/** The default answers of a healthy preview: every precondition holds and every object exists. */
function happy(overrides = {}) {
  return {
    facts: () => [
      {
        version: 180006,
        in_recovery: false,
        can_createrole: true,
        applier: "fixture_applier",
        database: "postgres",
        createrole_self_grant: null,
        ssl: true,
      },
    ],
    lock: () => [{ locked: true }],
    admin: ([names]) => names.map((role) => ({ role, admin: true })),
    owners: () => [{ missing: 0 }],
    "load-window": () => [{ role_exists: false, owned: 0, can_create: false }],
    bridge: ([schemas]) => schemas.map(() => ({ present: true })),
    tables: ([names]) => names.map(() => ({ present: true })),
    "step-functions": ([sigs]) => sigs.map(() => ({ present: false, body_md5: null })),
    "post-functions": ([sigs]) => sigs.map((sig) => ({ present: true, owner: ownerOf(sig) })),
    privileges: ([owners]) => owners.map(() => ({ table_present: true, column_present: true, granted: true })),
    ...overrides,
  };
}

/** A recording session. Reads are answered from `responders` by marker; writes are logged only. */
function fakeSession({ responders = happy(), failOn = () => null, notices = [], snapshotRows = null } = {}) {
  const log = [];
  let queued = [...notices];
  let ended = 0;
  return {
    log,
    endCalls: () => ended,
    async query(text, params = undefined, options = {}) {
      log.push({ text, params, raw: options.raw === true });
      if (/^\s*SET\b/.test(text)) return { rows: [] };
      if (snapshotRows !== null && text.includes(SNAPSHOT_QUERY_MARK)) return { rows: snapshotRows };
      const marker = /\/\* q:([a-z-]+) \*\/\s*$/.exec(text);
      if (marker !== null) {
        const respond = responders[marker[1]];
        if (respond === undefined) throw new Error(`no responder for ${marker[1]}`);
        return { rows: respond(params ?? []) };
      }
      const failure = failOn(text);
      if (failure !== null) throw Object.assign(new Error(failure.message), { code: failure.code });
      return { rows: [] };
    },
    notices: () => queued.splice(0),
    async end() {
      ended += 1;
    },
  };
}

function harness(overrides = {}) {
  const out = [];
  const err = [];
  return {
    io: { out: (line) => out.push(line), err: (line) => err.push(line), env: {}, ...overrides },
    stdout: () => out.join("\n"),
    stderr: () => err.join("\n"),
  };
}

const writes = (session) => session.log.map((entry) => entry.text).filter((text) => !/\/\* q:[a-z-]+ \*\/\s*$/.test(text) && !/^\s*SET\b/.test(text));
const sentDraft = (session, label) => session.log.some((entry) => entry.text.includes(`'${label}'`));

test("D1: the happy path reads, then wraps each draft, sends the roles file and the hand-off, then post-checks", async () => {
  const session = fakeSession();
  const h = harness();
  assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 0);
  assert.match(session.log[0].text, /^SET application_name='w1-s5-preview'/);
  const labels = writes(session).map((text) => {
    if (text === "BEGIN" || text === "COMMIT") return text;
    if (text === ROLES_TEXT) return "roles";
    if (text === HANDOFF_TEXT) return "hand-off";
    return text.match(/'(draft:[a-z0-9-]+)'/)[1];
  });
  assert.deepEqual(labels, [
    "BEGIN",
    "draft:admin-session",
    "COMMIT",
    "BEGIN",
    "draft:w1-reads",
    "COMMIT",
    "BEGIN",
    "draft:w1-public-reads",
    "COMMIT",
    "roles",
    "hand-off",
  ]);
  const markers = session.log.map((entry) => entry.text.match(/\/\* q:([a-z-]+) \*\//)?.[1]).filter(Boolean);
  assert.deepEqual(markers.slice(-2), ["post-functions", "privileges"]);
  assert.match(h.stdout(), /^w1-s5: committed draft:admin-session$/m);
  assert.match(h.stdout(), /^w1-s5: next: node scripts\/migration\/w1-s5-preview\.mjs roles-diff --expect-target 9449821c14a17f7a$/m);
});

test("D2: a missing or wrong confirmation, or a fingerprint that is not the target, exits 2 before the pg runner", async () => {
  const url = CONN;
  const spy = () => {
    spy.calls += 1;
    throw new Error("pg must not run");
  };
  spy.calls = 0;
  const wrongDigest = harness({ isTTY: false, stdin: () => `${url}\n` });
  assert.equal(
    await main(["db", "--apply", "--expect-target", TARGET, "--confirm-plan-digest", "0000000000000000", "--conn-stdin"], wrongDigest.io, { pg: spy }),
    2,
  );
  const noDigest = harness({ isTTY: false, stdin: () => `${url}\n` });
  assert.equal(await main(["db", "--apply", "--expect-target", TARGET, "--conn-stdin"], noDigest.io, { pg: spy }), 2);
  const wrongTarget = harness({ isTTY: false, stdin: () => `${url}\n` });
  assert.equal(await main(["db", "--preflight", "--expect-target", "1234567890abcdef", "--conn-stdin"], wrongTarget.io, { pg: spy }), 2);
  assert.match(wrongDigest.stderr(), /confirm-plan-digest does not match this plan/);
  assert.match(noDigest.stderr(), /confirm-plan-digest is required with --apply/);
  assert.match(wrongTarget.stderr(), /not the expected target/);
  assert.equal(spy.calls, 0);
  for (const h of [wrongDigest, noDigest, wrongTarget]) assert.ok(!h.stderr().includes(SENTINEL));
  const noTarget = harness();
  assert.equal(await main(["db", "--preflight", "--conn-stdin"], noTarget.io, { pg: spy }), 2);
  assert.match(noTarget.stderr(), /--expect-target is required/);
});

const PRECONDITIONS = [
  ["version 170006", happy({ facts: () => [{ ...happy().facts()[0], version: 170006 }] })],
  ["a replica", happy({ facts: () => [{ ...happy().facts()[0], in_recovery: true }] })],
  ["no CREATEROLE", happy({ facts: () => [{ ...happy().facts()[0], can_createrole: false }] })],
  ["the lock is not held", happy({ lock: () => [{ locked: false }] })],
  ["no ADMIN on a manifest role", happy({ admin: ([names]) => names.map((role, i) => ({ role, admin: i !== 0 })) })],
  ["blocked owners", happy({ owners: () => [{ missing: 2 }] })],
  ["etl_loader owns an object", happy({ "load-window": () => [{ role_exists: true, owned: 1, can_create: false }] })],
  ["etl_loader has CREATE", happy({ "load-window": () => [{ role_exists: true, owned: 0, can_create: true }] })],
  ["caught_up_at missing", happy({ bridge: ([schemas, , columns]) => columns.map((c) => ({ present: c !== "caught_up_at" })) })],
  ["a missing w1-reads table", happy({ tables: ([names]) => names.map(() => ({ present: false })) })],
  ["a mixed definer set", happy({ "step-functions": ([sigs]) => sigs.map((sig, i) => ({ present: i === 0, body_md5: MD5_OF.get(sig) })) })],
  ["a stale definer body", happy({ "step-functions": ([sigs]) => sigs.map(() => ({ present: true, body_md5: "0".repeat(32) })) })],
];

test("D3: each precondition exits 4 and sends no DDL", async () => {
  for (const [label, responders] of PRECONDITIONS) {
    const session = fakeSession({ responders });
    const h = harness();
    assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 4, label);
    assert.equal(writes(session).length, 0, `${label}: no write sent`);
    assert.ok(!sentDraft(session, "draft:w1-reads"), label);
  }
  const bridge = fakeSession({ responders: PRECONDITIONS[8][1] });
  const bridgeOut = harness();
  await runDb({ mode: "apply", session: bridge, plan: planFor(), io: bridgeOut.io });
  assert.match(bridgeOut.stderr(), /sync\.checkpoint\.caught_up_at/);
  assert.match(bridgeOut.stderr(), /d4p-run-runbook §6 step 1/);
  const reads = fakeSession({ responders: PRECONDITIONS[9][1] });
  const readsOut = harness();
  await runDb({ mode: "apply", session: reads, plan: planFor(), io: readsOut.io });
  assert.match(readsOut.stderr(), /the D4-P load/);
});

test("D4: an absent forward_pause or ownership table applies, prints as optional, and a plain pg_stat_ssl value is info only", async () => {
  const responders = happy({
    facts: () => [{ ...happy().facts()[0], ssl: false }],
    tables: ([names]) => names.map((name) => ({ present: !/forward_pause|ownership/.test(name) })),
    privileges: ([owners, tables]) =>
      owners.map((_, i) => ({ table_present: !/forward_pause|ownership/.test(tables[i]), column_present: true, granted: true })),
  });
  const session = fakeSession({ responders });
  const h = harness();
  assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 0);
  assert.match(h.stdout(), /^w1-s5: optional sync\.forward_pause: absent \(/m);
  assert.match(h.stdout(), /^w1-s5: info ssl=false$/m);
});

test("D5: an all-current draft step is skipped and its file is never sent", async () => {
  const current = happy({
    "step-functions": ([sigs]) => sigs.map((sig) => ({ present: true, body_md5: MD5_OF.get(sig) })),
  });
  const session = fakeSession({ responders: current });
  const h = harness();
  assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 0);
  assert.match(h.stdout(), /^w1-s5: skip draft:admin-session \(already applied, bodies current\)$/m);
  assert.ok(!sentDraft(session, "draft:admin-session"));
});

test("D6: a wrap step that fails with 42723 is rolled back, prints the code, sends no later step, and prints no file text", async () => {
  const session = fakeSession({
    failOn: (text) => (text.includes("'draft:w1-reads'") ? { code: "42723", message: "function already exists" } : null),
  });
  const h = harness();
  assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 1);
  const texts = writes(session);
  assert.ok(texts.includes("ROLLBACK"), "ROLLBACK sent");
  assert.ok(!sentDraft(session, "draft:w1-public-reads"), "later steps not sent");
  assert.ok(!texts.includes(HANDOFF_TEXT), "hand-off not sent");
  assert.match(h.stderr(), /FAIL draft:w1-reads sqlstate=42723/);
  assert.ok(!h.stdout().includes("'draft:w1-reads'") && !h.stderr().includes("'draft:w1-reads'"));
});

test("D7: a self step that fails with 42501 stops before the hand-off", async () => {
  const session = fakeSession({
    failOn: (text) => (text === ROLES_TEXT ? { code: "42501", message: "permission denied to create role" } : null),
  });
  const h = harness();
  assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 1);
  assert.ok(!writes(session).includes(HANDOFF_TEXT));
  assert.match(h.stderr(), /FAIL roles sqlstate=42501/);
});

test("D8: each post-check fault exits 1 and names the item", async () => {
  const cases = [
    [
      "a function owned by postgres",
      happy({ "post-functions": ([sigs]) => sigs.map((sig, i) => ({ present: true, owner: i === 0 ? "postgres" : ownerOf(sig) })) }),
      /owned by postgres/,
    ],
    [
      "admin_fn_owner without SELECT on caught_up_at",
      happy({
        privileges: ([owners, tables, cols]) =>
          owners.map((_, i) => ({
            table_present: true,
            column_present: true,
            granted: !(tables[i] === '"sync"."checkpoint"' && cols[i] === "caught_up_at"),
          })),
      }),
      /admin_fn_owner lacks SELECT on sync\.checkpoint\.caught_up_at/,
    ],
    [
      "forward_pause present without the grant",
      happy({
        privileges: ([owners, tables]) =>
          owners.map((_, i) => ({ table_present: true, column_present: true, granted: tables[i] !== '"sync"."forward_pause"' })),
      }),
      /re-run db --apply/,
    ],
    [
      "a declared column missing from a present table",
      happy({ privileges: ([owners]) => owners.map((_, i) => ({ table_present: true, column_present: i !== 0, granted: true })) }),
      /declared column missing/,
    ],
  ];
  for (const [label, responders, expected] of cases) {
    const session = fakeSession({ responders });
    const h = harness();
    assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 1, label);
    assert.match(h.stderr(), expected, label);
  }
});

test("D9: a notice is printed after its step, with its message redacted", async () => {
  const session = fakeSession({
    notices: [{ severity: "WARNING", message: "grant to postgresql://u:pw@db.example.test:5432/x" }],
  });
  const h = harness();
  assert.equal(await runDb({ mode: "apply", session, plan: planFor(), io: h.io }), 0);
  assert.match(h.stdout(), /^w1-s5: notice: WARNING /m);
  assert.ok(!h.stdout().includes("db.example.test") && !h.stdout().includes("pw@"));
});

test("D10: a connect failure exits 1 and prints only the error code", async () => {
  const url = CONN;
  const h = harness({ isTTY: false, stdin: () => `${url}\n` });
  const code = await main(["db", "--preflight", "--expect-target", TARGET, "--conn-stdin"], h.io, {
    pg: async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND db.example.test"), { code: "ENOTFOUND" });
    },
  });
  assert.equal(code, 1);
  assert.match(h.stderr(), /ENOTFOUND/);
  assert.ok(!h.stderr().includes("db.example.test"));
});

test("D11: in a preflight every query starts with SELECT or SET", async () => {
  const session = fakeSession();
  assert.equal(await runDb({ mode: "preflight", session, plan: planFor(), io: harness().io }), 0);
  assert.ok(session.log.length > 5);
  for (const entry of session.log) assert.match(entry.text.trimStart(), /^(SELECT|SET)\b/);
});

test("D12: the session is ended on the success, refusal and failure paths", async () => {
  const url = CONN;
  for (const responders of [happy(), happy({ facts: () => [{ ...happy().facts()[0], version: 170006 }] })]) {
    const session = fakeSession({ responders });
    const h = harness({ isTTY: false, stdin: () => `${url}\n` });
    await main(["db", "--preflight", "--expect-target", TARGET, "--conn-stdin"], h.io, { pg: async () => session });
    assert.equal(session.endCalls(), 1);
  }
});

test("D13: every declared body's md5 equals the body_md5 literal in the hand-off file", () => {
  const literals = new Map(
    [...HANDOFF_TEXT.matchAll(/\('([^']+)', (?:true|false), '[a-z_]+', ARRAY(?:\[[^\]]*\])::text\[\], '(?:sql|plpgsql)', '([0-9a-f]{32})'\)/g)].map(
      (m) => [m[1], m[2]],
    ),
  );
  let checked = 0;
  for (const model of READ_MODELS) {
    for (const def of model.functions) {
      assert.equal(literals.get(def.signature), md5(def.body), def.signature);
      checked += 1;
    }
  }
  assert.equal(checked, 27);
});

test("D14: the privileges query's (owner, table, column) set equals the READ_MODELS declarations", async () => {
  const session = fakeSession();
  await runDb({ mode: "apply", session, plan: planFor(), io: harness().io });
  const query = session.log.find((entry) => /\/\* q:privileges \*\/\s*$/.test(entry.text));
  const sent = new Set(query.params[0].map((owner, i) => `${owner}|${query.params[1][i].replaceAll('"', "")}|${query.params[2][i]}`));
  const declared = new Set();
  for (const model of READ_MODELS) {
    for (const def of model.functions) {
      for (const [table, columns] of Object.entries(def.reads)) {
        for (const column of columns) declared.add(`${model.owner}|${table}|${column}`);
      }
    }
  }
  assert.deepEqual([...sent].sort(), [...declared].sort());
});

// roles-diff (design D15-D19): the snapshot is read once, the pure role diff runs on it, and
// the evidence files go outside every checkout.

const FIXTURE = readRepo("packages/db/test/role-diff-fixtures/preview-2026-10-07.json");

/** A role-diff runner that records its argv and answers PASS. */
function recordingRoleDiff(result = "PASS", code = 0) {
  const calls = [];
  const run = (argv, io) => {
    calls.push([...argv]);
    io.out(JSON.stringify({ result, counts: {}, missing_roles: [], extra_roles: [] }));
    return code;
  };
  return { run, calls };
}

test("D15: the real diff on the committed preview fixture exits 1 and is missing exactly the two function owners", async () => {
  const session = fakeSession({ responders: happy(), snapshotRows: [[FIXTURE]] });
  const h = harness({ isTTY: false, stdin: () => `${CONN}\n` });
  assert.equal(await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin"], h.io, { pg: async () => session }), 1);
  const line = h.stdout().split("\n").find((entry) => entry.startsWith("w1-s5: roles-diff missing_roles: ")) ?? "";
  assert.deepEqual(line.replace("w1-s5: roles-diff missing_roles: ", "").split(", ").sort(), ["admin_fn_owner", "public_fn_owner"]);
  assert.equal(session.endCalls(), 1);
});

test("D16: a PASS from the runner exits 0, and a snapshot that is not one row and one column exits 1", async () => {
  const pass = recordingRoleDiff("PASS", 0);
  const ok = harness({ isTTY: false, stdin: () => `${CONN}\n` });
  const session = fakeSession({ responders: happy(), snapshotRows: [["{}"]] });
  assert.equal(await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin"], ok.io, { pg: async () => session, roleDiff: pass.run }), 0);
  assert.match(ok.stdout(), /^w1-s5: roles-diff result: PASS$/m);

  const shape = harness({ isTTY: false, stdin: () => `${CONN}\n` });
  const two = fakeSession({ responders: happy(), snapshotRows: [["{}"], ["{}"]] });
  assert.equal(await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin"], shape.io, { pg: async () => two, roleDiff: pass.run }), 1);
  assert.match(shape.stderr(), /snapshot shape/);
});

test("D17: --out inside a checkout exits 2 before any connection; a temp directory gets 0600 files in a 0700 directory, and a second run refuses to overwrite", async () => {
  const spy = () => {
    spy.calls += 1;
    throw new Error("pg must not run");
  };
  spy.calls = 0;
  const inside = harness({ isTTY: false, stdin: () => `${CONN}\n` });
  assert.equal(
    await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin", "--out", join(ROOT, "w1-s5-evidence-test")], inside.io, { pg: spy }),
    2,
  );
  assert.equal(spy.calls, 0);

  const dir = mkdtempSync(join(tmpdir(), "w1-s5-out-"));
  try {
    const out = join(dir, "evidence");
    const run = () =>
      main(
        ["roles-diff", "--expect-target", TARGET, "--conn-stdin", "--out", out],
        harness({ isTTY: false, stdin: () => `${CONN}\n` }).io,
        { pg: async () => fakeSession({ responders: happy(), snapshotRows: [[FIXTURE]] }) },
      );
    assert.equal(await run(), 1);
    assert.equal(statSync(out).mode & 0o777, 0o700);
    for (const name of ["role-snapshot.json", "role-diff.json"]) {
      assert.equal(statSync(join(out, name)).mode & 0o777, 0o600, name);
    }
    assert.equal(await run(), 2, "a second run refuses to overwrite");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D18: --providers must be a .json file in packages/db/roles, reaches the runner as an absolute path, and is omitted when not given", async () => {
  const providers = join(ROOT, "packages", "db", "roles", "provider-roles.json");
  const outside = harness({ isTTY: false, stdin: () => `${CONN}\n` });
  const refused = recordingRoleDiff();
  assert.equal(
    await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin", "--providers", "../x.json"], outside.io, {
      pg: async () => fakeSession({ responders: happy(), snapshotRows: [["{}"]] }),
      roleDiff: refused.run,
    }),
    2,
  );
  assert.equal(refused.calls.length, 0);

  const fromRoot = recordingRoleDiff();
  await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin", "--providers", "packages/db/roles/provider-roles.json"], harness({ isTTY: false, stdin: () => `${CONN}\n` }).io, {
    pg: async () => fakeSession({ responders: happy(), snapshotRows: [["{}"]] }),
    roleDiff: fromRoot.run,
  });
  const argvFromRoot = fromRoot.calls[0];
  assert.equal(argvFromRoot[argvFromRoot.indexOf("--providers") + 1], providers);

  const previous = process.cwd();
  process.chdir(tmpdir());
  try {
    const elsewhere = recordingRoleDiff();
    await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin", "--providers", providers], harness({ isTTY: false, stdin: () => `${CONN}\n` }).io, {
      pg: async () => fakeSession({ responders: happy(), snapshotRows: [["{}"]] }),
      roleDiff: elsewhere.run,
    });
    assert.equal(elsewhere.calls[0][elsewhere.calls[0].indexOf("--providers") + 1], providers);
  } finally {
    process.chdir(previous);
  }

  const none = recordingRoleDiff();
  await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin"], harness({ isTTY: false, stdin: () => `${CONN}\n` }).io, {
    pg: async () => fakeSession({ responders: happy(), snapshotRows: [["{}"]] }),
    roleDiff: none.run,
  });
  assert.equal(none.calls[0].includes("--providers"), false);
});

test("D19: db --apply never calls the role diff", async () => {
  const digest = buildPlan({ draft: "definers", expectTarget: TARGET, readFile: readRepo }).planDigest;
  const spy = () => {
    spy.calls += 1;
    throw new Error("the role diff must not run under db --apply");
  };
  spy.calls = 0;
  const session = fakeSession({ responders: happy() });
  const code = await main(
    ["db", "--apply", "--expect-target", TARGET, "--confirm-plan-digest", digest, "--conn-stdin"],
    harness({ isTTY: false, stdin: () => `${CONN}\n` }).io,
    { pg: async () => session, roleDiff: spy },
  );
  assert.equal(code, 0);
  assert.equal(spy.calls, 0);
  assert.equal(session.endCalls(), 1);
});

test("D20: a query error that the kit does not expect prints FAIL with its phase, SQLSTATE and a redacted message: exit 4 before any DDL, exit 1 after", async () => {
  const url = CONN;
  const preflight = fakeSession({
    responders: happy({
      facts: () => {
        throw Object.assign(new Error(`permission denied reading ${url}`), { code: "42501" });
      },
    }),
  });
  const pre = harness();
  assert.equal(await runDb({ mode: "apply", session: preflight, plan: planFor(), io: pre.io }), 4);
  assert.match(pre.stderr(), /^w1-s5: FAIL preflight sqlstate=42501 permission denied reading <redacted-url>$/m);
  assert.equal(writes(preflight).length, 0, "no DDL before the preflight passes");
  assert.ok(!pre.stderr().includes(SENTINEL) && !pre.stderr().includes("db.example.test"));

  const postCheck = fakeSession({
    responders: happy({
      "post-functions": () => {
        throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
      },
    }),
  });
  const post = harness();
  assert.equal(await runDb({ mode: "apply", session: postCheck, plan: planFor(), io: post.io }), 1);
  assert.match(post.stderr(), /^w1-s5: FAIL post-check sqlstate=42P01 relation does not exist$/m);

  const session = fakeSession({ responders: happy() });
  const failing = session.query;
  session.query = async (text, params, options) => {
    if (text.includes(SNAPSHOT_QUERY_MARK)) throw Object.assign(new Error(`could not read ${url}`), { code: "42501" });
    return failing(text, params, options);
  };
  const h = harness({ isTTY: false, stdin: () => `${CONN}\n` });
  assert.equal(await main(["roles-diff", "--expect-target", TARGET, "--conn-stdin"], h.io, { pg: async () => session, roleDiff: recordingRoleDiff().run }), 1);
  assert.match(h.stderr(), /^w1-s5: FAIL roles-diff sqlstate=42501 could not read <redacted-url>$/m);
  assert.ok(!h.stderr().includes(SENTINEL));
  assert.equal(session.endCalls(), 1, "the session ends on the failure path");
});

test("D21: a raw read keeps a json column as the server's text, through the pinned driver's own query and result", () => {
  const { Query } = runners.pinnedPg();
  const JSON_TEXT = '{"roles":[],"note":"raw"}';
  const firstValue = (config) => {
    const query = new Query(config);
    query.handleRowDescription({ fields: [{ name: "snapshot", dataTypeID: 114, format: "text" }] });
    query.handleDataRow({ fields: [JSON_TEXT] });
    return query._result.rows[0][0];
  };
  // The config the kit sent before the fix: pg's default json parser turns the column into an object.
  assert.equal(typeof firstValue({ text: SNAPSHOT_QUERY, rowMode: "array" }), "object");
  assert.equal(firstValue(runners.queryConfig(SNAPSHOT_QUERY, undefined, { raw: true })), JSON_TEXT);
  assert.deepEqual(runners.queryConfig("select $1", ["x"]), { text: "select $1", values: ["x"] }, "typed reads keep pg's parsers");
});
