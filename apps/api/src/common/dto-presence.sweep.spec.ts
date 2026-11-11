import { createRequire } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

/**
 * Source-pin sweep for #5247 / #6106: presence tests and unfiltered
 * enumerations on a class-validator DTO body.
 *
 * swc emits every declared class field as an own property set to `undefined`.
 * The global ValidationPipe runs with `transform: true`, so a `@Body()` DTO
 * reaching a service carries every declared key even when the client left it
 * out. `'key' in dto`, `hasOwnProperty`, and `Object.keys` / `Object.entries`
 * without a value filter then read those as "sent".
 *
 * #6106 fixed three live sites (auth-provider merge, credit-score weights,
 * user.service pickSelfEditableFields). This sweep fails if those shapes —
 * or a sibling presence test on a `*Dto`-typed parameter — return.
 *
 * A whole-DTO object spread into a Mongoose write (`{ ...dto }`) is out of
 * scope: Mongoose 9 drops `undefined` from writes
 * (knowledge/platform/typescript.md). A *member* spread (`...data.weights`,
 * `...patch.ios`) is in scope — that is the merge-over-stored shape #6106
 * fixed for credit-score weights and auth-provider platforms.
 *
 * Spec files are out of scope. Reviewed false positives go on the allowlist.
 */

const API_SRC = resolve(__dirname, '..');
const SELF = basename(__filename);
const REPO_ROOT = resolve(__dirname, '../../../..');

const LOCKED_PREFIXES = [
  'rewards/',
  'withdraw/',
  'point/referral',
  'user/referral',
] as const;

/**
 * `relative path` → why a remaining presence hit is not the #5247 bug class.
 * Keep this short. Value-filtered enumerations are skipped by the finder;
 * only true false positives belong here.
 */
const REVIEWED_ALLOWLIST: Readonly<Record<string, string>> = {
  'policy/policy.service.ts:Object.keys(content.additional_terms)':
    'Record<string, string> locale map — keys are client-sent map entries, not swc-declared class fields on the DTO',
  'policy/policy.service.ts:spread.member(content.additional_terms)':
    'Record<string, string> locale map — cloning client-sent keys, not a nested class DTO with swc-declared fields',
};

export type DtoPresenceHit = {
  file: string;
  line: number;
  kind:
    | 'in'
    | 'hasOwn'
    | 'Object.keys'
    | 'Object.entries'
    | 'Object.values'
    | 'spread.member';
  path: string;
  text: string;
};

type AstNode = {
  readonly type?: string;
  readonly start?: number;
  readonly end?: number;
  readonly [key: string]: unknown;
};

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (
      entry === 'node_modules' ||
      entry === 'dist' ||
      entry === 'testing' ||
      entry === 'test-support'
    ) {
      continue;
    }
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      out.push(...listSourceFiles(fullPath));
      continue;
    }
    if (!entry.endsWith('.ts')) continue;
    if (/\.(spec|test)\.ts$/.test(entry) || entry === SELF) continue;
    out.push(fullPath);
  }
  return out;
}

function loadOxcParseSync(): (
  filename: string,
  source: string,
  options: { sourceType: string; lang: string },
) => { program: AstNode } {
  const requireFromRoot = createRequire(join(REPO_ROOT, 'package.json'));
  const oxc = requireFromRoot('oxc-parser') as {
    parseSync: (
      filename: string,
      source: string,
      options: { sourceType: string; lang: string },
    ) => { program: AstNode };
  };
  return oxc.parseSync;
}

function typeNameOf(annotation: unknown): string | null {
  if (!isNode(annotation)) return null;
  const type = isNode(annotation.typeAnnotation)
    ? annotation.typeAnnotation
    : annotation;
  if (!isNode(type) || type.type !== 'TSTypeReference') return null;
  const typeName = type.typeName;
  if (isNode(typeName) && typeName.type === 'Identifier') {
    return String(typeName.name);
  }
  return null;
}

function isDtoTypeName(name: string | null): boolean {
  return typeof name === 'string' && name.endsWith('Dto');
}

function identifierName(node: unknown): string | null {
  return isNode(node) && node.type === 'Identifier'
    ? String(node.value ?? node.name)
    : null;
}

function rootName(expr: unknown): string | null {
  let node: unknown = expr;
  while (isNode(node) && node.type === 'MemberExpression') {
    node = node.object;
  }
  while (isNode(node) && node.type === 'ChainExpression') {
    const expression = node.expression;
    node = isNode(expression) ? (expression.object ?? expression) : null;
  }
  return identifierName(node);
}

function memberPath(expr: unknown): string | null {
  const parts: string[] = [];
  let node: unknown = expr;
  while (isNode(node) && node.type === 'MemberExpression') {
    if (node.computed) return null;
    const property = identifierName(node.property);
    if (!property) return null;
    parts.unshift(property);
    node = node.object;
  }
  const root = identifierName(node);
  if (!root) return null;
  return [root, ...parts].join('.');
}

function gatherParamIdentifiers(param: unknown, out: AstNode[]): void {
  if (!isNode(param)) return;
  if (param.type === 'Identifier') {
    out.push(param);
    return;
  }
  if (param.type === 'AssignmentPattern') {
    gatherParamIdentifiers(param.left, out);
    return;
  }
  if (param.type === 'TSParameterProperty') {
    gatherParamIdentifiers(param.parameter, out);
  }
}

function dtoParamNames(params: unknown): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(params)) return names;
  for (const param of params) {
    const ids: AstNode[] = [];
    gatherParamIdentifiers(param, ids);
    for (const id of ids) {
      const name = identifierName(id);
      const typeName = typeNameOf(id.typeAnnotation);
      if (name && isDtoTypeName(typeName)) names.add(name);
    }
  }
  return names;
}

function lineOf(node: AstNode, source: string): { line: number; text: string } {
  const start = typeof node.start === 'number' ? node.start : 0;
  const line = source.slice(0, start).split('\n').length;
  return { line, text: source.split('\n')[line - 1]?.trim() ?? '' };
}

function looksValueFiltered(node: AstNode, source: string): boolean {
  const start = typeof node.start === 'number' ? node.start : 0;
  const end = typeof node.end === 'number' ? node.end : start;
  const snippet = source.slice(start, Math.min(source.length, end + 220));
  const hasFilter =
    /\.filter\s*\(/.test(snippet) || /\.every\s*\(/.test(snippet);
  if (!hasFilter) return false;
  return /!==\s*undefined|===\s*undefined/.test(snippet);
}

function isNestedFunction(node: AstNode): boolean {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  );
}

/**
 * Presence hits inside `source`. Exported so the pre-#6106 mutants can pin
 * the finder without depending on today's production files.
 */
export function findDtoPresenceHits(
  source: string,
  file = 'fixture.ts',
): DtoPresenceHit[] {
  const parseSync = loadOxcParseSync();
  const { program } = parseSync(file, source, {
    sourceType: 'module',
    lang: 'ts',
  });
  const hits: DtoPresenceHit[] = [];

  const scanFunction = (params: unknown, body: unknown): void => {
    const dtoNames = dtoParamNames(params);
    if (dtoNames.size === 0 || !isNode(body)) return;

    const tainted = (expr: unknown): boolean => {
      const root = rootName(expr);
      return root !== null && dtoNames.has(root);
    };

    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const child of node) visit(child);
        return;
      }
      if (!isNode(node)) return;

      if (isNestedFunction(node) && node !== body) {
        scanFunction(node.params, node.body);
        return;
      }

      if (
        node.type === 'BinaryExpression' &&
        node.operator === 'in' &&
        tainted(node.right)
      ) {
        const { line, text } = lineOf(node, source);
        hits.push({
          file,
          line,
          kind: 'in',
          path: memberPath(node.right) ?? rootName(node.right) ?? '?',
          text,
        });
      }

      if (node.type === 'CallExpression' && isNode(node.callee)) {
        const callee = node.callee;
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        const hasOwnCall =
          callee.type === 'MemberExpression' &&
          identifierName(callee.property) === 'call' &&
          isNode(callee.object) &&
          callee.object.type === 'MemberExpression' &&
          identifierName(callee.object.property) === 'hasOwnProperty';
        if (hasOwnCall && tainted(args[0])) {
          const { line, text } = lineOf(node, source);
          hits.push({
            file,
            line,
            kind: 'hasOwn',
            path: memberPath(args[0]) ?? rootName(args[0]) ?? '?',
            text,
          });
        }

        const objectEnum =
          callee.type === 'MemberExpression' &&
          identifierName(callee.object) === 'Object' &&
          ['keys', 'entries', 'values'].includes(
            identifierName(callee.property) ?? '',
          );
        if (
          objectEnum &&
          tainted(args[0]) &&
          !looksValueFiltered(node, source)
        ) {
          const kind = `Object.${identifierName(callee.property)}` as
            'Object.keys' | 'Object.entries' | 'Object.values';
          const { line, text } = lineOf(node, source);
          hits.push({
            file,
            line,
            kind,
            path: memberPath(args[0]) ?? rootName(args[0]) ?? '?',
            text,
          });
        }
      }

      // Object spread of a DTO member (`...data.weights`), not a whole-DTO
      // write (`...dto`) and not an array clone (`[...dto.offer_ids]`).
      if (node.type === 'ObjectExpression' && Array.isArray(node.properties)) {
        for (const property of node.properties) {
          if (
            isNode(property) &&
            property.type === 'SpreadElement' &&
            isNode(property.argument) &&
            property.argument.type === 'MemberExpression' &&
            tainted(property.argument)
          ) {
            const { line, text } = lineOf(property, source);
            hits.push({
              file,
              line,
              kind: 'spread.member',
              path:
                memberPath(property.argument) ??
                rootName(property.argument) ??
                '?',
              text,
            });
          }
        }
      }

      for (const [key, child] of Object.entries(node)) {
        if (
          key === 'span' ||
          key === 'start' ||
          key === 'end' ||
          key === 'range' ||
          key === 'loc' ||
          key === 'typeAnnotation' ||
          key === 'typeParameters' ||
          key === 'returnType'
        ) {
          continue;
        }
        visit(child);
      }
    };

    visit(body);
  };

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (!isNode(node)) return;

    if (node.type === 'MethodDefinition' || node.type === 'Property') {
      const fn = node.value;
      if (isNode(fn) && (fn.params || fn.body)) {
        scanFunction(fn.params, fn.body);
      }
    }
    if (isNestedFunction(node)) {
      scanFunction(node.params, node.body);
    }

    for (const [key, child] of Object.entries(node)) {
      if (
        key === 'span' ||
        key === 'start' ||
        key === 'end' ||
        key === 'range' ||
        key === 'loc'
      ) {
        continue;
      }
      walk(child);
    }
  };

  walk(program);
  return hits;
}

/** Pre-#6106 shapes reconstructed so a broken finder cannot go quietly green. */
export const PRE_6106_USER_HASOWN = `
export class UpdateUserDto { consent?: Record<string, unknown>; }
function pickSelfEditableFields(dto: UpdateUserDto, key: string) {
  if (Object.prototype.hasOwnProperty.call(dto, key)) {
    return dto[key as keyof UpdateUserDto];
  }
  return undefined;
}
`;

export const PRE_6106_CREDIT_WEIGHTS_SPREAD = `
export class CreditScoreWeightsDto {
  conversion_count?: number;
  total_spend?: number;
}
export class UpdateCreditScoreConfigDto {
  weights?: CreditScoreWeightsDto;
}
function mergeWeights(
  data: UpdateCreditScoreConfigDto,
  existing: { weights?: CreditScoreWeightsDto },
) {
  return {
    ...(existing.weights ?? {}),
    ...data.weights,
  };
}
`;

export const PRE_6106_AUTH_PROVIDER_SPREAD = `
export class PlatformAvailabilityDto {
  google?: boolean;
  apple?: boolean;
}
export class UpdateAuthProviderAvailabilityDto {
  ios?: PlatformAvailabilityDto;
  android?: PlatformAvailabilityDto;
}
function mergeAvailability(
  current: UpdateAuthProviderAvailabilityDto,
  patch: UpdateAuthProviderAvailabilityDto,
) {
  const merged = { ...current };
  for (const platform of Object.keys(patch) as (keyof UpdateAuthProviderAvailabilityDto)[]) {
    const row = patch[platform];
    if (!row) continue;
    merged[platform] = { ...current[platform], ...row };
  }
  return merged;
}
`;

export const FIXED_USER_VALUE_TEST = `
export class UpdateUserDto { consent?: Record<string, unknown>; }
function pickSelfEditableFields(dto: UpdateUserDto, key: keyof UpdateUserDto) {
  if (dto[key] !== undefined) {
    return dto[key];
  }
  return undefined;
}
`;

export const FIXED_CREDIT_VALUE_FILTER = `
export class CreditScoreWeightsDto {
  conversion_count?: number;
  total_spend?: number;
}
export class UpdateCreditScoreConfigDto {
  weights?: CreditScoreWeightsDto;
}
function mergeWeights(
  data: UpdateCreditScoreConfigDto,
  existing: { weights?: Record<string, number> },
) {
  const sent = Object.fromEntries(
    Object.entries(data.weights ?? {}).filter(
      ([, weight]) => weight !== undefined,
    ),
  );
  return { ...(existing.weights ?? {}), ...sent };
}
`;

function allowlistKey(hit: DtoPresenceHit): string {
  return `${hit.file}:${hit.kind}(${hit.path})`;
}

describe('DTO presence sweep (#5247 / #6106)', () => {
  describe('dto presence finder (pre-#6106 mutants)', () => {
    it('flags hasOwnProperty on a *Dto parameter (user.service pickSelfEditableFields)', () => {
      const hits = findDtoPresenceHits(PRE_6106_USER_HASOWN);
      expect(hits.map((hit) => hit.kind)).toContain('hasOwn');
    });

    it('flags unfiltered Object.keys on a *Dto parameter (auth-provider merge)', () => {
      const hits = findDtoPresenceHits(PRE_6106_AUTH_PROVIDER_SPREAD);
      expect(hits.some((hit) => hit.kind === 'Object.keys')).toBe(true);
    });

    it('does not flag a value test on a *Dto parameter', () => {
      expect(findDtoPresenceHits(FIXED_USER_VALUE_TEST)).toEqual([]);
    });

    it('does not flag Object.entries filtered by !== undefined (credit-score weights)', () => {
      expect(findDtoPresenceHits(FIXED_CREDIT_VALUE_FILTER)).toEqual([]);
    });

    it('flags a nested DTO member spread over stored values (credit-score weights)', () => {
      const hits = findDtoPresenceHits(PRE_6106_CREDIT_WEIGHTS_SPREAD);
      expect(hits.some((hit) => hit.kind === 'spread.member')).toBe(true);
      expect(hits.some((hit) => hit.path === 'data.weights')).toBe(true);
    });
  });

  it('scans apps/api/src so a broken walk cannot pass vacuously', () => {
    const files = listSourceFiles(API_SRC).filter((fullPath) => {
      const rel = relative(API_SRC, fullPath).split('\\').join('/');
      return !LOCKED_PREFIXES.some((prefix) => rel.startsWith(prefix));
    });
    expect(files.length).toBeGreaterThan(100);
  });

  it('API services > given a *Dto-typed parameter > then never use a presence test without a value filter', () => {
    const offenders: string[] = [];
    for (const fullPath of listSourceFiles(API_SRC)) {
      const rel = relative(API_SRC, fullPath).split('\\').join('/');
      if (LOCKED_PREFIXES.some((prefix) => rel.startsWith(prefix))) continue;
      const source = readFileSync(fullPath, 'utf8');
      let hits: DtoPresenceHit[];
      try {
        hits = findDtoPresenceHits(source, rel);
      } catch {
        // Unparseable production files are not a soft pass — surface them.
        offenders.push(`${rel}: oxc-parser failed`);
        continue;
      }
      for (const hit of hits) {
        const key = allowlistKey(hit);
        if (key in REVIEWED_ALLOWLIST) continue;
        offenders.push(
          `${rel}:${hit.line} [${hit.kind}] ${hit.path} :: ${hit.text}`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });
});
