import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

/**
 * Mongoose 9 deprecates the legacy `new` boolean on findOneAndUpdate /
 * findOneAndReplace / findByIdAndUpdate in favor of
 * `returnDocument: 'after'|'before'`. Production Railway logs the warning as
 * `[MONGOOSE] Warning: mongoose: the \`new\` option ... is deprecated`.
 *
 * This sweep keeps the money path and the rest of the API on the modern option
 * so the warning cannot reappear from a new call site.
 */
const API_ROOT = resolve(__dirname, '../..');
const SCAN_ROOTS = [resolve(API_ROOT, 'src'), resolve(API_ROOT, 'scripts')];
const SELF = basename(__filename);

const DEPRECATED_NEW_OPTION =
  /(?:\{|,)\s*new\s*:\s*(?:true|false)\b|^\s*new\s*:\s*(?:true|false)\s*(?:,|\/\/|$)/m;

function listTypeScriptFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      out.push(...listTypeScriptFiles(fullPath));
      continue;
    }
    if (entry.endsWith('.ts')) out.push(fullPath);
  }
  return out;
}

function stripLineComments(source: string): string {
  return source
    .split('\n')
    .map((line) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return '';
      // Drop trailing // comments so `new: true, // note` is still detectable
      // before we assert production code is clean.
      const commentIndex = line.indexOf('//');
      if (commentIndex >= 0) return line.slice(0, commentIndex);
      return line;
    })
    .join('\n');
}

describe('mongoose returnDocument option (no deprecated new)', () => {
  it('API source + scripts > given findOneAnd* option objects > then never use the deprecated new boolean', () => {
    const offenders: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const filePath of listTypeScriptFiles(root)) {
        if (basename(filePath) === SELF) continue;
        const source = stripLineComments(readFileSync(filePath, 'utf8'));
        if (!DEPRECATED_NEW_OPTION.test(source)) continue;
        const rel = relative(API_ROOT, filePath);
        for (const [index, line] of source.split('\n').entries()) {
          if (DEPRECATED_NEW_OPTION.test(line)) {
            offenders.push(`${rel}:${index + 1}: ${line.trim()}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
