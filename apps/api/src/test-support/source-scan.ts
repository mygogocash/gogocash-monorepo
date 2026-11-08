import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { parseSync } from '@swc/core';

/**
 * Reads the API's own source for the specs that keep the admin's
 * Transactional emails page true to the code (#5723): which notification
 * events are sent, and which code sends each system email.
 *
 * The source is parsed with swc, the parser the API already builds and tests
 * with, so a comment never counts, `//` inside a string never hides code, and
 * a string in a type position (`type E = 'withdrawal.paid'`) is told apart
 * from one the code passes at run time.
 */

/** `apps/api/src`; every path these helpers return is relative to it. */
const API_SRC = join(__dirname, '..');

/** Folders that only tests use, so their files are not production code. */
const TEST_ONLY_FOLDERS = new Set([
  'node_modules',
  'dist',
  'testing',
  'test-support',
]);

export interface SourceFile {
  /** Relative to `apps/api/src`, with `/` separators. */
  readonly file: string;
  readonly text: string;
}

function listProductionFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (!TEST_ONLY_FOLDERS.has(entry)) out.push(...listProductionFiles(full));
      continue;
    }
    if (
      /\.tsx?$/.test(entry) &&
      !entry.endsWith('.d.ts') &&
      !/\.spec\.tsx?$/.test(entry)
    ) {
      out.push(full);
    }
  }
  return out;
}

/** Every production `.ts` and `.tsx` file under `apps/api/src`, read once. */
export function readProductionSources(): SourceFile[] {
  return listProductionFiles(API_SRC).map((full) => ({
    file: relative(API_SRC, full).split('\\').join('/'),
    text: readFileSync(full, 'utf8'),
  }));
}

type AstNode = { readonly type?: string; readonly [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null;
}

function parse(file: string, text: string): AstNode {
  return parseSync(text, {
    syntax: 'typescript',
    tsx: file.endsWith('.tsx'),
    decorators: true,
  }) as unknown as AstNode;
}

/** Keys whose subtree is a type, which never runs. */
const TYPE_KEYS = new Set([
  'typeAnnotation',
  'typeParams',
  'typeParameters',
  'typeArguments',
  'returnType',
  'superTypeParams',
  'implements',
]);

/** Declarations that are types only. */
const TYPE_DECLARATIONS = new Set([
  'TsTypeAliasDeclaration',
  'TsInterfaceDeclaration',
]);

const COMPARISONS = new Set(['===', '!==', '==', '!=']);

function literalText(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === 'StringLiteral') return String(node.value);
  if (node.type === 'TemplateLiteral') {
    const expressions = node.expressions as unknown[];
    const quasis = node.quasis as AstNode[];
    if (expressions.length === 0 && quasis.length === 1) {
      return String(quasis[0].cooked ?? quasis[0].raw);
    }
  }
  return null;
}

/**
 * The strings a file hands to code at run time: every string literal, and
 * every template literal with no `${}`, outside a type, a property name
 * (`{ 'a.b': 1 }`, `map['a.b']`), a `case` label and a `===` / `!==`
 * comparison. Those four only name or test a value; they never send one.
 */
export function valueStrings(file: string, text: string): Set<string> {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!isNode(node)) return;
    if (node.type && TYPE_DECLARATIONS.has(node.type)) return;
    const literal = literalText(node);
    if (literal !== null) {
      found.add(literal);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'span' || TYPE_KEYS.has(key)) continue;
      // Property names: object keys, class members, destructuring keys.
      if (key === 'key') continue;
      if (node.type === 'MemberExpression' && key === 'property') continue;
      if (node.type === 'SwitchCase' && key === 'test') continue;
      if (
        node.type === 'BinaryExpression' &&
        COMPARISONS.has(String(node.operator)) &&
        (key === 'left' || key === 'right') &&
        literalText(child) !== null
      ) {
        continue;
      }
      visit(child);
    }
  };
  visit(parse(file, text));
  return found;
}

/** The public methods named `send*` on the class `EmailService`, async or not. */
export function emailServiceSendMethods(file: string, text: string): string[] {
  const methods: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!isNode(node)) return;
    if (
      node.type === 'ClassDeclaration' &&
      isNode(node.identifier) &&
      node.identifier.value === 'EmailService'
    ) {
      for (const member of node.body as AstNode[]) {
        const key = member.key;
        if (
          member.type === 'ClassMethod' &&
          member.kind === 'method' &&
          !member.isStatic &&
          member.accessibility !== 'private' &&
          member.accessibility !== 'protected' &&
          isNode(key) &&
          key.type === 'Identifier' &&
          String(key.value).startsWith('send')
        ) {
          methods.push(String(key.value));
        }
      }
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'span') visit(child);
    }
  };
  visit(parse(file, text));
  return methods;
}

/** One place in the code that sends email: a file and the function around the call. */
export interface EmailSendSite {
  readonly file: string;
  readonly method: string;
}

function typedEmailService(annotation: unknown): boolean {
  if (!isNode(annotation) || annotation.type !== 'TsTypeAnnotation') {
    return false;
  }
  const type = annotation.typeAnnotation;
  return (
    isNode(type) &&
    type.type === 'TsTypeReference' &&
    isNode(type.typeName) &&
    type.typeName.type === 'Identifier' &&
    type.typeName.value === 'EmailService'
  );
}

function nameOf(node: unknown): string | null {
  return isNode(node) && node.type === 'Identifier' ? String(node.value) : null;
}

/**
 * Where a file calls one of `sendMethods` on an `EmailService` it holds: a
 * constructor parameter, a class property or a parameter typed
 * `EmailService`. Each site names the class method or function the call sits
 * in (`(top level)` outside one), once per method. A call on anything else
 * that happens to have a `sendOtp` does not count.
 */
export function emailSendSites(
  file: string,
  text: string,
  sendMethods: readonly string[],
): EmailSendSite[] {
  const ast = parse(file, text);
  const holders = new Set<string>();
  const findHolders = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) findHolders(child);
      return;
    }
    if (!isNode(node)) return;
    if (node.type === 'Identifier' && typedEmailService(node.typeAnnotation)) {
      holders.add(String(node.value));
    }
    if (
      node.type === 'ClassProperty' &&
      typedEmailService(node.typeAnnotation)
    ) {
      const name = nameOf(node.key);
      if (name) holders.add(name);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'span') findHolders(child);
    }
  };
  findHolders(ast);

  const methods = new Set<string>();
  const visit = (node: unknown, around: string): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, around);
      return;
    }
    if (!isNode(node)) return;
    let here = around;
    if (node.type === 'ClassMethod' || node.type === 'PrivateMethod') {
      here = nameOf(node.key) ?? around;
    } else if (node.type === 'Constructor') {
      here = 'constructor';
    } else if (node.type === 'FunctionDeclaration') {
      here = nameOf(node.identifier) ?? around;
    }
    if (node.type === 'CallExpression' && isNode(node.callee)) {
      const callee = node.callee;
      const called =
        callee.type === 'MemberExpression' ? nameOf(callee.property) : null;
      if (called && sendMethods.includes(called) && isNode(callee.object)) {
        const target = callee.object;
        const held =
          (target.type === 'Identifier' && holders.has(String(target.value))) ||
          (target.type === 'MemberExpression' &&
            isNode(target.object) &&
            target.object.type === 'ThisExpression' &&
            holders.has(nameOf(target.property) ?? ''));
        if (held) methods.add(here);
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'span') visit(child, here);
    }
  };
  visit(ast, '(top level)');
  return [...methods].map((method) => ({ file, method }));
}
