import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '..');

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, acc);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

/** Blank comment bodies, preserving offsets, so prose is never a finding. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) =>
    m.replace(/[^\n]/g, ' '),
  );
}

/**
 * Matches an analytics emit even when prettier splits the receiver and the method
 * across lines (`this.analytics\n  .capture(`). Scanning line-by-line misses that
 * shape entirely — an earlier version of this guard did, and passed vacuously
 * against an injected regression.
 */
const EMIT = /this\.analytics\w*\s*[.?]+\s*capture\s*\(/g;

interface Finding {
  readonly location: string;
  readonly snippet: string;
}

/**
 * Guard for the fire-and-forget analytics idiom.
 *
 * `void somePromise` does NOT attach a rejection handler. When that promise
 * rejects it becomes an unhandled rejection, and on Node 26 an unhandled
 * rejection TERMINATES the process — verified empirically: a rejecting
 * fire-and-forget promise killed a jest worker outright, printing only
 * `[Error: ...]` and `Node.js v26.5.0` rather than failing an assertion.
 *
 * That let analytics — the least important thing the API does — take down the
 * whole service. `AnalyticsService.capture` still rejects ON PURPOSE (catalog
 * drift must stay loud, and the consent gate does a database read), so the safety
 * property lives at the call sites: a detached emit must carry a `.catch()`.
 *
 * SCOPE: an `await`ed or `return`ed capture is deliberately NOT a finding. Its
 * rejection propagates to the caller as an ordinary error, which is a different
 * concern from a process kill.
 */
function detachedUnhandledEmits(): Finding[] {
  const findings: Finding[] = [];

  for (const file of sourceFiles(SRC)) {
    // The service defines capture; it has no call site of its own to guard.
    if (file.endsWith(join('analytics', 'analytics.service.ts'))) continue;

    const source = stripComments(readFileSync(file, 'utf8'));
    EMIT.lastIndex = 0;

    for (let m = EMIT.exec(source); m; m = EMIT.exec(source)) {
      const before = source.slice(0, m.index);
      const line = before.split('\n').length;

      // Everything on the statement up to the receiver, ignoring line breaks.
      const statementStart = Math.max(
        before.lastIndexOf(';'),
        before.lastIndexOf('{'),
        before.lastIndexOf('}'),
      );
      const prefix = before.slice(statementStart + 1).trim();

      // Held by someone: awaited, returned, assigned, or passed as an argument
      // (including to a wrapper like `fireAndForgetAnalytics(`).
      if (/\b(await|return)\b/.test(prefix)) continue;
      if (/[=(,]$/.test(prefix)) continue;

      // Statement position: the only safe form is an attached handler somewhere
      // in the remainder of this call chain.
      const chain = source.slice(m.index, m.index + 1_200);
      const chainEnd = chain.indexOf(';');
      const upToStatementEnd =
        chainEnd === -1 ? chain : chain.slice(0, chainEnd);
      if (/\.catch\s*\(/.test(upToStatementEnd)) continue;

      findings.push({
        location: `${file.replace(SRC, 'src')}:${line}`,
        snippet: upToStatementEnd.replace(/\s+/g, ' ').slice(0, 80),
      });
    }
  }

  return findings;
}

describe('analytics fire-and-forget safety', () => {
  it('finds the emits at all, so the guard cannot pass vacuously', () => {
    // Self-check. Without it, a regex that matches nothing reports a clean tree.
    let emits = 0;
    for (const file of sourceFiles(SRC)) {
      const source = stripComments(readFileSync(file, 'utf8'));
      emits += (source.match(EMIT) ?? []).length;
    }

    // 21 call sites across 10 files at the time of writing; assert a floor rather
    // than an exact count so adding a legitimate emit does not fail this.
    expect(emits).toBeGreaterThanOrEqual(20);
  });

  it('no detached analytics emit is missing a rejection handler', () => {
    expect(detachedUnhandledEmits()).toEqual([]);
  });

  it('no source file uses a bare `void` on an analytics promise', () => {
    const offenders: string[] = [];

    for (const file of sourceFiles(SRC)) {
      const source = stripComments(readFileSync(file, 'utf8'));
      if (/\bvoid\s+this\.analytics\w*\s*[.?]/.test(source)) {
        offenders.push(file.replace(SRC, 'src'));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('the marketing dispatch inside capture() is caught, not voided', () => {
    const source = stripComments(
      readFileSync(join(__dirname, 'analytics.service.ts'), 'utf8'),
    );

    // sendMarketingEvent escapes capture()'s await chain, so no call site could
    // ever catch it — it has to be handled in the service itself.
    expect(source).not.toMatch(/\bvoid\s+this\.sendMarketingEvent\s*\(/);
    expect(source).toMatch(/this\.sendMarketingEvent\([\s\S]{0,200}?\.catch\(/);
  });
});
