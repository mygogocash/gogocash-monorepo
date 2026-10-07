// Arguments shared by the loader's commands (#3022), the --out guard and the
// archive-age rule.
//
//   --archive <path | ->       the mongodump archive (gzipped or not); required
//   --archive-key <R2 key>     its final backup key; required for --target psql
//   --expect-db <name>         the application database; required
//   --target pglite|psql       required
//   --pglite-dir <dir>         PGlite data directory (pglite only; default in memory)
//   --psql <binary>            the psql binary (psql only; default psql on PATH)
//   --register <file>          the disposition register export
//   --register-status signed|any   default signed: every row must be signed
//   --hmac-key-file <file>     mode 0600, at least 64 hex characters
//   --out <dir>                new or empty, outside the repository; required
//   --scope all|present        default all
//   --check-args               check everything above, read no archive byte,
//                              connect to nothing, create nothing
//
// --out follows scripts/migration/census.mjs: outside this checkout, the
// main checkout and every worktree (by device and inode of each ancestor,
// so no symlink or case variant reaches the repository), its parent must
// exist, and it must be new or an empty directory that is not a link. It is
// created mode 0700 only when a run starts, and re-checked before each
// write. When --archive-key is given, its stamp must be later than the last
// ledgered purge or backfill (scripts/migration/lib/archive-age.mjs); that
// check runs first, in --check-args as in a run.

import {
  closeSync,
  constants,
  createReadStream,
  existsSync,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  archiveStampFromKey,
  assertArchiveNewerThanLastApply,
} from "../../../scripts/migration/lib/archive-age.mjs";
import { REPO_ROOT } from "./inputs.ts";
import type { LoaderPort } from "./ports/types.ts";
import { SYSTEM_DATABASES } from "./target.ts";

const LEDGER_ENTRIES_DIR = "docs/migration/ledger/entries";

export interface CommonArgs {
  readonly archive: string;
  readonly archiveKey: string | null;
  readonly target: "pglite" | "psql";
  readonly pgliteDir: string | null;
  readonly psql: string | null;
  readonly expectDb: string;
  readonly register: string | null;
  readonly registerStatus: "signed" | "any";
  readonly hmacKeyFile: string | null;
  readonly out: string;
  readonly checkArgs: boolean;
  readonly scope: "all" | "present";
}

/** Test seams: the repository root and the ledger the archive rule reads. */
export interface ArgsDeps {
  readonly repoRoot?: string;
  readonly ledgerEntriesDir?: string;
}

/** A refused invocation: exit USAGE. The message is a code and, at most, a flag name. */
export class UsageError extends Error {
  readonly code: string;

  constructor(code: string, flag?: string) {
    super(flag === undefined ? code : `${code} ${flag}`);
    this.name = "UsageError";
    this.code = code;
  }
}

/** A refused --out: exit USAGE, with a fixed code and the operator's own path. */
class OutRefusal extends Error {
  readonly code: string;

  constructor(code: string, path: string, reason: string) {
    super(`${code} ${path}: ${reason}`);
    this.name = "OutRefusal";
    this.code = code;
  }
}

const VALUE_FLAGS = [
  "--archive",
  "--archive-key",
  "--expect-db",
  "--target",
  "--pglite-dir",
  "--psql",
  "--register",
  "--register-status",
  "--hmac-key-file",
  "--out",
  "--scope",
] as const;
/** A database name mongod accepts and the report may print. */
const DATABASE = /^[A-Za-z0-9_-]{1,63}$/;

/**
 * Parses the common flags plus `extraFlags` (each takes one value) and
 * `extraSwitches` (each takes no value) and returns the extras by flag
 * name in `rest` and `switches`. Throws a UsageError for an unknown,
 * repeated or valueless flag, a missing required flag, or a combination
 * the loader refuses.
 */
export function parseCommonArgs(
  argv: readonly string[],
  extraFlags: readonly string[] = [],
  extraSwitches: readonly string[] = [],
): {
  common: CommonArgs;
  rest: Readonly<Record<string, string>>;
  switches: Readonly<Record<string, boolean>>;
} {
  const values = new Map<string, string>();
  const rest: Record<string, string> = {};
  const switches: Record<string, boolean> = {};
  let checkArgs = false;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flag === "--check-args") {
      if (checkArgs) throw new UsageError("flag-repeated", flag);
      checkArgs = true;
      continue;
    }
    if (extraSwitches.includes(flag)) {
      if (switches[flag] === true) throw new UsageError("flag-repeated", flag);
      switches[flag] = true;
      continue;
    }
    const known = (VALUE_FLAGS as readonly string[]).includes(flag);
    const extra = extraFlags.includes(flag);
    if (!known && !extra) throw new UsageError("flag-unknown");
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError("flag-value-missing", flag);
    if (values.has(flag) || flag in rest) throw new UsageError("flag-repeated", flag);
    if (known) values.set(flag, value);
    else rest[flag] = value;
    i += 1;
  }
  const archive = values.get("--archive");
  const expectDb = values.get("--expect-db");
  const target = values.get("--target");
  const out = values.get("--out");
  if (archive === undefined) throw new UsageError("flag-required", "--archive");
  if (expectDb === undefined) throw new UsageError("flag-required", "--expect-db");
  if (target === undefined) throw new UsageError("flag-required", "--target");
  if (out === undefined) throw new UsageError("flag-required", "--out");
  if (target !== "pglite" && target !== "psql") throw new UsageError("target-invalid", "--target");
  if (!DATABASE.test(expectDb) || SYSTEM_DATABASES.has(expectDb)) throw new UsageError("expect-db-invalid", "--expect-db");
  const registerStatus = values.get("--register-status") ?? "signed";
  if (registerStatus !== "signed" && registerStatus !== "any") {
    throw new UsageError("register-status-invalid", "--register-status");
  }
  const scope = values.get("--scope") ?? "all";
  if (scope !== "all" && scope !== "present") throw new UsageError("scope-invalid", "--scope");
  const archiveKey = values.get("--archive-key") ?? null;
  if (target === "psql" && archiveKey === null) throw new UsageError("archive-key-required", "--archive-key");
  if (target === "psql" && values.has("--pglite-dir")) throw new UsageError("flag-not-for-target", "--pglite-dir");
  if (target === "pglite" && values.has("--psql")) throw new UsageError("flag-not-for-target", "--psql");
  return {
    common: {
      archive,
      archiveKey,
      target,
      pgliteDir: values.get("--pglite-dir") ?? null,
      psql: values.get("--psql") ?? null,
      expectDb,
      register: values.get("--register") ?? null,
      registerStatus,
      hmacKeyFile: values.get("--hmac-key-file") ?? null,
      out,
      checkArgs,
      scope,
    },
    rest,
    switches,
  };
}

// Containment by filesystem identity, as in scripts/migration/census.mjs.

function realPathOf(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  let existing = absolute;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    missing.unshift(basename(existing));
    existing = parent;
  }
  return join(realpathSync.native(existing), ...missing);
}

function identityOf(path: string): string | null {
  try {
    const stat = statSync(path);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

function insideAny(path: string, roots: ReadonlySet<string>): boolean {
  let current = resolve(path);
  for (;;) {
    const identity = identityOf(current);
    if (identity !== null && roots.has(identity)) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function readTrimmed(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

/** This checkout, the main checkout and every worktree, as device:inode identities. */
function repositoryRoots(deps: ArgsDeps): Set<string> {
  const repoRoot = realPathOf(deps.repoRoot ?? REPO_ROOT);
  const roots = new Set([repoRoot]);
  const dotGit = join(repoRoot, ".git");
  let commonDir: string | null = null;
  if (existsSync(dotGit) && statSync(dotGit).isDirectory()) {
    commonDir = dotGit;
  } else {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readTrimmed(dotGit) ?? "");
    if (pointer !== null) {
      const gitDir = resolve(repoRoot, pointer[1]!.trim());
      const common = readTrimmed(join(gitDir, "commondir"));
      commonDir = common === null ? gitDir : resolve(gitDir, common);
    }
  }
  if (commonDir !== null && existsSync(commonDir)) {
    if (basename(commonDir) === ".git") roots.add(realPathOf(dirname(commonDir)));
    const worktrees = join(commonDir, "worktrees");
    if (existsSync(worktrees)) {
      for (const entry of readdirSync(worktrees)) {
        const gitFile = readTrimmed(join(worktrees, entry, "gitdir"));
        if (gitFile !== null) roots.add(realPathOf(dirname(resolve(join(worktrees, entry), gitFile))));
      }
    }
  }
  return new Set([...roots].map(identityOf).filter((id): id is string => id !== null));
}

const insideRepository = (path: string) =>
  new OutRefusal(
    "OUT_INSIDE_REPOSITORY",
    path,
    "loader outputs and data stay outside the repository and its worktrees",
  );

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
}

/** Checks --out without creating anything. Returns its absolute path. */
function checkOut(outArg: string, deps: ArgsDeps = {}): string {
  const roots = repositoryRoots(deps);
  const absolute = resolve(outArg);
  if (insideAny(realPathOf(absolute), roots)) throw insideRepository(absolute);
  let parent = null;
  try {
    parent = statSync(dirname(absolute));
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  if (parent === null || !parent.isDirectory()) {
    throw new OutRefusal("OUT_PARENT_MISSING", absolute, "create its parent directory first");
  }
  const stat = lstatOrNull(absolute);
  if (stat !== null) {
    if (stat.isSymbolicLink()) throw new OutRefusal("OUT_SYMLINK", absolute, "name the directory itself, not a symbolic link");
    if (!stat.isDirectory()) throw new OutRefusal("OUT_NOT_DIRECTORY", absolute, "name a directory");
    if (readdirSync(absolute).length > 0) {
      throw new OutRefusal("OUT_NOT_EMPTY", absolute, "name a new or empty directory; an earlier report is never overwritten");
    }
  }
  return absolute;
}

export interface GuardedOut {
  readonly path: string;
  readonly identity: string;
}

/** Creates (or takes the empty) --out, mode 0700, and returns its real path and identity. */
export function prepareOut(outArg: string, deps: ArgsDeps = {}): GuardedOut {
  const absolute = checkOut(outArg, deps);
  try {
    mkdirSync(absolute, { mode: 0o700 });
  } catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") throw error;
  }
  let fd: number;
  try {
    fd = openSync(absolute, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ELOOP") throw new OutRefusal("OUT_SYMLINK", absolute, "name the directory itself, not a symbolic link");
    if (code === "ENOTDIR") throw new OutRefusal("OUT_NOT_DIRECTORY", absolute, "name a directory");
    throw error;
  }
  let identity: string;
  try {
    fchmodSync(fd, 0o700);
    const stat = fstatSync(fd);
    identity = `${stat.dev}:${stat.ino}`;
  } finally {
    closeSync(fd);
  }
  const real = realpathSync.native(absolute);
  if (insideAny(real, repositoryRoots(deps))) throw insideRepository(real);
  if (readdirSync(real).length > 0) {
    throw new OutRefusal("OUT_NOT_EMPTY", absolute, "name a new or empty directory; an earlier report is never overwritten");
  }
  const guarded = { path: real, identity };
  assertUnchanged(guarded, deps);
  return guarded;
}

function assertUnchanged(guarded: GuardedOut, deps: ArgsDeps): void {
  const changed = new OutRefusal("OUT_CHANGED", guarded.path, "the output directory was moved or replaced during the run");
  let stat;
  let now: string;
  try {
    stat = lstatSync(guarded.path);
    now = realpathSync.native(guarded.path);
  } catch {
    throw changed;
  }
  if (insideAny(now, repositoryRoots(deps))) throw insideRepository(now);
  if (stat.isSymbolicLink() || !stat.isDirectory() || `${stat.dev}:${stat.ino}` !== guarded.identity || now !== guarded.path) {
    throw changed;
  }
}

/**
 * Writes `content` as `name` in the guarded --out, mode 0600, only if nothing
 * is there: a private scratch file, then a hard link, which never replaces.
 */
export function writeOutput(out: GuardedOut, name: string, content: string, deps: ArgsDeps = {}): string {
  if (name !== basename(name) || name.startsWith(".")) throw new UsageError("output-name-invalid");
  assertUnchanged(out, deps);
  const path = join(out.path, name);
  const scratch = mkdtempSync(join(out.path, ".loader-"));
  try {
    const temporary = join(scratch, "file");
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    linkSync(temporary, path);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return path;
}

/**
 * The checks every command runs before it reads or connects: the archive
 * rule when --archive-key is given, --out, and a --pglite-dir outside the
 * repository.
 */
export function preflight(common: CommonArgs, deps: ArgsDeps = {}): void {
  if (common.archiveKey !== null) {
    assertArchiveNewerThanLastApply({
      archiveTime: archiveStampFromKey(common.archiveKey),
      entriesDir: deps.ledgerEntriesDir ?? join(deps.repoRoot ?? REPO_ROOT, LEDGER_ENTRIES_DIR),
    });
  }
  checkOut(common.out, deps);
  if (common.pgliteDir !== null && insideAny(realPathOf(common.pgliteDir), repositoryRoots(deps))) {
    throw insideRepository(resolve(common.pgliteDir));
  }
}

/**
 * The port for --target: PGlite in process, or psql \copy plus pg from the
 * PG* environment. Each adapter is imported only when its target is chosen:
 * PGlite is a devDependency, absent from the --omit=dev install the image and
 * the rehearsal workflow use, so a static import would stop every command
 * before it parsed an argument (test/cli-production-closure.test.ts).
 */
export async function openPort(common: CommonArgs): Promise<LoaderPort> {
  if (common.target === "pglite") {
    const { pglitePort } = await import("./ports/pglite.ts");
    return pglitePort(common.pgliteDir === null ? {} : { dataDir: common.pgliteDir });
  }
  const { psqlPort } = await import("./ports/psql.ts");
  return psqlPort({ ...(common.psql === null ? {} : { psql: common.psql }), env: process.env });
}

/** The archive bytes: a file, or stdin for '-'. */
export function archiveStream(path: string): AsyncIterable<Uint8Array> {
  return path === "-" ? process.stdin : createReadStream(path);
}
