import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * #2069 — every `@Body()` must use a class DTO so `forbidUnknownValues` can
 * turn on later. New Record/unknown/inline bodies must be added here with a
 * reason, not silently.
 */
const API_SRC = path.resolve(__dirname, '..');

const ALLOWED_NON_CLASS_BODIES: ReadonlyArray<{
  file: string;
  snippet: string;
  reason: string;
}> = [
  {
    file: 'optimise/optimise.controller.ts',
    snippet: '@Body() body: Record<string, unknown>',
    reason: 'Provider postback JSON; token-guarded, shape owned by Optimise',
  },
  {
    file: 'accesstrade/accesstrade.controller.ts',
    snippet: '@Body() body: Record<string, unknown>',
    reason: 'Provider postback JSON; token-guarded, shape owned by AccessTrade',
  },
  {
    file: 'impact/impact.controller.ts',
    snippet: '@Body() body: Record<string, unknown>',
    reason:
      'Provider postback JSON; token-guarded, shape owned by Impact (#3111)',
  },
  {
    file: 'customer-billing/revenuecat-webhook.controller.ts',
    snippet: '@Body() payload: unknown',
    reason:
      'HMAC + Authorization verified before parse; raw body is load-bearing',
  },
  {
    file: 'spend/spend.controller.ts',
    snippet: '@Body() body: Record<string, unknown>',
    reason:
      'Salt Edge success/notify JSON; verified by re-GET connection, shape owned by Salt Edge',
  },
  {
    file: 'support-inbox/support-webhook.controller.ts',
    snippet: '@Body() payload: unknown',
    reason:
      'LINE/Messenger provider JSON; HMAC verified on rawBody before persist',
  },
  {
    file: 'sponsor/sponsor-partner-events.controller.ts',
    snippet: '@Body() payload: unknown',
    reason:
      'OpenQuok partner JSON; Bearer + HMAC verified on rawBody before persist (#2467)',
  },
];

const BODY_LINE =
  /@Body\(\)\s*(?:body|payload|dto|input|[A-Za-z]+):\s*([^,)\n]+)/g;

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return controllerFiles(full);
    if (!full.endsWith('.controller.ts') || full.endsWith('.spec.ts')) {
      return [];
    }
    return [full];
  });
}

function isClassDto(typeExpr: string): boolean {
  const t = typeExpr.trim();
  if (t.startsWith('{')) return false;
  if (t.startsWith('Record<')) return false;
  if (t === 'unknown' || t === 'any' || t === 'object') return false;
  return /^[A-Z][A-Za-z0-9]*$/.test(t);
}

describe('controller @Body() DTO allowlist (#2069)', () => {
  const files = controllerFiles(API_SRC);

  it('scans controllers so a broken walk cannot pass vacuously', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('has a class DTO on every @Body() except the documented partner/webhook bags', () => {
    const unexpected: string[] = [];
    const seenAllow = new Set<string>();

    for (const file of files) {
      const rel = path.relative(API_SRC, file).split(path.sep).join('/');
      const src = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n');
      for (const match of src.matchAll(BODY_LINE)) {
        const typeExpr = match[1].trim();
        if (isClassDto(typeExpr)) continue;
        const snippet = match[0].replace(/\s+/g, ' ');
        const allowed = ALLOWED_NON_CLASS_BODIES.find(
          (row) => row.file === rel && src.includes(row.snippet),
        );
        if (allowed) {
          seenAllow.add(`${allowed.file}::${allowed.snippet}`);
          continue;
        }
        unexpected.push(`${rel}: ${snippet}`);
      }
    }

    const missingAllow = ALLOWED_NON_CLASS_BODIES.filter(
      (row) => !seenAllow.has(`${row.file}::${row.snippet}`),
    ).map((row) => `${row.file}: ${row.snippet}`);

    expect({ unexpected, missingAllow }).toEqual({
      unexpected: [],
      missingAllow: [],
    });
  });
});
