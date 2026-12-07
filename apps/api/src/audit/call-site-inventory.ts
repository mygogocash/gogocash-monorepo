import { readFileSync } from 'node:fs';
import path from 'node:path';

import { serializeRows } from './inventory-rows';
import {
  byCodeUnit,
  escapeMarkdownTableCell,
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
 * file shows to be a model:
 *
 * - a member of `this` that a constructor parameter or a property injects with
 *   `@InjectModel(`;
 * - a name (a parameter, a variable, a property of a class, interface or
 *   object type, so also `deps.offerModel` and `{ offerModel }: Deps`) that the
 *   file types with `Model<...>`, alone or inside a wrapper such as
 *   `Pick<Model<X>, 'find'>`, or through a type alias that holds one;
 * - a variable set from such a name, or from a choice between two of them;
 * - a naming rule, for a name the file gives no type: a final name that ends in
 *   `Model` (`deps.conversionModel`, a parameter `offerModel` whose type is a
 *   hand-written shape or an import). A name the file types as a class, as a
 *   shape with none of the model methods, or by `new`, is not counted.
 *
 * Matching is by the final name, not by the object it hangs on, so one name
 * typed as a model anywhere in a file is a model everywhere in that file.
 * `site.admittedBy` says which rule admitted a call. No type check is run, so
 * a model reached in another way (`this.connection.model(...)`, a model
 * returned by a helper) is not counted, and neither is a hand-written shape
 * whose name does not end in `Model` (`reader`, `models.users`). Raw driver
 * calls and aggregations are counted by the scan of #6362 and reused here, not
 * counted twice.
 *
 * Rows carry no line number in the committed list: an unrelated edit above a
 * site would make it stale. A site is named by its file, its enclosing
 * function, its method and its place among the same method in that function.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');

/** Written only by `--totals`. The guard spec checks the shards, not this file. */
export const CALL_SITE_ROWS_PATH = path.join(
  REPO_ROOT,
  'docs/migration/call-sites.rows.jsonl',
);
/** Written only by `--totals`, never checked on a pull request (#6667). */
export const CALL_SITE_TOTALS_JSON_PATH = path.join(
  REPO_ROOT,
  'docs/migration/call-sites.totals.json',
);
export const CALL_SITE_INVENTORY_MARKDOWN_PATH = path.join(
  REPO_ROOT,
  'docs/migration/call-sites.md',
);
/** One JSON file per source file that has at least one model call. */
export const CALL_SITE_SHARDS_DIR = path.join(
  REPO_ROOT,
  'docs/migration/call-sites',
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

/** A written type that holds a Mongoose model: `Model<X>`, `Pick<Model<X>, 'find'>`, `Model<X> | null`. */
const HOLDS_MODEL = /\bModel</;
/** A member called like a model method, in a hand-written shape. */
const HAS_MODEL_METHOD = new RegExp(
  `\\b(?:${[...MODEL_METHODS].join('|')})\\s*[?(<:]`,
);
/** The model a written type names: `Model<Offer>` and `Pick<Model<Offer>, 'find'>` are `Offer`. */
function typeLabel(type: string): string | undefined {
  return /\bModel<\s*([A-Za-z_$][\w$]*)/.exec(type)?.[1];
}
/** Names that are models by habit: `offerModel`, `conversionModel`. */
const MODEL_NAME = /Model$/;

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
  /**
   * How the receiver was shown to be a model: `typed` (an injected member, or
   * a name the file types as `Model<...>`) or `name` (no type in the file, the
   * name ends in `Model`). Not written to the committed list.
   */
  admittedBy: 'typed' | 'name';
  /**
   * The model the call is on, for the per-module table (#6529): the type the
   * file shows (`Model<Offer>`, `@InjectModel(Offer.name)`) where there is one,
   * the receiver's final name otherwise. Two names can be one model.
   */
  model: string;
  /** For the evidence table only. It is not written to the committed list. */
  line: number;
};

export type SampleSite = Omit<CallSite, 'line' | 'admittedBy' | 'model'>;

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
    'A call expression to a Mongoose model method (find, findOne, create and the rest of the list in `call-site-inventory.ts`) on a receiver that the file shows to be a model: `this.<name>` injected with `@InjectModel(`; a name (a parameter, variable, class property, or member of an interface or object type, so `deps.offerModel` too) typed `Model<...>` or a wrapper that holds one such as `Pick<Model<...>, ...>`; a variable set from such a name; or, when the file gives the name no type, a final name that ends in `Model`. A call split over lines is one call. A chained `.lean()` or `.sort()` is not a second call.',
  'model calls that pass a session':
    'A model call whose arguments, or whose query chain (`.session(...)`), name a session: an identifier called `session` or ending in `Session`, a call to `mongoSessionOf(...)` (the session of a transaction token, #6551), or a local name whose initializer is that call itself (after parentheses, `await`, `as` and `!`), inside the block that declares it; a name set from a call that only contains one, or an object that holds one, is not a session. A query kept in a variable counts when `<variable>.session(mongoSessionOf(...))` is called on it in the same function; `<variable>.session(session)` on a kept query is not counted, as before: it under-counts by 35 calls at the head of #6551 (501 would pass a session instead of 466, of 2695 model calls). Not followed either: `mongoSessionOf` under an import alias, a wrapper function that returns it, a session handed to another function under a name that does not end in `Session`. A transaction token that is only in scope or passed to a port method is not a session: the model call of a port method is in its adapter file, where it is counted. This is the best proxy for "inside a transaction" that a scan without types can give. A call made inside a transaction that forgets to pass the session is not found, and a session passed to a call outside any transaction is.',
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

  /** The expression inside parentheses, `!` and `as`. */
  const unwrap = (node: TsNode | undefined): TsNode | undefined => {
    let at = node;
    while (
      at &&
      (at.kind === K.ParenthesizedExpression ||
        at.kind === K.NonNullExpression ||
        at.kind === K.AsExpression)
    ) {
      at = nodeProp(at, 'expression');
    }
    return at;
  };

  /** A call to `mongoSessionOf(...)`, bare or on a namespace. */
  const callsMongoSessionOf = (call: TsNode): boolean => {
    const callee = nodeProp(call, 'expression');
    return (
      (callee?.kind === K.Identifier
        ? callee.getText()
        : nameText(callee && nodeProp(callee, 'name'))) === 'mongoSessionOf'
    );
  };
  /**
   * Whether an expression IS a call to `mongoSessionOf(...)`, after
   * parentheses, `await`, `as` casts and `!`. A call that only contains one
   * (`appendRequired(row, mongoSessionOf(tx))`) is not.
   */
  const isMongoSessionOf = (node: TsNode | undefined): boolean => {
    let at = node;
    while (
      at &&
      (at.kind === K.ParenthesizedExpression ||
        at.kind === K.NonNullExpression ||
        at.kind === K.AsExpression ||
        at.kind === K.AwaitExpression)
    ) {
      at = nodeProp(at, 'expression');
    }
    return at?.kind === K.CallExpression && callsMongoSessionOf(at);
  };
  /** The block, function body or file a declaration is visible in. */
  const scopeOf = (declaration: TsNode): TsNode => {
    let at: TsNode | undefined = declaration.parent;
    while (
      at?.parent &&
      at.kind !== K.Block &&
      at.kind !== K.SourceFile &&
      at.kind !== K.ModuleBlock &&
      at.kind !== K.CaseClause &&
      at.kind !== K.DefaultClause
    ) {
      at = at.parent;
    }
    return at ?? declaration;
  };
  const within = (inner: TsNode, outer: TsNode): boolean => {
    const range = (n: TsNode) => n as unknown as { pos: number; end: number };
    return (
      range(outer).pos <= range(inner).pos &&
      range(inner).end <= range(outer).end
    );
  };

  /** The variable a query chain is kept in, and the function around it. */
  const queryVariableOf = (
    call: TsNode,
  ): { name: string; scope: TsNode } | undefined => {
    let at: TsNode | undefined = call;
    while (
      at.parent &&
      (at.parent.kind === K.ParenthesizedExpression ||
        at.parent.kind === K.AsExpression ||
        at.parent.kind === K.NonNullExpression ||
        (at.parent.kind === K.PropertyAccessExpression &&
          at.parent.parent?.kind === K.CallExpression))
    ) {
      at =
        at.parent.kind === K.PropertyAccessExpression
          ? at.parent.parent
          : at.parent;
    }
    const declared = at.parent;
    if (declared?.kind !== K.VariableDeclaration) return undefined;
    let scope: TsNode | undefined = declared.parent;
    while (
      scope &&
      scope.kind !== K.MethodDeclaration &&
      scope.kind !== K.FunctionDeclaration &&
      scope.kind !== K.ArrowFunction &&
      scope.kind !== K.FunctionExpression
    ) {
      scope = scope.parent;
    }
    const name = nameText(nodeProp(declared, 'name'));
    return name && scope ? { name, scope } : undefined;
  };
  /** Whether `<name>.session(<session>)` is called anywhere in a function. */
  const sessionSetOn = (
    name: string,
    scope: TsNode,
    names: (node: TsNode) => boolean,
  ): boolean => {
    let found = false;
    const visit = (at: TsNode): void => {
      if (found) return;
      if (at.kind === K.CallExpression) {
        const callee = nodeProp(at, 'expression');
        if (
          callee?.kind === K.PropertyAccessExpression &&
          nameText(nodeProp(callee, 'name')) === 'session' &&
          nodeProp(callee, 'expression')?.getText() === name &&
          nodeList(at, 'arguments').some(names)
        ) {
          found = true;
          return;
        }
      }
      ts.forEachChild(at, visit);
    };
    visit(scope);
    return found;
  };

  for (const { file, text } of inputs) {
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const thisModels = new Map<string, string>();
    const typedModels = new Map<string, string>();
    const otherTyped = new Set<string>();
    const modelAliases = new Map<string, string>();
    const localTypes = new Map<string, { isClass: boolean; text: string }>();
    const derivedFrom: { name: string; init: TsNode }[] = [];
    const typedDeclarations: { name: string; type: string; isNew: boolean }[] =
      [];
    const calls: TsNode[] = [];
    let injectedHere = 0;
    /**
     * Local names set from `mongoSessionOf(...)` (#6551), each with the block
     * that declares it. A name is a session only when its initializer is that
     * call itself, and only inside that block: the same name as a parameter or
     * variable elsewhere is not. A name handed on as a parameter of another
     * function is not followed.
     */
    const tokenSessions: { name: string; scope: TsNode }[] = [];
    const isTokenSessionName = (at: TsNode): boolean =>
      at.kind === K.Identifier &&
      tokenSessions.some((t) => t.name === at.getText() && within(at, t.scope));

    /**
     * Whether a subtree names a session: an identifier called `session` or
     * ending in `Session`, a call to `mongoSessionOf(...)` (the session of a
     * transaction token) or a local name set from one. A token that is merely
     * in scope, or passed as a plain value, is not a session.
     */
    const namesSession = (node: TsNode): boolean => {
      let found = false;
      const visit = (at: TsNode): void => {
        if (found) return;
        if (
          at.kind === K.Identifier &&
          (/^(session|\w*Session)$/.test(at.getText()) ||
            isTokenSessionName(at))
        ) {
          found = true;
          return;
        }
        if (at.kind === K.CallExpression && callsMongoSessionOf(at)) {
          found = true;
          return;
        }
        ts.forEachChild(at, visit);
      };

      visit(node);
      return found;
    };

    /** Only the session of a transaction token: `mongoSessionOf(...)` or a name set from it. */
    const namesTokenSession = (node: TsNode): boolean => {
      let found = false;
      const visit = (at: TsNode): void => {
        if (found) return;
        if (
          isTokenSessionName(at) ||
          (at.kind === K.CallExpression && callsMongoSessionOf(at))
        ) {
          found = true;
          return;
        }
        ts.forEachChild(at, visit);
      };
      visit(node);
      return found;
    };

    const injectModelOf = (decorator: TsNode): TsNode | undefined => {
      const expr = nodeProp(decorator, 'expression');
      const callee = expr && nodeProp(expr, 'expression');
      return expr?.kind === K.CallExpression &&
        callee?.getText() === 'InjectModel'
        ? expr
        : undefined;
    };

    const collect = (node: TsNode): void => {
      if (node.kind === K.Parameter || node.kind === K.PropertyDeclaration) {
        const name = nameText(nodeProp(node, 'name'));
        const injected = nodeList(node, 'modifiers')
          .filter((m) => m.kind === K.Decorator)
          .map(injectModelOf)
          .find(Boolean);
        if (injected) {
          injectedHere += 1;
          const arg = nodeList(injected, 'arguments')[0]?.getText() ?? '';
          const named = /^([A-Za-z_$][\w$]*)\.name$|^['"`]([^'"`]+)['"`]$/.exec(
            arg,
          );
          thisModels.set(name, named?.[1] ?? named?.[2] ?? name);
        }
      }
      if (
        node.kind === K.ClassDeclaration ||
        node.kind === K.InterfaceDeclaration ||
        node.kind === K.TypeAliasDeclaration
      ) {
        const typeName = nameText(nodeProp(node, 'name'));
        if (typeName) {
          localTypes.set(typeName, {
            isClass: node.kind === K.ClassDeclaration,
            text: node.getText(),
          });
        }
      }
      if (node.kind === K.TypeAliasDeclaration) {
        const aliased = nodeProp(node, 'type');
        if (aliased && HOLDS_MODEL.test(aliased.getText())) {
          modelAliases.set(
            nameText(nodeProp(node, 'name')),
            typeLabel(aliased.getText()) ?? nameText(nodeProp(node, 'name')),
          );
        }
      }
      if (
        node.kind === K.Parameter ||
        node.kind === K.VariableDeclaration ||
        node.kind === K.PropertyDeclaration ||
        node.kind === K.PropertySignature
      ) {
        const id = nodeProp(node, 'name');
        const type = nodeProp(node, 'type');
        const init = nodeProp(node, 'initializer');
        if (node.kind === K.VariableDeclaration && !type && init && id) {
          derivedFrom.push({ name: id.getText(), init });
          if (isMongoSessionOf(init)) {
            tokenSessions.push({ name: id.getText(), scope: scopeOf(node) });
          }
        }
        if (
          id?.kind === K.Identifier &&
          (type || init?.kind === K.NewExpression)
        ) {
          typedDeclarations.push({
            name: id.getText(),
            type: type?.getText() ?? '',
            isNew: !type && init?.kind === K.NewExpression,
          });
        }
      }
      if (node.kind === K.CallExpression) calls.push(node);
      ts.forEachChild(node, collect);
    };
    collect(source);
    // An alias may be declared after its use, so declared types are read once
    // the whole file is walked.
    const aliasUse = (type: string) =>
      [...modelAliases.keys()].find((alias) =>
        new RegExp(`\\b${alias}\\b`).test(type),
      );
    for (const { name, type, isNew } of typedDeclarations) {
      const alias = aliasUse(type);
      if (HOLDS_MODEL.test(type) || alias) {
        if (!typedModels.has(name)) {
          typedModels.set(
            name,
            typeLabel(type) ?? (alias && modelAliases.get(alias)) ?? name,
          );
        }
        continue;
      }
      if (isNew) {
        otherTyped.add(name);
        continue;
      }
      // A type that the file declares as a class, or as a shape with none of
      // the model methods, is not a model. A hand-written shape that has them
      // (a narrow `{ find(...); bulkWrite(...) }` a test fake can satisfy) and
      // a type the file only imports leave the name rule to decide.
      const simple = type
        .replace(/\s*\|\s*(null|undefined)\b/g, '')
        .replace(/^readonly\s+/, '')
        .trim();
      const ref = /^([A-Za-z_$][\w$]*)(<.*>)?$/.exec(simple);
      const declared = ref ? localTypes.get(ref[1]) : undefined;
      if (ref && !declared) continue;
      const shaped = (declared?.text ?? simple).search(HAS_MODEL_METHOD) >= 0;
      if (!declared?.isClass && shaped) continue;
      otherTyped.add(name);
    }
    injectedModels += injectedHere;
    if (injectedHere > 0) injectingFiles += 1;

    /**
     * A name is a model when the file types it as one. When the file gives it
     * no type (the type is imported, the value is a parameter without one), a
     * final name that ends in `Model` counts: a naming rule, not a proof. A
     * name the file types as something else never counts.
     */
    type Admission = { by: CallSite['admittedBy']; model: string };
    const derived = new Map<string, Admission>();
    const nameAdmission = (name: string): Admission | undefined => {
      const typed = typedModels.get(name);
      if (typed) return { by: 'typed', model: typed };
      const from = derived.get(name);
      if (from) return from;
      if (!otherTyped.has(name) && MODEL_NAME.test(name)) {
        return { by: 'name', model: name };
      }
      return undefined;
    };
    /** Whether an expression is a model: `x`, `deps.x`, `this.x`, or a choice between such. */
    const admit = (expr: TsNode | undefined): Admission | undefined => {
      const at = unwrap(expr);
      if (at?.kind === K.Identifier) return nameAdmission(at.getText());
      if (at?.kind === K.PropertyAccessExpression) {
        const name = nameText(nodeProp(at, 'name'));
        const base = unwrap(nodeProp(at, 'expression'));
        const injected = thisModels.get(name);
        return base?.kind === K.ThisKeyword && injected
          ? { by: 'typed', model: injected }
          : nameAdmission(name);
      }
      if (at?.kind === K.ConditionalExpression) {
        const whenTrue = admit(nodeProp(at, 'whenTrue'));
        const whenFalse = admit(nodeProp(at, 'whenFalse'));
        if (!whenTrue || !whenFalse) return undefined;
        return {
          by:
            whenTrue.by === 'typed' && whenFalse.by === 'typed'
              ? 'typed'
              : 'name',
          model:
            whenTrue.model === whenFalse.model
              ? whenTrue.model
              : `${whenTrue.model} or ${whenFalse.model}`,
        };
      }
      return undefined;
    };
    // `const model = flag ? deps.aModel : deps.bModel;` is a model too.
    for (const { name, init } of derivedFrom) {
      const how = admit(init);
      if (how && !typedModels.has(name) && !otherTyped.has(name)) {
        derived.set(name, how);
      }
    }

    const seen = new Map<string, number>();
    for (const call of calls) {
      const callee = nodeProp(call, 'expression');
      if (!callee || callee.kind !== K.PropertyAccessExpression) continue;
      const method = nameText(nodeProp(callee, 'name'));
      if (!MODEL_METHODS.has(method)) continue;
      const admission = admit(nodeProp(callee, 'expression'));
      if (!admission) continue;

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

      // `const query = model.findOne(...); query.session(mongoSessionOf(tx));`
      // The session is set on the variable that holds the query.
      if (!inTransaction) {
        const held = queryVariableOf(call);
        inTransaction =
          !!held && sessionSetOn(held.name, held.scope, namesTokenSession);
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
        admittedBy: admission.by,
        model: admission.model,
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
    const { line: _line, admittedBy: _by, model: _model, ...rest } = s;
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

/**
 * The rows file (#6667): one row per module folder, in module name order, with
 * the two numbers that depend on that module alone. No total, rank or share of
 * the whole is written here, so a Part that moves calls in one module changes
 * that module's line only. The shape is in `inventory-rows.ts`.
 */
export function serializeCallSiteRows(inventory: CallSiteInventory): string {
  return serializeRows(
    [...inventory.byModule]
      .sort((a, b) => byCodeUnit(a.module, b.module))
      .map(({ module, calls, inTransaction }) => ({
        module,
        calls,
        inTransaction,
      })),
  );
}

/**
 * The totals file (#6667): everything computed across modules. It holds counts
 * only: it leaves out `sites` (about 3,000 rows), every line number, and the
 * sample and the six extra sites. Those are picked by position, so one added
 * call could change them. They are kept in the evidence (S0.5); `--sample` of
 * the generator prints them on demand. Written only by `--totals`.
 */
export function serializeCallSiteTotals(inventory: CallSiteInventory): string {
  const { definitions, counts, byMethod } = inventory;
  return `${JSON.stringify({ definitions, counts, byMethod }, null, 2)}\n`;
}

const SRC_PREFIX = 'apps/api/src/';
/** An adapter behind a port, by its name (the convention of `scripts/lint-model-injection.mjs`). */
const ADAPTER_FILE = /\.mongo\.adapter\.ts$/;

export type CallSiteShardModel = {
  model: string;
  calls: number;
  passingSession: number;
};

/**
 * One source file that has at least one model call. `file` is the path under
 * `apps/api/src`. `inTransaction` is how many of `calls` pass a session.
 * `moved` and `locked` are decided for the whole file.
 */
export type CallSiteShard = {
  file: string;
  module: string;
  calls: number;
  inTransaction: number;
  moved: boolean;
  locked: boolean;
  models: CallSiteShardModel[];
};

/** The path of a scanned file under `apps/api/src`. Refuses anything else. */
function callSiteSourcePath(file: string): string {
  if (
    !file.startsWith(SRC_PREFIX) ||
    file.includes('\\') ||
    file.split('/').includes('..')
  ) {
    throw new Error(`call-site shard path is not a source file: ${file}`);
  }
  const rel = file.slice(SRC_PREFIX.length);
  if (
    rel.length === 0 ||
    rel.startsWith('/') ||
    rel.split('/').includes('..')
  ) {
    throw new Error(`call-site shard path is not a source file: ${file}`);
  }
  return rel;
}

const byCallsThenName =
  <T extends { calls: number }>(name: (row: T) => string) =>
  (a: T, b: T) =>
    b.calls - a.calls || byCodeUnit(name(a), name(b));

/**
 * One shard per source file that has a model call. Models in a file are
 * ordered by calls, then by name. The file list is sorted by code unit, so a
 * second run writes the same bytes. `isLocked` sees the scanned path
 * (`apps/api/src/...`), the same path the stage-1 table uses.
 */
export function callSiteShards(
  sites: readonly CallSite[],
  isLocked: (file: string) => boolean,
): CallSiteShard[] {
  const byFile = new Map<string, CallSite[]>();
  for (const site of sites) {
    const list = byFile.get(site.file);
    if (list) list.push(site);
    else byFile.set(site.file, [site]);
  }
  return [...byFile.entries()]
    .sort((a, b) =>
      byCodeUnit(callSiteSourcePath(a[0]), callSiteSourcePath(b[0])),
    )
    .map(([file, fileSites]) => {
      const models = new Map<string, CallSiteShardModel>();
      let inTransaction = 0;
      for (const site of fileSites) {
        if (site.module !== fileSites[0].module) {
          throw new Error(`call-site shard mixes modules in ${file}`);
        }
        const session = site.inTransaction ? 1 : 0;
        inTransaction += session;
        const row = models.get(site.model) ?? {
          model: site.model,
          calls: 0,
          passingSession: 0,
        };
        row.calls += 1;
        row.passingSession += session;
        models.set(site.model, row);
      }
      return {
        file: callSiteSourcePath(file),
        module: fileSites[0].module,
        calls: fileSites.length,
        inTransaction,
        moved: ADAPTER_FILE.test(file),
        locked: isLocked(file),
        models: [...models.values()].sort(byCallsThenName((row) => row.model)),
      };
    });
}

export function serializeCallSiteShard(shard: CallSiteShard): string {
  return `${JSON.stringify(
    {
      file: shard.file,
      module: shard.module,
      calls: shard.calls,
      inTransaction: shard.inTransaction,
      moved: shard.moved,
      locked: shard.locked,
      models: shard.models.map((row) => ({
        model: row.model,
        calls: row.calls,
        passingSession: row.passingSession,
      })),
    },
    null,
    2,
  )}\n`;
}

/** The shard path for one source file under `apps/api/src`. Refuses a path that leaves the shard directory. */
export function callSiteShardPath(
  file: string,
  dir: string = CALL_SITE_SHARDS_DIR,
): string {
  if (
    file.length === 0 ||
    file.startsWith('/') ||
    file.startsWith(SRC_PREFIX) ||
    file.split('/').includes('..') ||
    file.includes('\\')
  ) {
    throw new Error(`call-site shard path is not a source file: ${file}`);
  }
  return path.join(dir, `${file}.json`);
}

/** The short page a person reads. */
export function renderCallSiteInventoryMarkdown(
  inventory: CallSiteInventory,
): string {
  const cell = escapeMarkdownTableCell;
  const table = (head: string[], rows: string[][]) => [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ];
  return `${[
    '# Model call counts for #6344',
    '',
    'Generated by `npm run audit:call-sites -w gogocash-api -- --totals` (#6344). Do not edit by hand. This page is refreshed with `--totals` by whoever ends a merge batch, and may be behind the shard files under `docs/migration/call-sites/`, which every Part regenerates and a test checks. For current numbers at any commit, run `--totals` locally. The same totals are in `call-sites.totals.json`. `call-sites.rows.jsonl` is written only with `--totals` and may be behind those shards.',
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
  ].join('\n')}`;
}
