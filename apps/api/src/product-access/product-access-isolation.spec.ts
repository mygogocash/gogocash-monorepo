import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules') continue;
      out.push(...walk(full));
      continue;
    }
    if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts')) out.push(full);
  }
  return out;
}

describe('product-access isolation', () => {
  it('never imports withdraw models or /withdraw routes', () => {
    const root = __dirname;
    const hits: string[] = [];
    for (const file of walk(root)) {
      const src = readFileSync(file, 'utf8');
      if (/withdraw/i.test(src)) hits.push(path.relative(root, file));
    }
    expect(hits).toEqual([]);
  });
});
