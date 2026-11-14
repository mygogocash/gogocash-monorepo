import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Inventory of the MongoDB-only features the API uses (#6362, Stage 0 of the
 * Neon move, plan on #2137).
 *
 * The move was sized by module and by call site. That count hides the calls
 * that have no one-line Postgres equivalent: an aggregation pipeline, a call
 * to the driver that goes around the models, an index that deletes rows by
 * itself. This scan reads the syntax tree of the production source and writes
 * one list that a command rebuilds:
 * `npm run audit:mongo-feature-inventory -w gogocash-api`.
 *
 * Three kinds get one row per site, because each one is a piece of work:
 *
 * - `aggregation`: a call to `.aggregate(`, with the stages of its pipeline.
 * - `raw-driver`: a call that reaches the driver's collection, not a model.
 * - `expiry-index`: an index option `expireAfterSeconds`, with its field and
 *   its time.
 *
 * The other kinds are counted per function, because one rule covers every
 * use: a pattern match, a collation, a free-form field, a populate, an
 * increment, a find-and-update, an upsert, a bulk write, a distinct, an array
 * match and an expression filter.
 *
 * Transactions are not here: #6347 lists them (`docs/migration/tx-sites.md`).
 *
 * Rows carry no line number: an unrelated edit above a site would make the
 * list stale. A site is named by its file, its enclosing function and its
 * place among the same kind in that function.
 *
 * `apps/api` resolves TypeScript 7, which has no JS API. The repo root keeps
 * TypeScript 6 for tools, so the parser is loaded from there (the same way as
 * `apps/app/src/test-support/guideTouchTargets.ts`). No type check is run.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');

export const MONGO_FEATURE_INVENTORY_JSON_PATH = path.join(
  REPO_ROOT,
  'docs/migration/mongo-feature-inventory.json',
);
export const MONGO_FEATURE_INVENTORY_MARKDOWN_PATH = path.join(
  REPO_ROOT,
  'docs/migration/mongo-feature-inventory.md',
);

/** The slice of the TypeScript 6 API this scan uses. */
type TsNode = {
  kind: number;
  parent?: TsNode;
  getText(): string;
  [key: string]: unknown;
};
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

function loadTypeScript(): TsApi {
  const ts = createRequire(path.join(REPO_ROOT, 'package.json'))(
    'typescript',
  ) as Partial<TsApi>;
  if (typeof ts.createSourceFile !== 'function') {
    throw new Error(
      'mongo-feature-inventory needs the TypeScript 6 JS API at the repo root: the `typescript` alias that scripts/dependency-hygiene.test.mjs pins',
    );
  }
  return ts as TsApi;
}

export type AggregationSite = {
  file: string;
  enclosing: string;
  ordinal: number;
  /**
   * The stages of the pipeline, in order, when it is written in the call.
   * Empty when the pipeline is built somewhere else and passed in.
   */
  stages: string[];
  /** Stages found anywhere inside the call, such as inside a `$facet`. */
  nestedStages: string[];
  pipelineInCall: boolean;
};

export type RawDriverSite = {
  file: string;
  enclosing: string;
  ordinal: number;
  /** `collection()` for a call that asks for a collection by name, `collection kept` for a model's collection used as a value, else the driver method called on a model's collection. */
  via: string;
  /** The collection asked for, as written: a quoted name or a constant. Empty for a model's own collection. */
  target: string;
};

export type ExpiryIndexSite = {
  file: string;
  enclosing: string;
  ordinal: number;
  /** What the index is declared on, as written: `XSchema`, or empty. */
  on: string;
  /** The indexed field or fields. Empty when the keys are not written beside the option. */
  fields: string[];
  /** The time as written. */
  time: string;
  /** The time as written where a constant in the same file is followed one step. */
  resolvedTime: string;
};

export type CountedKind =
  | 'pattern-match'
  | 'collation'
  | 'free-form-field'
  | 'populate'
  | 'increment'
  | 'find-and-update'
  | 'upsert'
  | 'bulk-write'
  | 'distinct'
  | 'array-match'
  | 'expression-filter';

export type CountedUse = {
  kind: CountedKind;
  file: string;
  enclosing: string;
  count: number;
};

export type MongoFeatureInventory = {
  definitions: Record<string, string>;
  counts: Record<string, number>;
  aggregations: AggregationSite[];
  rawDriverCalls: RawDriverSite[];
  expiryIndexes: ExpiryIndexSite[];
  countedUses: CountedUse[];
};

const DEFINITIONS: MongoFeatureInventory['definitions'] = {
  aggregation:
    'A call whose callee ends in `.aggregate`. `stages` lists the first `$` key of each element when the pipeline is an array written in the call.',
  'raw-driver':
    "A call to `.collection(...)`, or a call to a method on `<something>.collection` (a model's own driver collection). Reading `.collection.name` is not a call and is not counted. A row is one place the code takes hold of a collection or calls it, not one operation: a collection kept in a variable and used several times is one row. A model's collection that is kept in a variable or handed to a helper (`someModel.collection` used as a value) is one row with `via: collection kept`; that match is by name (a name ending in `Model`, a member of `models`, or a direct member of `this`), so a model held in a local variable with another name is not found.",
  'expiry-index':
    'An object property named `expireAfterSeconds` with a value. Type declarations and comparisons are not counted. A time of 0 means the indexed field holds the moment of deletion.',
  'pattern-match':
    'An object key `$regex` or `$regexMatch`. A `RegExp` object passed as a query value is not found by this scan.',
  collation:
    'A call to `.collation(` or an object key `collation` with a value.',
  'free-form-field':
    '`Types.Mixed` in a schema, or `type: Object` inside a `@Prop(...)`.',
  populate: 'A call whose callee ends in `.populate`.',
  increment: 'An object key `$inc`.',
  'find-and-update':
    'A call to `findOneAndUpdate`, `findByIdAndUpdate`, `findOneAndDelete`, `findByIdAndDelete` or `findOneAndReplace`. One statement with an `$inc` inside is counted here and under `increment`.',
  upsert:
    'An object key `$setOnInsert`, or `upsert: true`. One statement often holds both and is then counted twice; an upsert inside a bulk write is counted here too.',
  'bulk-write': 'A call whose callee ends in `.bulkWrite`.',
  distinct: 'A call whose callee ends in `.distinct`.',
  'array-match': 'An object key `$elemMatch` or `arrayFilters`.',
  'expression-filter': 'An object key `$expr`.',
};

const STRING_METHODS = new Set([
  'localeCompare',
  'toLowerCase',
  'toUpperCase',
  'trim',
  'startsWith',
  'endsWith',
  'includes',
  'replace',
  'split',
  'slice',
]);

/**
 * What a model's collection is read from when it is used as a value. The
 * match is by name, because no type check is run: a name ending in `Model`
 * or `.model`, a member of `models` or of `modelsOf(...)`, or a direct
 * member of `this`. Plain objects with a text field called `collection`
 * (`required.collection`, `operation.collection`) must not match. A model
 * held in a local variable with another name is not found.
 */
const KEPT_COLLECTION_RECEIVER =
  /(Model|\.model|models\.\w+|modelsOf\([^)]*\)\.\w+)\??$|^this\.\w+\??$/;

const FIND_AND_MODIFY = new Set([
  'findOneAndUpdate',
  'findByIdAndUpdate',
  'findOneAndDelete',
  'findByIdAndDelete',
  'findOneAndReplace',
]);

/** Order by code unit: the same on every machine, whatever its locale. */
function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function productionFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) return productionFiles(full);
      if (!full.endsWith('.ts') || full.endsWith('.d.ts')) return [];
      if (full.endsWith('.spec.ts') || full.endsWith('.e2e-spec.ts')) return [];
      if (full.includes(`${path.sep}test-support${path.sep}`)) return [];
      if (full.includes(`${path.sep}testing${path.sep}`)) return [];
      // The scanners describe these features in words; they do not use them.
      if (full.includes(`${path.sep}audit${path.sep}`)) return [];
      return [full];
    });
}

function isNode(value: unknown): value is TsNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as TsNode).kind === 'number'
  );
}

function nodeProp(node: TsNode, key: string): TsNode | undefined {
  const value = node[key];
  return isNode(value) ? value : undefined;
}

function nodeList(node: TsNode, key: string): TsNode[] {
  const value = node[key];
  return Array.isArray(value) ? (value as unknown[]).filter(isNode) : [];
}

/** The text of a property name, without quotes. */
function nameText(node: TsNode | undefined): string {
  if (!node) return '';
  const text = node.getText();
  return text.replace(/^['"`]|['"`]$/g, '');
}

export type ScanSource = { file: string; text: string };

/**
 * Scans the given sources. `scanMongoFeatures()` with no argument reads the
 * production files of `apps/api/src`; a test passes its own text.
 */
export function scanMongoFeatures(
  sources?: ScanSource[],
): MongoFeatureInventory {
  const ts = loadTypeScript();
  const K = ts.SyntaxKind;
  const inputs =
    sources ??
    productionFiles(API_SRC).map((full) => ({
      file: path.relative(REPO_ROOT, full).split(path.sep).join('/'),
      text: readFileSync(full, 'utf8'),
    }));

  const aggregations: AggregationSite[] = [];
  const rawDriverCalls: RawDriverSite[] = [];
  const expiryIndexes: ExpiryIndexSite[] = [];
  const counted = new Map<string, CountedUse>();

  const enclosingOf = (node: TsNode): string => {
    let className = '';
    let functionName = '';
    for (let at = node.parent; at; at = at.parent) {
      const name = nameText(nodeProp(at, 'name'));
      if (
        !functionName &&
        (at.kind === K.MethodDeclaration ||
          at.kind === K.FunctionDeclaration ||
          at.kind === K.GetAccessor ||
          at.kind === K.SetAccessor)
      ) {
        functionName = name;
      } else if (!functionName && at.kind === K.Constructor) {
        functionName = 'constructor';
      } else if (
        !functionName &&
        at.kind === K.VariableDeclaration &&
        (nodeProp(at, 'initializer')?.kind === K.ArrowFunction ||
          nodeProp(at, 'initializer')?.kind === K.FunctionExpression)
      ) {
        functionName = name;
      } else if (
        !functionName &&
        at.kind === K.PropertyDeclaration &&
        nodeProp(at, 'initializer')?.kind === K.ArrowFunction
      ) {
        functionName = name;
      } else if (at.kind === K.ClassDeclaration && !className) {
        className = name;
      }
    }
    if (className && functionName) return `${className}.${functionName}`;
    return functionName || className || '(module)';
  };

  const insidePropDecorator = (node: TsNode): boolean => {
    for (let at = node.parent; at; at = at.parent) {
      if (
        at.kind === K.CallExpression &&
        nodeProp(at, 'expression')?.getText() === 'Prop'
      ) {
        return true;
      }
      if (at.kind === K.Decorator) return false;
    }
    return false;
  };

  const ordinals = new Map<string, number>();
  const nextOrdinal = (kind: string, file: string, enclosing: string) => {
    const key = `${kind}|${file}|${enclosing}`;
    const next = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, next);
    return next;
  };

  const count = (kind: CountedKind, file: string, node: TsNode) => {
    const enclosing = enclosingOf(node);
    const key = `${kind}|${file}|${enclosing}`;
    const row = counted.get(key) ?? { kind, file, enclosing, count: 0 };
    row.count += 1;
    counted.set(key, row);
  };

  /** The first `$` key of an object literal, or '' when it has none. */
  const stageOf = (element: TsNode): string => {
    if (element.kind !== K.ObjectLiteralExpression) return '';
    for (const property of nodeList(element, 'properties')) {
      const name = nameText(nodeProp(property, 'name'));
      if (name.startsWith('$')) return name;
    }
    return '';
  };

  for (const { file, text } of inputs) {
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );

    /** `const NAME = <initializer>` at the top of the file, one step. */
    const constants = new Map<string, string>();
    for (const statement of nodeList(source, 'statements')) {
      if (statement.kind !== K.VariableStatement) continue;
      const list = nodeProp(statement, 'declarationList');
      for (const declaration of list ? nodeList(list, 'declarations') : []) {
        const initializer = nodeProp(declaration, 'initializer');
        if (initializer) {
          constants.set(
            nameText(nodeProp(declaration, 'name')),
            initializer.getText().replace(/\s+/g, ' '),
          );
        }
      }
    }

    const stagesInside = (node: TsNode, found: Set<string>) => {
      ts.forEachChild(node, (child) => {
        if (
          child.kind === K.PropertyAssignment ||
          child.kind === K.ShorthandPropertyAssignment
        ) {
          const name = nameText(nodeProp(child, 'name'));
          if (PIPELINE_STAGES.has(name)) found.add(name);
        }
        stagesInside(child, found);
      });
    };

    const visit = (node: TsNode) => {
      if (node.kind === K.CallExpression) {
        const callee = nodeProp(node, 'expression');
        const args = nodeList(node, 'arguments');
        if (callee?.kind === K.PropertyAccessExpression) {
          const method = nameText(nodeProp(callee, 'name'));
          const receiver = nodeProp(callee, 'expression');
          if (method === 'aggregate') {
            const enclosing = enclosingOf(node);
            const pipeline = args[0];
            const inCall = pipeline?.kind === K.ArrayLiteralExpression;
            const stages = inCall
              ? nodeList(pipeline, 'elements').map(
                  (element) => stageOf(element) || '(computed)',
                )
              : [];
            const nested = new Set<string>();
            for (const argument of args) stagesInside(argument, nested);
            aggregations.push({
              file,
              enclosing,
              ordinal: nextOrdinal('aggregation', file, enclosing),
              stages,
              nestedStages: [...nested]
                .filter((stage) => !stages.includes(stage))
                .sort(),
              pipelineInCall: inCall,
            });
          } else if (method === 'collection') {
            const enclosing = enclosingOf(node);
            rawDriverCalls.push({
              file,
              enclosing,
              ordinal: nextOrdinal('raw-driver', file, enclosing),
              via: 'collection()',
              target: args[0]?.getText().replace(/\s+/g, ' ') ?? '',
            });
          } else if (
            receiver?.kind === K.PropertyAccessExpression &&
            nameText(nodeProp(receiver, 'name')) === 'collection' &&
            // A text field can be called `collection` too.
            !STRING_METHODS.has(method)
          ) {
            const enclosing = enclosingOf(node);
            rawDriverCalls.push({
              file,
              enclosing,
              ordinal: nextOrdinal('raw-driver', file, enclosing),
              via: method,
              target: '',
            });
          }
          if (method === 'populate') count('populate', file, node);
          if (method === 'collation') count('collation', file, node);
          if (FIND_AND_MODIFY.has(method)) {
            count('find-and-update', file, node);
          }
          if (method === 'bulkWrite') count('bulk-write', file, node);
          if (method === 'distinct') count('distinct', file, node);
        }
      }

      if (node.kind === K.PropertyAssignment) {
        const name = nameText(nodeProp(node, 'name'));
        const initializer = nodeProp(node, 'initializer');
        if (name === 'expireAfterSeconds' && initializer) {
          const enclosing = enclosingOf(node);
          const time = initializer.getText().replace(/\s+/g, ' ');
          // `XSchema.index({ field: 1 }, { expireAfterSeconds })`: the keys are
          // the first argument of the call that takes this options object.
          const options = node.parent;
          const call = options?.parent;
          let on = '';
          let fields: string[] = [];
          if (
            call?.kind === K.CallExpression &&
            options &&
            nodeList(call, 'arguments')[1] === options
          ) {
            const keys = nodeList(call, 'arguments')[0];
            if (keys?.kind === K.ObjectLiteralExpression) {
              fields = nodeList(keys, 'properties').map((property) =>
                nameText(nodeProp(property, 'name')),
              );
            }
            const callee = nodeProp(call, 'expression');
            if (callee?.kind === K.PropertyAccessExpression) {
              on =
                nodeProp(callee, 'expression')?.getText().replace(/\s+/g, '') ??
                '';
            }
          }
          expiryIndexes.push({
            file,
            enclosing,
            ordinal: nextOrdinal('expiry-index', file, enclosing),
            on,
            fields,
            time,
            resolvedTime: constants.get(time) ?? time,
          });
        }
        if (name === '$regex' || name === '$regexMatch') {
          count('pattern-match', file, node);
        }
        if (name === 'collation') count('collation', file, node);
        if (name === '$inc') count('increment', file, node);
        if (name === '$setOnInsert') count('upsert', file, node);
        if (name === 'upsert' && initializer?.getText() === 'true') {
          count('upsert', file, node);
        }
        if (name === '$elemMatch' || name === 'arrayFilters') {
          count('array-match', file, node);
        }
        if (name === '$expr') count('expression-filter', file, node);
        // `type: Object` is a free-form field only in a schema property. The
        // same words in `@ApiProperty(...)` describe an API body.
        if (
          name === 'type' &&
          initializer?.getText() === 'Object' &&
          insidePropDecorator(node)
        ) {
          count('free-form-field', file, node);
        }
      }

      // A model's driver collection kept in a variable or handed to a helper:
      // `const users = models.users.collection;`
      if (
        node.kind === K.PropertyAccessExpression &&
        nameText(nodeProp(node, 'name')) === 'collection' &&
        node.parent?.kind !== K.PropertyAccessExpression &&
        !(
          node.parent?.kind === K.CallExpression &&
          nodeProp(node.parent, 'expression') === node
        ) &&
        KEPT_COLLECTION_RECEIVER.test(
          (nodeProp(node, 'expression')?.getText() ?? '').replace(/\s+/g, ''),
        )
      ) {
        const enclosing = enclosingOf(node);
        rawDriverCalls.push({
          file,
          enclosing,
          ordinal: nextOrdinal('raw-driver', file, enclosing),
          via: 'collection kept',
          target: '',
        });
      }

      if (
        node.kind === K.PropertyAccessExpression &&
        nameText(nodeProp(node, 'name')) === 'Mixed' &&
        /(^|\.)Types$/.test(nodeProp(node, 'expression')?.getText() ?? '')
      ) {
        count('free-form-field', file, node);
      }

      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  const countedUses = [...counted.values()].sort(
    (a, b) =>
      byCodeUnit(a.kind, b.kind) ||
      byCodeUnit(a.file, b.file) ||
      byCodeUnit(a.enclosing, b.enclosing),
  );
  const total = (kind: CountedKind) =>
    countedUses
      .filter((use) => use.kind === kind)
      .reduce((sum, use) => sum + use.count, 0);

  return {
    definitions: DEFINITIONS,
    counts: {
      aggregation: aggregations.length,
      'aggregation with $lookup': aggregations.filter((site) =>
        [...site.stages, ...site.nestedStages].includes('$lookup'),
      ).length,
      'aggregation with $facet': aggregations.filter((site) =>
        [...site.stages, ...site.nestedStages].includes('$facet'),
      ).length,
      'aggregation built outside the call': aggregations.filter(
        (site) => !site.pipelineInCall,
      ).length,
      'raw-driver': rawDriverCalls.length,
      'expiry-index': expiryIndexes.length,
      'pattern-match': total('pattern-match'),
      collation: total('collation'),
      'free-form-field': total('free-form-field'),
      populate: total('populate'),
      increment: total('increment'),
      'find-and-update': total('find-and-update'),
      upsert: total('upsert'),
      'bulk-write': total('bulk-write'),
      distinct: total('distinct'),
      'array-match': total('array-match'),
      'expression-filter': total('expression-filter'),
    },
    aggregations,
    rawDriverCalls,
    expiryIndexes,
    countedUses,
  };
}

/** The stage names looked for inside a pipeline, at any depth. */
const PIPELINE_STAGES = new Set([
  '$addFields',
  '$bucket',
  '$bucketAuto',
  '$count',
  '$facet',
  '$graphLookup',
  '$group',
  '$limit',
  '$lookup',
  '$match',
  '$merge',
  '$out',
  '$project',
  '$replaceRoot',
  '$replaceWith',
  '$sample',
  '$set',
  '$setWindowFields',
  '$skip',
  '$sort',
  '$sortByCount',
  '$unionWith',
  '$unset',
  '$unwind',
]);

export function serializeMongoFeatureInventory(
  inventory: MongoFeatureInventory,
): string {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}

/** The short page a person reads: counts, where the work is, every expiry time. */
export function renderMongoFeatureInventoryMarkdown(
  inventory: MongoFeatureInventory,
): string {
  const perFile = (rows: { file: string }[]) => {
    const files = new Map<string, number>();
    for (const row of rows) files.set(row.file, (files.get(row.file) ?? 0) + 1);
    return [...files.entries()].sort(
      (a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0]),
    );
  };
  const table = (head: string[], rows: string[][]) => [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ];
  const cell = (text: string) => text.replace(/\|/g, '\\|');
  const lines = [
    '# MongoDB-only features in the API',
    '',
    'Generated by `npm run audit:mongo-feature-inventory -w gogocash-api` (#6362). Do not edit by hand: a test compares this page with a fresh scan. Every row is in `mongo-feature-inventory.json`. The rule for each kind is in [mongo-feature-rules.md](mongo-feature-rules.md).',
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
    '## Expiry indexes',
    '',
    'MongoDB deletes these rows by itself. Postgres does not. A time of 0 means the field holds the moment of deletion.',
    '',
    ...table(
      ['File', 'Declared on', 'Field', 'Time', 'Time, constant followed'],
      inventory.expiryIndexes.map((site) => [
        site.file,
        site.on ? `\`${site.on}\`` : `in \`${site.enclosing}\``,
        site.fields.join(', ') || 'not written beside the option',
        `\`${cell(site.time)}\``,
        site.resolvedTime === site.time ? '' : `\`${cell(site.resolvedTime)}\``,
      ]),
    ),
    '',
    '## Aggregations by file',
    '',
    ...table(
      ['File', 'Calls', 'Stages seen'],
      perFile(inventory.aggregations).map(([file, calls]) => [
        file,
        String(calls),
        [
          ...new Set(
            inventory.aggregations
              .filter((site) => site.file === file)
              .flatMap((site) => [...site.stages, ...site.nestedStages]),
          ),
        ]
          .sort()
          .join(' ') || 'built outside the call',
      ]),
    ),
    '',
    '## Raw driver calls by file',
    '',
    ...table(
      ['File', 'Calls'],
      perFile(inventory.rawDriverCalls).map(([file, calls]) => [
        file,
        String(calls),
      ]),
    ),
    '',
  ];
  return `${lines.join('\n')}`;
}
