/**
 * The files the stage-1 codemod writes and the edits it makes (#6767, task 1).
 * `renderModuleFiles(plan)` answers `{ files: { <repo path>: <text> }, notes,
 * refusals }`; nothing here writes to disk. The shapes copy the merged Parts:
 * the port and adapter of #6697 and #6400 Part 1, the in-memory fake of #6697
 * and #6753, the real-MongoDB harness of #6400 Part 1, and the recorded specs
 * of #6395 Part 2 with the command log of #6396.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { Node, Project, SyntaxKind, ts } from 'ts-morph';

const API_SRC = 'apps/api/src';
const ONE_ROW = new Set([
  'findOne',
  'findById',
  'findOneAndUpdate',
  'findByIdAndUpdate',
  'findOneAndDelete',
  'findByIdAndDelete',
  'findOneAndReplace',
]);
const WRITES = new Set([
  'create',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'findOneAndUpdate',
  'findByIdAndUpdate',
  'findOneAndDelete',
  'findByIdAndDelete',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
]);
const GLOBAL_TYPES = new Set(
  'string number boolean unknown any void null undefined never object bigint symbol Date Record Array ReadonlyArray Promise Partial Required Readonly Pick Omit Map Set RegExp Error true false'.split(
    ' ',
  ),
);
const TODO = 'TODO(codemod)';

const rel = (fromDir, toFile) => {
  let r = path.posix.relative(fromDir, toFile).replace(/\.ts$/, '');
  if (!r.startsWith('.')) r = `./${r}`;
  return r;
};

/** Every file under `dir` whose name passes `keep`. */
function walk(dir, keep, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, keep, out);
    else if (keep(full)) out.push(full);
  }
  return out;
}

// ------------------------------------------------------------- schema

/** The schema class of a model, read from the file the service imports it from. */
function schemaOf(plan, move) {
  const service = plan.sources.get(move.file);
  const imp = service
    .getImportDeclarations()
    .find((d) =>
      d.getNamedImports().some((n) => n.getName() === move.model),
    );
  let file;
  if (imp) {
    file = imp.getModuleSpecifierSourceFile();
    if (!file) {
      const spec = imp.getModuleSpecifierValue();
      const base = spec.startsWith('src/')
        ? path.join(plan.root, 'apps/api', spec)
        : path.join(path.dirname(service.getFilePath()), spec);
      const full = `${base}.ts`;
      if (existsSync(full)) {
        file =
          plan.project.getSourceFile(full) ??
          plan.project.addSourceFileAtPath(full);
      }
    }
  } else if (service.getClass(move.model)) {
    file = service;
  }
  const cls = file?.getClass(move.model);
  if (!cls) return undefined;
  const schemaDecorator = cls.getDecorator('Schema');
  const options = schemaDecorator
    ?.getArguments()[0]
    ?.asKind(SyntaxKind.ObjectLiteralExpression);
  const option = (name) =>
    options
      ?.getProperty(name)
      ?.asKind(SyntaxKind.PropertyAssignment)
      ?.getInitializer();
  const collectionNode = option('collection');
  let collection;
  if (collectionNode && Node.isStringLiteral(collectionNode)) {
    collection = collectionNode.getLiteralValue();
  } else if (collectionNode && Node.isIdentifier(collectionNode)) {
    const decl = file.getVariableDeclaration(collectionNode.getText());
    const init = decl?.getInitializer();
    if (init && Node.isStringLiteral(init)) collection = init.getLiteralValue();
  }
  const props = [];
  for (const prop of cls.getProperties()) {
    const decorator = prop.getDecorator('Prop');
    if (!decorator) continue;
    const arg = decorator.getArguments()[0];
    const obj = arg?.asKind(SyntaxKind.ObjectLiteralExpression);
    const get = (name) =>
      obj
        ?.getProperty(name)
        ?.asKind(SyntaxKind.PropertyAssignment)
        ?.getInitializer();
    props.push({
      name: prop.getName(),
      optional: prop.hasQuestionToken(),
      typeText: prop.getTypeNode()?.getText() ?? 'unknown',
      type: get('type')?.getText() ?? (arg && !obj ? arg.getText() : undefined),
      required: get('required')?.getText() === 'true',
      enumNode: get('enum'),
      defaultText: get('default')?.getText(),
      maxlength: Number(get('maxlength')?.getText()) || undefined,
      min: get('min')?.getText(),
    });
  }
  return {
    file,
    fileRel: path
      .relative(plan.root, file.getFilePath())
      .split(path.sep)
      .join('/'),
    cls,
    collection,
    timestamps: option('timestamps')?.getText() === 'true',
    versionKey: option('versionKey')?.getText() !== 'false',
    props,
  };
}

/** A sample value for a schema property, and the names it needs imported. */
function sampleFor(prop, n = 1) {
  const kind = (prop.type ?? prop.typeText).replace(/\s/g, '');
  const needs = [];
  if (prop.enumNode) {
    const e = prop.enumNode;
    if (Node.isArrayLiteralExpression(e)) {
      const first = e.getElements()[0];
      if (first && Node.isSpreadElement(first)) {
        needs.push(first.getExpression().getText());
        return { text: `${first.getExpression().getText()}[${n - 1}]`, needs };
      }
      if (first) {
        const el = e.getElements()[Math.min(n - 1, e.getElements().length - 1)];
        return { text: el.getText(), needs };
      }
    }
    return { text: `'${TODO} ${prop.name}'`, needs, todo: true };
  }
  if (/^(String|string)$/.test(kind)) {
    let text = `${prop.name}-${n}`;
    if (prop.maxlength && text.length > prop.maxlength) {
      text = text.slice(text.length - prop.maxlength);
    }
    return { text: `'${text}'`, needs };
  }
  if (/^(Number|number)$/.test(kind)) {
    const min = Number(prop.min);
    return { text: String((Number.isFinite(min) ? min : 0) + n), needs };
  }
  if (/^(Date)$/.test(kind)) {
    return {
      text: `new Date('2026-01-0${Math.min(n, 9)}T00:00:00.000Z')`,
      needs,
    };
  }
  if (/^(Boolean|boolean)$/.test(kind)) return { text: n % 2 ? 'true' : 'false', needs };
  if (/ObjectId/.test(kind)) {
    return { text: `new Types.ObjectId('${'0'.repeat(23)}${n}')`, needs };
  }
  if (/^\[|\[\]$/.test(kind)) return { text: '[]', needs };
  return { text: `'${TODO} ${prop.name}'`, needs, todo: true };
}

/** The `Stored<Model>` row type, from the schema's properties. */
function storedType(schema, name, imports) {
  const lines = [
    `/** A ${schema.cls.getName()} row as the store answers it: plain, no document methods. */`,
    `export type ${name} = {`,
    `  _id: Types.ObjectId;`,
  ];
  imports.add('mongoose|Types|type');
  for (const prop of schema.props) {
    const optional = prop.optional || !prop.required ? '?' : '';
    lines.push(`  ${prop.name}${optional}: ${prop.typeText};`);
    for (const id of typeNames(prop.typeText)) {
      const from = importSourceOf(schema.file, id) ?? {
        spec: schema.fileRel,
        local: true,
      };
      imports.add(`${from.spec}|${id}|type`);
    }
  }
  if (schema.timestamps) {
    lines.push('  createdAt?: Date;', '  updatedAt?: Date;');
  }
  if (schema.versionKey) lines.push('  __v?: number;');
  lines.push('};');
  return lines.join('\n');
}

const typeNames = (text) =>
  [...new Set(text.match(/\b[A-Za-z_$][\w$]*\b/g) ?? [])].filter(
    (name) => !GLOBAL_TYPES.has(name) && !/^\d/.test(name),
  );

/** Where a file imports `name` from (as a repo path or a package), if it does. */
function importSourceOf(file, name) {
  for (const decl of file.getImportDeclarations()) {
    const named = decl.getNamedImports().find((n) => n.getName() === name);
    const isDefault = decl.getDefaultImport()?.getText() === name;
    if (!named && !isDefault) continue;
    const spec = decl.getModuleSpecifierValue();
    if (spec.startsWith('.')) {
      const dir = path.dirname(
        path.relative(
          path.join(file.getProject().getCompilerOptions().baseUrl ?? '', '..'),
          file.getFilePath(),
        ),
      );
      return {
        spec: normaliseRepoPath(file, spec),
        local: true,
        isDefault,
        dir,
      };
    }
    return { spec, local: false, isDefault };
  }
  return undefined;
}

/** A relative import of `file`, as a repo path (`apps/api/src/...`). */
function normaliseRepoPath(file, spec) {
  const full = path.resolve(path.dirname(file.getFilePath()), spec);
  const marker = `${path.sep}${API_SRC.split('/').join(path.sep)}${path.sep}`;
  const at = full.lastIndexOf(marker);
  return at === -1
    ? full
    : `${API_SRC}/${full.slice(at + marker.length).split(path.sep).join('/')}`;
}

/** Import lines for a set of `spec|name|kind` entries, relative to `dir`. */
function importLines(entries, dir) {
  const bySpec = new Map();
  for (const entry of entries) {
    const [spec, name, kind] = entry.split('|');
    const key = spec.startsWith(API_SRC) ? rel(dir, spec) : spec;
    const list = bySpec.get(key) ?? new Map();
    // A value import wins over a type import of the same name.
    if (list.get(name) !== 'value') list.set(name, kind);
    bySpec.set(key, list);
  }
  const external = [];
  const local = [];
  for (const [spec, names] of [...bySpec.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const parts = [...names.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, kind]) => (kind === 'type' ? `type ${name}` : name));
    const allTypes = [...names.values()].every((k) => k === 'type');
    const line = allTypes
      ? `import type { ${[...names.keys()].sort().join(', ')} } from '${spec}';`
      : `import { ${parts.join(', ')} } from '${spec}';`;
    (spec.startsWith('.') || spec.startsWith('src/') ? local : external).push(
      line,
    );
  }
  return [external.join('\n'), local.join('\n')].filter(Boolean).join('\n\n');
}

// ------------------------------------------------------------- params

function paramInfo(plan, move, param) {
  const decl = param.decl;
  let typeText;
  let optional = false;
  if (
    (Node.isParameterDeclaration(decl) || Node.isVariableDeclaration(decl)) &&
    decl.getTypeNode()
  ) {
    typeText = decl.getTypeNode().getText();
    optional =
      Node.isParameterDeclaration(decl) &&
      (decl.hasQuestionToken() || decl.hasInitializer());
  } else {
    const type = param.id.getType();
    const widened = type.isLiteral() ? type.getBaseTypeOfLiteralType() : type;
    typeText = widened.getText(
      move.enclosingFn,
      ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
        ts.TypeFormatFlags.NoTruncation,
    );
    if (/import\(/.test(typeText)) typeText = 'unknown';
  }
  if (optional && !/\bundefined\b/.test(typeText)) typeText = `${typeText} | undefined`;
  const usedAsObjectId = move.end
    .getDescendantsOfKind(SyntaxKind.NewExpression)
    .some(
      (n) =>
        /ObjectId$/.test(n.getExpression().getText()) &&
        n.getArguments().some((a) => a.getText() === param.name),
    );
  const isLimit = move.steps.some(
    (s) =>
      s.name === 'limit' &&
      s.call.getArguments()[0]?.getText() === param.name,
  );
  return { name: param.name, typeText, usedAsObjectId, isLimit };
}

/** A sample argument for a parameter: `a` and `b` differ. */
function sampleArg(param, which, ctx) {
  const t = param.typeText.replace(/\s*\|\s*undefined/, '');
  if (param.isLimit) return which === 'limit' ? '2' : '10';
  if (param.usedAsObjectId) {
    return `'${which === 'b' ? '65a1000000000000000000b2' : '65a1000000000000000000a1'}'`;
  }
  if (ctx?.updateParams?.has(param.name)) {
    return `{ $set: { ${ctx.updateField}: '${ctx.updateField}-changed' } }`;
  }
  if (ctx?.valueParams?.has(param.name)) return ctx.valueRow;
  if (t === 'string') return `'${param.name}-${which === 'b' ? 'b' : 'a'}'`;
  if (t === 'number') return which === 'b' ? '2' : '1';
  if (t === 'boolean') return which === 'b' ? 'false' : 'true';
  if (t === 'Date') {
    return `new Date('2026-01-0${which === 'b' ? 2 : 1}T00:00:00.000Z')`;
  }
  return `undefined as never /* ${TODO}: a ${param.name} */`;
}

// ------------------------------------------------------------- per method

function returnTypeOf(move, storedName) {
  const m = move.site.method;
  if (move.use === 'unused') return 'void';
  if (move.hydrated) {
    if (m === 'create') return storedName;
    if (ONE_ROW.has(m)) return `${storedName} | null`;
    return `${storedName}[]`;
  }
  if (move.lean) {
    if (ONE_ROW.has(m)) return `${storedName} | null`;
    return `${storedName}[]`;
  }
  if (m === 'countDocuments' || m === 'estimatedDocumentCount') return 'number';
  if (m === 'exists') return '{ _id: unknown } | null';
  if (m === 'distinct') return 'unknown[]';
  if (m === 'deleteOne' || m === 'deleteMany') {
    return '{ acknowledged: boolean; deletedCount: number }';
  }
  if (['updateOne', 'updateMany', 'replaceOne'].includes(m)) {
    return '{ acknowledged: boolean; matchedCount: number; modifiedCount: number; upsertedCount: number; upsertedId: unknown }';
  }
  return 'unknown';
}

function adapterBody(move, adapterMember, storedName, ret) {
  let chain = move.end.getText();
  if (adapterMember !== move.member) {
    chain = chain.replace(`this.${move.member}`, `this.${adapterMember}`);
  }
  if (ret === 'void') return `await ${chain};`;
  if (move.hydrated) {
    if (move.site.method === 'create') {
      return `const created = await ${chain};\n    return created.toObject() as unknown as ${storedName};`;
    }
    return `const found = await ${chain};\n    return found ? (found.toObject() as unknown as ${storedName}) : null;`;
  }
  return `return (await ${chain}) as unknown as ${ret};`;
}

function chainSummary(move) {
  const steps = move.steps.map((s) => `.${s.name}()`).join('');
  return `\`${move.site.method}\`${steps ? ` with \`${steps}\`` : ''}`;
}

// ------------------------------------------------------------- render

export function renderModuleFiles(plan, { root, ticket }) {
  plan.root = root;
  const { names } = plan;
  const dir = `${API_SRC}/${plan.module}`;
  const files = {};
  const notes = [];
  const refusals = [];

  // One adapter member per model.
  const modelMembers = new Map();
  for (const m of plan.methods) {
    if (!modelMembers.has(m.model)) {
      const taken = new Set(modelMembers.values());
      modelMembers.set(m.model, taken.has(m.member) ? `${m.member}${m.model}` : m.member);
    }
  }
  const schemas = new Map();
  for (const m of plan.methods) {
    if (!schemas.has(m.model)) schemas.set(m.model, schemaOf(plan, m));
  }
  const storedNames = new Map(
    [...schemas.keys()].map((model) => [model, `Stored${model}`]),
  );

  // ---- port
  const portImports = new Set();
  const storedBlocks = [];
  for (const [model, schema] of schemas) {
    if (!schema) {
      notes.push(`no schema class found for ${model}: its row type is Record<string, unknown>`);
      storedBlocks.push(
        `/** A ${model} row as the store answers it. ${TODO}: name its fields. */\nexport type ${storedNames.get(model)} = Record<string, unknown>;`,
      );
      continue;
    }
    storedBlocks.push(storedType(schema, storedNames.get(model), portImports));
  }
  const methodInfo = plan.methods.map((m) => {
    const params = m.params.map((p) => paramInfo(plan, m, p));
    const storedName = storedNames.get(m.model);
    const ret = returnTypeOf(m, storedName);
    const service = plan.sources.get(m.file);
    for (const p of params) {
      for (const id of typeNames(p.typeText)) {
        const from = importSourceOf(service, id);
        if (from) portImports.add(`${from.spec}|${id}|type`);
        else if (service.getTypeAlias(id) || service.getInterface(id) || service.getEnum(id)) {
          const decl = service.getTypeAlias(id) ?? service.getInterface(id) ?? service.getEnum(id);
          if (!decl.isExported()) decl.setIsExported(true);
          portImports.add(`${m.file.replace(/\.ts$/, '')}|${id}|type`);
          notes.push(`exported ${id} from ${m.file} for the port's signature`);
        }
      }
    }
    const todos =
      plan.perCall.find((e) => e.move?.call === m.call)?.todos ?? [];
    return { move: m, params, storedName, ret, todos };
  });
  const portMethods = methodInfo
    .map(({ move, params, ret, todos }) => {
      const doc = [
        `  /**`,
        `   * ${move.site.enclosing}: ${chainSummary(move)} on ${move.model}, as the service sent it.`,
        ...todos.map((t) => `   * ${TODO}: ${t.text}.`),
        `   * ${TODO}: say what it promises (order, missing rows, duplicates).`,
        `   * A store failure throws.`,
        `   */`,
      ];
      return `${doc.join('\n')}\n  abstract ${move.name}(${params
        .map((p) => `${p.name}: ${p.typeText}`)
        .join(', ')}): Promise<${ret}>;`;
    })
    .join('\n\n');
  files[`${dir}/${names.files.port}`] = [
    `/**`,
    ` * ${names.port}: the data-access port of \`${plan.module}\` (${ticket}; written by`,
    ` * scripts/migration/codemod/stage1-port.mjs). The service reads and writes`,
    ` * ${[...schemas.values()].map((s) => (s?.collection ? `\`${s.collection}\`` : 'its collection')).join(' and ')} only through it. \`${names.adapter}\` is the MongoDB side,`,
    ` * and every adapter runs \`${names.files.contract}\`.`,
    ` *`,
    ` * Every method is a query the service sent before the move, call for call.`,
    ` * ${TODO}: say what crosses the port (ids, times) and what stays in the service.`,
    ` */`,
    importLines(portImports, dir),
    '',
    storedBlocks.join('\n\n'),
    '',
    `export abstract class ${names.port} {`,
    portMethods,
    `}`,
    '',
  ].join('\n');

  // ---- adapter
  const adapterImports = new Set([
    '@nestjs/common|Injectable|value',
    '@nestjs/common|Provider|type',
    '@nestjs/mongoose|InjectModel|value',
    'mongoose|Model|type',
    `${dir}/${names.base}.port|${names.port}|value`,
  ]);
  for (const name of storedNames.values()) {
    adapterImports.add(`${dir}/${names.base}.port|${name}|type`);
  }
  const movedTop = new Map();
  for (const m of plan.methods) {
    const service = plan.sources.get(m.file);
    for (const imp of m.imports) {
      const from = importSourceOf(service, imp.name);
      if (!from) continue;
      const typeOnly =
        imp.decl.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)?.isTypeOnly() ||
        (Node.isImportSpecifier(imp.decl) && imp.decl.isTypeOnly());
      adapterImports.add(`${from.spec}|${imp.name}|${typeOnly ? 'type' : 'value'}`);
    }
    for (const top of m.topLevel) {
      movedTop.set(top.name, { ...top, file: m.file });
    }
    for (const p of methodInfo.find((i) => i.move === m).params) {
      for (const id of typeNames(p.typeText)) {
        const from = importSourceOf(service, id);
        if (from) adapterImports.add(`${from.spec}|${id}|type`);
        else if (service.getTypeAlias(id) || service.getInterface(id) || service.getEnum(id)) {
          adapterImports.add(`${m.file.replace(/\.ts$/, '')}|${id}|type`);
        }
      }
    }
  }
  for (const [model, schema] of schemas) {
    if (schema) adapterImports.add(`${schema.fileRel.replace(/\.ts$/, '')}|${model}|value`);
    else {
      const service = plan.sources.get(plan.methods.find((m) => m.model === model).file);
      const from = importSourceOf(service, model);
      if (from) adapterImports.add(`${from.spec}|${model}|value`);
    }
  }
  // Top-level declarations the moved calls read: moved when nothing else in
  // the service reads them, otherwise exported and imported.
  const movedBlocks = [];
  const removeFromService = new Map();
  for (const [name, top] of movedTop) {
    const service = plan.sources.get(top.file);
    const movedRanges = plan.methods
      .filter((m) => m.file === top.file)
      .map((m) => m.end);
    const others = service
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter(
        (id) =>
          id.getText() === name &&
          !movedRanges.some((r) => id.getPos() >= r.getPos() && id.getEnd() <= r.getEnd()) &&
          !(Node.isVariableDeclaration(id.getParent()) && id.getParent().getNameNode() === id) &&
          !(Node.isFunctionDeclaration(id.getParent()) && id.getParent().getNameNode() === id),
      );
    const statement = top.statement;
    const isSingleConst =
      Node.isVariableStatement(statement) &&
      statement.getDeclarations().length === 1;
    if (others.length === 0 && isSingleConst && !statement.isExported()) {
      movedBlocks.push(statement.getFullText().trim());
      removeFromService.set(name, { statement, file: top.file });
      // The moved declaration's own imports come along.
      for (const id of statement.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const from = importSourceOf(service, id.getText());
        if (from) adapterImports.add(`${from.spec}|${id.getText()}|value`);
      }
    } else {
      if (Node.isVariableStatement(statement) && !statement.isExported()) {
        statement.setIsExported(true);
        notes.push(`exported ${name} from ${top.file} for the adapter`);
      } else if (
        (Node.isFunctionDeclaration(statement) ||
          Node.isClassDeclaration(statement) ||
          Node.isEnumDeclaration(statement)) &&
        !statement.isExported()
      ) {
        statement.setIsExported(true);
        notes.push(`exported ${name} from ${top.file} for the adapter`);
      }
      adapterImports.add(`${top.file.replace(/\.ts$/, '')}|${name}|value`);
    }
  }
  const ctorParams = [...modelMembers.entries()]
    .map(
      ([model, member]) =>
        `    @InjectModel(${model}.name)\n    private readonly ${member}: Model<${model}>,`,
    )
    .join('\n');
  const adapterMethods = methodInfo
    .map(({ move, params, storedName, ret }) => {
      const member = modelMembers.get(move.model);
      return `  async ${move.name}(${params
        .map((p) => `${p.name}: ${p.typeText}`)
        .join(', ')}): Promise<${ret}> {\n    ${adapterBody(move, member, storedName, ret)}\n  }`;
    })
    .join('\n\n');
  files[`${dir}/${names.files.adapter}`] = [
    importLines(adapterImports, dir),
    '',
    movedBlocks.join('\n\n'),
    movedBlocks.length ? '' : null,
    `/**`,
    ` * \`${names.port}\` on MongoDB (${ticket}; written by the stage-1 codemod). Each`,
    ` * method sends the query the service sent before the move, call for call:`,
    ...methodInfo.map(
      ({ move }) => ` * - \`${move.name}\`: ${chainSummary(move)} (was ${move.site.enclosing});`,
    ),
    ` * ${TODO}: check each line against main, then delete this marker.`,
    ` */`,
    `@Injectable()`,
    `export class ${names.adapter} extends ${names.port} {`,
    `  constructor(`,
    ctorParams,
    `  ) {`,
    `    super();`,
    `  }`,
    '',
    adapterMethods,
    `}`,
    '',
    `/** The ${plan.module} port, on MongoDB, for a module's providers. */`,
    `export const ${names.provider}: Provider = {`,
    `  provide: ${names.port},`,
    `  useClass: ${names.adapter},`,
    `};`,
    '',
  ]
    .filter((line) => line !== null)
    .join('\n');

  // ---- the Nest modules that provide a service
  const serviceClasses = [
    ...new Set(plan.methods.map((m) => m.cls?.getName()).filter(Boolean)),
  ];
  const moduleFiles = walk(path.join(root, API_SRC), (f) => f.endsWith('.module.ts'));
  let wired = 0;
  const providerModules = [];
  for (const full of moduleFiles) {
    const text = readFileSync(full, 'utf8');
    if (!serviceClasses.some((c) => new RegExp(`\\b${c}\\b`).test(text))) continue;
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile('m.ts', text);
    let changed = false;
    for (const cls of file.getClasses()) {
      const decorator = cls.getDecorator('Module');
      const providers = decorator
        ?.getArguments()[0]
        ?.asKind(SyntaxKind.ObjectLiteralExpression)
        ?.getProperty('providers')
        ?.asKind(SyntaxKind.PropertyAssignment)
        ?.getInitializer()
        ?.asKind(SyntaxKind.ArrayLiteralExpression);
      if (!providers) continue;
      const elements = providers.getElements();
      const at = elements.findIndex((e) => serviceClasses.includes(e.getText()));
      if (at === -1) continue;
      if (elements.some((e) => e.getText() === names.provider)) continue;
      providers.insertElement(at + 1, names.provider);
      changed = true;
      providerModules.push({ full, className: cls.getName() });
    }
    if (!changed) continue;
    const moduleRel = path.relative(root, full).split(path.sep).join('/');
    file.addImportDeclaration({
      namedImports: [names.provider],
      moduleSpecifier: rel(path.posix.dirname(moduleRel), `${dir}/${names.files.adapter}`),
    });
    files[moduleRel] = file.getFullText();
    wired += 1;
  }
  if (wired === 0) {
    refusals.push({
      reason: 'no-module',
      text: 'no Nest module provides the service',
      where: serviceClasses.join(', '),
    });
  }

  // ---- specs and scripts that construct a service, or list it as a provider
  const constructors = new Map();
  for (const m of plan.methods) {
    const ctor = m.cls?.getConstructors()[0];
    if (!ctor) continue;
    const params = ctor.getParameters();
    constructors.set(m.cls.getName(), {
      modelIndexes: params
        .map((p, i) => (p.getDecorators().some((d) => d.getName() === 'InjectModel') ? i : -1))
        .filter((i) => i >= 0),
    });
  }
  const specRoots = ['apps/api/src', 'apps/api/test', 'apps/api/scripts'].map((d) => path.join(root, d));
  const candidates = specRoots.flatMap((d) =>
    walk(d, (f) => f.endsWith('.ts') && !f.endsWith('.d.ts')),
  );
  for (const full of candidates) {
    const relFile = path.relative(root, full).split(path.sep).join('/');
    if (files[relFile] !== undefined) continue;
    const text = readFileSync(full, 'utf8');
    if (!serviceClasses.some((c) => text.includes(c))) continue;
    if (!/\.spec\.ts$|^apps\/api\/(test|scripts)\//.test(relFile)) continue;
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile('s.ts', text);
    let usesAdapter = false;
    let usesProvider = false;
    for (const nw of file.getDescendantsOfKind(SyntaxKind.NewExpression).reverse()) {
      const name = nw.getExpression().getText();
      const info = constructors.get(name);
      if (!info) continue;
      const args = nw.getArguments();
      const modelArgs = info.modelIndexes.map((i) => args[i]).filter(Boolean);
      if (modelArgs.length === 0) continue;
      const wrapped = `new ${names.adapter}(${modelArgs.map((a) => a.getText()).join(', ')})`;
      const first = info.modelIndexes[0];
      const kept = args.map((a, i) =>
        i === first ? wrapped : info.modelIndexes.includes(i) ? null : a.getText(),
      ).filter((a) => a !== null);
      nw.replaceWithText(`new ${name}(${kept.join(', ')})`);
      usesAdapter = true;
    }
    for (const arr of file.getDescendantsOfKind(SyntaxKind.ArrayLiteralExpression)) {
      const parent = arr.getParent();
      if (!Node.isPropertyAssignment(parent) || parent.getName() !== 'providers') continue;
      const elements = arr.getElements();
      const at = elements.findIndex((e) => serviceClasses.includes(e.getText()));
      if (at === -1 || elements.some((e) => e.getText() === names.provider)) continue;
      arr.insertElement(at + 1, names.provider);
      usesProvider = true;
    }
    if (!usesAdapter && !usesProvider) continue;
    const named = [usesAdapter && names.adapter, usesProvider && names.provider].filter(Boolean);
    file.addImportDeclaration({
      namedImports: named,
      moduleSpecifier: rel(path.posix.dirname(relFile), `${dir}/${names.files.adapter}`),
    });
    files[relFile] = file.getFullText();
    notes.push(`${relFile}: ${named.join(' and ')} wired in`);
  }

  // ---- the lint list
  const lintFile = 'scripts/lint-model-injection.mjs';
  const lintFull = path.join(root, lintFile);
  if (existsSync(lintFull)) {
    const text = readFileSync(lintFull, 'utf8');
    const start = text.indexOf('MODULES_BEHIND_THE_LAYER = Object.freeze([');
    const close = start === -1 ? -1 : text.indexOf(']);', start);
    if (close !== -1) {
      files[lintFile] = `${text.slice(0, close)}  // ${ticket} (stage-1 codemod)\n  '${plan.module}',\n${text.slice(close)}`;
    }
  }

  // ---- the contract, the fake, the MongoDB harness and the recorded scaffold
  Object.assign(
    files,
    renderSpecs(plan, { dir, ticket, methodInfo, schemas, storedNames, modelMembers }),
  );
  const routes = routesReaching(plan, root);
  const hasRecorded = existsSync(path.join(root, dir)) &&
    readdirSync(path.join(root, dir)).some((f) => f.endsWith('.recorded.mongo.spec.ts'));
  if (hasRecorded) {
    notes.push(`a recorded spec already exists in ${dir}: no scaffold written`);
  } else {
    files[`${dir}/${names.files.recorded}`] = renderRecorded(plan, {
      dir,
      ticket,
      routes,
      schemas,
      providerModules,
      root,
    });
  }
  // ---- the service
  const serviceFiles = [...new Set(plan.methods.map((m) => m.file))];
  for (const file of serviceFiles) {
    const service = plan.sources.get(file);
    const moves = plan.methods
      .filter((m) => m.file === file)
      .sort((a, b) => b.end.getPos() - a.end.getPos());
    // toObject() on a hydrated result: the port already answers the plain row.
    const toObjectCalls = moves.flatMap((m) => m.toObjectUses);
    const edits = [
      ...moves.map((m) => ({
        node: m.end,
        text: `this.${names.member}.${m.name}(${m.params.map((p) => p.name).join(', ')})`,
      })),
      ...toObjectCalls.map((c) => ({
        node: c,
        text: c.getExpression().getExpression().getText(),
      })),
    ].sort((a, b) => b.node.getPos() - a.node.getPos());
    for (const edit of edits) edit.node.replaceWithText(edit.text);
    // The constructor: the first injected model becomes the port, the rest go.
    for (const cls of service.getClasses()) {
      const ctor = cls.getConstructors()[0];
      if (!ctor) continue;
      const modelParams = ctor
        .getParameters()
        .filter((p) => p.getDecorators().some((d) => d.getName() === 'InjectModel'));
      if (modelParams.length === 0) continue;
      const [first, ...rest] = modelParams;
      for (const p of rest.reverse()) p.remove();
      first.replaceWithText(`private readonly ${names.member}: ${names.port}`);
    }
    for (const { statement, file: f } of removeFromService.values()) {
      if (f === file) statement.remove();
    }
    pruneImports(service);
    service.addImportDeclaration({
      namedImports: [names.port],
      moduleSpecifier: `./${names.base}.port`,
    });
    const isLocal = (d) => /^(\.|src\/)/.test(d.getModuleSpecifierValue());
    const imps = service.getImportDeclarations();
    for (let i = 1; i < imps.length; i += 1) {
      if (!isLocal(imps[i - 1]) && isLocal(imps[i])) {
        const between = service.getFullText().slice(imps[i - 1].getEnd(), imps[i].getStart());
        if (!/\n[ \t]*\n/.test(between)) service.insertText(imps[i - 1].getEnd(), '\n');
        break;
      }
    }
    files[file] = service.getFullText();
  }

  return { files, notes, refusals };
}

/** Drops import names that nothing in the file reads any more. */
function pruneImports(file) {
  const used = new Set(
    file
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((id) => !id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration))
      .map((id) => id.getText()),
  );
  for (const decl of file.getImportDeclarations()) {
    for (const named of decl.getNamedImports()) {
      if (!used.has(named.getName())) named.remove();
    }
    const def = decl.getDefaultImport();
    if (def && !used.has(def.getText())) decl.removeDefaultImport();
    if (
      decl.getNamedImports().length === 0 &&
      !decl.getDefaultImport() &&
      !decl.getNamespaceImport()
    ) {
      decl.remove();
    }
  }
}

// ------------------------------------------------------------- routes

function routesReaching(plan, root) {
  const routes = [];
  const byService = new Map();
  for (const m of plan.methods) {
    const cls = m.cls?.getName();
    const fn = m.site.enclosing.split('.').pop();
    if (!cls) continue;
    byService.set(cls, new Set([...(byService.get(cls) ?? []), fn]));
  }
  const controllers = walk(path.join(root, API_SRC), (f) => f.endsWith('.controller.ts'));
  for (const full of controllers) {
    const text = readFileSync(full, 'utf8');
    if (![...byService.keys()].some((c) => text.includes(c))) continue;
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile('c.ts', text);
    const relFile = path.relative(root, full).split(path.sep).join('/');
    for (const cls of file.getClasses()) {
      const ctrl = cls.getDecorator('Controller');
      if (!ctrl) continue;
      const prefixArg = ctrl.getArguments()[0];
      const prefix = prefixArg && Node.isStringLiteral(prefixArg) ? prefixArg.getLiteralValue() : '';
      const guards = (cls.getDecorator('UseGuards')?.getArguments() ?? []).map((a) => a.getText());
      const members = new Map();
      for (const p of cls.getConstructors()[0]?.getParameters() ?? []) {
        const t = p.getTypeNode()?.getText();
        if (t && byService.has(t)) members.set(p.getName(), t);
      }
      for (const method of cls.getMethods()) {
        const http = method
          .getDecorators()
          .find((d) => ['Get', 'Post', 'Put', 'Patch', 'Delete'].includes(d.getName()));
        if (!http) continue;
        const reached = [];
        for (const call of method.getDescendantsOfKind(SyntaxKind.CallExpression)) {
          const callee = call.getExpression();
          if (!Node.isPropertyAccessExpression(callee)) continue;
          const base = callee.getExpression();
          if (
            Node.isPropertyAccessExpression(base) &&
            base.getExpression().getKind() === SyntaxKind.ThisKeyword &&
            members.has(base.getName()) &&
            byService.get(members.get(base.getName())).has(callee.getName())
          ) {
            reached.push(`${members.get(base.getName())}.${callee.getName()}`);
          }
        }
        if (reached.length === 0) continue;
        const subArg = http.getArguments()[0];
        const sub = subArg && Node.isStringLiteral(subArg) ? subArg.getLiteralValue() : '';
        const route = `/${[prefix, sub].filter(Boolean).join('/')}`
          .replace(/\/+/g, '/')
          .replace(/:([A-Za-z_]\w*)/g, '<$1>');
        routes.push({
          verb: http.getName().toUpperCase(),
          path: route,
          handler: `${cls.getName()}.${method.getName()}`,
          reached,
          guards,
          controller: relFile,
          guardImports: guards.map((g) => {
            const imp = file
              .getImportDeclarations()
              .find((d) => d.getNamedImports().some((n) => n.getName() === g));
            const spec = imp?.getModuleSpecifierValue();
            if (!spec) return { name: g, spec: undefined };
            if (spec.startsWith('.')) {
              return {
                name: g,
                spec: `src/${path.posix.join(path.posix.dirname(relFile.replace(`${API_SRC}/`, '')), spec)}`,
              };
            }
            return { name: g, spec };
          }),
        });
      }
    }
  }
  return routes;
}

function renderRecorded(plan, { dir, ticket, routes, schemas, providerModules, root }) {
  const { names } = plan;
  const reachedByRoute = new Set(routes.flatMap((r) => r.reached));
  const unrouted = plan.methods.filter(
    (m) => !reachedByRoute.has(`${m.cls?.getName()}.${m.site.enclosing.split('.').pop()}`),
  );
  const guards = new Map();
  for (const r of routes) {
    for (const g of r.guardImports) if (g.spec) guards.set(g.name, g.spec);
  }
  const collections = [...schemas.values()].map((s) => s?.collection).filter(Boolean);
  const mod = providerModules[0];
  const moduleImport = mod
    ? `import { ${mod.className} } from '${rel(dir, path.relative(root, mod.full).split(path.sep).join('/'))}';`
    : `// ${TODO}: import the Nest module that provides the service.`;
  const guardLines = [...guards.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, spec]) => `import { ${name} } from '${spec}';`);
  const steps = routes.map((r, i) => {
    const name = `${String(i + 1).padStart(2, '0')}-${r.verb.toLowerCase()}-${r.handler.split('.').pop()}`;
    const body = ['POST', 'PUT', 'PATCH'].includes(r.verb)
      ? `, body: { /* ${TODO}: a synthetic body */ }`
      : '';
    return `  // ${r.verb} ${r.path} reaches ${r.reached.join(', ')} (${r.controller}).\n  ['${name}', { method: '${r.verb}', path: '${r.path}'${body} }],`;
  });
  return `import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import type { Connection } from 'mongoose';

${guardLines.join('\n')}
import envConfig from 'src/config/env.config';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { mongoCommandLog } from 'src/test-support/recorded-service-call';

${moduleImport}

/**
 * ${ticket}: what clients see from the routes that reach the calls of
 * \`${plan.module}\`, recorded on the code BEFORE its move behind the data-access
 * layer (scaffold written by the stage-1 codemod). The real module on a real
 * MongoDB (\`npm run test:mongo\`; skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI), a frozen clock and stubbed guards. Every step also records
 * the driver commands on ${collections.map((c) => `\`${c}\``).join(' and ') || 'the module\'s collections'}.
 *
 * ${TODO}: seed synthetic rows, and add the found, missing, invalid-input and
 * store-failure cases for each route; then record on main with
 * RECORD_RESPONSES=1 before any move.
${unrouted.length ? ` * ${TODO}: no route reaches ${unrouted.map((m) => m.site.enclosing).join(', ')}; record those with recordedServiceCalls.\n` : ''} */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    ${mod ? mod.className : `/* ${TODO} */`},
  ],
})
class ${names.Base}RecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const STEPS: Array<[string, RecordedRequest]> = [
${steps.join('\n')}
];

describeLocalMongo('${plan.module}, recorded responses (${ticket})', () => {
  const connRef = (): Connection => connection();
  const { replay, connection } = useRecordedApp('${plan.module}', baseMongoUri!, {
    modules: [${names.Base}RecordedModule],
    guards: [${[...guards.keys()].sort().join(', ')}],
    user: RECORDED_HQ_ADMIN,
    mongo: { monitorCommands: true },
    newRowsIn: [${collections.map((c) => `'${c}'`).join(', ')}],
    effects: {
      commands: mongoCommandLog(connRef, [${collections.map((c) => `'${c}'`).join(', ')}]),
    },
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
`;
}

// ------------------------------------------------------------- contract

function renderSpecs(plan, { dir, ticket, methodInfo, schemas, storedNames, modelMembers }) {
  const { names } = plan;
  const files = {};
  const models = [...schemas.keys()];
  const primary = models[0];
  const schema = schemas.get(primary);
  const needs = new Set();
  const rowFactories = [];
  for (const model of models) {
    const s = schemas.get(model);
    const fields = [`    _id: new Types.ObjectId(),`];
    for (const prop of s?.props ?? []) {
      if (!prop.required) continue;
      const sample = sampleFor(prop, 1);
      for (const n of sample.needs) needs.add(`${s.fileRel.replace(/\.ts$/, '')}|${n}`);
      fields.push(`    ${prop.name}: ${sample.text},${sample.todo ? ` // ${TODO}` : ''}`);
    }
    rowFactories.push(
      `/** A synthetic ${model} row with every required field. */\nfunction ${rowFn(model)}(overrides: Row = {}): Row {\n  return {\n${fields.join('\n')}\n    ...overrides,\n  };\n}`,
    );
  }
  const describes = methodInfo.map((info) => renderMethodTests(info, schemas)).join('\n\n');
  const brokenCalls = methodInfo
    .map(({ move, params }) => {
      const args = params.map((p) => sampleArg(p, 'a', contextFor(move, params, schemas))).join(', ');
      return `      await expect(broken.${move.name}(${args})).rejects.toThrow();`;
    })
    .join('\n');
  const bySpec = new Map();
  for (const n of needs) {
    const [spec, name] = n.split('|');
    bySpec.set(spec, [...(bySpec.get(spec) ?? []), name]);
  }
  const neededImports = [...bySpec.entries()].map(
    ([spec, list]) => `import { ${[...new Set(list)].sort().join(', ')} } from '${rel(dir, spec)}';`,
  );
  const usesPlainRow = describes.includes('expectPlainRow(');
  const usesIdsOf = describes.includes('idsOf(');
  files[`${dir}/${names.files.contract}`] = `import { Types } from 'mongoose';
${usesPlainRow ? "\nimport { expectPlainRow } from 'src/test-support/mongo-port-contract';\n" : ''}
${neededImports.join('\n')}
import type { ${names.port} } from './${names.base}.port';

/**
 * The contract every \`${names.port}\` adapter keeps (${ticket}; scaffold written by the
 * stage-1 codemod). The fake store runs it in CI
 * (\`${names.files.fake}\`); a real replica set runs it with
 * \`npm run test:mongo\` (\`${names.files.mongo}\`). Data is synthetic.
 *
 * The codemod wrote the rows it can write mechanically: a decoy for each
 * equality predicate, limit + 1 rows, and tie rows for each sort key. Each
 * ${TODO} marks a case it could not write.
 */
export interface ${names.harness} {
  /** A port over the stores the suite empties before each test. */
  port(): ${names.port};
  /** Empties the store. */
  reset(): Promise<void>;
  /** Every row, read outside the port, without \`__v\`. */
  stored(): Promise<Row[]>;
  /** Writes rows exactly as given, outside the port. */
  store(...rows: Row[]): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): ${names.port};
}

type Row = Record<string, unknown>;

${rowFactories.join('\n\n')}
${usesIdsOf ? "\nconst idsOf = (rows: unknown): string[] =>\n  (rows as Row[]).map((row) => String(row._id));\n" : ''}
export function ${names.describe}(
  name: string,
  harness: () => ${names.harness},
): void {
  describe(\`${names.port} contract: \${name}\`, () => {
    let h: ${names.harness};
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

${describes}

    describe('a database failure', () => {
      it('makes every method throw, never an empty or zero answer', async () => {
        const broken = h.brokenPort();
${brokenCalls}
      });
    });
  });
}
`;
  files[`${dir}/${names.files.fake}`] = renderFake(plan, { ticket, schema, primary });
  files[`${dir}/${names.files.mongo}`] = renderMongoSpec(plan, { dir, ticket, schemas, modelMembers });
  return files;
}

const rowFn = (model) => `${model[0].toLowerCase()}${model.slice(1)}Row`;

function contextFor(move, params, schemas) {
  const roles = {
    updateOne: 1, updateMany: 1, findOneAndUpdate: 1, findByIdAndUpdate: 1,
  };
  const updateParams = new Set();
  const valueParams = new Set();
  const args = move.call.getArguments();
  if (move.site.method in roles) {
    const u = args[roles[move.site.method]];
    if (u && Node.isIdentifier(u)) updateParams.add(u.getText());
  }
  if (['create', 'insertMany', 'replaceOne', 'findOneAndReplace'].includes(move.site.method)) {
    const v = args[move.site.method === 'create' || move.site.method === 'insertMany' ? 0 : 1];
    if (v && Node.isIdentifier(v)) valueParams.add(v.getText());
  }
  const schema = schemas.get(move.model);
  const stringProp = schema?.props.find((p) => !p.required && /^(String|string)$/.test(p.type ?? p.typeText) && !p.enumNode)
    ?? schema?.props.find((p) => /^(String|string)$/.test(p.type ?? p.typeText) && !p.enumNode);
  const row = rowFn(move.model);
  return {
    updateParams,
    valueParams,
    updateField: stringProp?.name ?? 'note',
    valueRow: `(() => { const { _id: _omit, ...rest } = ${row}(); return rest; })()`,
  };
}

/** The filter's top-level predicates, as `{ key, value node }`. */
function predicatesOf(move) {
  const roles = {
    find: 0, findOne: 0, countDocuments: 0, deleteOne: 0, deleteMany: 0, exists: 0,
    updateOne: 0, updateMany: 0, findOneAndUpdate: 0, findOneAndDelete: 0,
    findOneAndReplace: 0, replaceOne: 0, distinct: 1,
  };
  if (!(move.site.method in roles)) return { predicates: [], other: [] };
  let filter = move.call.getArguments()[roles[move.site.method]];
  while (filter && (Node.isAsExpression(filter) || Node.isParenthesizedExpression(filter))) {
    filter = filter.getExpression();
  }
  if (filter && Node.isIdentifier(filter)) {
    const decl = move.call.getSourceFile().getVariableDeclaration(filter.getText());
    let init = decl?.getInitializer();
    while (init && (Node.isAsExpression(init) || Node.isParenthesizedExpression(init))) {
      init = init.getExpression();
    }
    filter = init;
  }
  const predicates = [];
  const other = [];
  if (!filter || !Node.isObjectLiteralExpression(filter)) return { predicates, other };
  for (const prop of filter.getProperties()) {
    if (Node.isShorthandPropertyAssignment(prop)) {
      predicates.push({ key: prop.getName(), value: prop.getNameNode(), text: prop.getName() });
      continue;
    }
    if (!Node.isPropertyAssignment(prop)) continue;
    const key = prop.getName().replace(/^['"]|['"]$/g, '');
    const value = prop.getInitializer();
    if (key.startsWith('$') || Node.isObjectLiteralExpression(value) || Node.isArrayLiteralExpression(value)) {
      other.push(prop.getText().replace(/\s+/g, ' '));
      continue;
    }
    predicates.push({ key, value, text: value.getText() });
  }
  return { predicates, other };
}

/** A predicate's stored value for the `a` or `b` arguments, or undefined if not mechanical. */
function valueFor(pred, params, which, ctx) {
  const v = pred.value;
  if (Node.isStringLiteral(v)) {
    return which === 'a' ? v.getText() : `'${v.getLiteralValue()}-decoy'`;
  }
  if (Node.isNumericLiteral(v)) return which === 'a' ? v.getText() : String(Number(v.getLiteralValue()) + 1);
  if (Node.isTrueLiteral(v) || Node.isFalseLiteral(v)) {
    return which === 'a' ? v.getText() : String(!(v.getText() === 'true'));
  }
  // An expression of the method's parameters (and of Types): substitute samples.
  const ids = [];
  const collect = (n) => {
    if (Node.isIdentifier(n)) {
      const parent = n.getParent();
      if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === n) return;
      ids.push(n);
      return;
    }
    n.forEachChild(collect);
  };
  collect(v);
  if (Node.isIdentifier(v)) ids.splice(0, ids.length, v);
  let text = v.getText();
  const start = v.getStart();
  const edits = [];
  for (const id of ids) {
    const name = id.getText();
    if (name === 'Types') continue;
    const param = params.find((p) => p.name === name);
    if (!param) return undefined;
    edits.push({ at: id.getStart() - start, len: name.length, text: sampleArg(param, which, ctx) });
  }
  if (edits.length === 0) return undefined;
  for (const e of edits.sort((a, b) => b.at - a.at)) {
    text = text.slice(0, e.at) + e.text + text.slice(e.at + e.len);
  }
  return text;
}

function sortSpecOf(move) {
  const step = move.steps.find((s) => s.name === 'sort');
  const arg = step?.call.getArguments()[0];
  if (!arg || !Node.isObjectLiteralExpression(arg)) return undefined;
  const keys = [];
  for (const prop of arg.getProperties()) {
    if (!Node.isPropertyAssignment(prop)) return undefined;
    const value = prop.getInitializer().getText().replace(/['"]/g, '');
    const dir = ['-1', 'desc', 'descending'].includes(value) ? -1 : ['1', 'asc', 'ascending'].includes(value) ? 1 : 0;
    if (!dir) return undefined;
    keys.push({ key: prop.getName().replace(/^['"]|['"]$/g, ''), dir });
  }
  return keys;
}

function sortValues(key, schema) {
  if (key === '_id') {
    return [`new Types.ObjectId('${'0'.repeat(23)}1')`, `new Types.ObjectId('${'0'.repeat(23)}2')`];
  }
  const prop = schema?.props.find((p) => p.name === key);
  if (!prop) return undefined;
  const kind = (prop.type ?? prop.typeText).replace(/\s/g, '');
  if (/^Date$/.test(kind)) {
    return [`new Date('2026-01-01T00:00:00.000Z')`, `new Date('2026-01-02T00:00:00.000Z')`];
  }
  if (/^(Number|number)$/.test(kind)) return ['1', '2'];
  if (/^(String|string)$/.test(kind) && !prop.enumNode) return [`'${key}-a'`, `'${key}-b'`];
  return undefined;
}

function renderMethodTests({ move, params }, schemas) {
  const schema = schemas.get(move.model);
  const row = rowFn(move.model);
  const ctx = contextFor(move, params, schemas);
  const argsA = params.map((p) => sampleArg(p, 'a', ctx)).join(', ');
  const { predicates, other } = predicatesOf(move);
  const tests = [];
  const todos = [];
  const m = move.site.method;
  const isList = (move.lean || move.hydrated) && !ONE_ROW.has(m) && !WRITES.has(m);
  const isOne = ONE_ROW.has(m) && !WRITES.has(m);
  const isCount = m === 'countDocuments';
  const isUpdate = ['findOneAndUpdate', 'findByIdAndUpdate', 'updateOne', 'updateMany'].includes(m);
  const isDelete = ['deleteOne', 'deleteMany', 'findOneAndDelete', 'findByIdAndDelete'].includes(m);
  const matchAll = [];
  for (const pred of predicates) {
    const a = valueFor(pred, params, 'a', ctx);
    if (a) matchAll.push([pred.key, a]);
  }
  /** A row matching every equality predicate, with `extra` entries on top. */
  const withBase = (...extra) => {
    const entries = new Map(matchAll);
    for (const [key, value] of extra) entries.set(key, value);
    const body = [...entries].map(([key, value]) => `${key}: ${value}`).join(', ');
    return body ? `${row}({ ${body} })` : `${row}()`;
  };
  for (const pred of predicates) {
    const a = valueFor(pred, params, 'a', ctx);
    const b = valueFor(pred, params, 'b', ctx);
    if (!a || !b) {
      todos.push(`a decoy for \`${pred.key}: ${pred.text}\``);
      continue;
    }
    const decoy = withBase([pred.key, b]);
    const target = withBase();
    let body;
    if (isList) {
      body = `const target = ${target};\n        const decoy = ${decoy};\n        await h.store(target, decoy);\n        const rows = await h.port().${move.name}(${argsA});\n        expectPlainRow(rows);\n        expect(idsOf(rows)).toContain(String(target._id));\n        expect(idsOf(rows)).not.toContain(String(decoy._id));`;
    } else if (isOne) {
      body = `const decoy = ${decoy};\n        await h.store(decoy);\n        await expect(h.port().${move.name}(${argsA})).resolves.toBeNull();\n        const target = ${target};\n        await h.store(target);\n        const row = await h.port().${move.name}(${argsA});\n        expect(String((row as Row | null)?._id)).toBe(String(target._id));`;
    } else if (isCount) {
      body = `await h.store(${target}, ${decoy});\n        await expect(h.port().${move.name}(${argsA})).resolves.toBe(1);`;
    } else if (isUpdate || isDelete) {
      body = `const target = ${target};\n        const decoy = ${decoy};\n        await h.store(target, decoy);\n        await h.port().${move.name}(${argsA});\n        const after = await h.stored();\n        expect(after.find((row) => String(row._id) === String(decoy._id))).toEqual(decoy);`;
    } else {
      todos.push(`a decoy for \`${pred.key}\` (${m})`);
      continue;
    }
    tests.push(`      it('excludes a row that differs only in ${pred.key}', async () => {\n        ${body}\n      });`);
  }
  for (const o of other) todos.push(`a row on each side of \`${o}\`, and one per branch of each \`$in\` or \`$or\``);

  // limit + 1
  const limitStep = move.steps.find((s) => s.name === 'limit');
  if (limitStep && isList) {
    const arg = limitStep.call.getArguments()[0];
    const limitParam = params.find((p) => p.isLimit);
    let n;
    if (limitParam) n = 2;
    else if (arg && Node.isNumericLiteral(arg)) n = Number(arg.getLiteralValue());
    else if (arg && Node.isIdentifier(arg)) {
      const init = move.call.getSourceFile().getVariableDeclaration(arg.getText())?.getInitializer();
      if (init && Node.isNumericLiteral(init)) n = Number(init.getLiteralValue().toString().replace(/_/g, ''));
    }
    if (n && n <= 500) {
      const args = params.map((p) => (p.isLimit ? String(n) : sampleArg(p, 'a', ctx))).join(', ');
      tests.push(`      it('answers at most ${n} rows when ${n + 1} match', async () => {\n        for (let i = 0; i < ${n + 1}; i += 1) await h.store(${withBase()});\n        const rows = await h.port().${move.name}(${args});\n        expect(rows).toHaveLength(${n});\n      });`);
    } else {
      todos.push(`limit + 1 rows for \`.limit(${arg?.getText()})\``);
    }
  }

  // tie rows for each sort key
  const sort = sortSpecOf(move);
  if (sort && isList) {
    const word = (d) => (d === -1 ? 'descending' : 'ascending');
    sort.forEach((k, i) => {
      const values = sortValues(k.key, schema);
      const earlier = sort.slice(0, i);
      const ties = earlier.map((e) => ({ e, v: sortValues(e.key, schema) }));
      if (!values || ties.some((t) => !t.v)) {
        todos.push(`tie rows for the sort key \`${k.key}\``);
        return;
      }
      const same = ties.map((t) => [t.e.key, t.v[0]]);
      const first = k.dir === -1 ? 'high' : 'low';
      const title =
        i === 0
          ? `orders by ${k.key} ${word(k.dir)}`
          : `then ${k.key} ${word(k.dir)} when ${earlier.map((e) => e.key).join(' and ')} ${earlier.length === 1 ? 'ties' : 'tie'}`;

      tests.push(`      it('${title}', async () => {\n        const low = ${withBase(...same, [k.key, values[0]])};\n        const high = ${withBase(...same, [k.key, values[1]])};\n        await h.store(low, high);\n        const rows = await h.port().${move.name}(${argsA});\n        expect(idsOf(rows)).toEqual([String(${first}._id), String(${first === 'high' ? 'low' : 'high'}._id)]);\n      });`);
    });
  } else if (move.steps.some((s) => s.name === 'sort')) {
    todos.push('tie rows for each sort key (the sort is not an object literal)');
  }
  if (WRITES.has(m)) todos.push(`pin what ${move.name} writes, and its answer, row by row`);
  if (move.steps.some((s) => s.name === 'select') || move.call.getArguments()[1] && ['find', 'findOne', 'findById'].includes(m)) {
    todos.push(`pin that ${move.name} reads only the projected fields`);
  }
  if (move.steps.some((s) => s.name === 'maxTimeMS')) {
    todos.push(`a read past its maxTimeMS fails (createSlowView in the MongoDB spec)`);
  }
  const todoLines = todos.map((t) => `      // ${TODO}: ${t}.\n      it.todo('${t.replace(/'/g, "\\'").replace(/`/g, '')}');`);
  return `    describe('${move.name}', () => {\n${[...tests, ...todoLines].join('\n\n')}\n    });`;
}

// ------------------------------------------------------------- fake

function renderFake(plan, { ticket, schema }) {
  const { names } = plan;
  const defaults = (schema?.props ?? [])
    .filter((p) => p.defaultText !== undefined && /^(['"`].*['"`]|-?\d+(\.\d+)?|true|false|null)$/.test(p.defaultText))
    .map((p) => `  ${p.name}: ${p.defaultText},`);
  return `import { Types } from 'mongoose';

import { ${names.adapter} } from './${names.base}.mongo.adapter';
import { ${names.describe} } from './${names.base}.port.contract';

/**
 * The port contract on the real adapter over an in-memory store, so CI (which
 * skips the replica-set spec) runs it too (${ticket}; written by the stage-1
 * codemod after the fakes of #6697 and #6753). The store compares values the
 * way MongoDB does: an ObjectId matches only an equal ObjectId, a Date only an
 * equal Date, a null matches a missing field, and a comparison never matches a
 * value of another type. It does not cast, it copies every row in and out,
 * and it throws on an operator, an update or an option it does not model.
 * Validators are not modelled: a write the schema would refuse is stored.
 */

type Row = Record<string, unknown>;
type Sort = Record<string, 1 | -1 | 'asc' | 'desc'>;
type QueryState = {
  sort?: Sort;
  limit?: number;
  skip?: number;
  projection?: unknown;
  lean?: boolean;
};

const CLOCK = new Date('2026-11-18T00:00:00.000Z');
const STORE_DOWN = 'database unavailable';
const TIMESTAMPS = ${schema?.timestamps ? 'true' : 'false'};
const VERSION_KEY = ${schema?.versionKey === false ? 'false' : 'true'};
/** The schema's literal defaults, applied on insert. */
const DEFAULTS: Row = {
${defaults.join('\n')}
};

function comparable(value: unknown): readonly [string, unknown] {
  if (value === undefined || value === null) return ['null', null];
  if (value instanceof Types.ObjectId) return ['objectId', value.toHexString()];
  if (value instanceof Date) return ['date', value.getTime()];
  return [typeof value, value];
}

function sameValue(value: unknown, wanted: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => sameValue(item, wanted));
  const [valueType, valueKey] = comparable(value);
  const [wantedType, wantedKey] = comparable(wanted);
  return valueType === wantedType && valueKey === wantedKey;
}

function order(left: unknown, right: unknown): number {
  const [leftType, leftKey] = comparable(left);
  const [rightType, rightKey] = comparable(right);
  if (leftType === 'null' && rightType === 'null') return 0;
  if (leftType === 'null') return -1;
  if (rightType === 'null') return 1;
  if (leftType !== rightType) {
    throw new Error('fake: cannot order a ' + leftType + ' against a ' + rightType);
  }
  const a = leftKey as number | string;
  const b = rightKey as number | string;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compares(op: string, value: unknown, bound: unknown): boolean {
  const [valueType] = comparable(value);
  const [boundType] = comparable(bound);
  if (valueType !== boundType || valueType === 'null') return false;
  const o = order(value, bound);
  if (op === '$gt') return o > 0;
  if (op === '$gte') return o >= 0;
  if (op === '$lt') return o < 0;
  return o <= 0;
}

function isOperators(value: unknown): value is Row {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value instanceof Types.ObjectId ||
    value instanceof Date
  ) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') return (condition as Row[]).some((b) => matches(row, b));
    if (key === '$and') return (condition as Row[]).every((b) => matches(row, b));
    if (key === '$nor') return !(condition as Row[]).some((b) => matches(row, b));
    if (key.startsWith('$') || key.includes('.')) {
      throw new Error('fake: unsupported filter key ' + key);
    }
    const value = row[key];
    if (!isOperators(condition)) return sameValue(value, condition);
    return Object.entries(condition).every(([op, arg]) => {
      if (op === '$eq') return sameValue(value, arg);
      if (op === '$ne') return !sameValue(value, arg);
      if (op === '$in') return (arg as unknown[]).some((item) => sameValue(value, item));
      if (op === '$nin') return !(arg as unknown[]).some((item) => sameValue(value, item));
      if (op === '$exists') return (value !== undefined) === Boolean(arg);
      if (op === '$gt' || op === '$gte' || op === '$lt' || op === '$lte') {
        return compares(op, value, arg);
      }
      throw new Error('fake: unsupported operator ' + op);
    });
  });
}

function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, item] of Object.entries(value)) out[key] = copy(item);
    return out as T;
  }
  return value;
}

function sortRows(rows: Row[], spec: Sort): Row[] {
  const keys = Object.entries(spec).map(
    ([key, dir]) => [key, dir === -1 || dir === 'desc' ? -1 : 1] as const,
  );
  return [...rows].sort((a, b) => {
    for (const [key, dir] of keys) {
      const o = order(a[key], b[key]);
      if (o !== 0) return o * dir;
    }
    return 0;
  });
}

/** An inclusion or exclusion projection, keeping the stored field order. */
function project(row: Row, spec: unknown): Row {
  if (spec === undefined || spec === null) return row;
  const fields: Record<string, number> =
    typeof spec === 'string'
      ? Object.fromEntries(
          spec
            .split(/\\s+/)
            .filter(Boolean)
            .map((f) => (f.startsWith('-') ? [f.slice(1), 0] : [f, 1])),
        )
      : (spec as Record<string, number>);
  const include = Object.keys(fields).filter((k) => fields[k] === 1);
  const exclude = Object.keys(fields).filter((k) => fields[k] === 0);
  if (include.length > 0 && exclude.some((k) => k !== '_id')) {
    throw new Error('fake: a projection mixes inclusion and exclusion');
  }
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    const keep =
      include.length > 0
        ? (key === '_id' && !exclude.includes('_id')) || include.includes(key)
        : !exclude.includes(key);
    if (keep) out[key] = value;
  }
  return out;
}

function applyUpdate(row: Row, update: Row, inserting: boolean): Row {
  const next = copy(row);
  for (const [op, fields] of Object.entries(update)) {
    if (!op.startsWith('$')) throw new Error('fake: a replacement update is not modelled');
    for (const key of Object.keys(fields as Row)) {
      if (key.includes('.')) throw new Error('fake: a dotted path is not modelled');
    }
    if (op === '$setOnInsert') {
      if (inserting) Object.assign(next, copy(fields as Row));
    } else if (op === '$set') {
      Object.assign(next, copy(fields as Row));
    } else if (op === '$unset') {
      for (const key of Object.keys(fields as Row)) delete next[key];
    } else if (op === '$inc') {
      for (const [key, by] of Object.entries(fields as Row)) {
        next[key] = ((next[key] as number | undefined) ?? 0) + (by as number);
      }
    } else {
      throw new Error('fake: unsupported update ' + op);
    }
  }
  if (TIMESTAMPS) {
    next.updatedAt = new Date(CLOCK.getTime());
    if (inserting) next.createdAt = new Date(CLOCK.getTime());
  }
  return next;
}

const KNOWN_OPTIONS = new Set(['returnDocument', 'new', 'upsert', 'runValidators', 'lean']);
function checkOptions(name: string, options: unknown): void {
  for (const key of Object.keys((options as Row | undefined) ?? {})) {
    if (!KNOWN_OPTIONS.has(key)) throw new Error('fake: ' + name + ' option ' + key + ' is not modelled');
  }
}

/** A hydrated answer: the row plus toObject(), as a document gives it. */
function asDocument(row: Row | null, lean: boolean | undefined): unknown {
  if (row === null) return null;
  if (lean) return row;
  return { ...row, toObject: () => copy(row) };
}

/** A model the generated adapter can drive, over \`rows\`. */
function fakeModel(rows: Row[]): unknown {
  const pick = (filter: Row | undefined) => rows.filter((row) => matches(row, filter ?? {}));
  const query = (run: (state: QueryState) => unknown) => {
    const state: QueryState = {};
    const chain = {
      sort(spec: Sort) {
        state.sort = spec;
        return chain;
      },
      limit(n: number) {
        if (!Number.isSafeInteger(n) || n < 0) throw new Error('fake: limit ' + n);
        state.limit = n;
        return chain;
      },
      skip(n: number) {
        state.skip = n;
        return chain;
      },
      select(spec: unknown) {
        state.projection = spec;
        return chain;
      },
      maxTimeMS() {
        return chain;
      },
      lean() {
        state.lean = true;
        return chain;
      },
      exec: async () => run(state),
      then: (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
        Promise.resolve()
          .then(() => run(state))
          .then(onFulfilled, onRejected),
    };
    return chain;
  };
  const list = (filter: Row | undefined, projection: unknown, state: QueryState) => {
    let found = pick(filter);
    if (state.sort) found = sortRows(found, state.sort);
    if (state.skip) found = found.slice(state.skip);
    // MongoDB reads a limit of 0 as no limit.
    if (state.limit) found = found.slice(0, state.limit);
    return found.map((row) => project(copy(row), state.projection ?? projection));
  };
  const insert = (doc: Row): Row => {
    const row: Row = { ...copy(DEFAULTS), ...copy(doc) };
    if (row._id === undefined) row._id = new Types.ObjectId();
    if (rows.some((r) => sameValue(r._id, row._id))) {
      throw new Error('fake: E11000 duplicate key error on _id');
    }
    if (TIMESTAMPS) {
      row.createdAt ??= new Date(CLOCK.getTime());
      row.updatedAt ??= new Date(CLOCK.getTime());
    }
    if (VERSION_KEY) row.__v = 0;
    rows.push(row);
    return row;
  };
  const modify = (filter: Row, update: Row, options: Row | undefined, many: boolean) => {
    const found = many ? pick(filter) : pick(filter).slice(0, 1);
    if (found.length === 0 && options?.upsert === true) {
      const seed: Row = {};
      for (const [key, value] of Object.entries(filter)) {
        if (!key.startsWith('$') && !isOperators(value)) seed[key] = value;
      }
      const created = insert(applyUpdate(seed, update, true));
      return { before: [] as Row[], after: [created], upserted: created };
    }
    const after = found.map((row) => {
      const next = applyUpdate(row, update, false);
      rows[rows.indexOf(row)] = next;
      return next;
    });
    return { before: found, after, upserted: undefined as Row | undefined };
  };
  return {
    find: (filter?: Row, projection?: unknown, options?: unknown) => {
      checkOptions('find', options);
      return query((state) => list(filter, projection, state).map((row) => asDocument(row, state.lean)));
    },
    findOne: (filter?: Row, projection?: unknown, options?: unknown) => {
      checkOptions('findOne', options);
      return query((state) => asDocument(list(filter, projection, { ...state, limit: 1 })[0] ?? null, state.lean));
    },
    findById: (id: unknown, projection?: unknown) =>
      query((state) => asDocument(list({ _id: id }, projection, { ...state, limit: 1 })[0] ?? null, state.lean)),
    countDocuments: (filter?: Row) => query(() => pick(filter).length),
    exists: (filter?: Row) =>
      query(() => {
        const first = pick(filter)[0];
        return first ? { _id: first._id } : null;
      }),
    create: async (doc: Row) => {
      if (Array.isArray(doc)) throw new Error('fake: create takes one document');
      return asDocument(copy(insert(doc)), false);
    },
    findOneAndUpdate: (filter: Row, update: Row, options?: Row) => {
      checkOptions('findOneAndUpdate', options);
      return query((state) => {
        const { before, after } = modify(filter, update, options, false);
        const wantAfter = options?.returnDocument === 'after' || options?.new === true;
        const row = (wantAfter ? after[0] : before[0]) ?? null;
        return asDocument(row ? copy(row) : null, state.lean);
      });
    },
    findByIdAndUpdate: (id: unknown, update: Row, options?: Row) => {
      checkOptions('findByIdAndUpdate', options);
      return query((state) => {
        const { before, after } = modify({ _id: id }, update, options, false);
        const wantAfter = options?.returnDocument === 'after' || options?.new === true;
        const row = (wantAfter ? after[0] : before[0]) ?? null;
        return asDocument(row ? copy(row) : null, state.lean);
      });
    },
    updateOne: (filter: Row, update: Row, options?: Row) => {
      checkOptions('updateOne', options);
      return query(() => {
        const { after, upserted } = modify(filter, update, options, false);
        return { acknowledged: true, matchedCount: upserted ? 0 : after.length, modifiedCount: upserted ? 0 : after.length, upsertedCount: upserted ? 1 : 0, upsertedId: upserted?._id ?? null };
      });
    },
    updateMany: (filter: Row, update: Row, options?: Row) => {
      checkOptions('updateMany', options);
      return query(() => {
        const { after, upserted } = modify(filter, update, options, true);
        return { acknowledged: true, matchedCount: upserted ? 0 : after.length, modifiedCount: upserted ? 0 : after.length, upsertedCount: upserted ? 1 : 0, upsertedId: upserted?._id ?? null };
      });
    },
    deleteOne: (filter: Row) =>
      query(() => {
        const first = pick(filter)[0];
        if (first) rows.splice(rows.indexOf(first), 1);
        return { acknowledged: true, deletedCount: first ? 1 : 0 };
      }),
    deleteMany: (filter: Row) =>
      query(() => {
        const gone = pick(filter);
        for (const row of gone) rows.splice(rows.indexOf(row), 1);
        return { acknowledged: true, deletedCount: gone.length };
      }),
  };
}

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error(STORE_DOWN));
  const chain: Record<string, unknown> = {
    sort: () => chain,
    limit: () => chain,
    skip: () => chain,
    select: () => chain,
    maxTimeMS: () => chain,
    lean: () => chain,
    exec: failure,
    then: (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
      failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => chain });
}

describe('${names.adapter} on the fake store (CI)', () => {
  const rows: Row[] = [];

  ${names.describe}('fake store', () => ({
    port: () => new ${names.adapter}(fakeModel(rows) as never),
    reset: async () => {
      rows.length = 0;
    },
    stored: async () =>
      rows.map((row) => {
        const out = copy(row);
        delete out.__v;
        return out;
      }),
    store: async (...added: Row[]) => {
      for (const row of added) rows.push(copy(row));
    },
    brokenPort: () => new ${names.adapter}(brokenModel() as never),
  }));
});
`;
}

// ------------------------------------------------------------- mongo

function renderMongoSpec(plan, { dir, ticket, schemas, modelMembers }) {
  const { names } = plan;
  const models = [...schemas.keys()];
  const imports = models
    .map((model) => {
      const s = schemas.get(model);
      if (!s) return `// ${TODO}: import ${model} and its schema.`;
      return `import { ${model}, ${model}Schema } from '${rel(dir, s.fileRel)}';`;
    })
    .join('\n');
  const lets = models
    .map((m) => `    let ${modelVar(m)}: Model<${m}>;\n    let broken${m}: Model<${m}>;`)
    .join('\n');
  const setup = models
    .map(
      (m) => `      ${modelVar(m)} = connection.model(${m}.name, ${m}Schema) as never;
      await ${modelVar(m)}.createCollection();
      await createFailingView(connection, ${modelVar(m)}.collection.name, \`\${${modelVar(m)}.collection.name}_failing\`);
      broken${m} = connection.model(\`\${${m}.name}Failing\`, ${m}Schema, \`\${${modelVar(m)}.collection.name}_failing\`) as never;`,
    )
    .join('\n');
  const primary = models[0];
  const pins = models
    .map((m) => schemas.get(m)?.collection)
    .map((c, i) =>
      c
        ? `      expect(${modelVar(models[i])}.collection.name).toBe('${c}');`
        : `      // ${TODO}: pin ${models[i]}'s collection name.`,
    )
    .join('\n');
  const ctorArgs = (prefix) => models.map((m) => (prefix ? `${prefix}${m}` : modelVar(m))).join(', ');
  return `import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

${imports}
import { ${names.adapter} } from './${names.base}.mongo.adapter';
import { ${names.describe} } from './${names.base}.port.contract';

/**
 * ${ticket}: the ${plan.module} port on a REAL MongoDB replica set (written by
 * the stage-1 codemod after #6400 Part 1). Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (\`npm run test:mongo\`). The broken port reads a view that
 * fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('${names.adapter} on a real MongoDB (${ticket})', () => {
    jest.setTimeout(60_000);
    const database = \`data_access_${names.base.replace(/\W/g, '_')}_\${process.pid}_\${Date.now()}\`;
    let connection: Connection;
${lets}

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
${setup}
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    ${names.describe}('MongoDB', () => ({
      port: () => new ${names.adapter}(${ctorArgs('')}),
      reset: async () => {
        await ${modelVar(primary)}.deleteMany({});
      },
      stored: async () =>
        connection
          .collection(${modelVar(primary)}.collection.name)
          .find({}, { projection: { __v: 0 } })
          .toArray() as never,
      store: async (...rows) => {
        if (rows.length > 0) {
          await connection.collection(${modelVar(primary)}.collection.name).insertMany(rows.map((row) => ({ ...row })) as never);
        }
      },
      brokenPort: () => new ${names.adapter}(${ctorArgs('broken')}),
    }));

    it('keeps the collection names the service always used', () => {
${pins}
    });
});
`;
}

const modelVar = (model) => `${model[0].toLowerCase()}${model.slice(1)}s`;
