import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
 * - `keep-and-port`: something in the repo names the script: a package script,
 *   a workflow, a document, a skill, a knowledge page, a Dockerfile, a list,
 *   API source or a test, or another script.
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

/**
 * A script talks to MongoDB when its code, comments left out, uses the driver
 * or its tools. A bare `MONGO_URI` is not enough: a deploy script names it as
 * a secret to set, and a test names it as text to redact.
 */
const NAMES_MONGO =
  /mongoose|MongoClient|['"]mongodb['"]|mongodb(\+srv)?:\/\/|process\.env\.MONGO_URI|mongodump|mongorestore|mongosh\b/;

/** A script that boots the API reaches the database through it. */
const BOOTS_API = /NestFactory|createApplicationContext/;

/** The file itself calls a database write method. File output does not count. */
const WRITES =
  /\.(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|bulkWrite|findOneAndUpdate|findOneAndDelete|findOneAndReplace|findByIdAndUpdate|findByIdAndDelete|createIndex|createIndexes|dropIndex|dropCollection|save)\(|mongorestore/;

/** Names that mark a one-off: it ran once, or was written to run once. */
const ONE_OFF_NAME = /^(migrate|backfill|seed|repair|fix|resolve)[-_.]/;

/** The source with its comments blanked, so a word in a comment is not code. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
    .replace(/^\s*#[^\n]*/gm, '');
}

/**
 * The files git tracks under the given paths. Tracked files only: a build
 * folder or a local scratch script must not change the list between a
 * developer's machine and CI.
 */
function trackedFiles(repoRoot: string, paths: readonly string[]): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--', ...paths], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean).sort();
}

/** This scan's own files name scripts as examples: they are not callers. */
const OWN_FILE_PREFIXES = [
  'docs/migration/script-inventory.',
  'apps/api/src/audit/script-inventory.',
  'apps/api/scripts/generate-script-inventory.',
];

type CallerSource = { kind: string; file: string; text: string };

/** Where a script can be named, and what kind of caller that is. */
const CALLER_ROOTS: readonly { path: string; kind: string; match: RegExp }[] = [
  { path: 'package.json', kind: 'package script', match: /package\.json$/ },
  {
    path: 'apps',
    kind: 'package script',
    match: /^apps\/[^/]+\/package\.json$/,
  },
  { path: '.depot/workflows', kind: 'workflow', match: /\.ya?ml$/ },
  { path: 'docs', kind: 'document', match: /\.md$/ },
  { path: '.claude/skills', kind: 'skill', match: /\.(md|sh|mjs)$/ },
  { path: '.cursor', kind: 'skill', match: /\.(md|mdc|sh|mjs)$/ },
  { path: 'knowledge', kind: 'knowledge page', match: /\.md$/ },
  { path: 'apps', kind: 'Dockerfile', match: /(^|\/)Dockerfile[^/]*$/ },
  { path: 'scripts', kind: 'Dockerfile', match: /(^|\/)Dockerfile[^/]*$/ },
  { path: 'scripts', kind: 'list', match: /\.json$/ },
  { path: 'apps/api/src', kind: 'API source or test', match: /\.ts$/ },
  { path: 'apps/api/test', kind: 'API source or test', match: /\.ts$/ },
];

/** Everything in the repo that can name a script, read once. */
function callerSources(repoRoot: string, scripts: string[]): CallerSource[] {
  const read = (file: string, kind: string): CallerSource[] => {
    try {
      return [
        { kind, file, text: readFileSync(path.join(repoRoot, file), 'utf8') },
      ];
    } catch {
      return [];
    }
  };
  return [
    ...CALLER_ROOTS.flatMap(({ path: root, kind, match }) =>
      trackedFiles(repoRoot, [root])
        // This list names every script: it must not count as a caller.
        .filter(
          (f) =>
            match.test(f) && !OWN_FILE_PREFIXES.some((p) => f.startsWith(p)),
        )
        .flatMap((f) => read(f, kind)),
    ),
    ...scripts
      .filter((f) => !OWN_FILE_PREFIXES.some((p) => f.startsWith(p)))
      .flatMap((f) => read(f, 'another script')),
  ];
}

/** `x.test.mjs` tests `x.mjs`; `x.spec.ts` tests `x.ts`. */
function subjectOf(file: string): string | null {
  return TEST_FILE.test(file) ? file.replace(/\.(test|spec)\./, '.') : null;
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What names a script. Two spellings count: the file name itself, as a whole
 * word, and `scripts/<name without extension>`, which is how TypeScript
 * imports it. A longer name that merely ends in this one does not count.
 */
function describeCallers(file: string, sources: CallerSource[]): string[] {
  const name = path.basename(file);
  const stem = name.replace(/\.[a-z]+$/, '');
  const named = new RegExp(
    `(?<![\\w.-])${escapeRegExp(name)}(?![\\w-])|scripts/${escapeRegExp(stem)}(?![\\w.-])`,
  );
  const ownTests = new Set(
    ['test', 'spec'].map((t) => file.replace(/\.([a-z]+)$/, `.${t}.$1`)),
  );
  const kinds = new Set<string>();
  for (const source of sources) {
    // A script does not call itself, and its own test is not a user of it.
    if (source.file === file || ownTests.has(source.file)) continue;
    if (named.test(source.text)) kinds.add(source.kind);
  }
  return [...kinds].sort();
}

/**
 * True when a script reaches MongoDB: it uses the driver itself, it boots the
 * API, or it imports a file from the API source that uses the driver. One
 * import deep only: that is how the scripts in this repo are written.
 */
function reachesMongo(repoRoot: string, file: string, code: string): boolean {
  if (NAMES_MONGO.test(code) || BOOTS_API.test(code)) return true;
  const imports = code.matchAll(/from\s+['"](\.\.?\/[^'"]+)['"]/g);
  for (const [, target] of imports) {
    const base = path.join(repoRoot, path.dirname(file), target);
    for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
      if (!candidate.includes(`${path.sep}src${path.sep}`)) continue;
      try {
        if (NAMES_MONGO.test(withoutComments(readFileSync(candidate, 'utf8'))))
          return true;
      } catch {
        // Not a file at this spelling: try the next one.
      }
    }
  }
  return false;
}

/** Scan the script folders and build the list. */
export function scanScripts(repoRoot: string = REPO_ROOT): ScriptInventory {
  const perDir = SCRIPT_DIRS.map((dir) =>
    trackedFiles(repoRoot, [dir]).filter((f) => CODE_FILE.test(f)),
  );
  const all = perDir.flat();
  const sources = callerSources(repoRoot, all);

  const code = new Map(
    all.map((f) => [
      f,
      withoutComments(readFileSync(path.join(repoRoot, f), 'utf8')),
    ]),
  );
  const mongo = all.filter((f) => reachesMongo(repoRoot, f, code.get(f) ?? ''));

  const rows = new Map<string, ScriptRow>();
  for (const file of mongo.filter((f) => !subjectOf(f))) {
    const callers = describeCallers(file, sources);
    const name = path.basename(file);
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
    rows.set(file, {
      file,
      writes: WRITES.test(code.get(file) ?? ''),
      callers,
      verdict,
      reason,
    });
  }
  // A test is listed only with the script it tests, and follows its verdict.
  for (const file of all.filter((f) => subjectOf(f))) {
    const subject = rows.get(subjectOf(file) ?? '');
    if (!subject) continue;
    rows.set(file, {
      file,
      writes: false,
      callers: [],
      verdict: subject.verdict,
      reason: `A test: it follows ${path.basename(subject.file)}.`,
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
    '  script, a workflow, a document, a skill, a knowledge page, a Dockerfile,',
    '  a list, API source or a test, or another script.',
    '- **Retire:** nothing names it, and its name says it is a one-off',
    '  (`migrate-`, `backfill-`, `seed-`, `repair-`, `fix-`, `resolve-`).',
    '- **Ask:** nothing names it, and its name does not say.',
    '- A test follows the script it tests.',
    '- "Writes" means the file itself calls a database write method. A script',
    '  that writes only through code it imports is not marked.',
    '- A script is listed when its code, comments left out, uses the driver or',
    '  its tools, boots the API, or imports a file of the API source that uses',
    '  the driver. Only files that git tracks are read.',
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
