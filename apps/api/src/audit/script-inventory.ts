import { execFileSync } from 'node:child_process';
import { scrubGitEnv } from '../test-support/scrub-git-env';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

/** The slice of the TypeScript 6 API this scan uses, to read imports. */
type TsNode = { kind: number; getText(): string; [key: string]: unknown };
type TsApi = {
  SyntaxKind: Record<string, number>;
  ScriptTarget: { Latest: number };
  createSourceFile(
    fileName: string,
    text: string,
    target: number,
    setParentNodes: boolean,
  ): TsNode;
  forEachChild(node: TsNode, visit: (child: TsNode) => void): void;
};

let typescript: TsApi | undefined;
/**
 * `apps/api` resolves TypeScript 7, which has no JS API. The repo root keeps
 * TypeScript 6 for tools, so the parser is loaded from there.
 */
function loadTypeScript(): TsApi {
  if (typescript) return typescript;
  const ts = createRequire(path.join(REPO_ROOT, 'package.json'))(
    'typescript',
  ) as Partial<TsApi>;
  if (typeof ts.createSourceFile !== 'function') {
    throw new Error(
      'script-inventory needs the TypeScript 6 JS API at the repo root: the `typescript` alias that scripts/dependency-hygiene.test.mjs pins',
    );
  }
  typescript = ts as TsApi;
  return typescript;
}

export type ScriptVerdict = 'keep-and-port' | 'retire' | 'ask';

export type ScriptRow = {
  /** Path from the repo root. */
  file: string;
  /**
   * True when the script can write to the database: it or code it imports
   * calls a write method, or it boots the API (and can then call any
   * service).
   */
  writes: boolean;
  /** Why `writes` is true: `write method`, `boots the API`, `writes through an API`, `runs a script that writes`. */
  writesBecause: string[];
  /**
   * True when the write method is only in code the script imports. Such a
   * script may still only read: a count tool that imports a whole service.
   */
  writesOnlyThroughImports: boolean;
  /** What in the repo names this script, by kind. */
  callers: string[];
  verdict: ScriptVerdict;
  reason: string;
};

export type ScriptInventory = {
  counts: {
    rows: number;
    apiScripts: number;
    rootScripts: number;
    keepAndPort: number;
    keepAndPortReadOnly: number;
    keepAndPortWriting: number;
    keepAndPortWritingOnlyThroughImports: number;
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

/**
 * Listed by the rules, but never connected: the route inventory boots the app
 * in snapshot mode, which opens no database connection.
 */
const NOT_A_DATABASE_SCRIPT = new Set([
  'apps/api/scripts/generate-api-route-inventory.ts',
]);

/** The file itself calls a database write method. File output does not count. */
const WRITES =
  /\.(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|bulkWrite|findOneAndUpdate|findOneAndDelete|findOneAndReplace|findByIdAndUpdate|findByIdAndDelete|createIndex|createIndexes|dropIndex|dropCollection|save)\(|mongorestore/;

/**
 * The script itself sends a write to an HTTP API: a `fetch` with a write
 * method, a `curl -X POST`, an axios write call. An operator script that
 * clears rows through the admin API changes the database as surely as one
 * that calls the driver. The last form is a shell helper called with the
 * method and a path: `curl_api "$CFG" POST '/offer/update-coupon'`.
 */
const WRITES_THROUGH_API =
  /method:\s*['"`](?:POST|PUT|PATCH|DELETE)['"`]|(?:-X|--request)\s*['"]?(?:POST|PUT|PATCH|DELETE)\b|\baxios\.(?:post|put|patch|delete)\(|\b(?:POST|PUT|PATCH|DELETE)\s+['"]\//;

/** Names that mark a one-off: it ran once, or was written to run once. */
const ONE_OFF_NAME = /^(migrate|backfill|seed|repair|fix|resolve)[-_.]/;

/**
 * The source with its comments blanked, so a word in a comment is not code.
 * Strings are respected: `'apps/*\/x'` is a glob, not the start of a comment.
 * `hash` also blanks `#` comments, for shell and Python.
 */
function withoutComments(source: string, hash: boolean): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (quote) {
      out += char;
      if (char === '\\') {
        out += next ?? '';
        i += 1;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      out += char;
    } else if (!hash && char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 1;
      out += ' ';
    } else if (
      (!hash && char === '/' && next === '/' && source[i - 1] !== ':') ||
      (hash && char === '#' && (i === 0 || /\s/.test(source[i - 1])))
    ) {
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end - 1;
    } else {
      out += char;
    }
  }
  return out;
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
    env: scrubGitEnv(),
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

/** `x.test.mjs` tests `x.mjs`, `x.sh` or `x.cjs`: the same name, any extension. */
function subjectOf(file: string, all: readonly string[]): string | null {
  if (!TEST_FILE.test(file)) return null;
  const stem = file.replace(/\.(test|spec)\.[a-z]+$/, '');
  return (
    all.find(
      (f) => !TEST_FILE.test(f) && f.replace(/\.[a-z]+$/, '') === stem,
    ) ?? null
  );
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
  const base = file.replace(/\.[a-z]+$/, '');
  const isOwnTest = (other: string) =>
    TEST_FILE.test(other) &&
    other.replace(/\.(test|spec)\.[a-z]+$/, '') === base;
  const kinds = new Set<string>();
  for (const source of sources) {
    // A script does not call itself, and its own test is not a user of it.
    if (source.file === file || isOwnTest(source.file)) continue;
    if (named.test(source.text)) kinds.add(source.kind);
  }
  return [...kinds].sort();
}

const isOwnFile = (file: string) =>
  OWN_FILE_PREFIXES.some((p) => file.startsWith(p));

const codeCache = new Map<string, string>();
function readCode(repoRoot: string, file: string): string {
  const key = `${repoRoot}\0${file}`;
  const known = codeCache.get(key);
  if (known !== undefined) return known;
  const code = readCodeUncached(repoRoot, file);
  codeCache.set(key, code);
  return code;
}

function readCodeUncached(repoRoot: string, file: string): string {
  try {
    return withoutComments(
      readFileSync(path.join(repoRoot, file), 'utf8'),
      /\.(sh|py)$|(^|\/)Dockerfile$/.test(file),
    );
  } catch {
    // Tracked but not on disk (a sparse checkout, a file deleted locally).
    return '';
  }
}

/**
 * The modules a file loads, read from its syntax tree: `import ... from`,
 * a side-effect `import 'x'`, `export ... from`, `require('x')`,
 * `import('x')` and `import x = require('x')`.
 */
function importTargets(file: string, code: string): string[] {
  if (!/\.(ts|mjs|cjs|js)$/.test(file)) return [];
  const ts = loadTypeScript();
  const k = ts.SyntaxKind;
  const isNode = (value: unknown): value is TsNode =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as TsNode).kind === 'number';
  const literal = (value: unknown): string =>
    isNode(value) &&
    (value.kind === k.StringLiteral ||
      value.kind === k.NoSubstitutionTemplateLiteral) &&
    typeof value.text === 'string'
      ? value.text
      : '';
  const found: string[] = [];
  const visit = (node: TsNode) => {
    if (
      node.kind === k.ImportDeclaration ||
      node.kind === k.ExportDeclaration
    ) {
      found.push(literal(node.moduleSpecifier));
    } else if (node.kind === k.ExternalModuleReference) {
      found.push(literal(node.expression));
    } else if (node.kind === k.CallExpression && isNode(node.expression)) {
      const callee = node.expression;
      const loads =
        callee.kind === k.ImportKeyword ||
        (callee.kind === k.Identifier && callee.text === 'require');
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      if (loads) found.push(literal(args[0]));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false));
  return found.filter(Boolean);
}

/** Where a module specifier points, as a path from the repo root, or ''. */
function resolveTarget(file: string, target: string): string {
  if (target.startsWith('.')) {
    return path.posix.normalize(
      path.posix.join(path.posix.dirname(file), target),
    );
  }
  // The API's path alias: `src/x` is `apps/api/src/x`.
  if (target.startsWith('src/') && file.startsWith('apps/api/')) {
    return `apps/api/${target}`;
  }
  return '';
}

/**
 * The code a script runs, as far as its own folder shows: the file itself,
 * the scripts it loads (and theirs, to any depth), and one step into the API
 * source. The count tools import a shared helper script that holds the
 * connection, so one step is not enough between scripts. An API file that
 * has moved behind the data-access layer (#6395) sends its writes through
 * the MongoDB adapters it imports (`*.mongo.adapter.ts`), so those are read
 * too, and followed no further.
 */
function reachableCode(
  repoRoot: string,
  file: string,
  seen: Set<string> = new Set(),
): string[] {
  if (seen.has(file) || isOwnFile(file)) return [];
  seen.add(file);
  const code = readCode(repoRoot, file);
  const reached = [code];
  // Past the script folders, read the file and its MongoDB adapters, but
  // follow them no further.
  if (!SCRIPT_DIRS.some((dir) => file.startsWith(`${dir}/`))) {
    for (const target of importTargets(file, code)) {
      const base = resolveTarget(file, target).replace(/\.(js|ts)$/, '');
      const adapter = `${base}.ts`;
      if (!base.endsWith('.mongo.adapter') || seen.has(adapter)) continue;
      seen.add(adapter);
      reached.push(readCode(repoRoot, adapter));
    }
    return reached.filter(Boolean);
  }
  for (const target of importTargets(file, code)) {
    // `./connect.js` in TypeScript source means `./connect.ts`.
    const base = resolveTarget(file, target).replace(/\.(js|mjs|cjs)$/, '');
    if (!base) continue;
    for (const ext of ['', '.ts', '.mjs', '.cjs', '.js', '/index.ts']) {
      const candidate = `${base}${ext}`;
      if (!/\.(ts|mjs|cjs|js)$/.test(candidate)) continue;
      reached.push(...reachableCode(repoRoot, candidate, seen));
    }
    // The specifier as written, when it names a real `.js`, `.mjs` or `.cjs`.
    const written = resolveTarget(file, target);
    if (written !== base) {
      reached.push(...reachableCode(repoRoot, written, seen));
    }
  }
  return reached.filter(Boolean);
}

/**
 * The package scripts that run a file: `"audit:x": "node scripts/x.ts"` gives
 * `audit:x` for `x.ts`. A wrapper that runs `npm run audit:x` reaches `x.ts`.
 */
function packageScriptsFor(repoRoot: string): Map<string, string[]> {
  const byFileName = new Map<string, string[]>();
  for (const manifest of ['package.json', 'apps/api/package.json']) {
    let scripts: Record<string, string> = {};
    try {
      scripts =
        (
          JSON.parse(readFileSync(path.join(repoRoot, manifest), 'utf8')) as {
            scripts?: Record<string, string>;
          }
        ).scripts ?? {};
    } catch {
      continue;
    }
    for (const [name, command] of Object.entries(scripts)) {
      for (const match of command.matchAll(
        /[\w./-]+\.(?:ts|mjs|cjs|js|sh|py)\b/g,
      )) {
        const fileName = path.posix.basename(match[0]);
        byFileName.set(fileName, [...(byFileName.get(fileName) ?? []), name]);
      }
    }
  }
  return byFileName;
}

/** Scan the script folders and build the list. */
export function scanScripts(repoRoot: string = REPO_ROOT): ScriptInventory {
  const perDir = SCRIPT_DIRS.map((dir) =>
    trackedFiles(repoRoot, [dir]).filter((f) => CODE_FILE.test(f)),
  );
  // This scan's own generator is not a database script.
  const all = perDir
    .flat()
    .filter((f) => !isOwnFile(f) && !NOT_A_DATABASE_SCRIPT.has(f));
  const sources = callerSources(repoRoot, all);

  const reached = new Map(all.map((f) => [f, reachableCode(repoRoot, f)]));
  const usesMongo = (file: string) =>
    (reached.get(file) ?? []).some(
      (code) => NAMES_MONGO.test(code) || BOOTS_API.test(code),
    );
  const direct = new Set(all.filter(usesMongo));
  // A script of any kind that runs a listed script reaches the database too:
  // by its file name, or by the package script that runs it. Repeated, so a
  // wrapper of a wrapper is found.
  const packageScripts = packageScriptsFor(repoRoot);
  const runs = (own: string, other: string): boolean => {
    const fileName = path.basename(other);
    if (
      new RegExp(`(?<![\\w.-])${escapeRegExp(fileName)}(?![\\w-])`).test(own)
    ) {
      return true;
    }
    // `npm run audit:x`, with flags and their values in any order, or the
    // same words as an argument list: ['run', '-w', 'api', 'audit:x'].
    return (packageScripts.get(fileName) ?? []).some((name) => {
      const word = `(?<![\\w:-])${escapeRegExp(name)}(?![\\w:-])`;
      return (
        new RegExp(`\\bnpm\\b[^\\n;|&]*${word}`).test(own) ||
        new RegExp(
          `['"\`]run['"\`][^\\n\\]]*['"\`]${escapeRegExp(name)}['"\`]`,
        ).test(own)
      );
    });
  };
  const listed = new Set(direct);
  for (let added = true; added;) {
    added = false;
    for (const file of all) {
      if (listed.has(file)) continue;
      const own = reached.get(file)?.[0] ?? '';
      if ([...listed].some((other) => other !== file && runs(own, other))) {
        listed.add(file);
        added = true;
      }
    }
  }
  /** The listed scripts a script runs: a wrapper writes when one of them does. */
  const runsListed = (file: string): string[] => {
    const own = reached.get(file)?.[0] ?? '';
    return [...listed].filter((other) => other !== file && runs(own, other));
  };
  const mongo = all.filter((file) => listed.has(file));

  const rows = new Map<string, ScriptRow>();
  for (const file of mongo.filter((f) => !TEST_FILE.test(f))) {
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
    const code = reached.get(file) ?? [];
    const writesBecause = [
      code.some((text) => WRITES.test(text)) ? 'write method' : '',
      code.some((text) => BOOTS_API.test(text)) ? 'boots the API' : '',
      WRITES_THROUGH_API.test(code[0] ?? '') ? 'writes through an API' : '',
    ].filter(Boolean);
    rows.set(file, {
      file,
      writes: writesBecause.length > 0,
      writesBecause,
      writesOnlyThroughImports:
        !WRITES.test(code[0] ?? '') && writesBecause.length > 0,
      callers,
      verdict,
      reason,
    });
  }
  // A wrapper writes when a script it runs writes. Repeated, for a wrapper
  // of a wrapper.
  for (let changed = true; changed;) {
    changed = false;
    for (const row of rows.values()) {
      if (row.writes) continue;
      if (runsListed(row.file).some((other) => rows.get(other)?.writes)) {
        row.writes = true;
        row.writesBecause = ['runs a script that writes'];
        row.writesOnlyThroughImports = false;
        changed = true;
      }
    }
  }

  // A test is listed only with the script it tests, and follows its verdict.
  for (const file of all.filter((f) => TEST_FILE.test(f))) {
    const subject = rows.get(subjectOf(file, all) ?? '');
    if (!subject) continue;
    rows.set(file, {
      file,
      writes: false,
      writesBecause: [],
      writesOnlyThroughImports: false,
      callers: [],
      verdict: subject.verdict,
      reason: `A test: it follows ${path.basename(subject.file)}.`,
    });
  }

  const list = [...rows.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const kept = list.filter((r) => r.verdict === 'keep-and-port');
  return {
    counts: {
      rows: list.length,
      apiScripts: list.filter((r) => r.file.startsWith('apps/api/scripts/'))
        .length,
      rootScripts: list.filter((r) => r.file.startsWith('scripts/')).length,
      keepAndPort: kept.length,
      keepAndPortReadOnly: kept.filter((r) => !r.writes).length,
      keepAndPortWriting: kept.filter((r) => r.writes).length,
      keepAndPortWritingOnlyThroughImports: kept.filter(
        (r) => r.writesOnlyThroughImports,
      ).length,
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
  const { counts, rows } = inventory;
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
    '- "Writes" means the script can change the database. It is marked for',
    '  any of four reasons: it, or code it imports, calls a database write',
    '  method; it boots the API, and can then call any service, however deep',
    '  the write is; it sends a write to an HTTP API itself (a POST, PUT, PATCH',
    '  or DELETE); or it runs a listed script that writes. The mark errs',
    '  towards "writes": a count tool that imports a whole service is marked.',
    '  A script marked "no" has none of the four as far as the scan reads,',
    '  which is the script, the',
    '  scripts it loads, and one step into the API source. So "no" is the',
    `  scan's reading, not a proof. For ${counts.keepAndPortWritingOnlyThroughImports} of the ${counts.keepAndPortWriting} kept scripts that write, the`,
    '  reason is only in imported code or in booting the API.',
    '- A script is listed when its code, comments left out, uses the driver or',
    '  its tools or boots the API. Code it loads counts, read from the syntax',
    '  tree: `import`, a side-effect import, `export ... from`, `require` and',
    '  `import()`, by a relative path or the API alias `src/`; other scripts to',
    '  any depth, and one step into the API source. A script of any kind is also',
    '  listed when it runs a listed script, by its file name or by the package',
    '  script that runs it. Only files that git tracks are read.',
    '',
    '## Scripts',
    '',
    '| Script | Verdict | Writes | Reason |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| \`${r.file}\` | ${r.verdict} | ${r.writes ? `yes (${r.writesBecause.join(', ')})` : 'no'} | ${r.reason} |`,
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

/**
 * The part of the list that only the scripts themselves decide: which files
 * are listed, and whether each can write. The callers, and so the verdict and
 * its reason, also depend on documents and skills, which change in pull
 * requests that never run this spec. Comparing only this part keeps a
 * document edit from turning the API tests red.
 */
export function stableRows(inventory: Pick<ScriptInventory, 'rows'>): string {
  return JSON.stringify(
    inventory.rows.map(({ file, writes }) => ({ file, writes })),
    null,
    2,
  );
}

/**
 * What is wrong with a committed list against a fresh scan, in words, or an
 * empty list. A committed proposal to retire a script, or to ask, is unsafe
 * the moment something in the repo names that script.
 */
export function inventoryDrift(
  committed: ScriptInventory,
  fresh: ScriptInventory,
): string[] {
  const problems: string[] = [];
  if (stableRows(committed) !== stableRows(fresh)) {
    const was = new Map(committed.rows.map((row) => [row.file, row.writes]));
    const now = new Map(fresh.rows.map((row) => [row.file, row.writes]));
    for (const [file, writes] of now) {
      if (!was.has(file)) problems.push(`not in the list: ${file}`);
      else if (was.get(file) !== writes) {
        problems.push(`"writes" changed: ${file}`);
      }
    }
    for (const file of was.keys()) {
      if (!now.has(file)) problems.push(`no longer a database script: ${file}`);
    }
  }
  const named = new Map(fresh.rows.map((row) => [row.file, row.callers]));
  for (const row of committed.rows) {
    if (row.verdict !== 'keep-and-port' && (named.get(row.file) ?? []).length) {
      problems.push(
        `listed as ${row.verdict}, but now named by ${named.get(row.file)?.join(', ')}: ${row.file}`,
      );
    }
  }
  return problems;
}

export function serializeScriptInventory(inventory: ScriptInventory): string {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}
