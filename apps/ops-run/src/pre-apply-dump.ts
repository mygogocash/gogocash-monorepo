/**
 * The field-only pre-apply dump (#3027 S5): the rollback for an irreversible
 * step, taken by ops-run itself after every pre-check and before the step's
 * first write.
 *
 * A step declares what it destroys as parts (`Step.preApplyDump`): a
 * collection, the filter of the documents it changes, and the top-level
 * fields it removes. The dump holds `_id` plus those fields and nothing else,
 * so it never keeps more personal data than the step deletes. A part with no
 * fields records only which documents the step touched.
 *
 * Layout, under a configured restricted prefix:
 *
 *   <prefix>/<evidence key>/<part>.bson.gz   concatenated BSON documents, gzipped
 *   <prefix>/<evidence key>/metadata.json    names, counts, dates and digests; written last
 *
 * A part file gunzips to the plain `.bson` stream `mongorestore` reads. The
 * prefix must be an existing private directory of the ops-run user; every
 * directory created under it is 0700 and every file 0600, created with `wx`.
 * The key directory is created exclusively, so an earlier dump is never
 * overwritten, and a failed dump removes its partial key directory.
 *
 * Reads go through the guarded `OpsDb` while the guard is in the read phase,
 * so the dump cannot write. Each part first asks the server which BSON types
 * its `_id`s have (type names only) and halts on more than one, because
 * paging by `_id` is complete only within one type. Each page is then a
 * `find` with `singleBatch`, so no cursor is left open and no `getMore` is
 * needed.
 *
 * Value-free: errors, metadata and everything ops-run prints carry names,
 * counts, dates and digests only. The part files are the one exception by
 * design: they hold the values the step removes.
 *
 * Type caveat: the connector decodes replies with the driver's default value
 * promotion, so an Int64 that fits in a JavaScript number, or a whole-number
 * double, comes back as a number and is re-encoded as an int32 or a double.
 * Strings, null, dates, ObjectIds and documents round-trip unchanged.
 */
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, open, rm, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

import { BSON } from "mongodb";

import { EVIDENCE_KEY_PATTERN } from "./cli.ts";
import { canonicalJson } from "./digest.ts";
import type { CommandReply, OpsDb, PreApplyDumpPart } from "./types.ts";

export const PRE_APPLY_DUMP_FORMAT = "ops-run-pre-apply-dump/v1";
/**
 * Plan §11.1: every copy of purged data is gone within 60 days of the purge.
 * `delete_by` is the last UTC day a dump may exist, and the end of that day
 * is at most this many days after the dump, which precedes the purge.
 */
export const MAX_DUMP_RETENTION_DAYS = 60;
export const DUMP_PAGE_SIZE = 1000;
export const PRE_APPLY_DUMP_PREFIX_ENV = "OPS_RUN_PRE_APPLY_DUMP_PREFIX";
export const PRE_APPLY_DUMP_RETENTION_ENV = "OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS";

const PART_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const COLLECTION = /^[A-Za-z0-9_.-]+$/;
const FIELD = /^[A-Za-z0-9_]+$/;
const PART_KEYS = "fields,filter,name,ns";
/** A BSON type name as `$type` returns it, for example `objectId`. */
const BSON_TYPE_NAME = /^[A-Za-z]{1,32}$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RETENTION_DAYS = /^[1-9][0-9]?$/;
const ERRNO = /^E[A-Z0-9]{1,31}$/;

export type PreApplyDumpErrorCode =
  /** The configuration or the retention is malformed. */
  | "CONFIG"
  /** The declared parts are malformed. */
  | "PARTS"
  /** The prefix, or a directory between it and the key, is not a private directory of this user. */
  | "PREFIX"
  /** The evidence key has an empty, `.` or `..` segment, or a character a path must not hold. */
  | "KEY"
  /** The key directory already exists; it is left untouched. */
  | "KEY_EXISTS"
  /** A `find` or type-check reply had no batch or an unexpected shape, or paging did not advance. */
  | "REPLY"
  /** The `_id`s a part matches have more than one BSON type, so paging by `_id` could skip some. */
  | "ID_TYPES"
  /** A returned document lacks `_id` or carries a key outside `_id` and the part's fields. */
  | "FIELDS"
  /** The filesystem refused an operation; the message names the operation and the errno code only. */
  | "IO";

/** Every message is a fixed string naming a rule, a part or an errno code, never a value or a path. */
export class PreApplyDumpError extends Error {
  readonly code: PreApplyDumpErrorCode;

  constructor(code: PreApplyDumpErrorCode, message: string) {
    super(message);
    this.name = "PreApplyDumpError";
    this.code = code;
  }
}

// ---------------------------------------------------------------- configuration

export interface PreApplyDumpConfig {
  /** Absolute and normalized. Checked again (lstat, owner, mode) when a dump is taken. */
  prefix: string;
  /** 1 to MAX_DUMP_RETENTION_DAYS. */
  retentionDays: number;
}

/**
 * Both variables unset (or empty) is null: no dump location, so an
 * irreversible step's apply fails closed. Anything else must be a complete,
 * well-formed pair; the error never echoes either value.
 */
export function parsePreApplyDumpConfig(env: Readonly<Record<string, string | undefined>>): PreApplyDumpConfig | null {
  const prefix = env[PRE_APPLY_DUMP_PREFIX_ENV] ?? "";
  const days = env[PRE_APPLY_DUMP_RETENTION_ENV] ?? "";
  if (prefix === "" && days === "") return null;
  if (prefix === "" || days === "") {
    throw new PreApplyDumpError(
      "CONFIG",
      `${PRE_APPLY_DUMP_PREFIX_ENV} and ${PRE_APPLY_DUMP_RETENTION_ENV} must be set together or not at all (values not echoed).`,
    );
  }
  if (!isAbsolute(prefix)) {
    throw new PreApplyDumpError("CONFIG", `${PRE_APPLY_DUMP_PREFIX_ENV} must be an absolute path (value not echoed).`);
  }
  if (!RETENTION_DAYS.test(days) || Number(days) > MAX_DUMP_RETENTION_DAYS) {
    throw new PreApplyDumpError(
      "CONFIG",
      `${PRE_APPLY_DUMP_RETENTION_ENV} must be a whole number of days from 1 to ${MAX_DUMP_RETENTION_DAYS} (value not echoed).`,
    );
  }
  return { prefix: resolve(prefix), retentionDays: Number(days) };
}

function assertRetention(days: number): void {
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_DUMP_RETENTION_DAYS) {
    throw new PreApplyDumpError("CONFIG", `The dump retention must be a whole number of days from 1 to ${MAX_DUMP_RETENTION_DAYS}.`);
  }
}

// ---------------------------------------------------------------- parts

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Why `parts` is not a valid dump spec, or null. Shared by the registry,
 * which refuses a malformed spec at startup, and `takePreApplyDump`. Names
 * the rule and, once it is known to be safe, the part name; never a filter
 * value.
 */
export function preApplyDumpPartsProblem(parts: unknown): string | null {
  if (!Array.isArray(parts)) return "must be a list of parts";
  if (parts.length === 0) return "must list at least one part";
  const names = new Set<string>();
  for (const part of parts as unknown[]) {
    if (!isPlainObject(part) || Object.keys(part).sort().join(",") !== PART_KEYS) {
      return "parts must have exactly name, ns, filter and fields";
    }
    const { name, ns, filter, fields } = part;
    if (typeof name !== "string" || !PART_NAME.test(name)) return "part names are lower-case kebab, 1 to 32 characters";
    if (names.has(name)) return `repeats the part name ${name}`;
    names.add(name);
    if (typeof ns !== "string" || !COLLECTION.test(ns) || ns.startsWith("system.")) {
      return `part ${name}: ns must be a plain, non-system collection name`;
    }
    if (!isPlainObject(filter)) return `part ${name}: filter must be an object`;
    try {
      // The parts are hashed into the plan digest, so the filter must be plain JSON.
      canonicalJson(filter);
    } catch {
      return `part ${name}: filter must be plain JSON`;
    }
    if (!Array.isArray(fields)) return `part ${name}: fields must be a list`;
    const seen = new Set<string>();
    for (const field of fields as unknown[]) {
      if (typeof field !== "string" || !FIELD.test(field) || field === "_id") {
        return `part ${name}: fields are top-level names other than _id`;
      }
      if (seen.has(field)) return `part ${name}: repeats a field`;
      seen.add(field);
    }
  }
  return null;
}

/** `name <db>.<ns> [f1, f2]`, or `[_id only]`, joined with `; `, for the plan report. */
export function describePreApplyDumpParts(parts: readonly PreApplyDumpPart[], database: string): string {
  return parts
    .map((part) => `${part.name} ${database}.${part.ns} [${part.fields.length === 0 ? "_id only" : part.fields.join(", ")}]`)
    .join("; ");
}

// ---------------------------------------------------------------- dates

function assertDate(now: Date): void {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("pre-apply dump: now must be a valid Date");
}

/**
 * `YYYY-MM-DD`: the last UTC day a dump taken at `now` may exist, which is
 * `now`'s UTC date plus `days` minus one. The dump must be deleted by the end
 * of that day, which is at most `days` days after `now` (and more than
 * `days - 1`), so a 60-day retention meets plan §11.1.
 */
export function deleteByDate(now: Date, days: number): string {
  assertDate(now);
  assertRetention(days);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days - 1)).toISOString().slice(0, 10);
}

/** `YYYY-MM-DDTHH:MM:SSZ`, truncated to the second: when the dump started. */
function createdAt(now: Date): string {
  return `${now.toISOString().slice(0, 19)}Z`;
}

// ---------------------------------------------------------------- the sink

/** A file under a key, written once. */
export interface DumpFile {
  write(chunk: Uint8Array): Promise<void>;
  /** Flushes the file to stable storage and closes it. */
  close(): Promise<void>;
  /** Closes the file after a failure, without flushing. Never throws. */
  abort(): Promise<void>;
}

/** One reserved evidence key. */
export interface DumpLocation {
  /** Creates a new file under the key; never opens an existing one. */
  file(name: string): Promise<DumpFile>;
  /** Flushes the key directory's entries to stable storage. */
  commit(): Promise<void>;
  /** Removes the key and everything under it, after a failed dump. Never throws. */
  discard(): Promise<void>;
}

/** Where dumps are written. bin/ops-run.ts wires the directory sink; tests may wrap it. */
export interface PreApplyDumpSink {
  /** Reserves `key` exclusively. An existing key is refused with KEY_EXISTS and left untouched. */
  create(key: string): Promise<DumpLocation>;
}

function errnoOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && ERRNO.test(code) ? code : "unknown";
}

/** Runs a filesystem operation, turning its error (whose message holds a path) into a value-free IO error. */
async function io<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PreApplyDumpError) throw error;
    throw new PreApplyDumpError("IO", `The pre-apply dump could not ${operation} (${errnoOf(error)}).`);
  }
}

/** True when `path` is a real directory (not a symlink) owned by this user with no group or other bits. */
async function isPrivateDirectory(path: string, uid: number): Promise<boolean> {
  const info = await lstat(path);
  return info.isDirectory() && !info.isSymbolicLink() && info.uid === uid && (info.mode & 0o077) === 0;
}

/** The key's directory names, by the same rule `--pre-apply-dump` is parsed with (EVIDENCE_KEY_PATTERN). */
function keySegments(key: string): string[] {
  if (typeof key !== "string" || !EVIDENCE_KEY_PATTERN.test(key)) {
    throw new PreApplyDumpError("KEY", "The evidence key must be non-empty segments of letters, digits, '.', '_' and '-', with no '.' or '..' segment.");
  }
  return key.split("/");
}

/**
 * The real sink: `<prefix>/<key>/` on the local filesystem. The prefix is
 * checked each time a dump is taken, not when the sink is built, so the check
 * is as fresh as the write it guards.
 */
export function createDirectoryDumpSink(prefix: string): PreApplyDumpSink {
  return {
    async create(key: string): Promise<DumpLocation> {
      const segments = keySegments(key);
      const uid = process.getuid?.();
      if (uid === undefined) {
        throw new PreApplyDumpError("PREFIX", "The dump prefix's owner cannot be checked on this platform.");
      }
      if (typeof prefix !== "string" || !isAbsolute(prefix)) {
        throw new PreApplyDumpError("PREFIX", "The dump prefix must be an absolute path.");
      }
      // Normalized first: lstat follows a symlink named with a trailing slash.
      const root = resolve(prefix);
      const prefixOk = await isPrivateDirectory(root, uid).catch(() => false);
      if (!prefixOk) {
        throw new PreApplyDumpError(
          "PREFIX",
          "The dump prefix must be an existing directory, not a symlink, owned by the ops-run user, with no group or other permission bits.",
        );
      }

      let dir = root;
      for (const segment of segments.slice(0, -1)) {
        dir = join(dir, segment);
        const made = await mkdir(dir, { mode: 0o700 }).then(
          () => true,
          (error: unknown) => {
            if (errnoOf(error) === "EEXIST") return false;
            throw new PreApplyDumpError("IO", `The pre-apply dump could not create a directory under the prefix (${errnoOf(error)}).`);
          },
        );
        if (made) {
          await io("set a directory's mode", () => chmod(dir, 0o700));
        } else if (!(await isPrivateDirectory(dir, uid).catch(() => false))) {
          throw new PreApplyDumpError(
            "PREFIX",
            "A directory between the dump prefix and the key is not a private directory of the ops-run user (or is a symlink).",
          );
        }
      }

      const keyDir = join(dir, segments[segments.length - 1]!);
      await mkdir(keyDir, { mode: 0o700 }).catch((error: unknown) => {
        if (errnoOf(error) === "EEXIST") {
          throw new PreApplyDumpError("KEY_EXISTS", "The evidence key already exists under the dump prefix; it was left untouched. Use a new key.");
        }
        throw new PreApplyDumpError("IO", `The pre-apply dump could not create the key directory (${errnoOf(error)}).`);
      });
      const location: DumpLocation = {
        async file(name: string): Promise<DumpFile> {
          if (!FILE_NAME.test(name)) throw new PreApplyDumpError("IO", "The pre-apply dump refused a malformed file name.");
          const handle = await io("create a file", () => open(join(keyDir, name), "wx", 0o600));
          try {
            // Whatever the umask, the file is exactly 0600.
            await io("set a file's mode", () => handle.chmod(0o600));
          } catch (error) {
            await handle.close().catch(() => undefined);
            throw error;
          }
          return directoryFile(handle);
        },
        async commit(): Promise<void> {
          const handle = await io("open the key directory", () => open(keyDir, "r"));
          try {
            await io("flush the key directory", () => handle.sync());
          } finally {
            await handle.close().catch(() => undefined);
          }
        },
        async discard(): Promise<void> {
          await rm(keyDir, { recursive: true, force: true }).catch(() => undefined);
        },
      };
      try {
        await io("set the key directory's mode", () => chmod(keyDir, 0o700));
      } catch (error) {
        await location.discard();
        throw error;
      }
      return location;
    },
  };
}

function directoryFile(handle: FileHandle): DumpFile {
  return {
    async write(chunk: Uint8Array): Promise<void> {
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await io("write a file", () => handle.write(chunk, offset, chunk.length - offset));
        offset += bytesWritten;
      }
    },
    async close(): Promise<void> {
      await io("flush a file", () => handle.sync());
      await io("close a file", () => handle.close());
    },
    async abort(): Promise<void> {
      await handle.close().catch(() => undefined);
    },
  };
}

// ---------------------------------------------------------------- the dump

export interface PreApplyDumpPartMetadata {
  name: string;
  /** `<db>.<collection>`. */
  ns: string;
  fields: string[];
  documents: number;
  /** `<name>.bson.gz`. */
  file: string;
  /** Of the `.gz` file as written. */
  sha256: string;
  bytes: number;
}

export interface PreApplyDumpMetadata {
  format: typeof PRE_APPLY_DUMP_FORMAT;
  step_id: string;
  step_version: number;
  environment: string;
  plan_digest: string;
  evidence_key: string;
  /** `YYYY-MM-DDTHH:MM:SSZ`. */
  created_at: string;
  /** `YYYY-MM-DD`: the last UTC day the dump may exist (`deleteByDate`); delete it by the end of that day. */
  delete_by: string;
  retention_days: number;
  parts: PreApplyDumpPartMetadata[];
}

export interface TakePreApplyDumpArgs {
  /** The guarded database, in the read phase. */
  db: OpsDb;
  /** The target database name, for `<db>.<collection>`. */
  database: string;
  parts: readonly PreApplyDumpPart[];
  sink: PreApplyDumpSink;
  /** The `--pre-apply-dump` evidence key. */
  key: string;
  retentionDays: number;
  now: Date;
  stepId: string;
  stepVersion: number;
  environment: string;
  planDigest: string;
}

function firstBatch(reply: CommandReply, part: string): Array<Record<string, unknown>> {
  const batch = (reply.cursor as { firstBatch?: unknown } | undefined)?.firstBatch;
  if (!Array.isArray(batch)) throw new PreApplyDumpError("REPLY", `Part ${part}: a read returned no batch; the dump halts.`);
  return batch as Array<Record<string, unknown>>;
}

/**
 * The BSON type names of the `_id`s `part.filter` matches, from one guarded
 * aggregate that returns `{_id: <type name>}` rows and nothing else. Throws
 * ID_TYPES on more than one type: `$gt` compares only values of one type, so
 * once a page ends on one type the next page would skip every other type,
 * and the apply would then destroy values the dump does not hold.
 */
async function assertSingleIdType(db: OpsDb, part: PreApplyDumpPart): Promise<void> {
  const reply = await db.command("target", {
    aggregate: part.ns,
    pipeline: [{ $match: part.filter }, { $group: { _id: { $type: "$_id" } } }, { $sort: { _id: 1 } }],
    cursor: {},
  });
  const types = firstBatch(reply, part.name).map((row) => {
    if (!isPlainObject(row) || Object.keys(row).join(",") !== "_id" || typeof row._id !== "string" || !BSON_TYPE_NAME.test(row._id)) {
      throw new PreApplyDumpError("REPLY", `Part ${part.name}: the _id type check returned an unexpected row; the dump halts.`);
    }
    return row._id;
  });
  if (types.length > 1) {
    throw new PreApplyDumpError(
      "ID_TYPES",
      `Part ${part.name}: its _id values have ${types.length} BSON types (${types.join(", ")}), and paging by _id ` +
        "compares within one type, so the dump could skip documents; the dump halts before any write.",
    );
  }
}

/**
 * The documents of one part, page by page, each checked to hold `_id` and the
 * part's fields only.
 *
 * `batchSize` is set as well as `limit`: without it the server returns at
 * most 101 documents in a first batch (measured on 8.0.28), so a page would
 * be a tenth of DUMP_PAGE_SIZE. Paging by `_id > last` is complete only when
 * the part's `_id`s share one BSON type, because `$gt` compares within a
 * type; `assertSingleIdType` checks that before the first page.
 */
async function* partDocuments(db: OpsDb, part: PreApplyDumpPart, counter: { documents: number }): AsyncGenerator<Uint8Array> {
  const projection: Record<string, 1> = { _id: 1 };
  for (const field of part.fields) projection[field] = 1;
  const allowed = new Set(["_id", ...part.fields]);
  let last: { id: unknown; bytes: Buffer } | null = null;
  for (;;) {
    const filter = last === null ? part.filter : { $and: [part.filter, { _id: { $gt: last.id } }] };
    const reply = await db.command("target", {
      find: part.ns,
      filter,
      projection,
      sort: { _id: 1 },
      limit: DUMP_PAGE_SIZE,
      batchSize: DUMP_PAGE_SIZE,
      singleBatch: true,
    });
    const batch = firstBatch(reply, part.name);
    // A batch can come back short of the limit at 16 MB, so only an empty page ends the part.
    if (batch.length === 0) return;
    for (const doc of batch) {
      if (!isPlainObject(doc) || !Object.hasOwn(doc, "_id")) {
        throw new PreApplyDumpError("FIELDS", `Part ${part.name}: a returned document has no _id; the dump halts.`);
      }
      if (Object.keys(doc).some((key) => !allowed.has(key))) {
        throw new PreApplyDumpError(
          "FIELDS",
          `Part ${part.name}: a returned document carries a key outside _id and the declared fields (not echoed); the dump halts.`,
        );
      }
      counter.documents += 1;
      yield BSON.serialize(doc);
    }
    const id = batch[batch.length - 1]!._id;
    const bytes = Buffer.from(BSON.serialize({ id }));
    if (last !== null && Buffer.compare(bytes, last.bytes) === 0) {
      throw new PreApplyDumpError("REPLY", `Part ${part.name}: paging by _id did not advance; the dump halts.`);
    }
    last = { id, bytes };
  }
}

async function writePart(db: OpsDb, database: string, part: PreApplyDumpPart, location: DumpLocation): Promise<PreApplyDumpPartMetadata> {
  await assertSingleIdType(db, part);
  const file = `${part.name}.bson.gz`;
  const out = await location.file(file);
  const counter = { documents: 0 };
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    await pipeline(
      () => partDocuments(db, part, counter),
      createGzip(),
      async (gzipped: AsyncIterable<Uint8Array>) => {
        for await (const chunk of gzipped) {
          hash.update(chunk);
          bytes += chunk.length;
          await out.write(chunk);
        }
      },
    );
    await out.close();
  } catch (error) {
    await out.abort();
    throw error;
  }
  return {
    name: part.name,
    ns: `${database}.${part.ns}`,
    fields: [...part.fields],
    documents: counter.documents,
    file,
    sha256: hash.digest("hex"),
    bytes,
  };
}

/**
 * Takes the dump: reserves the key, writes each part, then `metadata.json`,
 * and flushes the key directory. Throws before reserving anything on a
 * malformed argument, and removes the key directory on any later failure. A
 * driver error from a read is rethrown as it is, for the CLI to label by
 * name; every other failure is a PreApplyDumpError.
 */
export async function takePreApplyDump(args: TakePreApplyDumpArgs): Promise<PreApplyDumpMetadata> {
  const { db, database, parts, sink, key, retentionDays, now } = args;
  assertRetention(retentionDays);
  assertDate(now);
  const problem = preApplyDumpPartsProblem(parts);
  if (problem !== null) throw new PreApplyDumpError("PARTS", `The pre-apply dump parts are malformed (${problem}).`);

  const location = await sink.create(key);
  try {
    const written: PreApplyDumpPartMetadata[] = [];
    for (const part of parts) written.push(await writePart(db, database, part, location));
    const metadata: PreApplyDumpMetadata = {
      format: PRE_APPLY_DUMP_FORMAT,
      step_id: args.stepId,
      step_version: args.stepVersion,
      environment: args.environment,
      plan_digest: args.planDigest,
      evidence_key: key,
      created_at: createdAt(now),
      delete_by: deleteByDate(now, retentionDays),
      retention_days: retentionDays,
      parts: written,
    };
    const out = await location.file("metadata.json");
    try {
      await out.write(Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`, "utf8"));
      await out.close();
    } catch (error) {
      await out.abort();
      throw error;
    }
    await location.commit();
    return metadata;
  } catch (error) {
    await location.discard();
    throw error;
  }
}
