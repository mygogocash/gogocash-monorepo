// The raw-BSON fidelity corpus through the real stream (#3018; plan §14.2-B
// "Fidelity: raw-BSON fixtures"). test/support/fidelity-corpus.ts writes
// every corpus document to rs0 as raw OP_MSG bytes; each test captures the
// stream through the Grouper and applies every group with the real applier,
// the real contracts and the real snapshot read on in-process PGlite:
//
// - raw path: a collection with no contract; raw.docs holds the bytes
//   written, which are the bytes mongod stores;
// - typed path: each entry's values as extra fields of a siwenonces document;
//   the typed row is exact (its _extra_ejson or _extra_bson decodes back to the same bytes)
//   or the group halts with the code the corpus names, never anything else;
// - delta rebuild: a collection without images; an update of every document
//   arrives without a post-image, is rebuilt from the raw.docs base and
//   verified against the source, and raw.docs holds the updated bytes.
//
// Every entry is accounted for in each test: a missing, extra or unexpected
// outcome fails it. Reports carry labels, codes and lengths, never a value.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import type { Db } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { BSON_TYPE, validateDocument, walkDocument } from "../../../../packages/data-model/src/bson-walk.ts";
import { toPg } from "../../../../packages/data-model/src/index.ts";
import { readEnvelope } from "../../../../packages/data-model/src/transform/codec.ts";
import { decodeElementsFidelity } from "../../../../packages/data-model/src/transform/fidelity.ts";
import { doc } from "../../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { createApplier, HaltError, type ApplyOutcome } from "../../src/apply/applier.ts";
import { createTransformRegistry } from "../../src/apply/transform-registry.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../src/state/store.ts";
import { prepareContractTables } from "../support/applier-suite.ts";
import { FIDELITY_CORPUS, MAX_BSON, RawClient, typedDocument, type CorpusEntry } from "../support/fidelity-corpus.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { capture, endMarker, hasMarker, marker, rs0Test, type Rs0 } from "./harness.ts";

const TIMEOUT = 300_000;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) =>
  a !== undefined && b !== undefined && Buffer.from(a).equals(Buffer.from(b));

/** raw.docs keys a document by its documentKey: { _id: <value> }. */
const keyOf = (entry: CorpusEntry) => hex(doc(entry.id));

/** The first element of a stored document, as a documentKey. */
function storedKeyOf(bytes: Uint8Array): string {
  const first = walkDocument(bytes)[0]!;
  return hex(doc(bytes.slice(first.nameStart - 1, first.valueEnd)));
}

// ------------------------------------------------------------- the corpus

/** Every element of `bytes` at any depth: type bytes, binary subtypes, names, depth. */
function survey(bytes: Uint8Array, start = 0, depth = 0, into = { types: new Set<number>(), subtypes: new Set<number>(), names: new Set<string>(), depth: 0 }) {
  into.depth = Math.max(into.depth, depth);
  for (const el of walkDocument(bytes, start, depth)) {
    into.types.add(el.type);
    into.names.add(Buffer.from(bytes.subarray(el.nameStart, el.nameEnd)).toString("latin1"));
    if (el.type === BSON_TYPE.binData) into.subtypes.add(bytes[el.valueStart + 4]!);
    if (el.type === BSON_TYPE.object || el.type === BSON_TYPE.array) survey(bytes, el.valueStart, depth + 1, into);
  }
  return into;
}

test("the corpus has every BSON type, binary subtypes 0-8 and 0x80, the named edges and a document near 16 MiB, each _id first", () => {
  const labels = FIDELITY_CORPUS.map((entry) => entry.label);
  assert.equal(new Set(labels).size, labels.length, "labels are unique");
  assert.equal(new Set(FIDELITY_CORPUS.map(keyOf)).size, labels.length, "ids are unique");
  const all = { types: new Set<number>(), subtypes: new Set<number>(), names: new Set<string>(), depth: 0 };
  for (const entry of FIDELITY_CORPUS) {
    validateDocument(entry.doc);
    assert.ok(entry.doc.length <= MAX_BSON, `${entry.label}: at most 16 MiB`);
    assert.equal(storedKeyOf(entry.doc), keyOf(entry), `${entry.label}: _id comes first`);
    assert.ok(entry.typed === "exact" || entry.typed === "column-not-in-ddl", `${entry.label}: a named typed outcome`);
    survey(entry.doc, 0, 0, all);
  }
  assert.deepEqual(
    Object.entries(BSON_TYPE).filter(([, type]) => !all.types.has(type)).map(([name]) => name),
    [],
    "BSON types the corpus lacks",
  );
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 0x80].filter((subtype) => !all.subtypes.has(subtype)), [], "binary subtypes the corpus lacks");
  for (const name of ["", "a.b", "$dollar", "$x", "$ref", "$id", "2", "1"]) assert.ok(all.names.has(name), `a field named ${JSON.stringify(name)}`);
  assert.ok(all.depth >= 100, "nesting 100 deep, the documented maximum");
  assert.ok(FIDELITY_CORPUS.some((entry) => entry.doc.length > MAX_BSON - 64 * 1024), "a document within 64 KiB of 16 MiB");
  const doubles = new Set(
    FIDELITY_CORPUS.flatMap((entry) =>
      walkDocument(entry.doc)
        .filter((el) => el.type === BSON_TYPE.double)
        .map((el) => hex(entry.doc.subarray(el.valueStart, el.valueEnd))),
    ),
  );
  for (const bits of ["0000000000000080", "000000000000f87f", "010000000000f87f", "000000000000f8ff", "010000000000f07f"]) {
    assert.ok(doubles.has(bits), `the double with little-endian bits ${bits}`);
  }
  // Since #3026 the table has _extra_bson, so every entry is exact; the typed
  // test below checks that some of them do go through _extra_bson.
  assert.ok(FIDELITY_CORPUS.every((entry) => entry.typed === "exact"));
});

// ---------------------------------------------------------------- helpers

function targetOf(rs: Rs0): { host: string; port: number } {
  const [address] = rs.client.options.hosts;
  assert.ok(address?.host !== undefined && address.port !== undefined, "the rs0 client has one host");
  return { host: address.host, port: address.port };
}

/** A fresh PGlite store at `startAt`, with the siwenonces tables when `typed`. */
async function store(startAt: OplogTs, typed = false): Promise<{ sql: SqlClient; close: () => Promise<void> }> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  if (typed) await prepareContractTables(sql);
  else await applySyncSchema(sql);
  await createCheckpointStore(sql).init({ startAt, t0: startAt });
  return { sql, close: () => db.close() };
}

/** Writes `docs` raw into `collection` between two markers and captures the stream. */
async function writeAndCapture(
  rs: Rs0,
  db: Db,
  write: (raw: RawClient) => Promise<void>,
): Promise<{ begin: OplogTs; groups: TxnGroup[] }> {
  const begin = await marker(db);
  const raw = await RawClient.open(targetOf(rs));
  try {
    await write(raw);
  } finally {
    raw.close();
  }
  const end = await endMarker(db);
  const { groups } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id));
  return { begin: begin.at, groups };
}

/** Each group applied on its own: an outcome, or the halt's code. */
async function applyEach(
  sql: SqlClient,
  db: Db,
  groups: readonly TxnGroup[],
): Promise<Array<{ group: TxnGroup; outcome: ApplyOutcome | null; halt: string | null }>> {
  const applier = createApplier({ sql, registry: createTransformRegistry(), images: createSnapshotImageReader(db) });
  const results = [];
  for (const group of groups) {
    try {
      results.push({ group, outcome: await applier.apply(group), halt: null });
    } catch (error) {
      if (!(error instanceof HaltError)) throw error;
      results.push({ group, outcome: null, halt: error.code });
    }
  }
  return results;
}

/** The one result of a single-document group in `ns`, by documentKey; null for any other group. */
function onlyKey(group: TxnGroup, ns: string): string | null {
  const mine = group.results.filter((result) => result.ns === ns);
  if (mine.length === 0) return null;
  assert.equal(group.results.length, 1, "each corpus write is a group of its own");
  return hex(mine[0]!.documentKey);
}

async function storedDocs(db: Db, collection: string): Promise<Map<string, Uint8Array>> {
  const raw = (await db.collection(collection).find({}, { raw: true }).toArray()) as unknown as Uint8Array[];
  return new Map(raw.map((bytes) => [storedKeyOf(new Uint8Array(bytes)), new Uint8Array(bytes)]));
}

async function rawDocs(sql: SqlClient, ns: string): Promise<Map<string, Uint8Array>> {
  const { rows } = await sql.query<{ id: Uint8Array; doc: Uint8Array }>("SELECT id, doc FROM raw.docs WHERE ns = $1::text", [ns]);
  return new Map(rows.map((row) => [hex(new Uint8Array(row.id)), new Uint8Array(row.doc)]));
}

// ------------------------------------------------------------------ tests

rs0Test(
  "raw path: every corpus document reaches raw.docs as the bytes written, which are the bytes mongod stores",
  async (rs) => {
    const db = rs.database("fid_raw");
    await rs.createCollection(db, "fidelity");
    await rs.createCollection(db, "_markers");
    const ns = `${db.databaseName}.fidelity`;
    const { begin, groups } = await writeAndCapture(rs, db, (raw) =>
      raw.insert(db.databaseName, "fidelity", FIDELITY_CORPUS.map((e) => e.doc), FIDELITY_CORPUS.map((e) => e.label)),
    );
    const { sql, close } = await store(begin);
    try {
      const applied = await applyEach(sql, db, groups);
      assert.deepEqual(applied.filter((a) => a.halt !== null).map((a) => a.halt), [], "no group halts on the raw path");
      const stored = await storedDocs(db, "fidelity");
      const mirrored = await rawDocs(sql, ns);
      const problems: string[] = [];
      for (const entry of FIDELITY_CORPUS) {
        const source = stored.get(keyOf(entry));
        if (!same(source, entry.doc)) problems.push(`${entry.label}: mongod stored ${source?.length ?? "no"} bytes for ${entry.doc.length} written`);
        const row = mirrored.get(keyOf(entry));
        if (!same(row, source)) problems.push(`${entry.label}: raw.docs holds ${row?.length ?? "no"} bytes for ${source?.length ?? "no"} stored`);
      }
      assert.deepEqual(problems, []);
      assert.equal(mirrored.size, FIDELITY_CORPUS.length, "raw.docs holds the corpus and nothing else");
      const { rows } = await sql.query<{ events: bigint }>("SELECT events FROM sync.stream_counts WHERE ns = $1::text AND op = 'insert'", [ns]);
      assert.equal(Number(rows[0]?.events), FIDELITY_CORPUS.length, "each document was streamed once");
    } finally {
      await close();
    }
  },
  { timeout: TIMEOUT },
);

rs0Test(
  "typed path: each corpus entry is exact through _extra_ejson or _extra_bson, or halts with the code the corpus names",
  async (rs) => {
    const db = rs.database("fid_typed");
    await rs.createCollection(db, "siwenonces");
    await rs.createCollection(db, "_markers");
    const ns = `${db.databaseName}.siwenonces`;
    const typed = FIDELITY_CORPUS.map((entry, index) => ({ entry, ...typedDocument(index, entry.label, entry.extras) }));
    const byKey = new Map(typed.map((t) => [storedKeyOf(t.doc), t]));
    const { begin, groups } = await writeAndCapture(rs, db, (raw) =>
      raw.insert(db.databaseName, "siwenonces", typed.map((t) => t.doc), typed.map((t) => t.entry.label)),
    );
    const { sql, close } = await store(begin, true);
    try {
      const resolution = createTransformRegistry().resolve(ns);
      assert.ok(typeof resolution === "object", "siwenonces is a contracted namespace");
      const applied = await applyEach(sql, db, groups);
      const outcomes = new Map<string, string>();
      for (const { group, halt } of applied) {
        const key = onlyKey(group, ns);
        if (key === null) {
          assert.equal(halt, null, "a marker group applies");
          continue;
        }
        const t = byKey.get(key);
        assert.ok(t !== undefined, "every typed group is a corpus document");
        assert.ok(!outcomes.has(t.entry.label), `${t.entry.label} arrived once`);
        outcomes.set(t.entry.label, halt ?? "exact");
      }
      assert.deepEqual(
        FIDELITY_CORPUS.filter((entry) => outcomes.get(entry.label) !== entry.typed).map(
          (entry) => `${entry.label}: ${outcomes.get(entry.label) ?? "never applied"}, expected ${entry.typed}`,
        ),
        [],
        "typed outcomes that differ from the corpus",
      );

      const stored = await storedDocs(db, "siwenonces");
      const mirrored = await rawDocs(sql, ns);
      const problems: string[] = [];
      let viaBson = 0;
      for (const t of typed) {
        const key = storedKeyOf(t.doc);
        const { rows } = await sql.query<{ nonce: string; extra: string | null; extra_bson: Uint8Array | null }>(
          `SELECT nonce, _extra_ejson::text AS extra, _extra_bson AS extra_bson FROM "${resolution.schema}".siwenonces WHERE id = $1::text`,
          [t.idHex],
        );
        if (t.entry.typed !== "exact") {
          if (rows.length !== 0 || mirrored.has(key)) problems.push(`${t.entry.label}: a halted group left a row`);
          continue;
        }
        if (!same(mirrored.get(key), stored.get(key)) || !same(stored.get(key), t.doc)) problems.push(`${t.entry.label}: raw.docs, stored and written bytes differ`);
        const row = rows[0];
        if (row === undefined || row.nonce !== t.entry.label) {
          problems.push(`${t.entry.label}: no typed row`);
          continue;
        }
        const cells = toPg(resolution.model, t.doc).parent.cells;
        const expected = cells._extra_ejson ?? null;
        if (row.extra !== expected) problems.push(`${t.entry.label}: _extra_ejson is not the text toPg wrote (${row.extra?.length ?? "null"} vs ${typeof expected === "string" ? expected.length : "null"})`);
        const expectedBson = (cells._extra_bson ?? null) as Uint8Array | null;
        if ((row.extra_bson === null) !== (expectedBson === null) || (row.extra_bson !== null && !same(row.extra_bson, expectedBson ?? undefined))) {
          problems.push(`${t.entry.label}: _extra_bson is not the bytes toPg wrote`);
        }
        if (t.entry.extras.length === 0) continue;
        // The extras are in exactly one of the two cells: canonical EJSON text,
        // or verbatim bytes in the _extra_bson envelope's x field.
        const bson = row.extra_bson === null ? null : (readEnvelope(row.extra_bson, t.entry.label).extras ?? null);
        if (bson !== null) viaBson += 1;
        const decoded =
          row.extra !== null ? decodeElementsFidelity({ ejson: row.extra, bson: null }) : bson !== null ? decodeElementsFidelity({ ejson: null, bson }) : [];
        if (decoded.length !== t.entry.extras.length || decoded.some((element, i) => !same(element, t.entry.extras[i]))) {
          problems.push(`${t.entry.label}: the extras cells do not decode to the source elements`);
        }
      }
      assert.deepEqual(problems, []);
      assert.ok(viaBson > 0, "some corpus entries are exact only through _extra_bson");
    } finally {
      await close();
    }
  },
  { timeout: TIMEOUT },
);

rs0Test(
  "delta rebuild: an update of each corpus document without a post-image is rebuilt, verified and stored as the source's bytes",
  async (rs) => {
    const db = rs.database("fid_delta");
    await rs.createCollection(db, "fidelity_plain", { images: false });
    await rs.createCollection(db, "_markers");
    const ns = `${db.databaseName}.fidelity_plain`;
    const labels = FIDELITY_CORPUS.map((e) => e.label);
    const { begin, groups } = await writeAndCapture(rs, db, async (raw) => {
      await raw.insert(db.databaseName, "fidelity_plain", FIDELITY_CORPUS.map((e) => e.doc), labels);
      await raw.touch(db.databaseName, "fidelity_plain", FIDELITY_CORPUS.map((e) => e.id), labels);
    });
    const { sql, close } = await store(begin);
    try {
      const byKey = new Map(FIDELITY_CORPUS.map((entry) => [keyOf(entry), entry]));
      const applied = await applyEach(sql, db, groups);
      const rebuilt = new Map<string, string>();
      for (const { group, outcome, halt } of applied) {
        const key = onlyKey(group, ns);
        if (key === null || group.results[0]!.kind !== "image-missing") {
          assert.equal(halt, null, "inserts and markers apply");
          continue;
        }
        const entry = byKey.get(key);
        assert.ok(entry !== undefined, "every update is a corpus document");
        assert.ok(!rebuilt.has(entry.label), `${entry.label} was updated once`);
        rebuilt.set(entry.label, halt ?? (outcome!.rebuilt.includes(ns) ? "rebuilt" : "not rebuilt"));
      }
      assert.deepEqual(
        labels.filter((label) => rebuilt.get(label) !== "rebuilt").map((label) => `${label}: ${rebuilt.get(label) ?? "no update group"}`),
        [],
        "updates that did not rebuild and verify",
      );
      const stored = await storedDocs(db, "fidelity_plain");
      const mirrored = await rawDocs(sql, ns);
      assert.deepEqual(
        FIDELITY_CORPUS.filter((entry) => !same(mirrored.get(keyOf(entry)), stored.get(keyOf(entry)))).map(
          (entry) => `${entry.label}: raw.docs ${mirrored.get(keyOf(entry))?.length ?? "no"} bytes, source ${stored.get(keyOf(entry))?.length ?? "no"}`,
        ),
        [],
        "rebuilt documents whose bytes differ from the source",
      );
    } finally {
      await close();
    }
  },
  { timeout: TIMEOUT },
);
