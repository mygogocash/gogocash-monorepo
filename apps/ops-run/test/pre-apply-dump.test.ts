/**
 * The field-only pre-apply dump (#3027 S5), driven directly with a recording
 * fake database behind the real command guard and a throwaway directory.
 *
 * Every seeded value starts with "synthetic-", so one pattern catches a value
 * that leaks into an error message or the metadata.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";

import { BSON, type Document } from "mongodb";

import { createCommandGuard } from "../src/commands.ts";
import {
  DUMP_PAGE_SIZE,
  MAX_DUMP_RETENTION_DAYS,
  PRE_APPLY_DUMP_FORMAT,
  PRE_APPLY_DUMP_PREFIX_ENV,
  PRE_APPLY_DUMP_RETENTION_ENV,
  PreApplyDumpError,
  createDirectoryDumpSink,
  parsePreApplyDumpConfig,
  takePreApplyDump,
} from "../src/pre-apply-dump.ts";
import type { CommandDocument, DatabaseName, OpsDb, PreApplyDumpPart } from "../src/types.ts";

const SEEDED = /synthetic-/;
const DATABASE = "gogocash";
const KEY = "mongodump/preview/run-1";
const NOW = new Date("2026-10-03T23:59:59.900Z");

const SECRET_PART: PreApplyDumpPart = {
  name: "secret-fields",
  ns: "users",
  filter: { $or: [{ secret: { $exists: true } }, { token: { $exists: true } }] },
  fields: ["secret", "token"],
};
const IDS_PART: PreApplyDumpPart = {
  name: "ids",
  ns: "users",
  filter: { stamped: { $exists: false } },
  fields: [],
};

const SEED: Document[] = [
  { _id: "u01", email: "synthetic-a@example.invalid", secret: "synthetic-secret-1", other: "synthetic-other-1", stamped: true },
  { _id: "u02", email: "synthetic-b@example.invalid", secret: "", token: "synthetic-token-2" },
  { _id: "u03", email: "synthetic-c@example.invalid", stamped: true },
  { _id: "u04", secret: null, nested: { deep: "synthetic-deep-4" } },
  { _id: "u05", token: { kind: "synthetic-kind-5", list: ["synthetic-item-5", 1.5] }, at: new Date(5) },
  { _id: "u06", email: "synthetic-f@example.invalid", stamped: true },
  { _id: "u07", secret: "synthetic-secret-7", createdAt: new Date(7) },
];

type Doc = Record<string, unknown>;

/** The BSON type name of an `_id` the fake holds, and its place in the server's sort order. */
function bsonType(value: unknown): { name: string; rank: number } {
  if (typeof value === "number") return { name: "int", rank: 1 };
  if (typeof value === "string") return { name: "string", rank: 2 };
  if (value instanceof Date) return { name: "date", rank: 3 };
  throw new Error("the fake holds number, string and date _ids only");
}

/** Server order: by type, then by value within the type. */
function compareIds(a: unknown, b: unknown): number {
  const rank = bsonType(a).rank - bsonType(b).rank;
  if (rank !== 0) return rank;
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  if (typeof a === "number") return a - (b as number);
  return String(a).localeCompare(String(b));
}

/**
 * Just enough of the query language for these parts: $and, $or, $exists,
 * equality, and $gt, which, as on the server, matches only values of the
 * comparand's type.
 */
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$and") return (condition as Doc[]).every((branch) => matches(doc, branch));
    if (key === "$or") return (condition as Doc[]).some((branch) => matches(doc, branch));
    if (typeof condition === "object" && condition !== null && !(condition instanceof Date) && Object.keys(condition).some((k) => k.startsWith("$"))) {
      const ops = condition as { $exists?: boolean; $gt?: unknown };
      if (ops.$exists !== undefined && Object.hasOwn(doc, key) !== ops.$exists) return false;
      if (Object.hasOwn(ops, "$gt")) {
        if (bsonType(doc[key]).name !== bsonType(ops.$gt).name || !(compareIds(doc[key], ops.$gt) > 0)) return false;
      }
      return true;
    }
    return doc[key] === condition;
  });
}

interface FakeOptions {
  /** Answers at most this many documents per page, as the server does near 16 MB. */
  maxBatch?: number;
  /** Ignores the projection and returns whole documents. */
  ignoreProjection?: boolean;
  /** Drops `_id` from every returned document. */
  dropId?: boolean;
  /** Rejects the nth find (1-based) with a driver-shaped error. */
  failFind?: number;
  /** Documents added to the seed, for example one whose `_id` has another BSON type. */
  extra?: Document[];
  /** Replaces the seed. */
  seed?: Document[];
}

/** A recording users collection behind the real command guard, which never leaves the read phase. */
function fakeUsers(options: FakeOptions = {}) {
  const sent: Array<{ database: DatabaseName; doc: CommandDocument }> = [];
  const docs = [...(options.seed ?? SEED), ...(options.extra ?? [])];
  let finds = 0;
  const inner: OpsDb = {
    async command(database, doc) {
      sent.push({ database, doc });
      const name = Object.keys(doc)[0];
      if (name === "aggregate") {
        // Only the _id type check: $match, $group by $type of _id, $sort.
        // The guard sends the wire copy, whose numbers are Int32 wrappers, so compare decoded copies.
        const [match, group, sort, ...rest] = plain({ pipeline: doc.pipeline }).pipeline as Doc[];
        assert.deepEqual(group, { $group: { _id: { $type: "$_id" } } });
        assert.deepEqual(sort, { $sort: { _id: 1 } });
        assert.deepEqual(rest, []);
        const types = [...new Set(docs.filter((user) => matches(user, (match as { $match: Doc }).$match)).map((user) => bsonType(user._id).name))];
        return { ok: 1, cursor: { id: 0, ns: `${DATABASE}.users`, firstBatch: types.sort().map((type) => ({ _id: type })) } };
      }
      if (name !== "find") throw new Error(`fake has no handler for ${String(name)}`);
      finds += 1;
      if (options.failFind === finds) {
        throw Object.assign(new Error("synthetic-secret-1 in a server message"), { name: "MongoServerError", codeName: "Interrupted" });
      }
      const projection = Object.keys(doc.projection as Doc);
      const limit = Number(doc.limit);
      const page = docs.filter((user) => matches(user, doc.filter as Doc))
        .sort((a, b) => compareIds(a._id, b._id))
        .slice(0, Math.min(limit, options.maxBatch ?? limit))
        .map((user) => {
          const kept = options.ignoreProjection ? { ...user } : Object.fromEntries(Object.entries(user).filter(([key]) => projection.includes(key)));
          if (options.dropId) delete kept._id;
          return kept;
        });
      return { ok: 1, cursor: { id: 0, ns: `${DATABASE}.users`, firstBatch: page } };
    },
  };
  const guard = createCommandGuard(inner);
  return { db: guard.db, guard, sent };
}

async function tmpPrefix(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ops-run-dump-test-"));
  await chmod(dir, 0o700);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function dumpArgs(db: OpsDb, prefix: string, overrides: Partial<Parameters<typeof takePreApplyDump>[0]> = {}) {
  return {
    db,
    database: DATABASE,
    parts: [SECRET_PART, IDS_PART],
    sink: createDirectoryDumpSink(prefix),
    key: KEY,
    retentionDays: 30,
    now: NOW,
    stepId: "fake-dump",
    stepVersion: 3,
    environment: "preview",
    planDigest: "0123456789abcdef",
    ...overrides,
  };
}

/** `_id` plus each of `fields` the document has: what a field-only dump keeps. */
function pick(doc: Document, fields: readonly string[]): Document {
  const kept: Document = { _id: doc._id };
  for (const field of fields) if (Object.hasOwn(doc, field)) kept[field] = doc[field];
  return kept;
}

/** A gzipped part file read back as the concatenated BSON documents mongorestore reads after gunzip. */
function bsonDocuments(gz: Buffer): Document[] {
  const raw = gunzipSync(gz);
  const docs: Document[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const size = raw.readInt32LE(offset);
    assert.ok(size >= 5 && offset + size <= raw.length, "the part is a sequence of whole BSON documents");
    docs.push(BSON.deserialize(raw.subarray(offset, offset + size)));
    offset += size;
  }
  return docs;
}

function plain(doc: CommandDocument): Record<string, unknown> {
  return BSON.deserialize(BSON.serialize(doc));
}

async function rejection(promise: Promise<unknown>): Promise<PreApplyDumpError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof PreApplyDumpError, `expected a PreApplyDumpError, got ${String((error as Error)?.name)}`);
    assert.doesNotMatch(error.message, SEEDED, "the error carries no seeded value");
    return error;
  }
  assert.fail("expected the dump to be refused");
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

// ---------------------------------------------------------------- reads

test("the dump pages each part by _id with singleBatch, and stops only on an empty page", async (t) => {
  const prefix = await tmpPrefix(t);
  // Two per page, far below the 1000 asked for: a short page must not end the part.
  const fake = fakeUsers({ maxBatch: 2 });
  await takePreApplyDump(dumpArgs(fake.db, prefix));

  assert.equal(DUMP_PAGE_SIZE, 1000);
  assert.equal(fake.guard.sent.writes, 0, "the guard never left the read phase");
  assert.ok(fake.sent.every((entry) => entry.database === "target"));
  const page = (part: PreApplyDumpPart, after: string | null) => ({
    find: "users",
    filter: after === null ? part.filter : { $and: [part.filter, { _id: { $gt: after } }] },
    projection: Object.fromEntries([["_id", 1], ...part.fields.map((field) => [field, 1])]),
    sort: { _id: 1 },
    limit: DUMP_PAGE_SIZE,
    // Without it the server caps a first batch at 101 documents.
    batchSize: DUMP_PAGE_SIZE,
    singleBatch: true,
  });
  // Before its pages, each part asks the server which BSON types its _ids have: type names only.
  const idTypes = (part: PreApplyDumpPart) => ({
    aggregate: "users",
    pipeline: [{ $match: part.filter }, { $group: { _id: { $type: "$_id" } } }, { $sort: { _id: 1 } }],
    cursor: {},
  });
  assert.deepEqual(
    fake.sent.map((entry) => plain(entry.doc)),
    [
      idTypes(SECRET_PART),
      // secret-fields matches u01, u02, u04, u05, u07: pages of 2, 2, 1, then the empty page.
      page(SECRET_PART, null),
      page(SECRET_PART, "u02"),
      page(SECRET_PART, "u05"),
      page(SECRET_PART, "u07"),
      idTypes(IDS_PART),
      // ids matches u02, u04, u05, u07.
      page(IDS_PART, null),
      page(IDS_PART, "u04"),
      page(IDS_PART, "u07"),
    ].map((doc) => plain(doc)),
  );
});

test("a part whose _ids mix BSON types halts the dump before any page is read, value-free, with no partial key directory", async (t) => {
  const prefix = await tmpPrefix(t);
  // $gt compares within one type, so after a page that ends on the last string
  // _id the next page finds nothing, and the Date-keyed user would be skipped.
  const fake = fakeUsers({ maxBatch: 5, extra: [{ _id: new Date(0), secret: "synthetic-secret-date" }] });
  const error = await rejection(takePreApplyDump(dumpArgs(fake.db, prefix)));
  assert.equal(error.code, "ID_TYPES");
  assert.match(error.message, /^Part secret-fields: its _id values have 2 BSON types \(date, string\)/);
  assert.equal(await exists(join(prefix, KEY)), false, "the partial key directory is removed");
  assert.equal(fake.sent.filter((entry) => Object.keys(entry.doc)[0] === "find").length, 0, "no page is read");
  assert.equal(fake.guard.sent.writes, 0);

  // One type, whatever it is, pages completely, one document per page here.
  const dates = fakeUsers({ maxBatch: 1, seed: [{ _id: new Date(2), secret: "" }, { _id: new Date(1), secret: "synthetic-secret-d1" }, { _id: new Date(3) }] });
  const metadata = await takePreApplyDump(dumpArgs(dates.db, await tmpPrefix(t), { parts: [SECRET_PART] }));
  assert.deepEqual(metadata.parts.map((part) => part.documents), [2]);
});

test("a malformed _id type reply halts the dump", async (t) => {
  for (const firstBatch of [[{ _id: "string", n: 1 }], [{ _id: 2 }], [{ _id: "not a type!" }], [{}]]) {
    const prefix = await tmpPrefix(t);
    const inner: OpsDb = {
      async command(_database, doc) {
        if (Object.keys(doc)[0] === "aggregate") return { ok: 1, cursor: { id: 0, firstBatch } };
        return { ok: 1, cursor: { id: 0, firstBatch: [] } };
      },
    };
    const error = await rejection(takePreApplyDump(dumpArgs(createCommandGuard(inner).db, prefix)));
    assert.equal(error.code, "REPLY", JSON.stringify(firstBatch));
    assert.equal(await exists(join(prefix, KEY)), false);
  }
});

test("each dumped document holds only _id and the declared fields it had, with its values", async (t) => {
  const prefix = await tmpPrefix(t);
  const fake = fakeUsers();
  const metadata = await takePreApplyDump(dumpArgs(fake.db, prefix));
  const dir = join(prefix, KEY);

  const secret = bsonDocuments(await readFile(join(dir, "secret-fields.bson.gz")));
  assert.deepStrictEqual(
    secret,
    SEED.filter((doc) => matches(doc, SECRET_PART.filter)).map((doc) => BSON.deserialize(BSON.serialize(pick(doc, SECRET_PART.fields)))),
  );
  assert.deepEqual(secret.map((doc) => doc._id), ["u01", "u02", "u04", "u05", "u07"]);
  const ids = bsonDocuments(await readFile(join(dir, "ids.bson.gz")));
  assert.deepStrictEqual(ids, [{ _id: "u02" }, { _id: "u04" }, { _id: "u05" }, { _id: "u07" }]);
  assert.deepEqual(
    metadata.parts.map((part) => [part.name, part.documents]),
    [
      ["secret-fields", 5],
      ["ids", 4],
    ],
  );
  assert.deepEqual((await readdir(dir)).sort(), ["ids.bson.gz", "metadata.json", "secret-fields.bson.gz"]);
});

test("metadata.json has exactly the specified keys, matches the files and holds no value", async (t) => {
  const prefix = await tmpPrefix(t);
  const metadata = await takePreApplyDump(dumpArgs(fakeUsers().db, prefix));
  const dir = join(prefix, KEY);
  const text = await readFile(join(dir, "metadata.json"), "utf8");
  assert.doesNotMatch(text, SEEDED);
  assert.deepEqual(JSON.parse(text), metadata, "the file is the returned metadata");

  assert.deepEqual(Object.keys(metadata), [
    "format",
    "step_id",
    "step_version",
    "environment",
    "plan_digest",
    "evidence_key",
    "created_at",
    "delete_by",
    "retention_days",
    "parts",
  ]);
  assert.equal(metadata.format, PRE_APPLY_DUMP_FORMAT);
  assert.equal(PRE_APPLY_DUMP_FORMAT, "ops-run-pre-apply-dump/v1");
  assert.equal(metadata.step_id, "fake-dump");
  assert.equal(metadata.step_version, 3);
  assert.equal(metadata.environment, "preview");
  assert.equal(metadata.plan_digest, "0123456789abcdef");
  assert.equal(metadata.evidence_key, KEY);
  assert.equal(metadata.created_at, "2026-10-03T23:59:59Z");
  // The last UTC day the dump may exist: its UTC date plus 30 days, minus one.
  assert.equal((metadata as unknown as Record<string, unknown>).delete_by, "2026-11-01");
  assert.equal(metadata.retention_days, 30);
  for (const part of metadata.parts) {
    assert.deepEqual(Object.keys(part), ["name", "ns", "fields", "documents", "file", "sha256", "bytes"]);
    assert.equal(part.ns, `${DATABASE}.users`);
    assert.equal(part.file, `${part.name}.bson.gz`);
    const gz = await readFile(join(dir, part.file));
    assert.equal(part.bytes, gz.length);
    assert.equal(part.sha256, createHash("sha256").update(gz).digest("hex"));
  }
  assert.deepEqual(
    metadata.parts.map((part) => part.fields),
    [["secret", "token"], []],
  );
});

test("delete_by is the last UTC day the dump may exist, so it is gone within the retention days of the dump", async () => {
  const dump = (await import("../src/pre-apply-dump.ts")) as Record<string, unknown>;
  assert.equal(typeof dump.deleteByDate, "function", "pre-apply-dump exports deleteByDate");
  const deleteByDate = dump.deleteByDate as (now: Date, days: number) => string;
  assert.equal(deleteByDate(new Date("2026-10-03T23:59:59.900Z"), 30), "2026-11-01");
  assert.equal(deleteByDate(new Date("2026-10-04T00:00:00.000Z"), 30), "2026-11-02");
  assert.equal(deleteByDate(new Date("2026-12-31T12:00:00Z"), 1), "2026-12-31", "one day: delete by the end of the dump's own day");
  // Plan §11.1: every copy is gone within 60 days. The finding's case: a dump
  // a second after midnight must be deleted by the end of 2026-12-01, not 2026-12-02.
  assert.equal(deleteByDate(new Date("2026-10-03T00:00:01Z"), MAX_DUMP_RETENTION_DAYS), "2026-12-01");
  assert.equal(MAX_DUMP_RETENTION_DAYS, 60);
  const DAY = 86_400_000;
  for (const iso of ["2026-10-03T00:00:00.000Z", "2026-10-03T00:00:01Z", "2026-10-03T12:34:56.789Z", "2026-10-03T23:59:59.999Z", "2028-02-28T23:00:00Z"]) {
    const now = new Date(iso);
    for (const days of [1, 2, 30, 59, 60]) {
      const endOfDeleteBy = Date.parse(`${deleteByDate(now, days)}T00:00:00Z`) + DAY;
      assert.ok(endOfDeleteBy - now.getTime() <= days * DAY, `${iso} + ${days}: gone within ${days} days`);
      assert.ok(endOfDeleteBy - now.getTime() > (days - 1) * DAY, `${iso} + ${days}: kept for more than ${days - 1} days`);
    }
  }
  for (const days of [0, 61, 1.5, Number.NaN]) {
    assert.throws(() => deleteByDate(NOW, days), PreApplyDumpError, String(days));
  }
});

// ---------------------------------------------------------------- layout and modes

test("directories are 0700 and files 0600, whatever the umask", async (t) => {
  const prefix = await tmpPrefix(t);
  const previous = process.umask(0o000);
  try {
    await takePreApplyDump(dumpArgs(fakeUsers().db, prefix));
  } finally {
    process.umask(previous);
  }
  for (const dir of ["mongodump", "mongodump/preview", KEY]) {
    const info = await lstat(join(prefix, dir));
    assert.ok(info.isDirectory(), dir);
    assert.equal(info.mode & 0o777, 0o700, `${dir} is 0700`);
  }
  for (const file of ["secret-fields.bson.gz", "ids.bson.gz", "metadata.json"]) {
    const info = await lstat(join(prefix, KEY, file));
    assert.ok(info.isFile(), file);
    assert.equal(info.mode & 0o777, 0o600, `${file} is 0600`);
  }
});

test("an existing key directory is refused with KEY_EXISTS, left untouched, and nothing is read", async (t) => {
  const prefix = await tmpPrefix(t);
  const dir = join(prefix, KEY);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, "secret-fields.bson.gz"), "earlier dump");
  const fake = fakeUsers();

  const error = await rejection(takePreApplyDump(dumpArgs(fake.db, prefix)));
  assert.equal(error.code, "KEY_EXISTS");
  assert.deepEqual(await readdir(dir), ["secret-fields.bson.gz"]);
  assert.equal(await readFile(join(dir, "secret-fields.bson.gz"), "utf8"), "earlier dump");
  assert.equal(fake.sent.length, 0, "the key is reserved before any read");
});

test("a prefix that is relative, missing, a file, a symlink, not private or not a directory is refused", async (t) => {
  const root = await tmpPrefix(t);
  const open = join(root, "group-readable");
  await mkdir(open);
  await chmod(open, 0o750);
  const otherBits = join(root, "other-executable");
  await mkdir(otherBits);
  await chmod(otherBits, 0o701);
  const real = join(root, "real");
  await mkdir(real, { mode: 0o700 });
  const link = join(root, "link");
  await symlink(real, link);
  const file = join(root, "file");
  await writeFile(file, "", { mode: 0o600 });

  for (const prefix of ["relative/dumps", open, otherBits, link, `${link}/`, file, join(root, "missing")]) {
    const fake = fakeUsers();
    const error = await rejection(takePreApplyDump(dumpArgs(fake.db, prefix)));
    assert.equal(error.code, "PREFIX", prefix);
    assert.equal(fake.sent.length, 0, `${prefix}: nothing is read`);
  }
  assert.deepEqual(await readdir(open), [], "nothing is created under a refused prefix");
  assert.deepEqual(await readdir(real), [], "nothing is created through the symlink");
});

test("a key with an empty, '.' or '..' segment is refused and nothing is created", async (t) => {
  const root = await tmpPrefix(t);
  const prefix = join(root, "dumps");
  await mkdir(prefix, { mode: 0o700 });
  for (const key of ["../escape", "a/../../escape", "./a", "a/./b", "a//b", "a/", "..", "."]) {
    const error = await rejection(takePreApplyDump(dumpArgs(fakeUsers().db, prefix, { key })));
    assert.equal(error.code, "KEY", key);
  }
  assert.deepEqual(await readdir(prefix), []);
  assert.deepEqual((await readdir(root)).sort(), ["dumps"], "nothing escaped the prefix");
});

test("an intermediate directory that is a symlink or not private is refused", async (t) => {
  const prefix = await tmpPrefix(t);
  const elsewhere = await tmpPrefix(t);
  await symlink(elsewhere, join(prefix, "mongodump"));
  const linked = await rejection(takePreApplyDump(dumpArgs(fakeUsers().db, prefix)));
  assert.equal(linked.code, "PREFIX");
  assert.deepEqual(await readdir(elsewhere), [], "nothing is created through the symlink");

  const other = await tmpPrefix(t);
  await mkdir(join(other, "mongodump"));
  await chmod(join(other, "mongodump"), 0o755);
  const open = await rejection(takePreApplyDump(dumpArgs(fakeUsers().db, other)));
  assert.equal(open.code, "PREFIX");
  assert.deepEqual(await readdir(join(other, "mongodump")), []);
});

// ---------------------------------------------------------------- failures

test("a returned key outside _id and the declared fields halts the dump and removes the partial key directory", async (t) => {
  const prefix = await tmpPrefix(t);
  const error = await rejection(takePreApplyDump(dumpArgs(fakeUsers({ ignoreProjection: true }).db, prefix)));
  assert.equal(error.code, "FIELDS");
  assert.equal(await exists(join(prefix, KEY)), false, "the partial key directory is removed");
});

test("a document without _id halts the dump", async (t) => {
  const prefix = await tmpPrefix(t);
  const error = await rejection(takePreApplyDump(dumpArgs(fakeUsers({ dropId: true }).db, prefix)));
  assert.equal(error.code, "FIELDS");
  assert.equal(await exists(join(prefix, KEY)), false);
});

test("a failed read after the first part removes the partial key directory and rethrows the driver error", async (t) => {
  const prefix = await tmpPrefix(t);
  // The fifth find is the ids part's first page, after secret-fields.bson.gz was written.
  const fake = fakeUsers({ maxBatch: 2, failFind: 5 });
  await assert.rejects(takePreApplyDump(dumpArgs(fake.db, prefix)), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, "MongoServerError");
    return true;
  });
  assert.equal(await exists(join(prefix, KEY)), false);
  assert.equal(await exists(join(prefix, "mongodump", "preview")), true, "intermediate directories may stay; they hold nothing");
});

test("a retention outside 1 to 60 days or a malformed part is refused before anything is created", async (t) => {
  const prefix = await tmpPrefix(t);
  for (const retentionDays of [0, 61, 2.5]) {
    const fake = fakeUsers();
    const error = await rejection(takePreApplyDump(dumpArgs(fake.db, prefix, { retentionDays })));
    assert.equal(error.code, "CONFIG", String(retentionDays));
    assert.equal(fake.sent.length, 0);
  }
  for (const parts of [[], [SECRET_PART, SECRET_PART], [{ ...SECRET_PART, fields: ["_id"] }], [{ ...SECRET_PART, ns: "system.users" }]]) {
    const error = await rejection(takePreApplyDump(dumpArgs(fakeUsers().db, prefix, { parts })));
    assert.equal(error.code, "PARTS", JSON.stringify(parts));
  }
  assert.deepEqual(await readdir(prefix), []);
});

// ---------------------------------------------------------------- configuration

test("parsePreApplyDumpConfig: both unset is null, both valid is the config", () => {
  assert.equal(PRE_APPLY_DUMP_PREFIX_ENV, "OPS_RUN_PRE_APPLY_DUMP_PREFIX");
  assert.equal(PRE_APPLY_DUMP_RETENTION_ENV, "OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS");
  assert.equal(parsePreApplyDumpConfig({}), null);
  assert.equal(parsePreApplyDumpConfig({ [PRE_APPLY_DUMP_PREFIX_ENV]: "", [PRE_APPLY_DUMP_RETENTION_ENV]: "" }), null);
  assert.deepEqual(parsePreApplyDumpConfig({ [PRE_APPLY_DUMP_PREFIX_ENV]: "/srv/dumps", [PRE_APPLY_DUMP_RETENTION_ENV]: "30" }), {
    prefix: "/srv/dumps",
    retentionDays: 30,
  });
  for (const days of ["1", "60"]) {
    assert.equal(parsePreApplyDumpConfig({ [PRE_APPLY_DUMP_PREFIX_ENV]: "/srv/dumps", [PRE_APPLY_DUMP_RETENTION_ENV]: days })?.retentionDays, Number(days));
  }
});

test("parsePreApplyDumpConfig: one variable alone, a relative prefix or days outside 1 to 60 throw without echoing the value", () => {
  const cases: Array<Record<string, string>> = [
    { [PRE_APPLY_DUMP_PREFIX_ENV]: "/synthetic-dumps" },
    { [PRE_APPLY_DUMP_RETENTION_ENV]: "30" },
    { [PRE_APPLY_DUMP_PREFIX_ENV]: "synthetic-dumps", [PRE_APPLY_DUMP_RETENTION_ENV]: "30" },
    { [PRE_APPLY_DUMP_PREFIX_ENV]: "./synthetic-dumps", [PRE_APPLY_DUMP_RETENTION_ENV]: "30" },
    ...["0", "61", "1.5", "30d", "-1", " 30", "030", "1e1", "synthetic-days", "9007199254740993"].map((days) => ({
      [PRE_APPLY_DUMP_PREFIX_ENV]: "/synthetic-dumps",
      [PRE_APPLY_DUMP_RETENTION_ENV]: days,
    })),
  ];
  for (const env of cases) {
    assert.throws(
      () => parsePreApplyDumpConfig(env),
      (error: unknown) => {
        assert.ok(error instanceof PreApplyDumpError, JSON.stringify(env));
        assert.equal(error.code, "CONFIG");
        assert.doesNotMatch(error.message, SEEDED, "the value is not echoed");
        assert.doesNotMatch(error.message, /\b(?:0|61|1\.5|30d|-1|030|1e1)\b/, "the days value is not echoed");
        return true;
      },
      JSON.stringify(env),
    );
  }
});
