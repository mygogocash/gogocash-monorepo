/**
 * Code-vs-live index diff (#3044 S5).
 *
 *   npm run diff:index-baseline -w gogocash-api -- \
 *     --baseline <baseline.json> --out <report.json>
 *
 * `--baseline` is the baselineVersion 2 JSON from
 * `export-mongo-index-baseline --json` (#3033). `--out` is where the JSON
 * report goes; the markdown summary is written next to it (`.md`) and printed.
 * Both must stay outside the repository, with the #3033 evidence: they hold
 * live index definitions, and the report is never committed. Containment is
 * decided by filesystem identity (device and inode of every existing
 * ancestor), so symlinks, case variants on a case-insensitive volume and
 * macOS firmlinks cannot reach the repository by another spelling.
 *
 * Reads local files only and never connects to a database. The output holds
 * index definitions, collection names and code references; the baseline's
 * target, document counts, multikey probe and index build metadata are
 * dropped when it is parsed.
 *
 * Exit codes: 0 report written (differences are not a failure), 1 unexpected
 * failure, 2 usage, an unreadable or unsupported baseline, or a refused path.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import {
  collectCodeIndexes,
  type CodeIndexInventory,
} from './data-contracts/code-indexes';
import {
  diffIndexes,
  formatIndexDiffMarkdown,
  parseIndexBaseline,
} from './data-contracts/index-diff';

const USAGE =
  'usage: npm run diff:index-baseline -w gogocash-api -- --baseline <baseline.json> --out <report.json outside the repository>\n';

export interface DiffIndexBaselineDeps {
  /** The repository the report must stay out of; defaults to this checkout. */
  readonly repoRoot?: string;
  /** The code side; defaults to collectCodeIndexes(repoRoot). */
  readonly inventory?: () => CodeIndexInventory;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
}

class RefusedError extends Error {}

function parseArgs(
  argv: readonly string[],
): { baseline: string; out: string } | null {
  let baseline: string | null = null;
  let out: string | null = null;
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) return null;
    if (flag === '--baseline' && baseline === null) baseline = value;
    else if (flag === '--out' && out === null) out = value;
    else return null;
  }
  return baseline === null || out === null ? null : { baseline, out };
}

/** The real path of `path`, resolving the nearest existing ancestor. */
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

type Identity = string;

function identityOf(path: string): Identity | null {
  try {
    const stat = statSync(path);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

/** True when `path`, or any existing ancestor of it, is one of `roots`. */
function insideAny(path: string, roots: ReadonlySet<Identity>): boolean {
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
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
}

/**
 * This checkout plus every worktree of its git repository (real paths), read
 * from the git files alone: a report written into the main checkout or a
 * sibling worktree is as committable as one written here. Outside a git
 * checkout (the API image) it is just this checkout.
 */
function repositoryRoots(repoRoot: string): string[] {
  const roots = new Set([repoRoot]);
  const dotGit = join(repoRoot, '.git');
  let commonDir: string | null = null;
  if (existsSync(dotGit) && statSync(dotGit).isDirectory()) {
    commonDir = dotGit;
  } else {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readTrimmed(dotGit) ?? '');
    if (pointer !== null) {
      const gitDir = resolve(repoRoot, pointer[1]!.trim());
      const common = readTrimmed(join(gitDir, 'commondir'));
      commonDir = common === null ? gitDir : resolve(gitDir, common);
    }
  }
  if (commonDir === null || !existsSync(commonDir)) return [...roots];
  if (basename(commonDir) === '.git') roots.add(realPathOf(dirname(commonDir)));
  const worktrees = join(commonDir, 'worktrees');
  if (existsSync(worktrees)) {
    for (const entry of readdirSync(worktrees)) {
      const gitFile = readTrimmed(join(worktrees, entry, 'gitdir'));
      // git may write the link relative to its own directory.
      if (gitFile !== null) {
        roots.add(
          realPathOf(dirname(resolve(join(worktrees, entry), gitFile))),
        );
      }
    }
  }
  return [...roots];
}

function markdownPathOf(out: string): string {
  return out.endsWith('.json') ? `${out.slice(0, -5)}.md` : `${out}.md`;
}

function writeAtomically(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  // A fresh private directory and an exclusive create: nothing planted at a
  // predictable name can redirect the write, and a failed rename leaves no
  // plaintext copy behind.
  const scratch = mkdtempSync(join(dirname(path), '.index-diff-'));
  try {
    const temporary = join(scratch, 'report');
    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function readBaseline(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new RefusedError(`BASELINE_UNREADABLE ${path}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    // The parser's message can quote the file; report the path only.
    throw new RefusedError(`BASELINE_NOT_JSON ${path}`);
  }
}

export function runDiffIndexBaseline(
  argv: readonly string[],
  deps: DiffIndexBaselineDeps = {},
): number {
  const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    stdout(USAGE);
    return 0;
  }
  const args = parseArgs(argv);
  if (args === null) {
    stderr(USAGE);
    return 2;
  }
  const repoRoot = realPathOf(deps.repoRoot ?? resolve(__dirname, '../../..'));
  const out = realPathOf(args.out);
  const markdownOut = realPathOf(markdownPathOf(args.out));
  try {
    const roots = new Set(
      repositoryRoots(repoRoot)
        .map(identityOf)
        .filter((identity): identity is Identity => identity !== null),
    );
    const baselineIdentity = identityOf(args.baseline);
    for (const target of [out, markdownOut]) {
      if (existsSync(target) && lstatSync(target).isDirectory()) {
        throw new RefusedError(`OUT_IS_DIRECTORY ${target}: name a file`);
      }
      if (insideAny(target, roots)) {
        throw new RefusedError(
          `OUT_INSIDE_REPOSITORY ${target}: the report holds live index definitions; write it outside the repository and its worktrees, with the #3033 evidence`,
        );
      }
      if (
        baselineIdentity !== null &&
        identityOf(target) === baselineIdentity
      ) {
        throw new RefusedError(
          `OUT_IS_BASELINE ${target}: refusing to overwrite the baseline`,
        );
      }
    }
    const baseline = parseIndexBaseline(readBaseline(args.baseline));
    const inventory = (
      deps.inventory ?? (() => collectCodeIndexes(repoRoot))
    )();
    const report = diffIndexes(inventory, baseline);
    const markdown = formatIndexDiffMarkdown(report);
    writeAtomically(out, `${JSON.stringify(report, null, 2)}\n`);
    writeAtomically(markdownOut, markdown);
    stdout(markdown);
    stdout(`\ndiff-index-baseline: wrote ${out} and ${markdownOut}\n`);
    return 0;
  } catch (error) {
    if (
      error instanceof RefusedError ||
      (error instanceof Error &&
        /^BASELINE_(?:VERSION_UNSUPPORTED|INVALID)\b/.test(error.message))
    ) {
      stderr(`diff-index-baseline: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (require.main === module) {
  try {
    process.exitCode = runDiffIndexBaseline(process.argv.slice(2));
  } catch (error) {
    // Coded errors carry paths and names, never baseline values.
    const message =
      error instanceof Error && /^[A-Z][A-Z0-9_]+(?: |$)/.test(error.message)
        ? error.message
        : `UNEXPECTED_FAILURE ${error instanceof Error ? error.name : typeof error}`;
    process.stderr.write(`diff-index-baseline failed: ${message}\n`);
    process.exitCode = 1;
  }
}
