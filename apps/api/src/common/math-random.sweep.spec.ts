import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

/**
 * `Math.random` is not a cryptographic generator: its output is predictable
 * from a handful of earlier values. Codes, tokens, identifiers, nonces and
 * anything else a caller could guess or collide on must come from
 * `node:crypto` (`randomInt`, `randomBytes`, `randomUUID`).
 *
 * The API source is kept free of `Math.random` calls. A legitimate
 * non-security use (retry jitter, sampling) goes on the allowlist below with
 * the reason it is safe; spec files are out of scope.
 *
 * The raw source is scanned, comments included: telling a comment from a
 * string (`'https://…'`) or a regex needs a real tokenizer, and a stripping
 * shortcut hides calls. Prose names the function without call parentheses.
 */
const API_SRC = resolve(__dirname, '..');
const SELF = basename(__filename);

/** `relative path` → why a non-cryptographic generator is acceptable there. */
const NON_SECURITY_ALLOWLIST: Readonly<Record<string, string>> = {};

const MATH_RANDOM_CALL = /\bMath\s*\.\s*random\s*\(/;

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      out.push(...listSourceFiles(fullPath));
      continue;
    }
    if (!entry.endsWith('.ts')) continue;
    if (/\.(spec|test)\.ts$/.test(entry) || entry === SELF) continue;
    out.push(fullPath);
  }
  return out;
}

describe('Math.random sweep pattern', () => {
  it('given a call after a URL string > then the call is seen', () => {
    const source =
      "const url = 'https://example.test/a'; const n = Math.random();";
    expect(MATH_RANDOM_CALL.test(source)).toBe(true);
  });

  it('given a call inside a template literal after a URL > then the call is seen', () => {
    const source = 'const u = `https://example.test/${Math.random()}`;';
    expect(MATH_RANDOM_CALL.test(source)).toBe(true);
  });

  it('given prose that names the function without calling it > then it is not a call', () => {
    expect(
      MATH_RANDOM_CALL.test('// uses randomInt rather than Math.random'),
    ).toBe(false);
  });
});

describe('Math.random sweep (API source)', () => {
  it('API source > given any production file > then never calls Math.random outside the allowlist', () => {
    const offenders: string[] = [];
    for (const filePath of listSourceFiles(API_SRC)) {
      const rel = relative(API_SRC, filePath);
      if (NON_SECURITY_ALLOWLIST[rel]) continue;
      const source = readFileSync(filePath, 'utf8');
      if (!MATH_RANDOM_CALL.test(source)) continue;
      for (const [index, line] of source.split('\n').entries()) {
        if (MATH_RANDOM_CALL.test(line)) {
          offenders.push(`${rel}:${index + 1}: ${line.trim()}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('allowlist > given an entry > then it names a file that still uses Math.random', () => {
    const stale = Object.keys(NON_SECURITY_ALLOWLIST).filter((rel) => {
      try {
        return !MATH_RANDOM_CALL.test(readFileSync(join(API_SRC, rel), 'utf8'));
      } catch {
        return true;
      }
    });

    expect(stale).toEqual([]);
  });
});
