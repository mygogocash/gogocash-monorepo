import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * #2988 — "no lowercasing anywhere" (contract v0 §5.4, §5.5, D-I2): base58
 * values are case-sensitive and hex ids are rejected, never normalized, when
 * not lowercase. No source file of the Solana rail may case-fold a value or
 * declare a case-insensitive collation. The single exception is the
 * environment attestation's loopback check, which folds a Mongo HOSTNAME
 * (DNS is case-insensitive) and never touches a Solana value.
 */

const SOLANA_DIR = __dirname;

const ALLOWED: ReadonlyArray<{ file: string; line: string }> = [
  {
    file: 'solana-env-attestation.ts',
    line: 'return LOOPBACK_HOSTS.has(host.toLowerCase());',
  },
];

const FOLDING =
  /\.toLowerCase\(|\.toUpperCase\(|\.toLocaleLowerCase\(|\.toLocaleUpperCase\(|\blowercase:\s*true|\buppercase:\s*true|\bstrength:\s*[12]\b|\$options:\s*'i'/;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts'))
      out.push(full);
  }
  return out;
}

describe('Solana rail never case-folds (contract v0 §5.5)', () => {
  it('finds no case folding or case-insensitive collation outside the pinned exception', () => {
    const hits: string[] = [];
    for (const path of sources(SOLANA_DIR)) {
      const file = relative(SOLANA_DIR, path);
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((text, index) => {
          if (!FOLDING.test(text)) return;
          const trimmed = text.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
          if (ALLOWED.some((a) => a.file === file && a.line === trimmed))
            return;
          hits.push(`${file}:${index + 1}: ${trimmed}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it('the member route files are in the scan', () => {
    const files = sources(SOLANA_DIR).map((path) => relative(SOLANA_DIR, path));
    for (const file of [
      'solana-withdraw.service.ts',
      'solana-withdraw.controller.ts',
      'solana-command-replay.ts',
      'solana-withdraw-view.ts',
      'solana-challenge-chain.ts',
      join('dto', 'solana-withdraw.dto.ts'),
    ]) {
      expect(files).toContain(file);
    }
  });
});
