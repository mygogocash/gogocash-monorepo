#!/usr/bin/env node
/**
 * stage1-port: a ts-morph codemod that moves a simple Stage 1 module behind
 * the data-access layer (#6767, task 1; the pattern is
 * knowledge/practice/data-access-pattern.md).
 *
 *   node scripts/migration/codemod/stage1-port.mjs --module <folder>          dry run: print the plan
 *   node scripts/migration/codemod/stage1-port.mjs --module <folder> --write  apply it
 *   node scripts/migration/codemod/stage1-port.mjs --report [--json]          classify every module
 *                                                                              with remaining calls
 *
 * Options: --root <repo> (default: this repository), --ticket <#N> (the lint
 * list comment and the generated doc comments).
 *
 * The calls are the call-site audit's own (`audit-sites.cjs` runs the audit's
 * scanner), so the numbers here are the audit's numbers. Each call is moved
 * verbatim into a MongoDB adapter: the same filter, projection, sort, limit,
 * options and chain. The call's free variables become method parameters.
 *
 * A module is written only when every call in it is inside the rules. On
 * anything else the codemod refuses, prints why, and changes nothing. The
 * reasons are listed in REASONS below.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Node, Project, SyntaxKind, ts } from 'ts-morph';

import { evaluateFounderLock, loadConfig } from '../../risk-tier.mjs';
import { renderModuleFiles } from './stage1-port-templates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CODEMOD_REPO = path.resolve(HERE, '../../..');
const API_SRC = 'apps/api/src';

/** Why a call or a module is refused. The key is what the report groups by. */
export const REASONS = Object.freeze({
  locked: 'a founder-locked or referral file',
  session: 'a session or transaction',
  aggregate: 'an aggregate it cannot classify',
  'dynamic-query': 'a filter, sort, projection or option built dynamically',
  'model-escapes': 'a model handle passed out of the method',
  'named-exception': "a model on the lint list's named exceptions",
  'this-refs': 'a call whose this. references are other than the model',
  receiver: 'a model that is not injected into the class (a parameter, an alias or a helper)',
  'hydrated-document': 'a hydrated document used beyond .toObject()',
  chain: 'a query step or use it does not move (.populate(), a held query, a callback)',
  connection: 'a raw connection or collection (InjectConnection, .collection, .db)',
  'duplicate-key': 'a duplicate-key check (11000) that needs a named result first',
  'already-listed': 'the module is already behind the layer',
  'already-ported': 'the module already has a port or adapter file of that name: extend it by hand',
  'no-module': 'no Nest module provides the service',
});

/** What the lint refuses outside an adapter once a module is listed (#6557). */
const DUPLICATE_KEY = /\b1100[01]\b|isMongoDuplicateKey|isDuplicateKeyError|\bduplicateIn\b|E11000/;

const HYDRATING = new Set([
  'find',
  'findOne',
  'findById',
  'findOneAndUpdate',
  'findByIdAndUpdate',
  'findOneAndDelete',
  'findByIdAndDelete',
  'findOneAndReplace',
  'create',
  'insertMany',
]);
const ONE_ROW = new Set([
  'findOne',
  'findById',
  'findOneAndUpdate',
  'findByIdAndUpdate',
  'findOneAndDelete',
  'findByIdAndDelete',
  'findOneAndReplace',
]);

/** What each argument of a model method is. */
const ARG_ROLES = {
  find: ['filter', 'shape', 'shape'],
  findOne: ['filter', 'shape', 'shape'],
  findById: ['value', 'shape', 'shape'],
  countDocuments: ['filter', 'shape'],
  estimatedDocumentCount: ['shape'],
  exists: ['filter'],
  distinct: ['shape', 'filter'],
  create: ['value', 'shape'],
  insertMany: ['value', 'shape'],
  updateOne: ['filter', 'update', 'shape'],
  updateMany: ['filter', 'update', 'shape'],
  replaceOne: ['filter', 'value', 'shape'],
  findOneAndUpdate: ['filter', 'update', 'shape'],
  findByIdAndUpdate: ['value', 'update', 'shape'],
  findOneAndDelete: ['filter', 'shape'],
  findByIdAndDelete: ['value', 'shape'],
  findOneAndReplace: ['filter', 'value', 'shape'],
  deleteOne: ['filter', 'shape'],
  deleteMany: ['filter', 'shape'],
  bulkWrite: ['ops', 'shape'],
  aggregate: ['pipeline', 'shape'],
};
/** The query steps it moves, and what their arguments are. */
const CHAIN_ROLES = {
  sort: ['shape'],
  select: ['shape'],
  projection: ['shape'],
  hint: ['shape'],
  collation: ['shape'],
  comment: ['value'],
  limit: ['value'],
  skip: ['value'],
  maxTimeMS: ['value'],
  lean: ['shape'],
  exec: [],
};
const GLOBAL_TYPES = new Set([
  'string',
  'number',
  'boolean',
  'unknown',
  'any',
  'void',
  'null',
  'undefined',
  'never',
  'object',
  'bigint',
  'symbol',
  'Date',
  'Record',
  'Array',
  'ReadonlyArray',
  'Promise',
  'Partial',
  'Required',
  'Readonly',
  'Pick',
  'Omit',
  'Map',
  'Set',
  'RegExp',
  'Error',
  'true',
  'false',
]);

// ---------------------------------------------------------------- names

const words = (text) =>
  text
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
const pascal = (text) =>
  words(text)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
const camel = (text) => {
  const p = pascal(text);
  return p[0].toLowerCase() + p.slice(1);
};
const constant = (text) => words(text).join('_').toUpperCase();

/** The names every generated file shares, from the module folder. */
export function namesFor(module) {
  const base = path.posix.basename(module);
  return {
    module,
    base,
    Base: pascal(base),
    port: `${pascal(base)}Port`,
    adapter: `Mongo${pascal(base)}Adapter`,
    provider: `${constant(base)}_PORT_PROVIDER`,
    member: camel(base),
    describe: `describe${pascal(base)}PortContract`,
    harness: `${pascal(base)}ContractHarness`,
    files: {
      port: `${base}.port.ts`,
      adapter: `${base}.mongo.adapter.ts`,
      contract: `${base}.port.contract.ts`,
      fake: `${base}.port.contract.fake.spec.ts`,
      mongo: `${base}.port.contract.mongo.spec.ts`,
      recorded: `${base}.recorded.mongo.spec.ts`,
    },
  };
}

// ---------------------------------------------------------------- inputs

/** The audit's sites for these modules (all modules when none is named). */
export function auditSites(root, modules = []) {
  const scannerRoot = existsSync(
    path.join(root, 'apps/api/src/audit/call-site-inventory.ts'),
  )
    ? root
    : CODEMOD_REPO;
  const run = spawnSync(
    process.execPath,
    [path.join(HERE, 'audit-sites.cjs'), scannerRoot, root, ...modules],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  if (run.status !== 0) {
    throw new Error(`audit-sites failed: ${run.stderr || run.stdout}`);
  }
  return JSON.parse(run.stdout);
}

const lintCache = new Map();

/**
 * The lint list and its named exceptions. The lint module is evaluated in a
 * child process, so entries built in code (a spread of a `.map`) are read as
 * the lint reads them; its text is the fallback.
 */
export function readLintList(root) {
  const file = path.join(root, 'scripts/lint-model-injection.mjs');
  if (!existsSync(file)) return { file, modules: [], exceptions: [] };
  if (lintCache.has(file)) return lintCache.get(file);
  const script = `import(${JSON.stringify(pathToFileURL(file).href)}).then((m) => process.stdout.write(JSON.stringify({ modules: m.MODULES_BEHIND_THE_LAYER ?? [], exceptions: (m.EXCEPTIONS ?? []).map((e) => ({ file: e.file, call: e.call })) })))`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
  });
  if (run.status === 0 && run.stdout) {
    const read = { file, ...JSON.parse(run.stdout) };
    lintCache.set(file, read);
    return read;
  }
  return readLintListText(file);
}

function readLintListText(file) {
  const project = new Project({ useInMemoryFileSystem: true });
  const source = project.createSourceFile(
    'lint.ts',
    readFileSync(file, 'utf8'),
  );
  const arrayOf = (name) => {
    const decl = source.getVariableDeclaration(name);
    const init = decl?.getInitializer();
    const call = init?.asKind(SyntaxKind.CallExpression);
    const arr = (call ? call.getArguments()[0] : init)?.asKind(
      SyntaxKind.ArrayLiteralExpression,
    );
    return arr ? arr.getElements() : [];
  };
  const modules = arrayOf('MODULES_BEHIND_THE_LAYER')
    .filter((e) => Node.isStringLiteral(e))
    .map((e) => e.getLiteralValue());
  const exceptions = arrayOf('EXCEPTIONS')
    .filter((e) => Node.isObjectLiteralExpression(e))
    .map((e) => {
      const field = (key) =>
        e
          .getProperty(key)
          ?.asKind(SyntaxKind.PropertyAssignment)
          ?.getInitializer()
          ?.asKind(SyntaxKind.StringLiteral)
          ?.getLiteralValue();
      return { file: field('file'), call: field('call') };
    });
  return { file, modules, exceptions };
}

let lockConfig;
function isLockedFile(root, file) {
  if (/referral/i.test(file)) return true;
  if (!lockConfig) {
    const own = path.join(root, 'scripts/risk-tier.config.json');
    lockConfig = loadConfig(
      existsSync(own)
        ? own
        : path.join(CODEMOD_REPO, 'scripts/risk-tier.config.json'),
    );
  }
  return evaluateFounderLock([file], lockConfig).locked.length > 0;
}

function newProject(root, typed) {
  const tsconfig = path.join(root, 'apps/api/tsconfig.json');
  if (typed && existsSync(tsconfig)) {
    return new Project({
      tsConfigFilePath: tsconfig,
      skipAddingFilesFromTsConfig: true,
    });
  }
  return new Project({
    skipFileDependencyResolution: true,
    compilerOptions: {
      experimentalDecorators: true,
      target: ts.ScriptTarget.ES2022,
      noResolve: true,
    },
  });
}

// ---------------------------------------------------------------- syntax helpers

function unwrap(node) {
  let at = node;
  while (
    at &&
    (Node.isParenthesizedExpression(at) ||
      Node.isAsExpression(at) ||
      Node.isNonNullExpression(at) ||
      Node.isSatisfiesExpression(at) ||
      Node.isTypeAssertion(at))
  ) {
    at = at.getExpression();
  }
  return at;
}

/** The node that consumes `node`'s value, past parentheses and casts. */
function consumerOf(node) {
  let at = node;
  while (
    at.getParent() &&
    (Node.isParenthesizedExpression(at.getParent()) ||
      Node.isAsExpression(at.getParent()) ||
      Node.isNonNullExpression(at.getParent()) ||
      Node.isSatisfiesExpression(at.getParent()))
  ) {
    at = at.getParent();
  }
  return { outer: at, consumer: at.getParent() };
}

/** The steps of a query chain that starts at the model call `call`. */
function chainOf(call) {
  const steps = [];
  let end = call;
  for (;;) {
    const access = end.getParent();
    const next = access?.getParent();
    if (
      Node.isPropertyAccessExpression(access) &&
      access.getExpression() === end &&
      Node.isCallExpression(next) &&
      next.getExpression() === access
    ) {
      steps.push({ name: access.getName(), call: next });
      end = next;
      continue;
    }
    break;
  }
  return { steps, end };
}

function topLevelStatementOf(decl) {
  let at = decl;
  while (at && !Node.isSourceFile(at.getParent())) at = at.getParent();
  return at && Node.isSourceFile(at.getParent()) ? at : undefined;
}

function isWithin(inner, outer) {
  return (
    inner.getSourceFile() === outer.getSourceFile() &&
    inner.getPos() >= outer.getPos() &&
    inner.getEnd() <= outer.getEnd()
  );
}

/** The declaration an identifier names, or undefined for a global. */
function declarationOf(id) {
  const parent = id.getParent();
  let symbol;
  const checker = id.getProject().getTypeChecker().compilerObject;
  if (
    Node.isShorthandPropertyAssignment(parent) &&
    parent.getNameNode() === id
  ) {
    symbol = checker.getShorthandAssignmentValueSymbol(parent.compilerNode);
  } else {
    symbol = checker.getSymbolAtLocation(id.compilerNode);
  }
  const decl = symbol?.declarations?.[0];
  if (!decl) return undefined;
  const file = id.getProject().getSourceFile(decl.getSourceFile().fileName);
  if (!file) return undefined;
  // The deepest node at the declaration's start, then up to the declaration.
  let at = file.getDescendantAtPos(decl.getStart());
  while (at && at.compilerNode !== decl) at = at.getParent();
  return at;
}

function isImportDeclarationNode(decl) {
  return (
    Node.isImportSpecifier(decl) ||
    Node.isImportClause(decl) ||
    Node.isNamespaceImport(decl) ||
    Node.isImportEqualsDeclaration(decl)
  );
}

/** Identifiers in `node` that name a value or type, not a property. */
function referencedIdentifiers(node) {
  const ids = [];
  const visit = (at) => {
    if (Node.isIdentifier(at)) {
      const parent = at.getParent();
      if (
        Node.isPropertyAccessExpression(parent) &&
        parent.getNameNode() === at
      )
        return;
      if (Node.isPropertyAssignment(parent) && parent.getNameNode() === at)
        return;
      if (Node.isQualifiedName(parent) && parent.getRight() === at) return;
      if (
        (Node.isParameterDeclaration(parent) ||
          Node.isVariableDeclaration(parent) ||
          Node.isBindingElement(parent) ||
          Node.isFunctionDeclaration(parent)) &&
        parent.getNameNode() === at
      )
        return;
      ids.push(at);
      return;
    }
    at.forEachChild(visit);
  };
  visit(node);
  return ids;
}

/** Whether an expression's shape (its keys and operators) is fixed in the source. */
function staticShape(node, ctx) {
  const at = unwrap(node);
  if (!at) return true;
  if (
    Node.isStringLiteral(at) ||
    Node.isNoSubstitutionTemplateLiteral(at) ||
    Node.isNumericLiteral(at) ||
    Node.isTrueLiteral(at) ||
    Node.isFalseLiteral(at) ||
    (Node.isPrefixUnaryExpression(at) &&
      Node.isNumericLiteral(at.getOperand()))
  ) {
    return true;
  }
  if (Node.isArrayLiteralExpression(at)) {
    return at.getElements().every((e) => staticShape(e, ctx));
  }
  if (Node.isObjectLiteralExpression(at)) {
    for (const prop of at.getProperties()) {
      if (Node.isShorthandPropertyAssignment(prop)) continue;
      if (!Node.isPropertyAssignment(prop)) return false;
      if (Node.isComputedPropertyName(prop.getNameNode())) return false;
      const key = prop.getName().replace(/^['"]|['"]$/g, '');
      const value = unwrap(prop.getInitializer());
      if (/^\$(or|and|nor)$/.test(key)) {
        if (!Node.isArrayLiteralExpression(value)) return false;
        if (!value.getElements().every((e) => staticShape(e, ctx))) return false;
        continue;
      }
      if (Node.isObjectLiteralExpression(value)) {
        if (!staticShape(value, ctx)) return false;
        continue;
      }
      if (
        Node.isConditionalExpression(value) &&
        [value.getWhenTrue(), value.getWhenFalse()].some((b) =>
          Node.isObjectLiteralExpression(unwrap(b)),
        )
      ) {
        return false;
      }
    }
    return true;
  }
  if (Node.isIdentifier(at)) {
    let decl = declarationOf(at);
    if (decl && Node.isImportSpecifier(decl)) decl = importedConst(decl);
    if (!decl || !Node.isVariableDeclaration(decl)) return false;
    const statement = topLevelStatementOf(decl);
    if (!statement || !Node.isVariableStatement(statement)) return false;
    if (decl.getVariableStatement()?.getDeclarationKind() !== 'const')
      return false;
    if (mutated(decl)) return false;
    const init = unwrap(decl.getInitializer());
    if (!init || !Node.isObjectLiteralExpression(init)) {
      return Boolean(init) && staticShape(init, ctx);
    }
    return staticShape(init, ctx);
  }
  return false;
}

/** The exported const an import names, read from its file under apps/api/src. */
function importedConst(specifier) {
  const decl = specifier.getImportDeclaration();
  const spec = decl.getModuleSpecifierValue();
  const file = decl.getSourceFile();
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(file.getFilePath()), spec);
  else if (spec.startsWith('src/')) {
    const at = file.getFilePath().lastIndexOf(`/${API_SRC}/`);
    if (at === -1) return undefined;
    base = path.join(file.getFilePath().slice(0, at), 'apps/api', spec);
  } else return undefined;
  const full = [`${base}.ts`, path.join(base, 'index.ts')].find((p) => existsSync(p));
  if (!full) return undefined;
  const project = file.getProject();
  const target = project.getSourceFile(full) ?? project.addSourceFileAtPath(full);
  const name = specifier.getName();
  const found = target.getVariableDeclaration(name);
  return found?.isExported() ? found : undefined;
}

/** Whether a top-level const object is written to anywhere in its file. */
function mutated(decl) {
  const name = decl.getName();
  for (const id of decl
    .getSourceFile()
    .getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.getText() !== name) continue;
    const parent = id.getParent();
    if (
      (Node.isPropertyAccessExpression(parent) ||
        Node.isElementAccessExpression(parent)) &&
      parent.getExpression() === id
    ) {
      const assign = parent.getParent();
      if (
        Node.isBinaryExpression(assign) &&
        assign.getLeft() === parent &&
        assign.getOperatorToken().getText().endsWith('=') &&
        !['==', '===', '!=', '!=='].includes(
          assign.getOperatorToken().getText(),
        )
      ) {
        return true;
      }
      if (Node.isDeleteExpression(assign)) return true;
    }
    if (
      Node.isCallExpression(parent) &&
      parent.getExpression().getText() === 'Object.assign' &&
      parent.getArguments()[0] === id
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- analysis

/** The injected models of a class: member name to model name, with the parameter. */
function injectedModels(cls) {
  const out = new Map();
  const ctor = cls.getConstructors()[0];
  const members = [
    ...(ctor ? ctor.getParameters() : []),
    ...cls.getProperties(),
  ];
  for (const member of members) {
    const decorator = member
      .getDecorators?.()
      ?.find((d) => d.getName() === 'InjectModel');
    if (!decorator) continue;
    const arg = decorator.getArguments()[0]?.getText() ?? '';
    const named = /^([A-Za-z_$][\w$]*)\.name$/.exec(arg);
    out.set(member.getName(), {
      model: named?.[1] ?? arg,
      call: `@InjectModel(${arg})`,
      node: member,
      isParameter: Node.isParameterDeclaration(member),
    });
  }
  return out;
}

/** A refusal. `scope` ({ file, member }) ties a module-wide one to the calls on that model member. */
function refuse(list, reason, where, detail, scope) {
  list.push({ reason, text: REASONS[reason], where, detail, scope });
}

/** The order a refused call's first reason is taken in, for the report's breakdown. */
const PRIMARY = [
  'locked',
  'session',
  'named-exception',
  'receiver',
  'aggregate',
  'model-escapes',
  'connection',
  'duplicate-key',
  'dynamic-query',
  'hydrated-document',
  'this-refs',
  'chain',
];

function where(node) {
  return `${node.getSourceFile().getFilePath().split(`${API_SRC}/`)[1] ?? node.getSourceFile().getBaseName()}:${node.getStartLineNumber()}`;
}

/**
 * Classifies one audit site. Answers the moved call's description, or the
 * refusals for it.
 */
function classifySite(site, sourceFile, ctx) {
  const refusals = [];
  const calls = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((c) => {
      const callee = c.getExpression();
      return (
        Node.isPropertyAccessExpression(callee) &&
        callee.getName() === site.method &&
        c.getStartLineNumber() === site.line
      );
    });
  const call = calls.find((c) => !ctx.claimed.has(c)) ?? calls[0];
  if (!call) {
    refuse(refusals, 'receiver', `${site.file}:${site.line}`, 'not located');
    return { refusals };
  }
  ctx.claimed.add(call);
  const at = where(call);
  if (isLockedFile(ctx.root, site.file)) refuse(refusals, 'locked', at);
  if (site.inTransaction) refuse(refusals, 'session', at);
  if (site.method === 'aggregate') refuse(refusals, 'aggregate', at);

  const callee = call.getExpression();
  const receiver = unwrap(callee.getExpression());
  const cls = call.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
  const models = cls ? injectedModels(cls) : new Map();
  const isThisMember =
    Node.isPropertyAccessExpression(receiver) &&
    receiver.getExpression().getKind() === SyntaxKind.ThisKeyword &&
    models.has(receiver.getName());
  if (!isThisMember) {
    refuse(refusals, 'receiver', at, receiver.getText());
    return { refusals };
  }
  const member = receiver.getName();
  const injected = models.get(member);
  const exception = ctx.exceptions.find(
    (e) =>
      e.call === injected.call ||
      e.call === `@InjectModel(${injected.model}.name)`,
  );
  if (exception) refuse(refusals, 'named-exception', at, exception.call);

  const { steps, end } = chainOf(call);
  for (const step of steps) {
    if (step.name === 'session') refuse(refusals, 'session', at, '.session()');
    else if (!(step.name in CHAIN_ROLES))
      refuse(refusals, 'chain', at, `.${step.name}()`);
  }

  // The arguments of the model call and of each step.
  const roles = ARG_ROLES[site.method] ?? [];
  const args = call.getArguments();
  const todos = [];
  args.forEach((arg, index) => {
    const role = roles[index];
    if (!role) {
      refuse(refusals, 'chain', at, `argument ${index + 1} of ${site.method}`);
      return;
    }
    checkRole(role, arg, refusals, todos, at, ctx);
  });
  for (const step of steps) {
    const stepRoles = CHAIN_ROLES[step.name] ?? [];
    step.call.getArguments().forEach((arg, index) => {
      checkRole(stepRoles[index] ?? 'shape', arg, refusals, todos, at, ctx);
    });
  }
  if (site.method === 'bulkWrite') {
    refuse(refusals, 'dynamic-query', at, 'bulk write operations');
  }

  // `this.` other than the model, and the free variables.
  const enclosingFn = call.getFirstAncestor(
    (n) =>
      Node.isMethodDeclaration(n) ||
      Node.isFunctionDeclaration(n) ||
      Node.isArrowFunction(n) ||
      Node.isFunctionExpression(n) ||
      Node.isConstructorDeclaration(n) ||
      Node.isGetAccessorDeclaration(n),
  );
  for (const thisNode of end.getDescendantsOfKind(SyntaxKind.ThisKeyword)) {
    const parent = thisNode.getParent();
    const isModel =
      Node.isPropertyAccessExpression(parent) && parent.getName() === member;
    if (!isModel) refuse(refusals, 'this-refs', at, parent.getText());
  }
  const params = [];
  const imports = [];
  const topLevel = [];
  for (const id of referencedIdentifiers(end)) {
    if (id.getText() === member && Node.isPropertyAccessExpression(id.getParent()))
      continue;
    const decl = declarationOf(id);
    if (!decl) continue; // a global: Date, Math, undefined
    if (decl.getSourceFile() !== sourceFile) continue; // a lib or package type
    if (isWithin(decl, end)) continue; // declared inside the call
    if (isImportDeclarationNode(decl)) {
      imports.push({ name: id.getText(), decl });
      continue;
    }
    const statement = topLevelStatementOf(decl);
    if (statement && statement.getParent() === sourceFile && !isWithin(decl, cls ?? decl)) {
      if (cls && statement === cls) {
        refuse(refusals, 'this-refs', at, id.getText());
        continue;
      }
      topLevel.push({ name: id.getText(), decl, statement });
      continue;
    }
    if (!params.some((p) => p.name === id.getText())) {
      params.push({ name: id.getText(), decl, id });
    }
  }

  // A duplicate-key check around the call stays in the service, where the
  // lint refuses it once the module is listed: that needs a named result.
  for (let up = call.getParent(); up && up !== enclosingFn; up = up.getParent()) {
    if (Node.isBlock(up) && Node.isTryStatement(up.getParent()) && up.getParent().getTryBlock() === up) {
      const handler = up.getParent().getCatchClause()?.getText() ?? '';
      if (DUPLICATE_KEY.test(handler)) refuse(refusals, 'duplicate-key', at, 'the catch reads a duplicate key');
    }
  }

  // How the call's value is used.
  const { outer, consumer } = consumerOf(end);
  let use = 'inline';
  let resultVar;
  let awaited;
  if (Node.isAwaitExpression(consumer)) {
    awaited = consumer;
    const next = consumerOf(consumer);
    if (Node.isExpressionStatement(next.consumer)) use = 'unused';
    else if (
      Node.isVariableDeclaration(next.consumer) &&
      Node.isIdentifier(next.consumer.getNameNode())
    ) {
      use = 'variable';
      resultVar = next.consumer;
    } else if (Node.isReturnStatement(next.consumer)) use = 'returned';
  } else if (Node.isVariableDeclaration(consumer)) {
    refuse(refusals, 'chain', at, 'a query held in a variable');
  } else if (Node.isExpressionStatement(consumer)) {
    use = 'unused';
  } else if (Node.isReturnStatement(consumer) || Node.isArrowFunction(consumer)) {
    use = 'returned';
  }
  const lean = steps.some((s) => s.name === 'lean');
  const hydrated = HYDRATING.has(site.method) && !lean;
  let toObjectUses = [];
  if (hydrated && use !== 'unused') {
    const ok =
      use === 'variable' &&
      (() => {
        const refs = resultVar
          .getNameNode()
          .findReferencesAsNodes()
          .filter((r) => r !== resultVar.getNameNode());
        for (const ref of refs) {
          const parent = ref.getParent();
          if (
            Node.isPropertyAccessExpression(parent) &&
            parent.getName() === 'toObject' &&
            Node.isCallExpression(parent.getParent()) &&
            parent.getParent().getArguments().length === 0
          ) {
            toObjectUses.push(parent.getParent());
            continue;
          }
          if (Node.isPrefixUnaryExpression(parent) && parent.getOperatorToken() === SyntaxKind.ExclamationToken)
            continue;
          if (
            Node.isBinaryExpression(parent) &&
            ['===', '!==', '==', '!='].includes(parent.getOperatorToken().getText()) &&
            ['null', 'undefined'].includes(
              (parent.getLeft() === ref ? parent.getRight() : parent.getLeft()).getText(),
            )
          )
            continue;
          if (Node.isIfStatement(parent) && parent.getExpression() === ref) continue;
          return false;
        }
        return true;
      })();
    if (!ok) {
      refuse(refusals, 'hydrated-document', at, resultVar?.getName() ?? use);
      toObjectUses = [];
    }
  }
  return {
    refusals,
    todos,
    move: {
      site,
      call,
      end,
      outer,
      awaited,
      use,
      resultVar,
      lean,
      hydrated,
      toObjectUses,
      member,
      model: injected.model,
      injected,
      params,
      imports,
      topLevel,
      steps,
      enclosingFn,
      cls,
      file: site.file,
    },
  };
}

function checkRole(role, arg, refusals, todos, at, ctx) {
  if (role === 'value') return;
  if (role === 'ops' || role === 'pipeline') return;
  if (role === 'update') {
    const inner = unwrap(arg);
    if (Node.isObjectLiteralExpression(inner) && staticShape(inner, ctx)) return;
    if (Node.isIdentifier(inner)) {
      const decl = declarationOf(inner);
      if (decl && topLevelStatementOf(decl)?.getParent() === arg.getSourceFile() && staticShape(inner, ctx))
        return;
      todos.push({
        kind: 'update-document',
        param: inner.getText(),
        text: `\`${inner.getText()}\` is a MongoDB update document built in the service; a store-neutral port takes the fields it sets`,
      });
      return;
    }
    refuse(refusals, 'dynamic-query', at, arg.getText().slice(0, 60));
    return;
  }
  // filter and shape
  if (!staticShape(arg, ctx)) {
    refuse(refusals, 'dynamic-query', at, arg.getText().slice(0, 60));
  }
}

/** Module-wide checks: models used other than through calls, and raw connections. */
function moduleChecks(files, sitesByFile, ctx) {
  const refusals = [];
  for (const file of files) {
    const fileRel = file.getFilePath().split(`${API_SRC}/`)[1];
    for (const cls of file.getClasses()) {
      const models = injectedModels(cls);
      for (const [member, info] of models) {
        const scope = { file: fileRel, member };
        const uses = cls
          .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
          .filter(
            (p) =>
              p.getName() === member &&
              p.getExpression().getKind() === SyntaxKind.ThisKeyword,
          );
        if (uses.length === 0) {
          refuse(refusals, 'model-escapes', where(info.node), `${member} is injected and never called`, scope);
        }
        for (const use of uses) {
          const parent = use.getParent();
          const isCall =
            Node.isPropertyAccessExpression(parent) &&
            parent.getExpression() === use &&
            Node.isCallExpression(parent.getParent()) &&
            parent.getParent().getExpression() === parent;
          if (!isCall) {
            refuse(refusals, 'model-escapes', where(use), parent.getText().slice(0, 60), scope);
            continue;
          }
          const method = parent.getName();
          if (['collection', 'db', 'base'].includes(method)) {
            refuse(refusals, 'connection', where(use), `.${method}`, scope);
          } else if (!(method in ARG_ROLES)) {
            refuse(refusals, 'model-escapes', where(use), `.${method}()`, scope);
          }
        }
        if (ctx.exceptions.some((e) => e.call === info.call)) {
          refuse(refusals, 'named-exception', where(info.node), info.call, scope);
        }
      }
      // `this.<model>.db` and `.collection` show up as property reads, not calls.
      for (const access of cls.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const base = access.getExpression();
        if (
          Node.isPropertyAccessExpression(base) &&
          base.getExpression().getKind() === SyntaxKind.ThisKeyword &&
          models.has(base.getName()) &&
          ['collection', 'db', 'base', 'schema', 'modelName'].includes(access.getName())
        ) {
          refuse(refusals, 'connection', where(access), access.getText(), {
            file: fileRel,
            member: base.getName(),
          });
        }
      }
    }
    if (/\bInjectConnection\b|\bgetConnectionToken\b/.test(file.getFullText())) {
      refuse(refusals, 'connection', file.getBaseName(), 'InjectConnection');
    }
    if (!/\.mongo\.adapter\.ts$/.test(file.getFilePath())) {
      for (const lit of file.getDescendantsOfKind(SyntaxKind.NumericLiteral)) {
        if (['11000', '11001'].includes(lit.getText())) {
          refuse(refusals, 'duplicate-key', where(lit), lit.getParent().getText().slice(0, 60));
        }
      }
    }
  }
  return refusals;
}

/**
 * The plan for one module: every audit site classified, the module-wide
 * refusals, and (when `typed`) the parameter types the write needs.
 */
export function planModule({ root, module, typed = false, sites, project }) {
  const names = namesFor(module);
  const lint = readLintList(root);
  const ctx = {
    root,
    exceptions: lint.exceptions,
    claimed: new Set(),
  };
  const all = (sites ?? auditSites(root, [module])).filter(
    (s) => s.module === module,
  );
  const remaining = all.filter((s) => !/\.mongo\.adapter\.ts$/.test(s.file));
  const proj = project ?? newProject(root, typed);
  const fileNames = [...new Set(remaining.map((s) => s.file))];
  const sources = new Map();
  for (const file of fileNames) {
    const full = path.join(root, file);
    sources.set(
      file,
      proj.getSourceFile(full) ?? proj.addSourceFileAtPath(full),
    );
  }
  const refusals = [];
  if (lint.modules.includes(module)) {
    refuse(refusals, 'already-listed', module);
  }
  for (const key of ['port', 'adapter', 'contract', 'fake', 'mongo']) {
    const file = path.join(root, API_SRC, module, names.files[key]);
    if (existsSync(file)) refuse(refusals, 'already-ported', names.files[key]);
  }
  const perCall = [];
  for (const site of remaining) {
    const result = classifySite(site, sources.get(site.file), ctx);
    perCall.push({ site, ...result });
  }
  // Every production file of the folder, not only those with calls: an
  // injected model that is never called, a raw connection or an 11000 there
  // also keeps the module off the lint list.
  const folder = path.join(root, API_SRC, module);
  const others = existsSync(folder)
    ? readdirSync(folder)
        .filter(
          (f) =>
            f.endsWith('.ts') &&
            !f.endsWith('.d.ts') &&
            !f.endsWith('.spec.ts') &&
            !f.endsWith('.mongo.adapter.ts'),
        )
        .map((f) => path.join(folder, f))
    : [];
  for (const full of others) {
    const relFile = path.relative(root, full).split(path.sep).join('/');
    if (!sources.has(relFile)) {
      sources.set(relFile, proj.getSourceFile(full) ?? proj.addSourceFileAtPath(full));
    }
  }
  const moduleRefusals = moduleChecks([...sources.values()], null, ctx);
  // A module-wide refusal is counted once against the module, and every call
  // on the model it names is counted as refused.
  refusals.push(...moduleRefusals);
  for (const entry of perCall) refusals.push(...entry.refusals);
  const methods = perCall.every((e) => e.refusals.length === 0)
    ? nameMethods(perCall.map((e) => e.move))
    : [];
  return {
    module,
    names,
    calls: remaining,
    perCall,
    moduleRefusals,
    refusals: dedupe(refusals),
    methods,
    project: proj,
    sources,
  };
}

function dedupe(refusals) {
  const seen = new Set();
  return refusals.filter((r) => {
    const key = `${r.reason}|${r.where}|${r.detail ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Port method names: the service method's, or that plus the model method on a clash. */
function nameMethods(moves) {
  const byEnclosing = new Map();
  for (const move of moves) {
    const key = move.site.enclosing;
    byEnclosing.set(key, [...(byEnclosing.get(key) ?? []), move]);
  }
  const taken = new Set();
  const out = [];
  for (const move of moves) {
    const fnName = move.site.enclosing.split('.').pop() || 'call';
    const siblings = byEnclosing.get(move.site.enclosing);
    let name =
      siblings.length === 1
        ? fnName
        : `${fnName}${move.site.method[0].toUpperCase()}${move.site.method.slice(1)}`;
    if (taken.has(name)) {
      const cls = move.site.enclosing.split('.')[0];
      name = `${camel(cls)}${name[0].toUpperCase()}${name.slice(1)}`;
    }
    let unique = name;
    for (let n = 2; taken.has(unique); n += 1) unique = `${name}${n}`;
    taken.add(unique);
    out.push({ ...move, name: unique, params: move.params });
  }
  return out;
}

// ---------------------------------------------------------------- report

/** Every module with remaining calls in the stage-1 rows, classified. */
export function buildReport({ root }) {
  const rowsFile = path.join(root, 'docs/migration/stage-1-modules.rows.jsonl');
  const rows = readFileSync(rowsFile, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const listed = rows.map((r) => r.module);
  const sites = auditSites(root, listed);
  const project = newProject(root, false);
  const modules = [];
  for (const module of listed) {
    const remaining = sites.filter(
      (s) => s.module === module && !/\.mongo\.adapter\.ts$/.test(s.file),
    );
    if (remaining.length === 0) continue;
    const plan = planModule({ root, module, sites, project });
    const reasons = {};
    const primary = {};
    const only = {};
    let movable = 0;
    let todo = 0;
    for (const entry of plan.perCall) {
      const own = entry.refusals.map((r) => r.reason);
      const fileRel = entry.site.file.replace(`${API_SRC}/`, '');
      const member = entry.move?.member;
      const scoped = plan.moduleRefusals
        .filter((r) => r.scope && r.scope.file === fileRel && r.scope.member === member)
        .map((r) => r.reason);
      const all = [...new Set([...own, ...scoped])];
      if (all.length === 0) {
        movable += 1;
        if ((entry.todos ?? []).length > 0) todo += 1;
        continue;
      }
      for (const reason of all) reasons[reason] = (reasons[reason] ?? 0) + 1;
      const first = PRIMARY.find((r) => all.includes(r)) ?? all[0];
      primary[first] = (primary[first] ?? 0) + 1;
      if (all.length === 1) only[all[0]] = (only[all[0]] ?? 0) + 1;
    }
    modules.push({
      module,
      calls: remaining.length,
      movable,
      movableWithTodo: todo,
      refused: remaining.length - movable,
      reasons,
      primary,
      only,
      writable:
        plan.refusals.length === 0 && plan.perCall.every((e) => e.refusals.length === 0),
    });
  }
  const totals = {
    modules: modules.length,
    calls: modules.reduce((n, m) => n + m.calls, 0),
    movable: modules.reduce((n, m) => n + m.movable, 0),
    movableWithTodo: modules.reduce((n, m) => n + m.movableWithTodo, 0),
    refused: modules.reduce((n, m) => n + m.refused, 0),
    writableModules: modules.filter((m) => m.writable).length,
    writableCalls: modules
      .filter((m) => m.writable)
      .reduce((n, m) => n + m.calls, 0),
  };
  const reasonTotals = {};
  const primaryTotals = {};
  const onlyTotals = {};
  for (const m of modules) {
    for (const [reason, n] of Object.entries(m.reasons)) {
      reasonTotals[reason] = (reasonTotals[reason] ?? 0) + n;
    }
    for (const [reason, n] of Object.entries(m.primary)) {
      primaryTotals[reason] = (primaryTotals[reason] ?? 0) + n;
    }
    for (const [reason, n] of Object.entries(m.only)) {
      onlyTotals[reason] = (onlyTotals[reason] ?? 0) + n;
    }
  }
  return { modules, totals, reasonTotals, primaryTotals, onlyTotals };
}

export function formatReport(report) {
  const lines = [
    '| Module | Calls | Can move | Refused | Moved with a TODO | Whole module | Refusals (calls per reason) |',
    '| --- | ---: | ---: | ---: | ---: | --- | --- |',
  ];
  for (const m of report.modules) {
    const reasons = Object.entries(m.reasons)
      .sort((a, b) => b[1] - a[1])
      .map(([r, n]) => `${r} ${n}`)
      .join(', ');
    lines.push(
      `| ${m.module} | ${m.calls} | ${m.movable} | ${m.refused} | ${m.movableWithTodo} | ${m.writable ? 'yes' : 'no'} | ${reasons || '-'} |`,
    );
  }
  const t = report.totals;
  lines.push(
    '',
    `Totals: ${t.modules} modules, ${t.calls} calls; ${t.movable} can move (${t.movableWithTodo} of them with a TODO), ${t.refused} refused. Whole modules it can write today: ${t.writableModules} (${t.writableCalls} calls).`,
    '',
    `Top refusal reasons. "First reason" counts each refused call once, under the first of its reasons in the order ${PRIMARY.join(', ')}, so that column sums to the refused total. "Any reason" counts a call under every reason it has. "Only reason" counts the calls that one reason alone refuses.`,
    '',
    '| Reason | First reason | Any reason | Only reason | What it means |',
    '| --- | ---: | ---: | ---: | --- |',
  );
  for (const [reason, n] of Object.entries(report.reasonTotals).sort(
    (a, b) => (report.primaryTotals[b[0]] ?? 0) - (report.primaryTotals[a[0]] ?? 0) || b[1] - a[1],
  )) {
    lines.push(
      `| ${reason} | ${report.primaryTotals[reason] ?? 0} | ${n} | ${report.onlyTotals[reason] ?? 0} | ${REASONS[reason] ?? reason} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- write

export async function writeModule({ root, module, ticket }) {
  const plan = planModule({ root, module, typed: true });
  if (plan.calls.length === 0) {
    return { ok: false, plan, message: `No remaining calls in ${module}.` };
  }
  if (plan.refusals.length > 0) return { ok: false, plan };
  const rendered = renderModuleFiles(plan, { root, ticket });
  if (rendered.refusals?.length) {
    plan.refusals.push(...rendered.refusals);
    return { ok: false, plan };
  }
  const format = await formatter(root);
  const written = [];
  for (const [file, text] of Object.entries(rendered.files)) {
    const full = path.join(root, file);
    const out = file.endsWith('.ts') ? await format(full, text) : text;
    writeFileSync(full, out);
    written.push(file);
  }
  return { ok: true, plan, written, notes: rendered.notes };
}

async function formatter(root) {
  for (const base of [root, CODEMOD_REPO]) {
    const entry = path.join(base, 'node_modules/prettier/index.mjs');
    if (!existsSync(entry)) continue;
    const prettier = await import(pathToFileURL(entry).href);
    return async (file, text) => {
      const options = (await prettier.resolveConfig(file)) ?? {};
      // Some layouts (a member chain) settle only on a second pass.
      let out = text;
      for (let pass = 0; pass < 3; pass += 1) {
        const next = await prettier.format(out, { ...options, filepath: file });
        if (next === out) break;
        out = next;
      }
      return out;
    };
  }
  return async (_file, text) => text;
}

// ---------------------------------------------------------------- CLI

function printPlan(plan, out) {
  const { names } = plan;
  out(`${plan.calls.length} calls in ${plan.module} (the call-site audit's count).`);
  if (plan.refusals.length > 0) {
    out(`Refused: the codemod changes nothing in ${plan.module}.`);
    for (const r of plan.refusals) {
      out(`  - ${r.reason}: ${r.text} (${r.where}${r.detail ? `: ${r.detail}` : ''})`);
    }
    return;
  }
  out(`Port ${names.port}, adapter ${names.adapter}, provider ${names.provider}:`);
  for (const m of plan.methods) {
    out(
      `  - ${m.name}(${m.params.map((p) => p.name).join(', ')}): ${m.site.method} on ${m.model} from ${m.site.enclosing} (${m.site.file}:${m.site.line})`,
    );
    for (const todo of plan.perCall.find((e) => e.move?.call === m.call)?.todos ?? []) {
      out(`      TODO: ${todo.text}`);
    }
  }
  const dir = `${API_SRC}/${plan.module}`;
  out('Writes:');
  for (const file of Object.values(names.files)) out(`  ${dir}/${file}`);
  out('Edits: the service, the Nest module that provides it, specs that construct it, and the lint list.');
}

export async function main(argv = process.argv.slice(2), io = console) {
  const opt = (name) => {
    const at = argv.indexOf(name);
    return at === -1 ? undefined : argv[at + 1];
  };
  const root = path.resolve(opt('--root') ?? CODEMOD_REPO);
  const ticket = opt('--ticket') ?? '#6767';
  const out = (line) => io.log(line);
  if (argv.includes('--report')) {
    const report = buildReport({ root });
    if (argv.includes('--json')) out(JSON.stringify(report, null, 2));
    else out(formatReport(report));
    return 0;
  }
  const module = opt('--module');
  if (!module) {
    io.error(
      'usage: stage1-port.mjs --module <folder under apps/api/src> [--write] [--ticket #N] [--root <repo>]\n       stage1-port.mjs --report [--json] [--root <repo>]',
    );
    return 2;
  }
  if (!argv.includes('--write')) {
    const plan = planModule({ root, module, typed: true });
    printPlan(plan, out);
    out('(dry run: nothing written; add --write to apply)');
    return plan.refusals.length > 0 ? 1 : 0;
  }
  const result = await writeModule({ root, module, ticket });
  printPlan(result.plan, out);
  if (!result.ok) {
    if (result.message) out(result.message);
    out('Refused: nothing written.');
    return 1;
  }
  out('Written:');
  for (const file of result.written) out(`  ${file}`);
  for (const note of result.notes ?? []) out(`Note: ${note}`);
  out(
    'Next: regenerate the inventories (npm run audit:call-sites, audit:mongo-feature-inventory and audit:transaction-inventory -w gogocash-api), finish every TODO(codemod), and record the routes before the move.',
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error?.stack ?? String(error));
      process.exit(3);
    },
  );
}
