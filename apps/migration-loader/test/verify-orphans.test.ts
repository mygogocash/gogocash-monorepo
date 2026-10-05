// Orphans in the D3 verify suite (#3022, plan section 6 step 3: "orphans =
// the D0 census"), on PGlite. The base load is the clean #3029 synthetic
// archive plus one support thread and two support messages. Their scan 7
// sources, all synthetic: withdraws.user_id has a user_id that names no
// user and one unresolvable form (a string that is not an id), and one
// support_messages.thread_id names no thread while the other names the
// planted thread. A clean load passes with the census evaluator's counts;
// each test then changes a clone and checks that the orphans check reports
// the change as its own value-free (ns, path, relation) failure.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { walkDocument } from "../../../packages/data-model/src/bson-walk.ts";
import { archiveBytes, type ArchiveBlock } from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import { doc, objectId, str } from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { verifyLoad, type VerifyReport } from "../src/verify.ts";
import { assertNoCanary, chunks, cleanDocs, EXPECT_DB, namespaces, type FixtureDoc } from "./support/loader-archive.ts";

const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-verify-orphans-"));

const THREAD = "5f00000000000000000000a1";
const MISSING_THREAD = "5f00000000000000000000ff";
const MISSING_USER = "5f00000000000000000000ee";
/** The ids the tests plant; none may reach a report. */
const PLANTED_VALUES = [THREAD, MISSING_THREAD, MISSING_USER];

const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const idBytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

/** The 12 bytes of a document's top-level ObjectId `_id`, as hex. */
function idHexOf(raw: Uint8Array): string {
  const el = walkDocument(raw).find((found) => new TextDecoder().decode(raw.subarray(found.nameStart, found.nameEnd)) === "_id");
  assert.ok(el, "the document has an _id");
  return hexOf(raw.subarray(el.valueStart, el.valueEnd));
}

const ID_META = JSON.stringify({
  options: {},
  indexes: [{ v: { $numberInt: "2" }, key: { _id: { $numberInt: "1" } }, name: "_id_" }],
});

/** The clean fixture plus the support documents, every one synthetic. */
function orphanDocs(): { docs: FixtureDoc[]; userHex: string } {
  const docs = cleanDocs();
  const user = docs.find((item) => item.db === EXPECT_DB && item.collection === "users");
  assert.ok(user, "the fixture has a user");
  const userHex = idHexOf(user.raw);
  const support = (collection: string, ...elements: Uint8Array[]): FixtureDoc => ({
    db: EXPECT_DB,
    collection,
    raw: doc(...elements),
  });
  return {
    userHex,
    docs: [
      ...docs,
      // An in-app thread: both member fields resolve to the user.
      support(
        "support_threads",
        objectId("_id", idBytes(THREAD)),
        str("channel", "in_app"),
        str("channel_user_id", userHex),
        objectId("gogocash_user_id", idBytes(userHex)),
      ),
      support("support_messages", objectId("_id", idBytes("5f00000000000000000000b1")), objectId("thread_id", idBytes(THREAD))),
      support(
        "support_messages",
        objectId("_id", idBytes("5f00000000000000000000b2")),
        objectId("thread_id", idBytes(MISSING_THREAD)),
        str("provider_message_id", "synthetic-provider-2"),
      ),
    ],
  };
}

/** A mongodump archive of `docs` under the fixture's prelude plus the two support namespaces. */
function archiveWithSupport(docs: readonly FixtureDoc[]): Uint8Array {
  const prelude = [
    ...namespaces(),
    { db: EXPECT_DB, collection: "support_threads", type: "collection", metadata: ID_META },
    { db: EXPECT_DB, collection: "support_messages", type: "collection", metadata: ID_META },
  ];
  const byNs = new Map<string, Uint8Array[]>();
  for (const item of docs) {
    const key = `${item.db}.${item.collection}`;
    byNs.set(key, [...(byNs.get(key) ?? []), item.raw]);
  }
  const blocks: ArchiveBlock[] = [];
  for (const { db, collection } of prelude) {
    const body = byNs.get(`${db}.${collection}`);
    if (body !== undefined) blocks.push({ db, collection, docs: body });
  }
  for (const { db, collection, type } of prelude) {
    if (type !== "view") blocks.push({ db, collection, eof: true });
  }
  return archiveBytes({ serverVersion: "8.0.28", namespaces: prelude, blocks });
}

const { docs, userHex } = orphanDocs();
const archive = archiveWithSupport(docs);

let base: PGlite;
let loadReport: LoadReport;

test.before(async () => {
  base = new PGlite();
  const port = await pglitePort({ db: base });
  loadReport = await loadArchive({
    archive: chunks(archive),
    port,
    contracts: inputs.contracts,
    domains: inputs.domains,
    register: inputs.register,
    expectDb: EXPECT_DB,
    spoolDir: mkdtempSync(join(scratch, "load-")),
    runKey: randomBytes(32),
    scope: "present",
  });
  await port.close();
  assert.equal(loadReport.result, "PASS", JSON.stringify(loadReport.failure));
});

test.after(async () => {
  await base?.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function verifyAfter(plant?: (db: PGlite) => Promise<void>): Promise<VerifyReport> {
  const db = (await base.clone()) as PGlite;
  try {
    if (plant !== undefined) await plant(db);
    const port = await pglitePort({ db });
    const verified = await verifyLoad({
      archive: chunks(archive),
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      expectDb: EXPECT_DB,
      spoolDir: mkdtempSync(join(scratch, "verify-")),
      runKey: randomBytes(32),
      loadReport,
      scope: "present",
    });
    await port.close();
    const json = JSON.stringify(verified);
    assertNoCanary(json, "the verify report");
    for (const value of [...PLANTED_VALUES, userHex]) assert.ok(!json.includes(value), "the report holds no planted id");
    return verified;
  } finally {
    await db.close();
  }
}

const check = (report: VerifyReport, id: string) => {
  const found = report.checks.find((entry) => entry.id === id);
  assert.ok(found, `check ${id}`);
  return found;
};

/** The orphans sample as (ns, path, kind), sorted, for exact comparison. */
const orphanEntries = (report: VerifyReport) =>
  check(report, "orphans")
    .sample.map(({ ns, id, path, kind }) => {
      assert.equal(id, null, "an orphans entry names no document");
      return { ns, path, kind };
    })
    .sort((a, b) => `${a.ns}|${a.path}|${a.kind}`.localeCompare(`${b.ns}|${b.path}|${b.kind}`));

test("a clean load passes orphans: the target's scan 7 counts equal the archive's, orphans and unresolvable forms included", async () => {
  const report = await verifyAfter();
  assert.equal(report.result, "PASS", JSON.stringify(report.checks.filter((c) => c.result === "FAIL")));
  const orphans = check(report, "orphans");
  assert.equal(orphans.result, "PASS");
  assert.equal(orphans.reason, null);
  assert.equal(orphans.failures, 0);
  assert.deepEqual(orphans.sample, []);
  assert.equal(orphans.oracle, "census-evaluator");
  // The census evaluator's totals over the archive side (listed sources):
  // the #3029 fixture's withdraws, users and usermycashbacks sources, plus
  // the thread's two member sources and the messages' thread source. The
  // orphans are 7 in the fixture plus the message whose thread is missing;
  // the unresolvable reference is the fixture's withdraws string.
  assert.deepEqual(orphans.totals, {
    sources: 7,
    candidate_sources: 0,
    references: 17,
    orphans: 8,
    unresolvable: 1,
  });
});

test("a target user_id cell changed to name a missing user fails orphans for (withdraws, /user_id, user_id)", async () => {
  const report = await verifyAfter(async (db) => {
    // The first withdraw whose user_id resolves to a user is pointed at nobody.
    await db.exec(
      `UPDATE "money_core"."withdraws"
          SET user_id = '{"$oid":"${MISSING_USER}"}', user_id_ejson = '{"$oid":"${MISSING_USER}"}'
        WHERE id = (SELECT min(id) FROM "money_core"."withdraws" WHERE user_id_ejson::text LIKE '{"$oid":%')`,
    );
  });
  assert.equal(report.result, "FAIL");
  const orphans = check(report, "orphans");
  assert.equal(orphans.result, "FAIL");
  assert.equal(orphans.failures, 1, "one source differs");
  assert.deepEqual(orphanEntries(report), [
    { ns: "gogocash.withdraws", path: "/user_id", kind: "user_id:matched" },
    { ns: "gogocash.withdraws", path: "/user_id", kind: "user_id:orphan_targets" },
    { ns: "gogocash.withdraws", path: "/user_id", kind: "user_id:orphans" },
  ]);
  // The totals stay the archive side's.
  assert.equal(orphans.totals?.orphans, 8);
  assert.equal(check(report, "I2").result, "FAIL", "the changed cell is also a fidelity difference");
  assert.equal(check(report, "I7").result, "PASS");
});

test("a support message re-pointed at an existing thread hides an orphan and fails orphans for (support_messages, /thread_id)", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `UPDATE "engagement"."support_messages"
          SET thread_id = '{"$oid":"${THREAD}"}', thread_id_ejson = '{"$oid":"${THREAD}"}'
        WHERE thread_id_ejson::text = '{"$oid":"${MISSING_THREAD}"}'`,
    );
  });
  assert.equal(check(report, "orphans").failures, 1);
  assert.deepEqual(orphanEntries(report), [
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:matched" },
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:orphan_targets" },
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:orphans" },
  ]);
});

test("a lost support thread row orphans its messages on the target, and its own sources are archive-only", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`DELETE FROM "engagement"."support_threads"`);
  });
  assert.equal(check(report, "I7").result, "FAIL");
  // The messages' source differs: support_threads is absent on the target,
  // so both messages are orphans there, under two missing threads instead of
  // one. The thread's two member sources exist on the archive side only.
  assert.equal(check(report, "orphans").failures, 3);
  assert.deepEqual(orphanEntries(report), [
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:matched" },
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:orphan_targets" },
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:orphans" },
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:target-status" },
    { ns: "gogocash.support_threads", path: "/channel_user_id", kind: "support_thread_in_app_member:archive-only" },
    { ns: "gogocash.support_threads", path: "/gogocash_user_id", kind: "support_thread_member:archive-only" },
  ]);
});

test("an extra thread row under the missing thread's id resolves the orphan on the target and fails orphans", async () => {
  // The extra row is not in the archive (I7 extra); the target side rebuilds it all the same.
  const report = await verifyAfter(async (db) => {
    const uniques = await db.query<{ name: string }>(
      `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS name
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE i.indrelid = to_regclass('"engagement"."support_threads"') AND i.indisunique AND NOT i.indisprimary`,
    );
    for (const { name } of uniques.rows) await db.exec(`DROP INDEX ${name}`);
    await db.exec(
      `CREATE TEMP TABLE planted AS SELECT * FROM "engagement"."support_threads";
       UPDATE planted SET id = '${MISSING_THREAD}';
       INSERT INTO "engagement"."support_threads" SELECT * FROM planted;`,
    );
  });
  const i7 = check(report, "I7");
  assert.equal(i7.failures, 1);
  assert.equal(i7.sample[0]!.kind, "extra");
  assert.deepEqual(orphanEntries(report), [
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:matched" },
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:orphan_targets" },
    { ns: "gogocash.support_messages", path: "/thread_id", kind: "support_message_thread:orphans" },
    { ns: "gogocash.support_threads", path: "/channel_user_id", kind: "support_thread_in_app_member:matched" },
    { ns: "gogocash.support_threads", path: "/channel_user_id", kind: "support_thread_in_app_member:references" },
    { ns: "gogocash.support_threads", path: "/channel_user_id", kind: "support_thread_in_app_member:resolvable" },
    { ns: "gogocash.support_threads", path: "/gogocash_user_id", kind: "support_thread_member:matched" },
    { ns: "gogocash.support_threads", path: "/gogocash_user_id", kind: "support_thread_member:references" },
    { ns: "gogocash.support_threads", path: "/gogocash_user_id", kind: "support_thread_member:resolvable" },
  ]);
});
