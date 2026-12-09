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
 * Transactions are not here: #6347 lists them in the shard files under
 * `docs/migration/tx-sites/`, one per source file, which are the current list.
 * `docs/migration/tx-sites.md` holds totals that may be behind the shards.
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

/** One row per source file with at least one entry (#6667); see `mongo-feature-rows.ts`. */
export const MONGO_FEATURE_ROWS_PATH = path.join(
  REPO_ROOT,
  'docs/migration/mongo-feature-inventory.rows.jsonl',
);
/** The whole-API numbers (`definitions` and `counts`), written only with `--totals`. */
export const MONGO_FEATURE_TOTALS_JSON_PATH = path.join(
  REPO_ROOT,
  'docs/migration/mongo-feature-inventory.totals.json',
);
export const MONGO_FEATURE_INVENTORY_MARKDOWN_PATH = path.join(
  REPO_ROOT,
  'docs/migration/mongo-feature-inventory.md',
);

/** The slice of the TypeScript 6 API this scan uses. */
export type TsNode = {
  kind: number;
  parent?: TsNode;
  getText(): string;
  [key: string]: unknown;
};
export type TsApi = {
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

export function loadTypeScript(): TsApi {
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
   * The stages of the pipeline, in order. Read from the call when the
   * pipeline is written there; otherwise followed to where it is built (a
   * variable, a function or method that returns it, an array it is spread
   * from). Empty when the scan could not follow it.
   */
  stages: string[];
  /** Stages found anywhere else in what was read, such as inside a `$facet`. */
  nestedStages: string[];
  /**
   * `in call`: the array is written in the call. `followed`: it is built
   * elsewhere and the scan read it there. `passed in`: it is a parameter of
   * the function, so each caller has its own row (`through`). `not followed`:
   * the scan could not read all of it; `stages` holds what it could.
   */
  pipeline: 'in call' | 'followed' | 'passed in' | 'not followed';
  /** For a caller of a function that runs the pipeline it is given: that function. */
  through?: string;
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
  /**
   * The `partialFilterExpression` written beside the option, or empty. Only
   * rows that match it expire, so a delete job must keep it in its `WHERE`.
   */
  partialFilter: string;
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

export const DEFINITIONS: MongoFeatureInventory['definitions'] = {
  aggregation:
    'A call whose callee ends in `.aggregate`. `stages` lists the first `$` key of each element of the pipeline. A pipeline that is not written in the call is followed to where it is built: a variable of the same function or file (with what is pushed onto it), a function or method that returns it (in the same file, or an exported function with a name no other file uses), and arrays spread into it. A function that runs a pipeline it receives as a parameter has one row itself (`passed in`), and each call to it in the same file has a row of its own with `through`.',
  'aggregation with $lookup':
    'An aggregation with a `$lookup` at any depth: a join to another collection.',
  'aggregation with $facet':
    'An aggregation with a `$facet` at any depth: several result sets from one pass.',
  'aggregation with $unionWith':
    'An aggregation with a `$unionWith` at any depth: rows of a second collection added to the first.',
  'aggregation built outside the call':
    'An aggregation whose pipeline is not an array written in the call (`followed`, `passed in` or `not followed`).',
  'aggregation the scan could not follow':
    'An aggregation whose pipeline could not be read to the end (`not followed`). `passed in` rows are not in this count: their callers carry the stages.',
  'raw-driver':
    "A call to `.collection(...)`, or a call to a method on `<something>.collection` (a model's own driver collection). Reading `.collection.name` is not a call and is not counted. A row is one place the code takes hold of a collection or calls it, not one operation: a collection kept in a variable and used several times is one row. A model's collection that is kept in a variable or handed to a helper (`someModel.collection` used as a value) is one row with `via: collection kept`; that match is by name (a name ending in `Model`, a member of `models`, or a direct member of `this`), so a model held in a local variable with another name is not found.",
  'expiry-index':
    'An object property named `expireAfterSeconds`, written in full or in the short form `{ expireAfterSeconds }`. Type declarations and comparisons are not counted. A time of 0 means the indexed field holds the moment of deletion. `partialFilter` is the `partialFilterExpression` written beside it: only rows that match it expire.',
  'pattern-match':
    'An object key `$regex` or `$regexMatch`. A `RegExp` object passed as a query value is not found by this scan.',
  collation:
    'A call to `.collation(` or an object key `collation` with a value.',
  'free-form-field':
    '`Types.Mixed` or `SchemaTypes.Mixed` in a schema, or `type: Object` inside a `@Prop(...)`.',
  populate: 'A call whose callee ends in `.populate`.',
  increment: 'An object key `$inc`.',
  'find-and-update':
    'A call to `findOneAndUpdate`, `findByIdAndUpdate`, `findOneAndDelete`, `findByIdAndDelete` or `findOneAndReplace`. One statement with an `$inc` inside is counted here and under `increment`.',
  upsert:
    'An object key `$setOnInsert`, or an `upsert` option whose value is not the literal `false` (`upsert: true`, `upsert: !row`, `{ upsert }`). One statement often holds both and is then counted twice; an upsert inside a bulk write is counted here too.',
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
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function productionFiles(dir: string): string[] {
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

export function nodeProp(node: TsNode, key: string): TsNode | undefined {
  const value = node[key];
  return isNode(value) ? value : undefined;
}

export function nodeList(node: TsNode, key: string): TsNode[] {
  const value = node[key];
  return Array.isArray(value) ? (value as unknown[]).filter(isNode) : [];
}

/** The text of a property name, without quotes. */
export function nameText(node: TsNode | undefined): string {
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

  const parsed = inputs.map(({ file, text }) => ({
    file,
    source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
  }));

  const isFunctionLike = (node: TsNode | undefined): boolean =>
    !!node &&
    (node.kind === K.FunctionDeclaration ||
      node.kind === K.MethodDeclaration ||
      node.kind === K.ArrowFunction ||
      node.kind === K.FunctionExpression ||
      node.kind === K.Constructor ||
      node.kind === K.GetAccessor ||
      node.kind === K.SetAccessor);

  /** Every named function, method and `const` arrow of a file, by name. */
  const functionsOf = (source: TsNode): Map<string, TsNode[]> => {
    const found = new Map<string, TsNode[]>();
    const add = (name: string, fn: TsNode) => {
      if (name) found.set(name, [...(found.get(name) ?? []), fn]);
    };
    const walkFunctions = (node: TsNode) => {
      if (
        node.kind === K.FunctionDeclaration ||
        node.kind === K.MethodDeclaration
      ) {
        add(nameText(nodeProp(node, 'name')), node);
      } else if (
        node.kind === K.VariableDeclaration ||
        node.kind === K.PropertyDeclaration
      ) {
        const initializer = nodeProp(node, 'initializer');
        if (
          initializer?.kind === K.ArrowFunction ||
          initializer?.kind === K.FunctionExpression
        ) {
          add(nameText(nodeProp(node, 'name')), initializer);
        }
      }
      ts.forEachChild(node, walkFunctions);
    };
    walkFunctions(source);
    return found;
  };

  /** Exported top-level functions, by name, over every file. */
  const exportedFunctions = new Map<string, TsNode[]>();
  for (const { source } of parsed) {
    for (const statement of nodeList(source, 'statements')) {
      const exported = nodeList(statement, 'modifiers').some(
        (modifier) => modifier.kind === K.ExportKeyword,
      );
      if (!exported) continue;
      if (statement.kind === K.FunctionDeclaration) {
        const name = nameText(nodeProp(statement, 'name'));
        exportedFunctions.set(name, [
          ...(exportedFunctions.get(name) ?? []),
          statement,
        ]);
      } else if (statement.kind === K.VariableStatement) {
        const list = nodeProp(statement, 'declarationList');
        for (const declaration of list ? nodeList(list, 'declarations') : []) {
          const initializer = nodeProp(declaration, 'initializer');
          if (
            initializer?.kind === K.ArrowFunction ||
            initializer?.kind === K.FunctionExpression
          ) {
            const name = nameText(nodeProp(declaration, 'name'));
            exportedFunctions.set(name, [
              ...(exportedFunctions.get(name) ?? []),
              initializer,
            ]);
          }
        }
      }
    }
  }

  for (const { file, source } of parsed) {
    const localFunctions = functionsOf(source);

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

    const stagesInside = (node: TsNode, found: Set<string>, depth = 0) => {
      ts.forEachChild(node, (child) => {
        if (
          child.kind === K.PropertyAssignment ||
          child.kind === K.ShorthandPropertyAssignment
        ) {
          const name = nameText(nodeProp(child, 'name'));
          if (PIPELINE_STAGES.has(name)) found.add(name);
          // A pipeline inside a stage can be kept in a variable or built by
          // a helper too: `{ $facet: facet }`, a member of a `$facet`, and
          // the `pipeline` of a `$lookup` or a `$unionWith`.
          const holder = child.parent?.parent;
          const holderName =
            holder?.kind === K.PropertyAssignment
              ? nameText(nodeProp(holder, 'name'))
              : '';
          const insideFacet = holderName === '$facet';
          // Only the `pipeline` of a join or a union is a pipeline: a field
          // of that name in a `$match` is data.
          const subPipeline =
            name === 'pipeline' &&
            (holderName === '$lookup' || holderName === '$unionWith');
          const value =
            child.kind === K.ShorthandPropertyAssignment
              ? nodeProp(child, 'name')
              : nodeProp(child, 'initializer');
          if (value && (subPipeline || insideFacet)) {
            // A pipeline in its own right: read it the way the top-level
            // one is read, with its spreads, its pushes and its changes.
            readNested(value, found, depth);
            // Read in full just above: walking into it again here would
            // visit every level twice, and the time would double per level.
            return;
          } else if (
            value &&
            (name === '$facet' || name === '$lookup' || name === '$unionWith')
          ) {
            // The whole value of the stage held elsewhere: `$facet: facet`,
            // `$lookup: spec`. (`$unionWith: 'name'` is a collection name.)
            const held = unwrap(value);
            if (
              held.kind !== K.StringLiteral &&
              held.kind !== K.NoSubstitutionTemplateLiteral
            ) {
              stagesBehind(value, found, depth);
            }
          }
        } else if (child.kind === K.SpreadAssignment) {
          // `$facet: { ...base, rows: [...] }`: what `base` holds is part of
          // the stage. Written in place it is read as the walk goes on.
          const holder = child.parent?.parent;
          const holderName =
            holder?.kind === K.PropertyAssignment
              ? nameText(nodeProp(holder, 'name'))
              : '';
          const spread = nodeProp(child, 'expression');
          if (
            spread &&
            ['$facet', '$lookup', '$unionWith'].includes(holderName) &&
            !writtenInPlace(spread)
          ) {
            found.add(NESTED_UNREAD);
          }
        }
        stagesInside(child, found, depth);
      });
    };

    /** True for a literal, or a conditional whose arms are literals. */
    const writtenInPlace = (value: TsNode): boolean => {
      const node = unwrap(value);
      if (
        node.kind === K.ObjectLiteralExpression ||
        node.kind === K.ArrayLiteralExpression
      ) {
        return true;
      }
      if (node.kind === K.ConditionalExpression) {
        return [nodeProp(node, 'whenTrue'), nodeProp(node, 'whenFalse')]
          .filter(isNode)
          .every(writtenInPlace);
      }
      return false;
    };

    /** A pipeline inside a stage, read like the top-level one. */
    const readNested = (value: TsNode, found: Set<string>, depth: number) => {
      if (depth > MAX_FOLLOW_DEPTH) {
        found.add(NESTED_UNREAD);
        return;
      }
      const read = readPipeline(value, depth + 1);
      for (const stage of [...read.stages, ...read.nested]) {
        if (PIPELINE_STAGES.has(stage) || stage === NESTED_UNREAD) {
          found.add(stage);
        }
      }
      if (!read.complete || read.parameter) found.add(NESTED_UNREAD);
    };

    /**
     * The stages in what a name or a call stands for, one step at a time.
     * When the value cannot be read to the end (a parameter, a member of
     * `this`, a variable assigned again or handed to other code, a call the
     * scan cannot resolve), `NESTED_UNREAD` is added, and the row is then
     * `not followed`.
     */
    const stagesBehind = (value: TsNode, found: Set<string>, depth: number) => {
      const node = unwrap(value);
      // Written in place: `stagesInside` reads it as it walks on.
      if (
        node.kind === K.ArrayLiteralExpression ||
        node.kind === K.ObjectLiteralExpression
      ) {
        return;
      }
      if (depth > MAX_FOLLOW_DEPTH) {
        found.add(NESTED_UNREAD);
        return;
      }
      const targets: TsNode[] = [];
      if (node.kind === K.ConditionalExpression) {
        for (const arm of [
          nodeProp(node, 'whenTrue'),
          nodeProp(node, 'whenFalse'),
        ]) {
          if (arm) stagesBehind(arm, found, depth + 1);
        }
        return;
      }
      if (node.kind === K.Identifier) {
        const name = nameText(node);
        const declared = declarationOf(name, node);
        const variable =
          declared && 'variable' in declared ? declared : undefined;
        const initializer =
          variable && nodeProp(variable.variable, 'initializer');
        if (!variable || !initializer) {
          found.add(NESTED_UNREAD);
          return;
        }
        targets.push(initializer);
        const own = (use: TsNode): boolean => {
          const again = declarationOf(name, use);
          return (
            !!again &&
            'variable' in again &&
            again.variable === variable.variable
          );
        };
        const walkUses = (at: TsNode) => {
          if (at.kind === K.BinaryExpression) {
            const left = nodeProp(at, 'left');
            const operator = nodeProp(at, 'operatorToken')?.kind ?? -1;
            const assigns =
              operator >= K.FirstAssignment && operator <= K.LastAssignment;
            const holder = left && nodeProp(left, 'expression');
            const right = nodeProp(at, 'right');
            if (
              assigns &&
              right &&
              (left?.kind === K.ElementAccessExpression ||
                left?.kind === K.PropertyAccessExpression) &&
              holder?.kind === K.Identifier &&
              nameText(holder) === name &&
              own(holder)
            ) {
              // Members set afterwards: `facet[key] = [...]`.
              targets.push(right);
            } else if (
              assigns &&
              left &&
              mentions(left, name) &&
              ownMention(left, name, own)
            ) {
              // Assigned again, or swapped: `facet = ...`, `[a, b] = [b, a]`.
              found.add(NESTED_UNREAD);
              if (right) stagesInside(right, found, depth + 1);
            }
          }
          if (
            at.kind === K.PrefixUnaryExpression ||
            at.kind === K.PostfixUnaryExpression ||
            at.kind === K.DeleteExpression
          ) {
            // `delete facet.rows`, `facet.rows.length--`.
            const operand =
              nodeProp(at, 'operand') ?? nodeProp(at, 'expression');
            if (operand && ownMention(operand, name, own)) {
              found.add(NESTED_UNREAD);
            }
          }
          if (at.kind === K.CallExpression) {
            // A method called on it or on one of its members can change it:
            // `facet.rows.push(stage)`. Reading methods are flagged too; the
            // scan does not tell them apart.
            const callee = nodeProp(at, 'expression');
            const receiver =
              callee?.kind === K.PropertyAccessExpression
                ? nodeProp(callee, 'expression')
                : undefined;
            if (receiver && ownMention(receiver, name, own)) {
              found.add(NESTED_UNREAD);
              for (const argument of nodeList(at, 'arguments')) {
                stagesInside(argument, found, depth + 1);
              }
            }
            // Handed to other code, which may fill it: `fill(facet)`,
            // `Object.assign(facet, more)`.
            for (const argument of nodeList(at, 'arguments')) {
              const passed = unwrap(argument);
              if (
                passed.kind === K.Identifier &&
                nameText(passed) === name &&
                own(passed)
              ) {
                found.add(NESTED_UNREAD);
              }
            }
          }
          ts.forEachChild(at, walkUses);
        };
        walkUses(variable.scope);
      } else if (node.kind === K.CallExpression) {
        const functions = functionsCalled(node);
        if (!functions.length) {
          found.add(NESTED_UNREAD);
          return;
        }
        targets.push(...functions.flatMap((fn) => returnsOf(fn)));
      } else {
        // `this.sub`, `options.pipeline`, anything else.
        found.add(NESTED_UNREAD);
        return;
      }
      for (const target of targets) {
        stagesInside(target, found, depth + 1);
        const inner = unwrap(target);
        if (inner.kind === K.ObjectLiteralExpression) {
          // A stage returned whole: `{ $group: ... }`.
          const stage = stageOf(inner);
          if (PIPELINE_STAGES.has(stage)) found.add(stage);
        } else {
          stagesBehind(inner, found, depth + 1);
        }
      }
    };

    /**
     * The parts of a node where a name is a use of a variable: not the
     * member name of `x.name`, and not the key of `{ name: value }`.
     */
    const usesIn = (node: TsNode): TsNode[] => {
      if (node.kind === K.PropertyAccessExpression) {
        const holder = nodeProp(node, 'expression');
        return holder ? [holder] : [];
      }
      if (node.kind === K.PropertyAssignment) {
        const value = nodeProp(node, 'initializer');
        return value ? [value] : [];
      }
      const children: TsNode[] = [];
      ts.forEachChild(node, (child) => {
        children.push(child);
      });
      return children;
    };

    /**
     * True for the variable itself or a chain of members and elements on
     * it: `p`, `p[1]`, `p[1].$lookup.pipeline`. A call that only takes it as
     * an argument (`model.aggregate(p)`) is not rooted at it.
     */
    const rootedAt = (
      node: TsNode,
      name: string,
      own: (use: TsNode) => boolean,
    ): boolean => {
      let at: TsNode | undefined = unwrap(node);
      while (
        at &&
        (at.kind === K.PropertyAccessExpression ||
          at.kind === K.ElementAccessExpression ||
          at.kind === K.NonNullExpression)
      ) {
        at = nodeProp(at, 'expression');
        if (at) at = unwrap(at);
      }
      return (
        !!at && at.kind === K.Identifier && nameText(at) === name && own(at)
      );
    };

    /** True when a variable with this name is used somewhere in a node. */
    const mentions = (node: TsNode, name: string): boolean =>
      (node.kind === K.Identifier && nameText(node) === name) ||
      usesIn(node).some((child) => mentions(child, name));

    /** The same, for the one variable `own` recognises. */
    const ownMention = (
      node: TsNode,
      name: string,
      own: (use: TsNode) => boolean,
    ): boolean =>
      node.kind === K.Identifier && nameText(node) === name
        ? own(node)
        : usesIn(node).some((child) => ownMention(child, name, own));

    const classAround = (node: TsNode): TsNode | undefined => {
      for (let at = node.parent; at; at = at.parent) {
        if (at.kind === K.ClassDeclaration) return at;
      }
      return undefined;
    };

    /**
     * The functions a call can mean: a function or method of this file with
     * that name (for `this.name(...)`, of the same class when there is one),
     * else an exported function of another file when only one has the name.
     */
    const functionsCalled = (call: TsNode): TsNode[] => {
      const callee = nodeProp(call, 'expression');
      const name =
        callee?.kind === K.Identifier
          ? nameText(callee)
          : callee?.kind === K.PropertyAccessExpression
            ? nameText(nodeProp(callee, 'name'))
            : '';
      if (!name) return [];
      const local = localFunctions.get(name);
      if (local?.length) {
        if (callee?.kind === K.Identifier) return local;
        // `this.name(...)`: a method of the same class. A call on any other
        // object (`this.dep.name()`, `other.name()`) is not a function of
        // this file just because the name is the same.
        const receiver = callee && nodeProp(callee, 'expression');
        if (receiver?.kind !== K.ThisKeyword) return [];
        const home = classAround(call);
        return home ? local.filter((fn) => classAround(fn) === home) : local;
      }
      const exported = exportedFunctions.get(name);
      return callee?.kind === K.Identifier && exported?.length === 1
        ? exported
        : [];
    };

    type Pipeline = {
      stages: string[];
      nested: Set<string>;
      /** False when some part could not be read. */
      complete: boolean;
      /** Set when the pipeline is a parameter of the enclosing function. */
      parameter?: { fn: TsNode; index: number };
    };
    const unresolved = (): Pipeline => ({
      stages: [],
      nested: new Set(),
      complete: false,
    });

    const unwrap = (node: TsNode): TsNode => {
      let at = node;
      for (;;) {
        const inner = nodeProp(at, 'expression');
        if (
          inner &&
          (at.kind === K.ParenthesizedExpression ||
            at.kind === K.AsExpression ||
            at.kind === K.SatisfiesExpression ||
            at.kind === K.NonNullExpression ||
            at.kind === K.AwaitExpression ||
            at.kind === K.TypeAssertionExpression)
        ) {
          at = inner;
        } else {
          return at;
        }
      }
    };

    const enclosingFunction = (node: TsNode): TsNode | undefined => {
      for (let at = node.parent; at; at = at.parent) {
        if (isFunctionLike(at)) return at;
      }
      return undefined;
    };

    /** The expressions a function returns, not those of functions inside it. */
    const returnsOf = (fn: TsNode): TsNode[] => {
      const body = nodeProp(fn, 'body');
      if (!body) return [];
      if (body.kind !== K.Block) return [body];
      const found: TsNode[] = [];
      const walkReturns = (node: TsNode) => {
        if (isFunctionLike(node)) return;
        if (node.kind === K.ReturnStatement) {
          const value = nodeProp(node, 'expression');
          if (value) found.push(value);
        }
        ts.forEachChild(node, walkReturns);
      };
      ts.forEachChild(body, walkReturns);
      return found;
    };

    /**
     * The declaration of a name as seen from a node: a variable or a
     * parameter of the functions around it, innermost first, then a variable
     * at the top of the file.
     */
    const declarationOf = (
      name: string,
      from: TsNode,
    ):
      | { variable: TsNode; scope: TsNode }
      | { parameter: { fn: TsNode; index: number } }
      | undefined => {
      for (let fn = enclosingFunction(from); fn; fn = enclosingFunction(fn)) {
        const index = nodeList(fn, 'parameters').findIndex(
          (parameter) => nameText(nodeProp(parameter, 'name')) === name,
        );
        if (index >= 0) return { parameter: { fn, index } };
        let variable: TsNode | undefined;
        const walkDeclarations = (node: TsNode) => {
          if (variable || (node !== fn && isFunctionLike(node))) return;
          if (
            node.kind === K.VariableDeclaration &&
            nameText(nodeProp(node, 'name')) === name
          ) {
            variable = node;
            return;
          }
          ts.forEachChild(node, walkDeclarations);
        };
        walkDeclarations(fn);
        if (variable) return { variable, scope: fn };
      }
      for (const statement of nodeList(source, 'statements')) {
        if (statement.kind !== K.VariableStatement) continue;
        const list = nodeProp(statement, 'declarationList');
        for (const declaration of list ? nodeList(list, 'declarations') : []) {
          if (nameText(nodeProp(declaration, 'name')) === name) {
            return { variable: declaration, scope: source };
          }
        }
      }
      return undefined;
    };

    const readElements = (
      elements: TsNode[],
      depth: number,
      seen: Set<TsNode>,
    ): Pipeline => {
      const out: Pipeline = { stages: [], nested: new Set(), complete: true };
      for (const element of elements) {
        stagesInside(element, out.nested, depth);
        if (element.kind === K.SpreadElement) {
          const spread = nodeProp(element, 'expression');
          const inner = spread ? readPipeline(spread, depth + 1, seen) : null;
          if (inner) {
            out.stages.push(...inner.stages);
            for (const stage of inner.nested) out.nested.add(stage);
          }
          if (!inner?.complete) {
            out.stages.push('(spread not followed)');
            out.complete = false;
          }
        } else {
          out.stages.push(readStage(element, depth) || '(computed)');
          // A stage held in a variable or returned by a helper can hold a
          // pipeline of its own: `const join = { $lookup: { pipeline } }`.
          if (!writtenInPlace(element)) {
            stagesBehind(element, out.nested, depth);
          }
        }
      }
      return out;
    };

    /**
     * The stage name of one element: an object written there, or one step on
     * through a variable, either arm of a conditional, or a function of this
     * file that returns the stage.
     */
    const readStage = (element: TsNode, depth: number): string => {
      const node = unwrap(element);
      if (depth > MAX_FOLLOW_DEPTH) return '';
      if (node.kind === K.ObjectLiteralExpression) return stageOf(node);
      if (node.kind === K.ConditionalExpression) {
        return (
          [nodeProp(node, 'whenTrue'), nodeProp(node, 'whenFalse')]
            .filter(isNode)
            .map((arm) => readStage(arm, depth + 1))
            .find(Boolean) ?? ''
        );
      }
      if (node.kind === K.Identifier) {
        const declared = declarationOf(nameText(node), node);
        const initializer =
          declared && 'variable' in declared
            ? nodeProp(declared.variable, 'initializer')
            : undefined;
        return initializer ? readStage(initializer, depth + 1) : '';
      }
      if (node.kind === K.CallExpression) {
        for (const fn of functionsCalled(node)) {
          for (const value of returnsOf(fn)) {
            const stage = readStage(value, depth + 1);
            if (stage) {
              return stage;
            }
          }
        }
      }
      return '';
    };

    /** False for the member name of `x.name` and the key of `{ name: value }`. */
    const isUseOfVariable = (id: TsNode): boolean => {
      const parent = id.parent;
      if (!parent) return false;
      if (
        parent.kind === K.PropertyAccessExpression &&
        nodeProp(parent, 'name') === id
      ) {
        return false;
      }
      if (
        (parent.kind === K.PropertyAssignment ||
          parent.kind === K.MethodDeclaration ||
          parent.kind === K.PropertyDeclaration ||
          parent.kind === K.PropertySignature ||
          parent.kind === K.BindingElement ||
          parent.kind === K.Parameter ||
          parent.kind === K.VariableDeclaration) &&
        nodeProp(parent, 'name') === id
      ) {
        return false;
      }
      return true;
    };

    /**
     * The functions of this file that run a pipeline they are given, by name:
     * which parameter it is, and whether the function only runs it. One that
     * also changes it (`p.push(...)` before `.aggregate(p)`) is not `plain`,
     * and neither its row nor its callers' rows can be trusted.
     */
    type Runner = { fn: TsNode; index: number; plain: boolean };
    let runnerCache: Map<string, Runner> | undefined;
    const runnerInfo = (): Map<string, Runner> => {
      if (runnerCache) return runnerCache;
      const found = new Map<string, Runner>();
      runnerCache = found;
      const walkRunners = (at: TsNode) => {
        if (at.kind === K.CallExpression) {
          const callee = nodeProp(at, 'expression');
          const first = nodeList(at, 'arguments')[0];
          const passed = first ? unwrap(first) : undefined;
          if (
            callee?.kind === K.PropertyAccessExpression &&
            nameText(nodeProp(callee, 'name')) === 'aggregate' &&
            passed?.kind === K.Identifier
          ) {
            const parameter = nameText(passed);
            const declared = declarationOf(parameter, passed);
            if (declared && 'parameter' in declared) {
              const fn = declared.parameter.fn;
              const holder = fn.parent;
              const name =
                nameText(nodeProp(fn, 'name')) ||
                (holder?.kind === K.VariableDeclaration ||
                holder?.kind === K.PropertyDeclaration
                  ? nameText(nodeProp(holder, 'name'))
                  : '');
              if (name && !found.has(name)) {
                // Plain: every use of the parameter is the argument of an
                // `.aggregate(` call, and it has no default value.
                let plain = !nodeProp(
                  nodeList(fn, 'parameters')[declared.parameter.index],
                  'initializer',
                );
                const walkParameter = (use: TsNode) => {
                  if (
                    use.kind === K.Identifier &&
                    nameText(use) === parameter &&
                    isUseOfVariable(use)
                  ) {
                    const again = declarationOf(parameter, use);
                    if (
                      again &&
                      'parameter' in again &&
                      again.parameter.fn === fn
                    ) {
                      let top = use;
                      while (
                        top.parent?.kind === K.ParenthesizedExpression ||
                        top.parent?.kind === K.AsExpression ||
                        top.parent?.kind === K.NonNullExpression
                      ) {
                        top = top.parent;
                      }
                      const call = top.parent;
                      const called = call && nodeProp(call, 'expression');
                      if (!(
                        call?.kind === K.CallExpression &&
                        nodeList(call, 'arguments')[0] === top &&
                        called?.kind === K.PropertyAccessExpression &&
                        nameText(nodeProp(called, 'name')) === 'aggregate'
                      )) {
                        plain = false;
                      }
                    }
                  }
                  ts.forEachChild(use, walkParameter);
                };
                const body = nodeProp(fn, 'body');
                if (body) walkParameter(body);
                found.set(name, { fn, index: declared.parameter.index, plain });
              }
            }
          }
        }
        ts.forEachChild(at, walkRunners);
      };
      walkRunners(source);
      return found;
    };

    /** The runner a call is made to: `run(...)` or `this.run(...)`, else ''. */
    const calledRunner = (call: TsNode): string => {
      const callee = nodeProp(call, 'expression');
      const receiver = callee && nodeProp(callee, 'expression');
      const name =
        callee?.kind === K.Identifier
          ? nameText(callee)
          : callee?.kind === K.PropertyAccessExpression &&
              receiver?.kind === K.ThisKeyword
            ? nameText(nodeProp(callee, 'name'))
            : '';
      return runnerInfo().has(name) ? name : '';
    };

    /** True for `.aggregate(...)` and for a call to a runner of this file. */
    const runsPipelines = (call: TsNode): boolean => {
      const callee = nodeProp(call, 'expression');
      return (
        (callee?.kind === K.PropertyAccessExpression &&
          nameText(nodeProp(callee, 'name')) === 'aggregate') ||
        calledRunner(call) !== ''
      );
    };

    /**
     * True for a use of a pipeline variable that the scan reads or that
     * cannot change it: handed to `.aggregate(` or to a function of this file
     * that runs it, spread into an array, returned, set as a value in an
     * object, `push`/`unshift`/`concat`/`slice` called on it, its `length`
     * read, or one element read. An assignment to it is judged elsewhere.
     */
    const understoodUse = (id: TsNode, scope: TsNode): boolean => {
      let top = id;
      let throughConditional = false;
      for (
        let up = top.parent;
        up &&
        (up.kind === K.ParenthesizedExpression ||
          up.kind === K.AsExpression ||
          up.kind === K.SatisfiesExpression ||
          up.kind === K.NonNullExpression ||
          up.kind === K.AwaitExpression ||
          up.kind === K.TypeAssertionExpression ||
          up.kind === K.ConditionalExpression);
        up = top.parent
      ) {
        if (up.kind === K.ConditionalExpression) throughConditional = true;
        top = up;
      }
      const parent = top.parent;
      if (!parent) return false;
      // An arm of a conditional is understood only where the conditional is
      // handed over whole: `(c ? p : q).push(...)` is not read.
      const handedOver =
        parent.kind === K.CallExpression &&
        nodeList(parent, 'arguments').includes(top);
      if (throughConditional && !handedOver) return false;
      const asValue =
        parent.kind === K.ShorthandPropertyAssignment ||
        (parent.kind === K.PropertyAssignment &&
          nodeProp(parent, 'initializer') === top);
      if (asValue) {
        // A value in an object is read where the object is part of a
        // pipeline (a join's `pipeline`, a `$facet` or one of its members),
        // or is itself handed to `.aggregate(` or to a runner. An object
        // kept elsewhere can be changed through that object.
        const key = nameText(nodeProp(parent, 'name'));
        const object = parent.parent;
        const holder = object?.parent;
        const holderName =
          holder?.kind === K.PropertyAssignment
            ? nameText(nodeProp(holder, 'name'))
            : '';
        if (
          key === '$facet' ||
          holderName === '$facet' ||
          (key === 'pipeline' &&
            (holderName === '$lookup' || holderName === '$unionWith'))
        ) {
          return true;
        }
        return (
          holder?.kind === K.CallExpression &&
          nodeList(holder, 'arguments').includes(object as TsNode) &&
          runsPipelines(holder)
        );
      }
      // Returned by the function that builds it. A `return p` in a function
      // nested inside that one is a getter: what is done with the result is
      // not seen.
      const returned =
        parent.kind === K.ReturnStatement ||
        (parent.kind === K.ArrowFunction && nodeProp(parent, 'body') === top);
      if (returned) return enclosingFunction(id) === scope;
      if (parent.kind === K.BinaryExpression) {
        // The left side of an assignment is judged by the change walk.
        return nodeProp(parent, 'left') === top;
      }
      if (parent.kind === K.SpreadElement) {
        const holder = parent.parent;
        if (holder?.kind === K.ArrayLiteralExpression) return true;
        const callee = holder && nodeProp(holder, 'expression');
        return (
          holder?.kind === K.CallExpression &&
          callee?.kind === K.PropertyAccessExpression &&
          ['push', 'unshift', 'concat'].includes(
            nameText(nodeProp(callee, 'name')),
          )
        );
      }
      if (
        parent.kind === K.CallExpression &&
        nodeList(parent, 'arguments').includes(top)
      ) {
        const callee = nodeProp(parent, 'expression');
        const called =
          callee?.kind === K.PropertyAccessExpression
            ? nameText(nodeProp(callee, 'name'))
            : '';
        if (called === 'concat') return true;
        return (
          runsPipelines(parent) &&
          (called === 'aggregate' ||
            nodeList(parent, 'arguments')[
              runnerInfo().get(calledRunner(parent))?.index ?? -1
            ] === top)
        );
      }
      if (
        parent.kind === K.PropertyAccessExpression &&
        nodeProp(parent, 'expression') === top
      ) {
        const member = nameText(nodeProp(parent, 'name'));
        const outer = parent.parent;
        const isCall =
          outer?.kind === K.CallExpression &&
          nodeProp(outer, 'expression') === parent;
        return isCall
          ? ['push', 'unshift', 'concat', 'slice'].includes(member)
          : member === 'length';
      }
      if (
        parent.kind === K.ElementAccessExpression &&
        nodeProp(parent, 'expression') === top
      ) {
        // One element read. A chain that goes on from it is not understood;
        // an assignment to it is judged by the change walk.
        const outer = parent.parent;
        if (
          outer?.kind === K.BinaryExpression &&
          nodeProp(outer, 'left') === parent
        ) {
          return true;
        }
        return !(
          (outer?.kind === K.PropertyAccessExpression ||
            outer?.kind === K.ElementAccessExpression ||
            outer?.kind === K.CallExpression) &&
          nodeProp(outer, 'expression') === parent
        );
      }
      return false;
    };

    /** Reads a pipeline expression, following it to where it is built. */
    const readPipeline = (
      expression: TsNode,
      depth = 0,
      seen = new Set<TsNode>(),
    ): Pipeline => {
      const node = unwrap(expression);
      if (depth > MAX_FOLLOW_DEPTH || seen.has(node)) return unresolved();
      seen.add(node);

      if (node.kind === K.ArrayLiteralExpression) {
        return readElements(nodeList(node, 'elements'), depth, seen);
      }

      if (node.kind === K.ConditionalExpression) {
        // Either arm can run: the first that reads gives the order, and the
        // stages of the other are kept as seen.
        const arms = [nodeProp(node, 'whenTrue'), nodeProp(node, 'whenFalse')]
          .filter(isNode)
          .map((arm) => readPipeline(arm, depth + 1, seen));
        const first = arms.find((arm) => arm.stages.length) ?? arms[0];
        if (!first) return unresolved();
        const out: Pipeline = {
          stages: [...first.stages],
          nested: new Set(first.nested),
          complete: arms.every((arm) => arm.complete),
        };
        for (const arm of arms) {
          for (const stage of [...arm.stages, ...arm.nested]) {
            if (PIPELINE_STAGES.has(stage)) out.nested.add(stage);
          }
        }
        return out;
      }

      if (node.kind === K.Identifier) {
        const name = nameText(node);
        const declared = declarationOf(name, node);
        if (!declared) return unresolved();
        if ('parameter' in declared) {
          return { ...unresolved(), parameter: declared.parameter };
        }
        const initializer = nodeProp(declared.variable, 'initializer');
        const out = initializer
          ? readPipeline(initializer, depth + 1, seen)
          : { stages: [], nested: new Set<string>(), complete: true };
        const built: Pipeline = {
          stages: [...out.stages],
          nested: new Set(out.nested),
          complete: out.complete,
        };
        // The same name in another function can be another variable.
        const sameVariable = (use: TsNode): boolean => {
          const found = declarationOf(name, use);
          return (
            !!found &&
            'variable' in found &&
            found.variable === declared.variable
          );
        };
        // What is pushed onto the variable afterwards, in source order. A
        // variable that is assigned again, or changed in a way this scan
        // does not read, is not followed to the end.
        const walkPushes = (at: TsNode) => {
          if (
            at.kind === K.PrefixUnaryExpression ||
            at.kind === K.PostfixUnaryExpression ||
            at.kind === K.DeleteExpression
          ) {
            // `p.length--`, `delete p[0]`.
            const operand =
              nodeProp(at, 'operand') ?? nodeProp(at, 'expression');
            if (operand && ownMention(operand, name, sameVariable)) {
              built.complete = false;
            }
          }
          if (at.kind === K.BinaryExpression) {
            const left = nodeProp(at, 'left');
            const operator = nodeProp(at, 'operatorToken')?.kind ?? -1;
            // `p = ...`, `p[0] = ...`, `p.length = 0`, `[p, q] = [q, p]`.
            if (
              left &&
              operator >= K.FirstAssignment &&
              operator <= K.LastAssignment &&
              ownMention(left, name, sameVariable)
            ) {
              built.complete = false;
              const right = nodeProp(at, 'right');
              if (right) stagesInside(right, built.nested, depth);
            }
          }
          if (at.kind === K.CallExpression) {
            const callee = nodeProp(at, 'expression');
            const receiver = callee && nodeProp(callee, 'expression');
            const called =
              callee?.kind === K.PropertyAccessExpression &&
              receiver?.kind === K.Identifier &&
              nameText(receiver) === name &&
              sameVariable(receiver)
                ? nameText(nodeProp(callee, 'name'))
                : '';
            // A method called on an element or a member of the pipeline
            // (`p[1].$lookup.pipeline.push(...)`), a callback run over it
            // (`p.forEach(...)`), or an element handed to other code
            // (`Object.assign(p[0], ...)`) can change it out of sight.
            const onElement =
              !!receiver &&
              receiver.kind !== K.Identifier &&
              rootedAt(receiver, name, sameVariable);
            const elementPassed = nodeList(at, 'arguments').some(
              (argument) =>
                unwrap(argument).kind !== K.Identifier &&
                rootedAt(unwrap(argument), name, sameVariable),
            );
            if (
              ARRAY_CHANGERS.has(called) ||
              called === 'forEach' ||
              onElement ||
              elementPassed
            ) {
              built.complete = false;
              for (const argument of nodeList(at, 'arguments')) {
                stagesInside(argument, built.nested, depth);
              }
            }
            if (called === 'push' || called === 'unshift') {
              const pushed = readElements(
                nodeList(at, 'arguments'),
                depth,
                seen,
              );
              built.stages.push(...pushed.stages);
              for (const stage of pushed.nested) built.nested.add(stage);
              built.complete &&= pushed.complete;
            }
          }
          ts.forEachChild(at, walkPushes);
        };
        walkPushes(declared.scope);
        // Every other use of the variable must be one the scan understands.
        // Anything else (an alias, a loop over it, a helper it is handed to,
        // a method the scan does not read) can change it out of sight.
        const declaredName = nodeProp(declared.variable, 'name');
        // Two variables of one name in one function (in two blocks) are not
        // told apart: neither is followed.
        let sameName = 0;
        const walkDeclarations = (at: TsNode) => {
          if (at !== declared.scope && isFunctionLike(at)) return;
          if (
            at.kind === K.VariableDeclaration &&
            nameText(nodeProp(at, 'name')) === name
          ) {
            sameName += 1;
          }
          ts.forEachChild(at, walkDeclarations);
        };
        walkDeclarations(declared.scope);
        if (sameName > 1) built.complete = false;
        const walkUses = (at: TsNode) => {
          if (
            at.kind === K.Identifier &&
            at !== declaredName &&
            at !== node &&
            nameText(at) === name &&
            isUseOfVariable(at) &&
            sameVariable(at) &&
            !understoodUse(at, declared.scope)
          ) {
            built.complete = false;
          }
          ts.forEachChild(at, walkUses);
        };
        walkUses(declared.scope);
        return built;
      }

      if (node.kind === K.CallExpression) {
        const callee = nodeProp(node, 'expression');
        const method =
          callee?.kind === K.PropertyAccessExpression
            ? nameText(nodeProp(callee, 'name'))
            : '';
        const receiver = callee && nodeProp(callee, 'expression');
        // `[...].concat(more)`, `stages.filter(Boolean)`, `stages.slice()`.
        if (receiver && ['concat', 'filter', 'slice'].includes(method)) {
          const base = readPipeline(receiver, depth + 1, seen);
          if (base.complete || base.stages.length) {
            if (method !== 'concat') return base;
            const more = readElements(nodeList(node, 'arguments'), depth, seen);
            const flat = nodeList(node, 'arguments').flatMap((argument) =>
              argument.kind === K.ObjectLiteralExpression
                ? [stageOf(argument) || '(computed)']
                : readPipeline(argument, depth + 1, new Set(seen)).stages,
            );
            return {
              stages: [...base.stages, ...flat],
              nested: new Set([...base.nested, ...more.nested]),
              complete: base.complete,
            };
          }
        }
        // A function or method that returns the pipeline.
        const name =
          callee?.kind === K.Identifier
            ? nameText(callee)
            : callee?.kind === K.PropertyAccessExpression
              ? method
              : '';
        const candidates = functionsCalled(node);
        if (!name || !candidates.length) {
          const out = unresolved();
          stagesInside(node, out.nested, depth);
          return out;
        }
        const results = candidates
          .flatMap((fn) => returnsOf(fn))
          .map((value) => readPipeline(value, depth + 1, seen));
        const first = results.find((result) => result.stages.length);
        if (!first) return unresolved();
        const out: Pipeline = {
          stages: [...first.stages],
          nested: new Set(first.nested),
          complete: results.every((result) => result.complete),
        };
        for (const result of results) {
          for (const stage of [...result.stages, ...result.nested]) {
            if (PIPELINE_STAGES.has(stage)) out.nested.add(stage);
          }
        }
        // Stages written in the arguments (a `$match` handed to a builder).
        for (const argument of nodeList(node, 'arguments')) {
          stagesInside(argument, out.nested, depth);
        }
        return out;
      }

      const out = unresolved();
      stagesInside(node, out.nested, depth);
      return out;
    };

    const pushAggregation = (
      node: TsNode,
      pipeline: TsNode | undefined,
      through?: string,
    ): Pipeline | undefined => {
      const enclosing = enclosingOf(node);
      const inCall =
        !!pipeline && unwrap(pipeline).kind === K.ArrayLiteralExpression;
      const read = pipeline ? readPipeline(pipeline) : unresolved();
      const nested = new Set(read.nested);
      for (const argument of nodeList(node, 'arguments')) {
        stagesInside(argument, nested);
      }
      aggregations.push({
        file,
        enclosing,
        ordinal: nextOrdinal('aggregation', file, enclosing),
        stages: read.stages,
        nestedStages: [...nested]
          .filter((stage) => !read.stages.includes(stage))
          .sort(),
        pipeline: read.parameter
          ? 'passed in'
          : !read.complete || nested.has(NESTED_UNREAD)
            ? 'not followed'
            : inCall
              ? 'in call'
              : 'followed',
        ...(through ? { through } : {}),
      });
      return read;
    };

    /** Functions of this file that run a pipeline they are given. */
    const runners: {
      name: string;
      fn: TsNode;
      index: number;
      plain: boolean;
    }[] = [];

    const visit = (node: TsNode) => {
      if (node.kind === K.CallExpression) {
        const callee = nodeProp(node, 'expression');
        const args = nodeList(node, 'arguments');
        if (callee?.kind === K.PropertyAccessExpression) {
          const method = nameText(nodeProp(callee, 'name'));
          const receiver = nodeProp(callee, 'expression');
          if (method === 'aggregate') {
            const read = pushAggregation(node, args[0]);
            if (read?.parameter) {
              const fn = read.parameter.fn;
              const holder = fn.parent;
              const name =
                nameText(nodeProp(fn, 'name')) ||
                (holder?.kind === K.VariableDeclaration ||
                holder?.kind === K.PropertyDeclaration
                  ? nameText(nodeProp(holder, 'name'))
                  : '');
              const plain = runnerInfo().get(name)?.plain ?? false;
              // A runner that also changes what it is given: its row cannot
              // say `passed in` as if the callers' rows told the whole story.
              const row = aggregations[aggregations.length - 1];
              if (!plain && row) row.pipeline = 'not followed';
              if (name && !runners.some((runner) => runner.fn === fn)) {
                runners.push({ name, fn, index: read.parameter.index, plain });
              }
            }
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

      // `{ upsert }`, `{ expireAfterSeconds }`: the short form names the
      // option as surely as the long one.
      const shorthand = node.kind === K.ShorthandPropertyAssignment;
      if (node.kind === K.PropertyAssignment || shorthand) {
        const name = nameText(nodeProp(node, 'name'));
        const initializer = shorthand
          ? nodeProp(node, 'name')
          : nodeProp(node, 'initializer');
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
          // A partial index expires only the rows its filter matches.
          const partial = (options ? nodeList(options, 'properties') : []).find(
            (property) =>
              nameText(nodeProp(property, 'name')) ===
              'partialFilterExpression',
          );
          const partialValue =
            partial &&
            (nodeProp(partial, 'initializer') ?? nodeProp(partial, 'name'));
          expiryIndexes.push({
            file,
            enclosing,
            ordinal: nextOrdinal('expiry-index', file, enclosing),
            on,
            fields,
            time,
            resolvedTime: constants.get(time) ?? time,
            partialFilter: partialValue
              ? partialValue.getText().replace(/\s+/g, ' ')
              : '',
          });
        }
        if (name === '$regex' || name === '$regexMatch') {
          count('pattern-match', file, node);
        }
        if (name === 'collation') count('collation', file, node);
        if (name === '$inc') count('increment', file, node);
        if (name === '$setOnInsert') count('upsert', file, node);
        // `upsert: true`, and an upsert decided at run time (`upsert: !row`,
        // `{ upsert }`). Only the literal `false` is not one.
        if (name === 'upsert' && initializer?.getText() !== 'false') {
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
        /(^|\.)(Schema)?Types$/.test(
          nodeProp(node, 'expression')?.getText() ?? '',
        )
      ) {
        count('free-form-field', file, node);
      }

      ts.forEachChild(node, visit);
    };
    visit(source);

    // Each call, in this file, to a function that runs the pipeline it is
    // given is an aggregation of its own, with the stages the caller passes.
    if (runners.length) {
      const visitCallers = (node: TsNode) => {
        if (node.kind === K.CallExpression) {
          const callee = nodeProp(node, 'expression');
          const name =
            callee?.kind === K.Identifier
              ? nameText(callee)
              : callee?.kind === K.PropertyAccessExpression
                ? nameText(nodeProp(callee, 'name'))
                : '';
          // `this.run(...)` or `run(...)`: a call on another object with the
          // same method name is not a call to this function.
          const receiver = callee && nodeProp(callee, 'expression');
          const own =
            callee?.kind === K.Identifier || receiver?.kind === K.ThisKeyword;
          const runner = own
            ? runners.find((candidate) => candidate.name === name)
            : undefined;
          if (runner && name !== 'aggregate') {
            pushAggregation(
              node,
              nodeList(node, 'arguments')[runner.index],
              runner.name,
            );
            const row = aggregations[aggregations.length - 1];
            if (!runner.plain && row) row.pipeline = 'not followed';
          }
        }
        ts.forEachChild(node, visitCallers);
      };
      visitCallers(source);
    }
  }

  const countedUses = [...counted.values()].sort(
    (a, b) =>
      byCodeUnit(a.kind, b.kind) ||
      byCodeUnit(a.file, b.file) ||
      byCodeUnit(a.enclosing, b.enclosing),
  );
  return {
    definitions: DEFINITIONS,
    counts: countMongoFeatures({
      aggregations,
      rawDriverCalls,
      expiryIndexes,
      countedUses,
    }),
    aggregations,
    rawDriverCalls,
    expiryIndexes,
    countedUses,
  };
}

/** The whole-API counts, computed from the four lists and nothing else, so the rows can rebuild them. */
export function countMongoFeatures(
  lists: Pick<
    MongoFeatureInventory,
    'aggregations' | 'rawDriverCalls' | 'expiryIndexes' | 'countedUses'
  >,
): MongoFeatureInventory['counts'] {
  const { aggregations, rawDriverCalls, expiryIndexes, countedUses } = lists;
  const total = (kind: CountedKind) =>
    countedUses
      .filter((use) => use.kind === kind)
      .reduce((sum, use) => sum + use.count, 0);
  return {
    aggregation: aggregations.length,
    'aggregation with $lookup': aggregations.filter((site) =>
      [...site.stages, ...site.nestedStages].includes('$lookup'),
    ).length,
    'aggregation with $facet': aggregations.filter((site) =>
      [...site.stages, ...site.nestedStages].includes('$facet'),
    ).length,
    'aggregation with $unionWith': aggregations.filter((site) =>
      [...site.stages, ...site.nestedStages].includes('$unionWith'),
    ).length,
    'aggregation built outside the call': aggregations.filter(
      (site) => site.pipeline !== 'in call',
    ).length,
    'aggregation the scan could not follow': aggregations.filter(
      (site) => site.pipeline === 'not followed',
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
  };
}

/**
 * How many steps a pipeline is followed. A variable, a spread, a builder, a
 * conditional and each level of a pipeline inside a stage are one step each.
 * The deepest pipeline in the API needs fewer than 20; the limit is what
 * stops a builder that calls itself.
 */
const MAX_FOLLOW_DEPTH = 40;

/**
 * Put among the nested stages when a `$facet`, or the pipeline of a join or
 * a union, could not be read to the end.
 */
const NESTED_UNREAD = '(nested pipeline not followed)';

/** Array methods that change a pipeline in a way the scan does not read. */
const ARRAY_CHANGERS = new Set([
  'copyWithin',
  'fill',
  'pop',
  'reverse',
  'shift',
  'sort',
  'splice',
]);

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

export function escapeMarkdownTableCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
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
  const cell = escapeMarkdownTableCell;
  const lines = [
    '# MongoDB-only features in the API',
    '',
    'Generated by `npm run audit:mongo-feature-inventory -w gogocash-api` (#6362). Do not edit by hand. The page is written only with `-- --totals` (by whoever ends a merge batch), and no test compares it with a fresh scan, so it can be behind the code. Every row is in `mongo-feature-inventory.rows.jsonl`, one row per source file, and that file is checked by a test. The rule for each kind is in [mongo-feature-rules.md](mongo-feature-rules.md).',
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
      [
        'File',
        'Declared on',
        'Field',
        'Time',
        'Time, constant followed',
        'Only rows that match',
      ],
      inventory.expiryIndexes.map((site) => [
        site.file,
        site.on ? `\`${site.on}\`` : `in \`${site.enclosing}\``,
        site.fields.join(', ') || 'not written beside the option',
        `\`${cell(site.time)}\``,
        site.resolvedTime === site.time ? '' : `\`${cell(site.resolvedTime)}\``,
        site.partialFilter ? `\`${cell(site.partialFilter)}\`` : '',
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
