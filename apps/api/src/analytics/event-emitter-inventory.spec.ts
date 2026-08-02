import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  EVENT_ROUTING_POLICY,
  type EventName,
} from '@gogocash/analytics-schema';

const API_SRC = resolve(__dirname, '..');

/** Files that define capture() itself — not emitter call sites. */
const SKIP_FILES = new Set([
  'analytics/analytics.service.ts',
  'analytics/analytics.service.spec.ts',
  'analytics/event-emitter-inventory.spec.ts',
]);

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      out.push(...listTsFiles(full));
      continue;
    }
    if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Match `.capture(` / `analytics.capture(` call sites and capture the first
 * argument. Non-literal first args fail the inventory (no silent skips).
 */
const CAPTURE_CALL_RE = /(?:this\.)?analytics\.capture\s*\(\s*([\s\S]*?)\s*,/g;

function firstArgIsStringLiteral(arg: string): string | null {
  const trimmed = arg.trim();
  const single = trimmed.match(/^'((?:\\'|[^'])*)'/);
  if (single) return single[1].replace(/\\'/g, "'");
  const double = trimmed.match(/^"((?:\\"|[^"])*)"/);
  if (double) return double[1].replace(/\\"/g, '"');
  return null;
}

describe('analytics event emitter inventory', () => {
  it('every capture() first arg is a catalogued string literal', () => {
    const undeclared: string[] = [];
    const nonLiteral: string[] = [];
    const seen = new Set<EventName>();

    for (const file of listTsFiles(API_SRC)) {
      const rel = relative(API_SRC, file).replace(/\\/g, '/');
      if (SKIP_FILES.has(rel)) continue;
      // Specs may mock capture; inventory is production emitters + their specs
      // that call the real vocabulary — skip *.spec.ts for non-literal noise
      // from mocks, but still scan production sources.
      if (rel.endsWith('.spec.ts') || rel.endsWith('.test.ts')) continue;

      const source = readFileSync(file, 'utf8');
      CAPTURE_CALL_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CAPTURE_CALL_RE.exec(source)) !== null) {
        const firstArg = match[1];
        const literal = firstArgIsStringLiteral(firstArg);
        if (literal === null) {
          nonLiteral.push(`${rel}: capture(${firstArg.trim().slice(0, 40)}…)`);
          continue;
        }
        if (!(literal in EVENT_ROUTING_POLICY)) {
          undeclared.push(`${rel}: '${literal}'`);
          continue;
        }
        seen.add(literal as EventName);
      }
    }

    expect({ nonLiteral, undeclared }).toEqual({
      nonLiteral: [],
      undeclared: [],
    });
    expect(seen.size).toBeGreaterThan(0);
  });
});
