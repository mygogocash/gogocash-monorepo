#!/usr/bin/env node
/**
 * census — the D0 census over a mongodump archive (#3029, plan §3).
 *
 *   node scripts/migration/census.mjs --archive <archive[.gz] | -> \
 *     --archive-key <R2 key> [--content-sha256 <64 hex>] \
 *     --expect-db <name> [--expect-db <name> ...] \
 *     --source preview|live --out <directory>
 *   node scripts/migration/census.mjs --fixture --source preview|live --out <directory>
 *   node scripts/migration/census.mjs --check-args <any of the above>
 *   node scripts/migration/census.mjs --mongod-plan --expect-db <name> [--expect-db <name> ...]
 *
 * Any form also takes --canary-file <file> (the W0 canary scan, below) and
 * --mongod-checks <file> (the mongod-side checks, below).
 *
 * WHAT IT READS. A mongodump --archive stream (gzipped or not) through the
 * #3046 reader in @gogocash/data-model: the prelude's namespace metadata, then
 * every document as raw bytes. Nothing is decoded into JS objects, nothing
 * connects to a database and nothing touches the network. `--fixture` reads
 * the built-in synthetic archive instead (test/fixtures), which is the only
 * input the engine is proven on until G1, G2 and decision 1 (#3036) allow a
 * real archive inside the restore drill.
 *
 * WHAT IT WRITES. census.json, census.md and contracts/<db>.<collection>.json
 * (one live contract per namespace, `source` set by the required --source
 * flag and checked with validateContract) in `--out`. `--out` must be outside
 * this repository and all of its worktrees (decided by filesystem identity,
 * like diff-index-baseline), its parent must exist, and it must be new or an
 * empty directory that is not a symbolic link. It is created (or opened
 * without following links) and set to mode 700 before the census runs, then
 * checked again by real path. Right before every write the directory must
 * still be the same one, by device and inode, at the same real path, outside
 * the repository; otherwise the run stops. Files are written with mode 600
 * and never replace an existing file. Every output holds only namespaces,
 * normalised paths, BSON type names, counts and HMAC ids under a per-run key
 * that is never written anywhere (plan §14.1), plus the archive identity
 * (the key's shape, a caller-supplied sha256, the prelude server_version and
 * the first and last oplog timestamps) and code-derived names in the
 * contracts; the reporter and validateContract refuse anything else. stdout
 * gets one line of counts; errors print a code (and for an archive, a byte
 * offset), never a value.
 *
 * THE ARCHIVE RULE (plan §3.1, #3027). `--archive` needs `--archive-key`,
 * the archive's final R2 key, mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz.
 * Its stamp, taken before mongodump started, must be strictly later than
 * the `applied_at` of every purge-* and backfill-* entry in this checkout's
 * ledger (docs/migration/ledger/entries); lib/archive-age.mjs decides it,
 * the same guard the loader will use. It runs before `--out` is checked or
 * created and before any archive byte is read, and fails closed on a missing
 * entries directory and on any entry it cannot classify. There is
 * deliberately no flag for the ledger's location, so a run cannot be pointed
 * at an empty one; tests inject `deps.ledgerEntriesDir` through main(). The
 * workflow also refuses a pinned SHA whose ledger is not main's.
 *
 * `--check-args` parses the arguments, applies the archive rule and checks
 * `--out` as above without creating or writing anything or reading the
 * archive (only the ledger entries and any canary file; a --mongod-checks
 * file does not exist yet at that point and is not read), so a workflow can
 * prove its census invocation is valid at the pinned commit before it
 * fetches an archive.
 *
 * THE MONGOD CHECKS (plan §3, scan 9). `--mongod-checks` names the one-line
 * output of scripts/migration/mongod-checks/checks.mongosh.js, run on the
 * restored copy of the same archive with the plan `--mongod-plan` prints (the
 * expected databases and the code contracts' uniques, code-derived only). It
 * is read and parsed strictly before `--out` is created, and never echoed:
 * it holds index specs and dbHash md5s. The census then adds the `mongod`
 * section (lib/mongod-checks.mjs): validate counts, each dbHash as an HMAC
 * under the run key, the archive's document counts against the restored
 * ones, the sizes, the archive's index specs against listIndexes, and every
 * unique check scan 6 evaluated against its hinted count on the restore.
 *
 * THE W0 CANARY (approved program §13 W0, plan §14.1). `--canary-file` names
 * the canary.bson that `canary-scan.mjs plant` wrote: synthetic documents
 * that carry a per-run token the census never sees as such. It is read and
 * checked before `--out` is created, and its documents are appended to the
 * archive stream in CANARY_NAMESPACE, so every scan walks them like archive
 * documents. They are counted (totals, the namespaces and key sections) but
 * kept out of every blocker, out of the writer map's reconciliation and out
 * of the contracts: the namespaces section lists them under `canary`, their
 * database gets the status "canary" and the writer map "canary". An archive
 * that already holds CANARY_NAMESPACE stops the run. Afterwards
 * `canary-scan.mjs scan` searches every sink for the token.
 *
 * Scans: 1 namespaces, 2 keys, 3 BSON edges, 4 ids, 5 dates, 6 uniqueness,
 * 7 references, 8 money rules and indexes (live indexes from the archive's
 * namespace metadata, joined with the code indexes), 10 writer map; with
 * --mongod-checks, the mongod-side checks and 9 sizes.
 *
 * Exit 0 written with no blockers, 3 written with blockers (any counter in
 * result.blockers: malformed_documents, unexpected_nonempty_databases,
 * namespaces_without_metadata, unknown_namespace_types,
 * unique_checks_not_evaluated, unique_checks_with_parallel_arrays,
 * type_index_checks_not_evaluated and, with --mongod-checks,
 * validate_invalid_documents, count_mismatch, restored_index_mismatch and
 * indexed_count_mismatch), 1 the archive, the census or a contract check
 * failed, 2 a usage error, an archive the archive rule refuses (or a ledger it
 * cannot read), a missing or malformed canary or mongod checks file or a
 * refused --out (including one that changed during the run).
 *
 * Path segments follow the rule in lib/engine.mjs: a contracted collection
 * prints only the names its code contract declares at that parent path, and
 * every other name becomes <key:undeclared> (or <map> past MAP_THRESHOLD).
 */
import {
  closeSync,
  constants,
  createReadStream,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ArchiveError,
  archiveSource,
  observeOplog,
  parseNamespaceMetadata,
  readArchive,
} from "../../packages/data-model/src/archive/index.ts";

import { LEDGER_ENTRIES_DIR } from "../check-migration-ledger.mjs";

import { ArchiveAgeError, archiveStampFromKey, assertArchiveNewerThanLastApply } from "./lib/archive-age.mjs";
import { ArchiveIdentityError, archiveIdentity, assertContentSha256 } from "./lib/archive-identity.mjs";
import { CanaryError, readCanaryFile } from "./lib/canary-scan.mjs";
import { ContractEmitError, emitContracts } from "./lib/contracts.mjs";
import { edgeCensusScan } from "./lib/edge-census.mjs";
import { CensusError, createCensus } from "./lib/engine.mjs";
import { createRunKey } from "./lib/hmac-ids.mjs";
import { dateCensusScan, idCensusScan } from "./lib/id-date-census.mjs";
import { indexScan } from "./lib/index-reconcile.mjs";
import { keyCensusScan } from "./lib/key-census.mjs";
import {
  MongodChecksError,
  createMongodChecksScan,
  crossCheckIndexedDocuments,
  mongodChecksPlan,
  parseMongodChecks,
} from "./lib/mongod-checks.mjs";
import { moneyRulesScan } from "./lib/money-rules.mjs";
import { namespacesScan } from "./lib/namespaces.mjs";
import { insideAny, realPathOf, repositoryRootIdentities } from "./lib/out-path.mjs";
import { referencesScan } from "./lib/references.mjs";
import {
  VOCABULARY,
  ValueFreeError,
  assertValueFree,
  isReportableDatabase,
  isReportableNamespace,
  renderReport,
} from "./lib/reporter.mjs";
import { uniquenessScan } from "./lib/uniqueness.mjs";
import { writerMapScan } from "./lib/writer-map.mjs";

export const SCANS = Object.freeze([
  namespacesScan,
  keyCensusScan,
  edgeCensusScan,
  idCensusScan,
  dateCensusScan,
  uniquenessScan,
  referencesScan,
  moneyRulesScan,
  indexScan,
  writerMapScan,
]);

/** The synthetic namespace a --canary-file is counted in (lib/canary-scan.mjs). */
export const CANARY_NAMESPACE = "sync_canary.census_w0";

/** The contract sources a census run may claim; "code" is the generator's. */
const SOURCES = Object.freeze(["preview", "live"]);

const USAGE =
  "usage: node scripts/migration/census.mjs [--check-args] (--archive <archive | -> --archive-key <R2 key> [--content-sha256 <64 hex>] --expect-db <name> ... | --fixture) --source preview|live --out <new or empty directory outside the repository> [--canary-file <canary.bson>] [--mongod-checks <checks output>]\n" +
  "       node scripts/migration/census.mjs --mongod-plan --expect-db <name> ...\n";

/** The largest --mongod-checks file read; the line for the live set is far smaller. */
const MONGOD_CHECKS_MAX_BYTES = 64 * 1024 * 1024;

/** The database the synthetic fixture holds its code-known collections in. */
const FIXTURE_DATABASE = "gogocash";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function metadataOf(entry) {
  const ns = `${entry.db}.${entry.collection}`;
  let parsed = {};
  if (entry.metadata !== "") {
    try {
      parsed = parseNamespaceMetadata(entry.metadata);
    } catch {
      // The parser's message can quote the metadata text (a validator, a
      // partial filter): report the namespace only, and only a plain one.
      throw new CensusError(
        "METADATA_UNPARSABLE",
        isReportableNamespace(ns) ? ns : "a namespace that is not a plain name",
      );
    }
  }
  return {
    type: entry.type,
    options: isObject(parsed?.options) ? parsed.options : {},
    indexes: Array.isArray(parsed?.indexes) ? parsed.indexes : [],
  };
}

/** The canary namespace belongs to the run, never to the archive. */
function assertNotCanary(ns) {
  if (ns === CANARY_NAMESPACE) throw new CensusError("CANARY_NAMESPACE_IN_ARCHIVE", CANARY_NAMESPACE);
}

/**
 * Runs the census over archive bytes (an async iterable of chunks, gzipped or
 * not) and returns the value-free CensusResult. `canary`, when given, is the
 * raw documents of a canary file: they follow the archive in
 * CANARY_NAMESPACE, which the scans count but keep out of the blockers and the
 * reconciliation. `mongodChecks`, when given, is a parsed --mongod-checks
 * line: the `mongod` section is added and cross-checked with scan 6.
 */
export async function censusFromArchive(
  input,
  {
    runKey,
    expectedDatabases,
    scans = SCANS,
    canary = null,
    mongodChecks = null,
    archiveKey = null,
    contentSha256 = null,
  },
) {
  const options = { expectedDatabases };
  if (canary !== null) options.canaryNamespaces = [CANARY_NAMESPACE];
  const all = mongodChecks === null ? scans : [...scans, createMongodChecksScan(mongodChecks)];
  const census = createCensus({ runKey, scans: all, options });
  const oplog = { firstTs: null, lastTs: null };
  let serverVersion = null;
  for await (const event of readArchive(archiveSource(input))) {
    if (event.kind === "prelude") {
      serverVersion = event.prelude.serverVersion;
      for (const entry of event.prelude.namespaces) {
        const ns = `${entry.db}.${entry.collection}`;
        if (canary !== null) assertNotCanary(ns);
        census.namespace(ns, metadataOf(entry));
      }
    } else if (event.kind === "document") {
      const ns = `${event.db}.${event.collection}`;
      if (canary !== null) assertNotCanary(ns);
      census.push(ns, event.bytes);
    } else if (event.kind === "oplog") {
      // Same fold as summarizeArchive (observeOplog). The entry payload stays
      // unread: only the timestamp the reader already parsed is kept.
      observeOplog(oplog, event.markers.ts, event.offset);
    }
  }
  if (canary !== null) {
    census.namespace(CANARY_NAMESPACE, { type: "collection", options: {}, indexes: [] });
    for (const bytes of canary) census.push(CANARY_NAMESPACE, bytes);
  }
  const result = census.finish();
  result.archive = archiveIdentity({
    archiveKey,
    contentSha256,
    serverVersion,
    firstTs: oplog.firstTs,
    lastTs: oplog.lastTs,
  });
  assertValueFree(result, { vocabulary: result[VOCABULARY] });
  return mongodChecks === null ? result : crossCheckIndexedDocuments(result);
}

function parseArgs(argv) {
  const args = {
    fixture: false,
    checkOnly: false,
    archive: null,
    archiveKey: null,
    contentSha256: null,
    source: null,
    out: null,
    canaryFile: null,
    mongodChecks: null,
    expectDb: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--fixture" || flag === "--check-args") {
      const key = flag === "--fixture" ? "fixture" : "checkOnly";
      if (args[key]) return null;
      args[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) return null;
    if (flag === "--archive" && args.archive === null) args.archive = value;
    else if (flag === "--archive-key" && args.archiveKey === null) args.archiveKey = value;
    else if (flag === "--content-sha256" && args.contentSha256 === null) args.contentSha256 = value;
    else if (flag === "--source" && args.source === null) args.source = value;
    else if (flag === "--out" && args.out === null) args.out = value;
    else if (flag === "--canary-file" && args.canaryFile === null) args.canaryFile = value;
    else if (flag === "--mongod-checks" && args.mongodChecks === null) args.mongodChecks = value;
    else if (flag === "--expect-db") args.expectDb.push(value);
    else return null;
    i += 1;
  }
  if (args.out === null || args.fixture === (args.archive !== null)) return null;
  // Required, with no default: a contract's source says which data it was
  // computed from, so the operator must state it.
  if (!SOURCES.includes(args.source)) return null;
  if (args.archive !== null && args.expectDb.length === 0) return null;
  // The archive rule needs the key's stamp, and the fixture has no key.
  if ((args.archive !== null) !== (args.archiveKey !== null)) return null;
  // The digest belongs to an archive run. The fixture has nothing to name.
  if (args.archive === null && args.contentSha256 !== null) return null;
  if (!args.expectDb.every(isReportableDatabase)) return null;
  return args;
}

/**
 * `--mongod-plan --expect-db <name> ...`: the databases, null for any other
 * argument, undefined when the first argument is not --mongod-plan.
 */
function parsePlanArgs(argv) {
  if (argv[0] !== "--mongod-plan") return undefined;
  const databases = [];
  for (let i = 1; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (argv[i] !== "--expect-db" || value === undefined || value.startsWith("--")) return null;
    databases.push(value);
  }
  return databases.length > 0 && databases.every(isReportableDatabase) ? databases : null;
}

/** A --mongod-checks file, parsed; errors name a code, never the path or a byte of it. */
function readMongodChecks(path, expectedDatabases) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    throw new MongodChecksError("MONGOD_CHECKS_UNREADABLE", error?.code ?? "the file");
  }
  if (!stat.isFile()) throw new MongodChecksError("MONGOD_CHECKS_UNREADABLE", "a regular file is required");
  if (stat.size > MONGOD_CHECKS_MAX_BYTES) throw new MongodChecksError("MONGOD_CHECKS_TOO_LARGE", "$");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new MongodChecksError("MONGOD_CHECKS_UNREADABLE", error?.code ?? "the file");
  }
  return parseMongodChecks(text, { expectedDatabases });
}

// Containment, by filesystem identity: realPathOf, insideAny and
// repositoryRootIdentities live in lib/out-path.mjs, shared with
// synthetic-preview-seed.mjs.

// The --out directory. Containment is decided once on the path as given,
// before anything is created, and again on the real path of the directory
// once it exists. Between those checks and each write a local process could
// move the directory, or a parent, so every write first re-checks that the
// directory has the same device and inode, still resolves to the same real
// path and is still outside the repository. Node has no openat(), so a swap
// between that re-check and the write itself remains possible; the window is
// one scratch-file write and one link(), and only the owner of the mode-700
// directory can act in it.

/** A refused --out: exit 2, with a fixed code and the operator's own path. */
class OutRefusal extends Error {
  constructor(code, path, reason) {
    super(`${code} ${path}: ${reason}`);
    this.name = "OutRefusal";
    this.code = code;
  }
}

const insideRepository = (path) =>
  new OutRefusal(
    "OUT_INSIDE_REPOSITORY",
    path,
    "census outputs stay outside the repository and its worktrees until a ledgered decision allows committing them",
  );

const identityOfStat = (stat) => `${stat.dev}:${stat.ino}`;

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Checks `--out` without creating anything: outside the repository, an
 * existing parent, and either nothing there yet or an empty directory that
 * is not a symbolic link.
 */
function checkOut(outArg, roots) {
  const absolute = resolve(outArg);
  if (insideAny(realPathOf(absolute), roots)) throw insideRepository(absolute);
  // The parent may be a link (macOS /tmp is one); the real path decides.
  let parent = null;
  try {
    parent = statSync(dirname(absolute));
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
  }
  if (parent === null || !parent.isDirectory()) {
    throw new OutRefusal("OUT_PARENT_MISSING", absolute, "create its parent directory first");
  }
  const stat = lstatOrNull(absolute);
  if (stat !== null) {
    if (stat.isSymbolicLink()) {
      throw new OutRefusal("OUT_SYMLINK", absolute, "name the directory itself, not a symbolic link");
    }
    if (!stat.isDirectory()) throw new OutRefusal("OUT_NOT_DIRECTORY", absolute, "name a directory");
    if (readdirSync(absolute).length > 0) {
      throw new OutRefusal("OUT_NOT_EMPTY", absolute, "name a new or empty directory; an earlier census is never overwritten");
    }
  }
  return absolute;
}

/**
 * Creates `--out` (or takes the empty directory already there), opens it
 * without following a link, sets mode 700 through that descriptor and
 * returns its real path and identity for the re-checks before each write.
 */
function prepareOut(outArg, roots) {
  const absolute = checkOut(outArg, roots);
  try {
    mkdirSync(absolute, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  let fd;
  try {
    fd = openSync(absolute, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error?.code === "ELOOP") {
      throw new OutRefusal("OUT_SYMLINK", absolute, "name the directory itself, not a symbolic link");
    }
    if (error?.code === "ENOTDIR") throw new OutRefusal("OUT_NOT_DIRECTORY", absolute, "name a directory");
    throw error;
  }
  let identity;
  try {
    fchmodSync(fd, 0o700);
    identity = identityOfStat(fstatSync(fd));
  } finally {
    closeSync(fd);
  }
  const real = realpathSync.native(absolute);
  if (insideAny(real, roots)) throw insideRepository(real);
  // Something may have appeared between the first check and the open.
  if (readdirSync(real).length > 0) {
    throw new OutRefusal("OUT_NOT_EMPTY", absolute, "name a new or empty directory; an earlier census is never overwritten");
  }
  const guarded = { path: real, identity };
  assertUnchanged([guarded], roots);
  return guarded;
}

/** Throws unless each guarded directory is still itself, where it was. */
function assertUnchanged(guarded, roots) {
  for (const { path, identity } of guarded) {
    const changed = new OutRefusal("OUT_CHANGED", path, "the output directory was moved or replaced during the run");
    let stat;
    let now;
    try {
      stat = lstatSync(path);
      now = realpathSync.native(path);
    } catch {
      throw changed;
    }
    if (insideAny(now, roots)) throw insideRepository(now);
    if (stat.isSymbolicLink() || !stat.isDirectory() || identityOfStat(stat) !== identity || now !== path) {
      throw changed;
    }
  }
}

/**
 * Writes `content` to `path` only if nothing is there: a private scratch
 * directory, then a hard link, which fails rather than replace a file.
 */
function writeExclusive(path, content) {
  const scratch = mkdtempSync(join(dirname(path), ".census-"));
  try {
    const temporary = join(scratch, "file");
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    linkSync(temporary, path);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Writes every output, re-checking the guarded directories first each time. */
function writeOutputs(out, roots, { json, markdown, contracts }, beforeWrite) {
  const guarded = [out];
  const write = (path, content) => {
    beforeWrite(path);
    assertUnchanged(guarded, roots);
    writeExclusive(path, content);
  };
  write(join(out.path, "census.json"), json);
  write(join(out.path, "census.md"), markdown);
  assertUnchanged(guarded, roots);
  const directory = join(out.path, "contracts");
  mkdirSync(directory, { mode: 0o700 });
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new OutRefusal("OUT_CHANGED", directory, "the contracts directory was replaced during the run");
  }
  guarded.push({ path: directory, identity: identityOfStat(stat) });
  for (const { file, json: contract } of contracts) {
    // The name is <db>.<collection>.json of reportable names; refuse anything
    // that could leave the directory all the same.
    if (file !== basename(file) || file.startsWith(".")) {
      throw new CensusError("CONTRACT_FILE_NAME", "a contract file name must be a plain name");
    }
    write(join(directory, file), contract);
  }
}

async function* fixtureInput() {
  const { fixtureArchive } = await import("./test/fixtures/synthetic-archive-writer.mjs");
  yield fixtureArchive();
}

/**
 * The CLI. `deps` replaces stdout, stderr, the repository root and the
 * ledger entries directory the archive rule reads (`ledgerEntriesDir`) for
 * tests, and `deps.beforeWrite(path)` runs right before the re-check of each
 * write, so a test can move the output directory where an attacker would.
 */
export async function main(argv, deps = {}) {
  const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
  const beforeWrite = deps.beforeWrite ?? (() => {});
  const planDatabases = parsePlanArgs(argv);
  if (planDatabases !== undefined) {
    if (planDatabases === null) {
      stderr(USAGE);
      return 2;
    }
    stdout(`${JSON.stringify(mongodChecksPlan({ expectedDatabases: planDatabases }))}\n`);
    return 0;
  }
  const args = parseArgs(argv);
  if (args === null) {
    stderr(USAGE);
    return 2;
  }

  const repoRoot = realPathOf(deps.repoRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), "../.."));
  const roots = repositoryRootIdentities(repoRoot);

  try {
    if (args.archive !== null) {
      // The archive rule comes first: a stale archive costs no --out and no
      // read, in --check-args as in a run.
      assertArchiveNewerThanLastApply({
        archiveTime: archiveStampFromKey(args.archiveKey),
        entriesDir: deps.ledgerEntriesDir ?? join(repoRoot, LEDGER_ENTRIES_DIR),
      });
    }
    // The digest is the caller's sha256 of the archive bytes. Checked before
    // --out and before any byte is read. Absent on a fixture run.
    if (args.contentSha256 !== null) assertContentSha256(args.contentSha256);
    // The canary is checked before --out, like the archive rule: a run with
    // a canary file it cannot use creates nothing.
    const canary = args.canaryFile === null ? null : readCanaryFile(args.canaryFile);
    const expectedDatabases = args.fixture && args.expectDb.length === 0 ? [FIXTURE_DATABASE] : args.expectDb;
    // So are the mongod checks, except under --check-args: the workflow runs
    // that before the restore, so the file does not exist yet.
    const mongodChecks =
      args.mongodChecks === null || args.checkOnly ? null : readMongodChecks(args.mongodChecks, expectedDatabases);
    if (args.checkOnly) {
      checkOut(args.out, roots);
      stdout("census: arguments ok\n");
      return 0;
    }
    // Before anything is read: a refused or raced --out costs no archive read.
    const out = prepareOut(args.out, roots);

    let input;
    if (args.fixture) input = fixtureInput();
    else if (args.archive === "-") input = process.stdin;
    else input = createReadStream(args.archive);

    const result = await censusFromArchive(input, {
      runKey: createRunKey(),
      expectedDatabases,
      canary,
      mongodChecks,
      archiveKey: args.archiveKey,
      contentSha256: args.contentSha256,
    });
    // Everything is rendered and validated before the first write, so a
    // failed check leaves the directory empty.
    const { json, markdown } = renderReport(result);
    // The canary is synthetic: D0 decides no disposition for it.
    const contracts = emitContracts(result, { source: args.source }).filter((c) => c.ns !== CANARY_NAMESPACE);
    writeOutputs(out, roots, { json, markdown, contracts }, beforeWrite);
    const blockers = Object.values(result.blockers).reduce((a, b) => a + b, 0);
    const canaryCount = canary === null ? "" : `, ${canary.length} canary documents`;
    stdout(
      `census: wrote census.json, census.md and ${contracts.length} contracts to ${out.path} (${result.totals.namespaces} namespaces, ${result.totals.documents} documents, ${blockers} blockers${canaryCount})\n`,
    );
    return blockers > 0 ? 3 : 0;
  } catch (error) {
    if (
      error instanceof OutRefusal ||
      error instanceof ArchiveAgeError ||
      error instanceof ArchiveIdentityError ||
      error instanceof CanaryError ||
      error instanceof MongodChecksError
    ) {
      // An ArchiveAgeError names a code, step ids, entry names and UTC times,
      // never the key, a path or an entry's contents; a CanaryError names a
      // code and a document index, never the file's path or bytes; a
      // MongodChecksError names a code and a location built from the line's
      // known keys and indices, never the path or a value.
      stderr(`census: ${error.message}\n`);
      return 2;
    }
    if (error instanceof ArchiveError) {
      stderr(`census: invalid archive (${error.code} at ${error.offset})\n`);
    } else if (error instanceof ValueFreeError) {
      stderr(`census: value-free check failed (${error.code} at ${error.at})\n`);
    } else if (error instanceof CensusError || error instanceof ContractEmitError) {
      // Both carry a fixed code plus namespaces, contract locations and rule
      // names only.
      stderr(`census: ${error.message}\n`);
    } else if (typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code)) {
      // A filesystem error: its message names paths and is not needed.
      stderr(`census: cannot read or write (${error.code})\n`);
    } else {
      stderr(`census: unexpected failure (${error?.name ?? "Error"})\n`);
    }
    return 1;
  }
}

// Real paths: Node resolves symlinks in import.meta.url but not in argv[1].
const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));
