import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Inventory of every script that talks to MongoDB (#6361, Stage 0 of the Neon
 * move, plan on #2137).
 *
 * The move switches the database to Postgres. Every script that reads or
 * writes MongoDB stops working on that day, and that includes the count and
 * dry-run tools the founder runs on production. The plan stopped them during
 * the freeze and said nothing about them afterwards. This scan lists them and
 * proposes, for each, to keep and port it or to retire it.
 *
 * Rebuild the list with `npm run audit:script-inventory -w gogocash-api`.
 *
 * The verdict is a proposal made by rule, so that a command can rebuild it:
 *
 * - `keep-and-port`: something in the repo calls the script (a package script,
 *   a workflow, a runbook, a skill, a knowledge page, a Dockerfile or another
 *   script).
 * - `retire`: nothing calls it and its name says it is a one-off (a migration,
 *   a backfill, a seed, a repair).
 * - `ask`: nothing calls it and its name does not say. A person decides.
 * - A test follows the script it tests.
 *
 * No script is deleted by this list. The founder confirms the retire list
 * first. Dates are left out on purpose: a file's last change comes from git
 * history, which a shallow CI checkout does not have, so a date in the list
 * would make the staleness test fail for reasons that are not drift.
 */

const API_ROOT = path.resolve(__dirname, '../..');
const REPO_ROOT = path.resolve(API_ROOT, '../..');

export type ScriptVerdict = 'keep-and-port' | 'retire' | 'ask';

export type ScriptRow = {
  /** Path from the repo root. */
  file: string;
  /** True when the file calls a write method or takes an `--apply` flag. */
  writes: boolean;
  /** What in the repo names this script, by kind. */
  callers: string[];
  verdict: ScriptVerdict;
  reason: string;
};

export type ScriptInventory = {
  scanned: { apiScripts: number; rootScripts: number };
  counts: {
    rows: number;
    apiScripts: number;
    rootScripts: number;
    keepAndPort: number;
    keepAndPortReadOnly: number;
    keepAndPortWriting: number;
    retire: number;
    ask: number;
  };
  rows: ScriptRow[];
};

/** The folders whose scripts are listed, from the repo root. */
const SCRIPT_DIRS = ['apps/api/scripts', 'scripts'] as const;

const CODE_FILE = /\.(ts|mjs|cjs|js|sh|py)$|(^|\/)Dockerfile$/;
const TEST_FILE = /\.(test|spec)\.(ts|mjs|cjs|js)$/;

/** A script talks to MongoDB when its text names the driver or its tools. */
const NAMES_MONGO =
  /mongoose|mongodb|MONGO_URI|MongoClient|mongodump|mongorestore|mongosh/i;

const WRITES =
  /\.(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|bulkWrite|findOneAndUpdate|findOneAndDelete|findOneAndReplace|findByIdAndUpdate|findByIdAndDelete|createIndex|createIndexes|dropIndex|dropCollection|drop|save)\(|--apply\b|mongorestore/;

/** Names that mark a one-off: it ran once, or was written to run once. */
const ONE_OFF_NAME = /^(migrate|backfill|seed|repair|fix|resolve)[-_.]/;

/** The source with its comments blanked, so "refuses --apply" in a comment is not a write. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
    .replace(/^\s*#[^\n]*/gm, '');
}

function filesUnder(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (entry === 'node_modules' || entry.startsWith('.')) return [];
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

const toRepoPath = (full: string) =>
  path.relative(REPO_ROOT, full).split(path.sep).join('/');

type CallerSource = { kind: string; text: string; file: string };

/** Everything in the repo that can name a script, read once. */
function callerSources(repoRoot: string, scripts: string[]): CallerSource[] {
  const read = (file: string, kind: string): CallerSource[] => {
    try {
      return [{ kind, file, text: readFileSync(file, 'utf8') }];
    } catch {
      return [];
    }
  };
  const under = (dir: string, kind: string, match: RegExp) =>
    filesUnder(path.join(repoRoot, dir))
      .filter((f) => match.test(f))
      .flatMap((f) => read(f, kind));

  return [
    ...read(path.join(repoRoot, 'package.json'), 'package script'),
    ...filesUnder(path.join(repoRoot, 'apps'))
      .filter((f) => /apps\/[^/]+\/package\.json$/.test(toRepoPath(f)))
      .flatMap((f) => read(f, 'package script')),
    ...under('.depot/workflows', 'workflow', /\.ya?ml$/),
    ...under('docs/runbooks', 'runbook', /\.md$/),
    ...under('.claude/skills', 'skill', /\.(md|sh|mjs)$/),
    ...under('knowledge', 'knowledge page', /\.md$/),
    ...filesUnder(repoRoot)
      .filter((f) => /(^|\/)Dockerfile[^/]*$/.test(toRepoPath(f)))
      .flatMap((f) => read(f, 'Dockerfile')),
    ...scripts.flatMap((f) => read(f, 'another script')),
  ];
}

/** `x.test.mjs` tests `x.mjs`; `x.spec.ts` tests `x.ts`. */
function subjectOf(file: string): string | null {
  return TEST_FILE.test(file) ? file.replace(/\.(test|spec)\./, '.') : null;
}

function describeCallers(full: string, sources: CallerSource[]): string[] {
  const name = path.basename(full);
  const ownTests = new Set(
    ['test', 'spec'].map((t) => full.replace(/\.([a-z]+)$/, `.${t}.$1`)),
  );
  const kinds = new Set<string>();
  for (const source of sources) {
    // A script does not call itself, and its own test is not a user of it.
    if (source.file === full || ownTests.has(source.file)) continue;
    if (source.text.includes(name)) kinds.add(source.kind);
  }
  return [...kinds].sort();
}

/** Scan the script folders and build the list. */
export function scanScripts(repoRoot: string = REPO_ROOT): ScriptInventory {
  const perDir = SCRIPT_DIRS.map((dir) =>
    filesUnder(path.join(repoRoot, dir)).filter((f) =>
      CODE_FILE.test(toRepoPath(f)),
    ),
  );
  const all = perDir.flat();
  const sources = callerSources(repoRoot, all);

  const texts = new Map(all.map((f) => [f, readFileSync(f, 'utf8')]));
  const mongo = all.filter((f) => NAMES_MONGO.test(texts.get(f) ?? ''));

  const rows = new Map<string, ScriptRow>();
  // Scripts first, then tests, so a test can follow its subject.
  for (const full of mongo.filter((f) => !subjectOf(f))) {
    const callers = describeCallers(full, sources);
    const name = path.basename(full);
    let verdict: ScriptVerdict;
    let reason: string;
    if (callers.length > 0) {
      verdict = 'keep-and-port';
      reason = `Named by: ${callers.join(', ')}.`;
    } else if (ONE_OFF_NAME.test(name)) {
      verdict = 'retire';
      reason = 'A one-off by its name, and nothing in the repo names it.';
    } else {
      verdict = 'ask';
      reason = 'Nothing in the repo names it, and its name does not say.';
    }
    rows.set(full, {
      file: toRepoPath(full),
      writes: WRITES.test(withoutComments(texts.get(full) ?? '')),
      callers,
      verdict,
      reason,
    });
  }
  for (const full of mongo.filter((f) => subjectOf(f))) {
    const subject = rows.get(subjectOf(full) ?? '');
    rows.set(full, {
      file: toRepoPath(full),
      writes: false,
      callers: [],
      verdict: subject?.verdict ?? 'ask',
      reason: subject
        ? `A test: it follows ${path.basename(subject.file)}.`
        : 'A test whose script is not in this list.',
    });
  }

  const list = [...rows.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const kept = list.filter((r) => r.verdict === 'keep-and-port');
  return {
    scanned: { apiScripts: perDir[0].length, rootScripts: perDir[1].length },
    counts: {
      rows: list.length,
      apiScripts: list.filter((r) => r.file.startsWith('apps/api/scripts/'))
        .length,
      rootScripts: list.filter((r) => r.file.startsWith('scripts/')).length,
      keepAndPort: kept.length,
      keepAndPortReadOnly: kept.filter((r) => !r.writes).length,
      keepAndPortWriting: kept.filter((r) => r.writes).length,
      retire: list.filter((r) => r.verdict === 'retire').length,
      ask: list.filter((r) => r.verdict === 'ask').length,
    },
    rows: list,
  };
}

/**
 * The size of the port, in Parts, for the kept scripts. The two rates are an
 * assumption, stated in the table: a read-only script is a query to rewrite,
 * and a writing script also needs its dry run and its safety checks ported.
 */
export function estimateParts(counts: ScriptInventory['counts']): {
  low: number;
  high: number;
} {
  const parts = (readOnlyPerPart: number, writingPerPart: number) =>
    Math.ceil(counts.keepAndPortReadOnly / readOnlyPerPart) +
    Math.ceil(counts.keepAndPortWriting / writingPerPart);
  return { low: parts(8, 4), high: parts(5, 2) };
}

/** The readable table built from the JSON. */
export function renderScriptInventoryMarkdown(
  inventory: ScriptInventory,
): string {
  const { counts, scanned, rows } = inventory;
  const estimate = estimateParts(counts);
  return [
    '# Scripts that talk to MongoDB',
    '',
    'Generated by `npm run audit:script-inventory -w gogocash-api` from',
    '`apps/api/src/audit/script-inventory.ts`. Do not edit by hand: the spec',
    'beside the scan fails when this file or `script-inventory.json` is stale.',
    '',
    'Every script here stops working when the database moves to Postgres. The',
    'verdict is a proposal made by rule. **Nothing is deleted by this list:**',
    'the founder confirms the retire list first.',
    '',
    '## Counts',
    '',
    '| What | Count |',
    '| --- | --- |',
    `| Code files scanned in \`apps/api/scripts\` | ${scanned.apiScripts} |`,
    `| Code files scanned in \`scripts\` | ${scanned.rootScripts} |`,
    `| Files that name MongoDB | ${counts.rows} (${counts.apiScripts} in \`apps/api/scripts\`, ${counts.rootScripts} in \`scripts\`) |`,
    `| Keep and port | ${counts.keepAndPort} (${counts.keepAndPortReadOnly} read only, ${counts.keepAndPortWriting} that write) |`,
    `| Retire (proposed) | ${counts.retire} |`,
    `| Ask | ${counts.ask} |`,
    '',
    '## Size of the port',
    '',
    `**${estimate.low} to ${estimate.high} Parts** for the kept scripts. The assumption: one`,
    'Part ports 5 to 8 read-only scripts, or 2 to 4 scripts that write. A',
    'writing script also needs its dry run and its safety checks ported. The',
    'ask rows are not in this estimate.',
    '',
    '## The rules behind the verdict',
    '',
    '- **Keep and port:** something in the repo names the script: a package',
    '  script, a workflow, a runbook, a skill, a knowledge page, a Dockerfile or',
    '  another script.',
    '- **Retire:** nothing names it, and its name says it is a one-off',
    '  (`migrate-`, `backfill-`, `seed-`, `repair-`, `fix-`, `resolve-`).',
    '- **Ask:** nothing names it, and its name does not say.',
    '- A test follows the script it tests.',
    '- "Writes" means the file calls a write method or takes `--apply`.',
    '',
    '## Scripts',
    '',
    '| Script | Verdict | Writes | Reason |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| \`${r.file}\` | ${r.verdict} | ${r.writes ? 'yes' : 'no'} | ${r.reason} |`,
    ),
    '',
  ].join('\n');
}

export const SCRIPT_INVENTORY_JSON_PATH = path.join(
  REPO_ROOT,
  'docs/migration/script-inventory.json',
);
export const SCRIPT_INVENTORY_MARKDOWN_PATH = path.join(
  REPO_ROOT,
  'docs/migration/script-inventory.md',
);

export function serializeScriptInventory(inventory: ScriptInventory): string {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}
