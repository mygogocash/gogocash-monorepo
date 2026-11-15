import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  byCodeUnit,
  loadTypeScript,
  nameText,
  nodeList,
  nodeProp,
  productionFiles,
  scanMongoFeatures,
  type TsNode,
} from './mongo-feature-inventory';

/**
 * Count of model calls, and the sample for the lines-per-site measurement
 * (#6344, Stage 0 of the Neon move, plan on #2137).
 *
 * Three searches gave 2,397, 2,702 and 3,779 calls, depending on how a call
 * split over two lines is matched. This scan reads the syntax tree, so a call
 * is one call expression whatever its layout, and writes the number with its
 * definition: `npm run audit:call-sites -w gogocash-api`.
 *
 * A model call is a call to a Mongoose model method on a receiver that the
 * file shows to be a model: a member of `this` that a constructor parameter
 * or a property injects with `@InjectModel(`, or a parameter or variable
 * whose declared type is `Model<...>`. No type check is run, so a model that
 * reaches a method in another way (`this.connection.model(...)`, a model
 * returned by a helper) is not counted. Raw driver calls and aggregations are
 * counted by the scan of #6362 and reused here, not counted twice.
 *
 * Rows carry no line number in the committed list: an unrelated edit above a
 * site would make it stale. A site is named by its file, its enclosing
 * function, its method and its place among the same method in that function.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');

export const CALL_SITE_INVENTORY_JSON_PATH = path.join(
  REPO_ROOT,
  'docs/migration/call-sites.json',
);
export const CALL_SITE_INVENTORY_MARKDOWN_PATH = path.join(
  REPO_ROOT,
  'docs/migration/call-sites.md',
);

/** The Mongoose model methods that run a statement. */
const MODEL_METHODS = new Set([
  'aggregate',
  'bulkWrite',
  'countDocuments',
  'create',
  'deleteMany',
  'deleteOne',
  'distinct',
  'estimatedDocumentCount',
  'exists',
  'find',
  'findById',
  'findByIdAndDelete',
  'findByIdAndUpdate',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'insertMany',
  'replaceOne',
  'updateMany',
  'updateOne',
]);

/** How many sites the plan takes per method, in the order they are picked. */
const QUOTA: [string, number][] = [
  ['find', 5],
  ['findOne', 5],
  ['findById', 2],
  ['findOneAndUpdate', 2],
  ['updateOne', 2],
  ['aggregate', 1],
  ['countDocuments', 1],
  ['create', 1],
  ['bulkWrite', 1],
];
/** The methods whose sample sites are taken inside a transaction first. */
const IN_TRANSACTION_FIRST = [
  'findOne',
  'findOneAndUpdate',
  'updateOne',
  'create',
  'find',
];

/**
 * Paths the founder has locked. A port of a sample site edits its file, so no
 * sample site is taken from them. They are still counted.
 */
export const LOCKED_PATH =
  /\/withdraw\/|^apps\/api\/src\/point\/|^apps\/api\/src\/brand\/brand\.service\.ts$|^apps\/api\/src\/catalog\/|referral|flagged-programme-hold|hold-release|multi-link/;

export type CallSite = {
  file: string;
  module: string;
  enclosing: string;
  method: string;
  ordinal: number;
  inTransaction: boolean;
  /** For the evidence table only. It is not written to the committed list. */
  line: number;
};

export type SampleSite = Omit<CallSite, 'line'>;

export type ExtraSite = {
  group: string;
  file: string;
  enclosing: string;
  detail: string;
};

export type CallSiteInventory = {
  definitions: Record<string, string>;
  counts: Record<string, number>;
  byMethod: { method: string; calls: number; inTransaction: number }[];
  byModule: { module: string; calls: number; inTransaction: number }[];
  sample: SampleSite[];
  extras: ExtraSite[];
};

const DEFINITIONS: CallSiteInventory['definitions'] = {
  'model calls':
    'A call expression to a Mongoose model method (find, findOne, create and the rest of the list in `call-site-inventory.ts`) on a receiver that the file shows to be a model: `this.<name>` where `<name>` is injected with `@InjectModel(`, or a parameter or variable typed `Model<...>`. A call split over lines is one call. A chained `.lean()` or `.sort()` is not a second call.',
  'model calls that pass a session':
    'A model call whose arguments, or whose query chain (`.session(...)`), name a session: an identifier called `session` or ending in `Session`. This is the best proxy for "inside a transaction" that a scan without types can give. A call made inside a transaction that forgets to pass the session is not found, and a session passed to a call outside any transaction is.',
  'injected models': 'Count of `@InjectModel(` uses in production files.',
  'files that inject models': 'Files with at least one `@InjectModel(`.',
  'raw driver rows':
    'Rows of the scan of #6362 for a call that goes around the models.',
  'aggregation rows': 'Rows of the scan of #6362 for an `.aggregate(` call.',
  'populate calls': 'Calls counted by the scan of #6362 as `populate`.',
};

function moduleOf(file: string): string {
  const inside = file.replace(/^apps\/api\/src\//, '');
  const dir = path.posix.dirname(inside);
  return dir === '.' ? '(src root)' : dir;
}

/** The 1-based line where a node starts. The slice of the API in `TsNode` has no such method, so it is called by name. */
function lineOf(source: TsNode, node: TsNode): number {
  const at = source as unknown as {
    getLineAndCharacterOfPosition(pos: number): { line: number };
  };
  const start = (node as unknown as { getStart(): number }).getStart();
  return at.getLineAndCharacterOfPosition(start).line + 1;
}

export type ScanSource = { file: string; text: string };

/**
 * Scans the given sources. With no argument it reads the production files of
 * `apps/api/src`; a test passes its own text. The result also carries every
 * site (`sites`), which the committed list does not.
 */
export function scanCallSites(
  sources?: ScanSource[],
): CallSiteInventory & { sites: CallSite[] } {
  const ts = loadTypeScript();
  const K = ts.SyntaxKind;
  const inputs =
    sources ??
    productionFiles(API_SRC).map((full) => ({
      file: path.relative(REPO_ROOT, full).split(path.sep).join('/'),
      text: readFileSync(full, 'utf8'),
    }));

  const sites: CallSite[] = [];
  let injectedModels = 0;
  let injectingFiles = 0;

  const enclosingOf = (node: TsNode): string => {
    let className = '';
    let functionName = '';
    for (let at = node.parent; at; at = at.parent) {
      const name = nameText(nodeProp(at, 'name'));
      const init = nodeProp(at, 'initializer')?.kind;
      const isFn = init === K.ArrowFunction || init === K.FunctionExpression;
      if (
        !functionName &&
        (at.kind === K.MethodDeclaration ||
          at.kind === K.FunctionDeclaration ||
          at.kind === K.GetAccessor ||
          at.kind === K.SetAccessor ||
          ((at.kind === K.VariableDeclaration ||
            at.kind === K.PropertyDeclaration) &&
            isFn))
      ) {
        functionName = name;
      } else if (!functionName && at.kind === K.Constructor) {
        functionName = 'constructor';
      } else if (at.kind === K.ClassDeclaration && !className) {
        className = name;
      }
    }
    return className
      ? `${className}.${functionName}`
      : functionName || '(top level)';
  };

  /** Whether a subtree names a session: `session` or an identifier ending in `Session`. */
  const namesSession = (node: TsNode): boolean => {
    let found = false;
    const visit = (at: TsNode): void => {
      if (found) return;
      if (
        at.kind === K.Identifier &&
        /^(session|\w*Session)$/.test(at.getText())
      ) {
        found = true;
        return;
      }
      ts.forEachChild(at, visit);
    };
    visit(node);
    return found;
  };

  for (const { file, text } of inputs) {
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const thisModels = new Set<string>();
    const typedModels = new Set<string>();
    const calls: TsNode[] = [];
    let injectedHere = 0;

    const isInjectModel = (decorator: TsNode): boolean => {
      const expr = nodeProp(decorator, 'expression');
      const callee = expr && nodeProp(expr, 'expression');
      return (
        expr?.kind === K.CallExpression && callee?.getText() === 'InjectModel'
      );
    };

    const collect = (node: TsNode): void => {
      if (node.kind === K.Parameter || node.kind === K.PropertyDeclaration) {
        const name = nameText(nodeProp(node, 'name'));
        if (
          nodeList(node, 'modifiers').some(
            (m) => m.kind === K.Decorator && isInjectModel(m),
          )
        ) {
          injectedHere += 1;
          thisModels.add(name);
        }
      }
      if (
        node.kind === K.Parameter ||
        node.kind === K.VariableDeclaration ||
        node.kind === K.PropertyDeclaration
      ) {
        const type = nodeProp(node, 'type');
        if (type && /^Model\b/.test(type.getText())) {
          typedModels.add(nameText(nodeProp(node, 'name')));
        }
      }
      if (node.kind === K.CallExpression) calls.push(node);
      ts.forEachChild(node, collect);
    };
    collect(source);
    injectedModels += injectedHere;
    if (injectedHere > 0) injectingFiles += 1;
    if (thisModels.size === 0 && typedModels.size === 0) continue;

    const seen = new Map<string, number>();
    for (const call of calls) {
      const callee = nodeProp(call, 'expression');
      if (!callee || callee.kind !== K.PropertyAccessExpression) continue;
      const method = nameText(nodeProp(callee, 'name'));
      if (!MODEL_METHODS.has(method)) continue;
      const receiver = nodeProp(callee, 'expression');
      const receiverText = receiver?.getText() ?? '';
      const isModel =
        receiver?.kind === K.Identifier
          ? typedModels.has(receiverText)
          : receiver?.kind === K.PropertyAccessExpression &&
            nodeProp(receiver, 'expression')?.kind === K.ThisKeyword &&
            thisModels.has(nameText(nodeProp(receiver, 'name')));
      if (!isModel) continue;

      // The session may be an argument, or set by a later `.session(...)` on
      // the same query chain.
      let inTransaction = nodeList(call, 'arguments').some(namesSession);
      for (
        let up: TsNode | undefined = call;
        up?.parent?.kind === K.PropertyAccessExpression &&
        up.parent.parent?.kind === K.CallExpression;
        up = up.parent.parent
      ) {
        if (nodeList(up.parent.parent, 'arguments').some(namesSession)) {
          inTransaction = true;
        }
      }

      const enclosing = enclosingOf(call);
      const key = `${enclosing}|${method}`;
      const ordinal = (seen.get(key) ?? 0) + 1;
      seen.set(key, ordinal);
      sites.push({
        file,
        module: moduleOf(file),
        enclosing,
        method,
        ordinal,
        inTransaction,
        line: lineOf(source, call),
      });
    }
  }

  const tally = (field: 'method' | 'module') => {
    const rows = new Map<string, { calls: number; inTransaction: number }>();
    for (const site of sites) {
      const row = rows.get(site[field]) ?? { calls: 0, inTransaction: 0 };
      row.calls += 1;
      if (site.inTransaction) row.inTransaction += 1;
      rows.set(site[field], row);
    }
    return [...rows.entries()].sort(
      (a, b) => b[1].calls - a[1].calls || byCodeUnit(a[0], b[0]),
    );
  };
  const byMethod = tally('method').map(([method, row]) => ({ method, ...row }));
  const byModule = tally('module').map(([module, row]) => ({ module, ...row }));

  const features = scanMongoFeatures(inputs);
  const counts: Record<string, number> = {
    'model calls': sites.length,
    'model calls that pass a session': sites.filter((s) => s.inTransaction)
      .length,
    'injected models': injectedModels,
    'files that inject models': injectingFiles,
    'raw driver rows': features.rawDriverCalls.length,
    'aggregation rows': features.aggregations.length,
    'populate calls': features.countedUses
      .filter((use) => use.kind === 'populate')
      .reduce((sum, use) => sum + use.count, 0),
  };

  return {
    definitions: DEFINITIONS,
    counts,
    byMethod,
    byModule,
    sample: pickSample(sites),
    extras: pickExtras(features),
    sites,
  };
}

const siteKey = (s: CallSite) =>
  `${s.file}|${s.enclosing}|${s.method}|${s.ordinal}`;
const inOrder = (a: CallSite, b: CallSite) =>
  byCodeUnit(a.file, b.file) ||
  byCodeUnit(a.enclosing, b.enclosing) ||
  a.ordinal - b.ordinal;

/**
 * 20 sites by the quota of the plan, none on a locked path. The first five picks (one per method of
 * `IN_TRANSACTION_FIRST`) are inside a transaction when the method has such a
 * site. Every pick takes a module that no earlier pick used when there is
 * one, and alternates between the smallest and the largest such module (by
 * model calls) so that both small and large modules are in the sample.
 */
function pickSample(sites: CallSite[]): SampleSite[] {
  const moduleSize = new Map<string, number>();
  for (const s of sites)
    moduleSize.set(s.module, (moduleSize.get(s.module) ?? 0) + 1);
  const candidates = sites.filter((s) => !LOCKED_PATH.test(s.file));
  const taken = new Set<string>();
  const usedModules = new Set<string>();
  const picked: CallSite[] = [];
  let turn = 0;

  const take = (method: string, wantTransaction: boolean): void => {
    const pool = candidates
      .filter((s) => s.method === method && !taken.has(siteKey(s)))
      .filter((s) => !wantTransaction || s.inTransaction)
      .sort(inOrder);
    if (pool.length === 0) return;
    const fresh = pool.filter((s) => !usedModules.has(s.module));
    const from = fresh.length > 0 ? fresh : pool;
    const bySize = [...from].sort(
      (a, b) =>
        ((moduleSize.get(a.module) ?? 0) - (moduleSize.get(b.module) ?? 0)) *
          (turn % 2 === 0 ? 1 : -1) || inOrder(a, b),
    );
    turn += 1;
    const site = bySize[0];
    taken.add(siteKey(site));
    usedModules.add(site.module);
    picked.push(site);
  };

  const left = new Map(QUOTA);
  for (const method of IN_TRANSACTION_FIRST) {
    take(method, true);
    left.set(method, (left.get(method) ?? 1) - 1);
  }
  for (const [method] of QUOTA) {
    for (let i = left.get(method) ?? 0; i > 0; i -= 1) take(method, false);
  }
  return picked.sort(inOrder).map((s) => {
    const { line: _line, ...rest } = s;
    return rest;
  });
}

/** The middle row of a sorted list: a typical one, not the first by file name. */
function middle<T>(rows: T[]): T | undefined {
  return rows[Math.floor(rows.length / 2)];
}

/**
 * The six sites of #6362: three aggregations (a plain one, one with `$lookup`,
 * one with `$facet`), two raw driver calls outside the index migrations and
 * one populate. Each is the middle row of its candidates in file order.
 */
function pickExtras(
  features: ReturnType<typeof scanMongoFeatures>,
): ExtraSite[] {
  const used = new Set<string>();
  const uses = (stages: string[], stage: string) => stages.includes(stage);
  const aggregation = (
    group: string,
    keep: (s: (typeof features.aggregations)[number]) => boolean,
  ) => {
    const row = middle(
      features.aggregations.filter(
        (s) =>
          keep(s) &&
          !LOCKED_PATH.test(s.file) &&
          s.pipeline !== 'passed in' &&
          !used.has(`${s.file}|${s.enclosing}`),
      ),
    );
    if (!row) return [];
    used.add(`${row.file}|${row.enclosing}`);
    return [
      {
        group,
        file: row.file,
        enclosing: row.enclosing,
        detail: [...row.stages, ...row.nestedStages].join(' '),
      },
    ];
  };
  const all = (s: (typeof features.aggregations)[number]) => [
    ...s.stages,
    ...s.nestedStages,
  ];
  const rawCandidates = features.rawDriverCalls.filter(
    (r) => !/migration/i.test(r.file) && !LOCKED_PATH.test(r.file),
  );
  const raw = [
    rawCandidates[Math.floor(rawCandidates.length / 3)],
    rawCandidates[Math.floor((2 * rawCandidates.length) / 3)],
  ]
    .filter(Boolean)
    .map((r) => ({
      group: 'raw driver',
      file: r.file,
      enclosing: r.enclosing,
      detail: `${r.via} ${r.target}`.trim(),
    }));
  const populate = middle(
    features.countedUses.filter(
      (u) => u.kind === 'populate' && !LOCKED_PATH.test(u.file),
    ),
  );
  return [
    ...aggregation(
      'aggregation',
      (s) =>
        !uses(all(s), '$lookup') &&
        !uses(all(s), '$facet') &&
        s.stages.length > 0,
    ),
    ...aggregation(
      'aggregation with $lookup',
      (s) => uses(all(s), '$lookup') && !uses(all(s), '$facet'),
    ),
    ...aggregation('aggregation with $facet', (s) => uses(all(s), '$facet')),
    ...raw,
    ...(populate
      ? [
          {
            group: 'populate',
            file: populate.file,
            enclosing: populate.enclosing,
            detail: `${populate.count} in the function`,
          },
        ]
      : []),
  ];
}

/** The committed list. It leaves out `sites` (about 3,000 rows) and every line number. */
export function serializeCallSiteInventory(
  inventory: CallSiteInventory,
): string {
  const { definitions, counts, byMethod, byModule, sample, extras } = inventory;
  return `${JSON.stringify({ definitions, counts, byMethod, byModule, sample, extras }, null, 2)}\n`;
}

/** The short page a person reads. */
export function renderCallSiteInventoryMarkdown(
  inventory: CallSiteInventory,
): string {
  const cell = (text: string) => text.replace(/\|/g, '\\|');
  const table = (head: string[], rows: string[][]) => [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ];
  return `${[
    '# Model calls and the sample for #6344',
    '',
    'Generated by `npm run audit:call-sites -w gogocash-api` (#6344). Do not edit by hand: a test compares this page with a fresh scan. The same data is in `call-sites.json`.',
    '',
    '## Counts',
    '',
    ...table(
      ['Kind', 'Count', 'What is counted'],
      Object.entries(inventory.counts).map(([kind, value]) => [
        kind,
        String(value),
        cell(inventory.definitions[kind] ?? ''),
      ]),
    ),
    '',
    '## By method',
    '',
    ...table(
      ['Method', 'Calls', 'Passing a session'],
      inventory.byMethod.map((r) => [
        `\`${r.method}\``,
        String(r.calls),
        String(r.inTransaction),
      ]),
    ),
    '',
    '## By module',
    '',
    ...table(
      ['Module', 'Calls', 'Passing a session'],
      inventory.byModule.map((r) => [
        r.module,
        String(r.calls),
        String(r.inTransaction),
      ]),
    ),
    '',
    '## The sample of model calls',
    '',
    ...table(
      ['File', 'Function', 'Method', 'Place', 'Session'],
      inventory.sample.map((s) => [
        s.file,
        `\`${s.enclosing}\``,
        `\`${s.method}\``,
        `#${s.ordinal}`,
        s.inTransaction ? 'yes' : 'no',
      ]),
    ),
    '',
    '## The six sites of #6362',
    '',
    ...table(
      ['Group', 'File', 'Function', 'Detail'],
      inventory.extras.map((e) => [
        e.group,
        e.file,
        `\`${e.enclosing}\``,
        `\`${cell(e.detail)}\``,
      ]),
    ),
    '',
  ].join('\n')}`;
}
