import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * A handler that reads the raw request body verifies a provider signature over
 * exact bytes (#3039). The cutover hold must store those bytes untouched, so
 * the route inventory flags such routes (`raw_body`) from @ConsumesRawBody().
 * This sweep keeps that flag honest: every route handler whose parameters
 * reference `rawBody` must carry the decorator, and only those may.
 *
 * Decorator-aware without a compiler API (typescript here is the native
 * port): a route decorator's group is the run of decorator lines around it,
 * and the handler's parameters run to the matching parenthesis.
 */
const REPO_ROOT = resolve(__dirname, '../../../..');
const SRC_ROOT = resolve(REPO_ROOT, 'apps/api/src');
const ROUTE_DECORATOR = /^\s*@(?:Get|Post|Put|Patch|Delete|All|Head|Options)\(/;
const METHOD_START =
  /^\s*(?:(?:public|private|protected|async|static)\s+)*([A-Za-z_$][\w$]*)\s*\(/;

function controllerFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory())
      out.push(...controllerFiles(fullPath));
    else if (entry.endsWith('.controller.ts')) out.push(fullPath);
  }
  return out;
}

interface Handler {
  readonly key: string;
  readonly readsRawBody: boolean;
  readonly marked: boolean;
}

/** The text from `open` (a '(') to its matching ')', inclusive. */
function balanced(text: string, open: number): string {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === '(') depth += 1;
    else if (text[at] === ')' && --depth === 0) return text.slice(open, at + 1);
  }
  throw new Error('unbalanced parameter list');
}

function handlersIn(file: string): Handler[] {
  const lines = readFileSync(file, 'utf8').split('\n');
  const out: Handler[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!ROUTE_DECORATOR.test(lines[i]!)) continue;
    // The group starts after the nearest blank line or opening brace above.
    let start = i;
    while (
      start > 0 &&
      lines[start - 1]!.trim() !== '' &&
      !lines[start - 1]!.trimEnd().endsWith('{')
    ) {
      start -= 1;
    }
    // The handler is the first line below that opens a method, outside any
    // decorator's own argument list.
    let depth = 0;
    let method = -1;
    for (let at = i; at < lines.length; at += 1) {
      const line = lines[at]!;
      if (
        depth === 0 &&
        !line.trimStart().startsWith('@') &&
        METHOD_START.test(line)
      ) {
        method = at;
        break;
      }
      for (const ch of line) {
        if (ch === '(' || ch === '{' || ch === '[') depth += 1;
        else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
      }
    }
    if (method === -1)
      throw new Error(`no handler below a route decorator in ${file}:${i + 1}`);
    const rest = lines.slice(method).join('\n');
    const parameters = balanced(rest, rest.indexOf('('));
    const decorators = lines.slice(start, method).join('\n');
    out.push({
      key: `${relative(REPO_ROOT, file)} ${METHOD_START.exec(lines[method]!)![1]}`,
      readsRawBody: /\brawBody\b/.test(parameters),
      marked: /@ConsumesRawBody\(\)/.test(decorators),
    });
    i = method;
  }
  return out;
}

describe('raw-body route sweep (#3039)', () => {
  const all = controllerFiles(SRC_ROOT).flatMap(handlersIn);

  it('finds route handlers at all (not vacuous)', () => {
    expect(all.length).toBeGreaterThan(400);
    expect(
      all.filter((handler) => handler.readsRawBody).length,
    ).toBeGreaterThanOrEqual(8);
  });

  it('marks every handler that reads the raw body with @ConsumesRawBody()', () => {
    expect(
      all.filter((h) => h.readsRawBody && !h.marked).map((h) => h.key),
    ).toEqual([]);
  });

  it('marks no handler that does not read the raw body', () => {
    expect(
      all.filter((h) => h.marked && !h.readsRawBody).map((h) => h.key),
    ).toEqual([]);
  });
});
