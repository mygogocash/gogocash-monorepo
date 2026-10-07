// The synthetic preview re-seed CLI (#3014 P2).
//
//   node scripts/migration/synthetic-preview-seed.mjs --seed <uint32>
//     [--docs-per-collection <1..50, default 3>] [--db <name, default test>]
//     --out <new file outside the repository>
//
// It builds the gzipped mongodump archive of lib/synthetic-seed.mjs from the
// committed code contracts with purge-before-migrate paths omitted (so a
// D4-P load does not fail purged-path-present), reads it back through the
// census archive reader, and writes it only when findNonSyntheticValues finds
// nothing in what was read back. The file is created exclusively (flag 'wx')
// with mode 0600, and stdout receives one JSON summary line: schema, seed,
// database, counts of namespaces, documents and indexes, the names of any
// committed index the archive leaves out (indexes_left_out) and the archive's
// SHA-256, never a value.
//
// It never connects anywhere. Restoring the archive into mongo-preview is a
// separate, founder-run step after a backup (docs/migration/d4p-preview-checklist.md).
//
// Exit codes: 0 written; 1 the self-check found a value (nothing written) or
// the run failed; 2 usage, a reserved database name, an --out inside the
// repository or one of its worktrees, a missing parent directory, or an
// existing file.

import {
  closeSync,
  fchmodSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  archiveSource,
  readArchive,
} from "../../packages/data-model/src/archive/index.ts";
import {
  SeedError,
  buildSeedArchive,
  findNonSyntheticValues,
} from "./lib/synthetic-seed.mjs";
import { insideAny, realPathOf, repositoryRootIdentities } from "./lib/out-path.mjs";
import { loadCodeContracts } from "./lib/writer-map.mjs";

const NAME = "synthetic-preview-seed";
const USAGE =
  "usage: node scripts/migration/synthetic-preview-seed.mjs --seed <uint32> " +
  "[--docs-per-collection <1..50>] [--db <name>] --out <new file outside the repository>\n";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REGISTER = join(REPO_ROOT, "docs/migration/disposition-register.json");

/**
 * Paths the D4-P load refuses (`purged-path-present`). The preview seed omits
 * them so the archive matches a post-D0.5 dump; production would already have
 * run those purges.
 */
export function purgeBeforeMigratePaths(register = JSON.parse(readFileSync(REGISTER, "utf8"))) {
  return new Set(
    (register.rows ?? []).filter((row) => row.decision === "purge-before-migrate").map((row) => row.path),
  );
}

/** Drop purge-before-migrate paths from code contracts before planting documents. */
export function omitPurgeBeforeMigratePaths(contracts, purged = purgeBeforeMigratePaths()) {
  return contracts.map((contract) => ({
    ...contract,
    paths: contract.paths.filter(
      (path) => !purged.has(`${contract.namespace.collection}.${path.segments.join(".")}`),
    ),
  }));
}

const FLAGS = new Map([
  ["--seed", "seed"],
  ["--docs-per-collection", "docsPerCollection"],
  ["--db", "db"],
  ["--out", "out"],
]);
const DECIMAL = /^(0|[1-9][0-9]*)$/;
/** Option errors that are the operator's to fix: exit 2 with the usage line. */
const USAGE_CODES = new Set(["SEED_INVALID", "SEED_DOCS_INVALID", "SEED_DB_INVALID"]);

function decimalIn(text, min, max) {
  if (!DECIMAL.test(text)) return null;
  const value = Number(text);
  return value >= min && value <= max ? value : null;
}

/** The options, or null for anything but the documented flags, each once. */
export function parseArgs(argv) {
  const raw = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = FLAGS.get(argv[i]);
    const value = argv[i + 1];
    if (key === undefined || value === undefined || value.startsWith("--") || key in raw) return null;
    raw[key] = value;
  }
  if (raw.seed === undefined || raw.out === undefined || raw.out === "") return null;
  const seed = decimalIn(raw.seed, 0, 0xffffffff);
  const docsPerCollection =
    raw.docsPerCollection === undefined ? 3 : decimalIn(raw.docsPerCollection, 1, 50);
  if (seed === null || docsPerCollection === null) return null;
  return { seed, docsPerCollection, db: raw.db ?? "test", out: raw.out };
}

// --out containment, shared with census.mjs (lib/out-path.mjs): the
// repository is this checkout, the main checkout and every worktree,
// compared by device and inode so a link, a bind mount or a macOS firmlink
// cannot reach it by another spelling.

/** A refused --out: exit 2 with a fixed code and no path. */
class OutRefusal extends Error {
  constructor(code) {
    super(code);
    this.name = "OutRefusal";
    this.code = code;
  }
}

/** `--out` as an absolute path: outside the repository, a new name in an existing directory. */
function checkOut(out, roots) {
  const absolute = resolve(out);
  if (insideAny(realPathOf(absolute), roots)) throw new OutRefusal("OUT_INSIDE_REPOSITORY");
  let parent = null;
  try {
    parent = statSync(dirname(absolute));
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
  }
  if (parent === null || !parent.isDirectory()) throw new OutRefusal("OUT_PARENT_MISSING");
  try {
    lstatSync(absolute);
  } catch (error) {
    if (error?.code === "ENOENT") return absolute;
    throw error;
  }
  throw new OutRefusal("OUT_EXISTS");
}

/**
 * Creates `path` exclusively with mode 0600 and writes `bytes`. 'wx' refuses
 * anything already there, a symbolic link included. The real path is checked
 * again once the file exists, in case a parent was swapped meanwhile; a file
 * this call created and could not finish is removed.
 */
function writeExclusive(path, bytes, roots) {
  let fd;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    if (error?.code === "EEXIST") throw new OutRefusal("OUT_EXISTS");
    throw error;
  }
  let done = false;
  try {
    fchmodSync(fd, 0o600);
    if (insideAny(realpathSync.native(path), roots)) throw new OutRefusal("OUT_INSIDE_REPOSITORY");
    for (let offset = 0; offset < bytes.length; ) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
    done = true;
  } finally {
    closeSync(fd);
    if (!done) {
      try {
        unlinkSync(path);
      } catch {
        // Already gone: nothing of this run is left behind.
      }
    }
  }
}

async function* once(bytes) {
  yield bytes;
}

/** The archive read back as the census reads a dump, and the self-check over it. */
async function readBack(archive) {
  const entries = [];
  for await (const event of readArchive(archiveSource(once(archive)))) {
    if (event.kind === "document") {
      entries.push({ ns: `${event.db}.${event.collection}`, raw: event.bytes });
    }
  }
  return { documents: entries.length, findings: findNonSyntheticValues(entries) };
}

function ruleCounts(findings) {
  const counts = new Map();
  for (const { rule } of findings) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([rule, count]) => `${rule} ${count}`)
    .join(", ");
}

/**
 * The CLI. `env` follows the harness.mjs convention and is never read: no
 * connection string can reach this command. `deps` replaces stdout, stderr
 * and the contracts for tests.
 */
export async function main(argv, env = process.env, deps = {}) {
  const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
  const args = parseArgs(argv);
  if (args === null) {
    stderr(USAGE);
    return 2;
  }
  try {
    const roots = repositoryRootIdentities(realPathOf(REPO_ROOT));
    // Before any work: a refused --out costs nothing.
    const out = checkOut(args.out, roots);
    const { archive, summary } = buildSeedArchive(
      deps.contracts ?? omitPurgeBeforeMigratePaths(loadCodeContracts()),
      {
        seed: args.seed,
        docsPerCollection: args.docsPerCollection,
        db: args.db,
      },
    );
    const check = await readBack(archive);
    if (check.findings.length > 0) {
      stderr(
        `${NAME}: the self-check found ${check.findings.length} non-synthetic values (${ruleCounts(check.findings)}); nothing written\n`,
      );
      return 1;
    }
    if (check.documents !== summary.documents) {
      stderr(`${NAME}: the archive read back holds ${check.documents} documents, not ${summary.documents}; nothing written\n`);
      return 1;
    }
    writeExclusive(out, archive, roots);
    stdout(`${JSON.stringify(summary)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof OutRefusal) {
      stderr(`${NAME}: refused (${error.code}): --out must name a new file in an existing directory outside the repository\n`);
      return 2;
    }
    if (error instanceof SeedError) {
      // Codes, collection names and path positions only.
      stderr(`${NAME}: ${error.message}\n`);
      if (USAGE_CODES.has(error.code)) {
        stderr(USAGE);
        return 2;
      }
      return 1;
    }
    if (typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code)) {
      // A filesystem error: its message names paths and is not needed.
      stderr(`${NAME}: cannot read or write (${error.code})\n`);
    } else {
      stderr(`${NAME}: unexpected failure (${error?.name ?? "Error"})\n`);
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
