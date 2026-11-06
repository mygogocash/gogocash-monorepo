import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  NOTIFICATION_EVENT_KEYS,
  NOTIFICATION_EVENT_SENT_BY_CODE,
  type NotificationEventKey,
} from './notification-event.catalog';

/**
 * #5723 (slice 2.1): `NOTIFICATION_EVENT_SENT_BY_CODE` is what the admin's
 * Transactional emails page shows as sent or "Not sent yet", so it must match
 * the code. An event counts as sent when its key appears as a string literal
 * in production source other than the two catalogs (the event catalog and its
 * copy). Comments do not count: `point/tasksService.ts` explains in a comment
 * why nothing sends `cashback.confirmed`.
 *
 * Limit, accepted: a literal in a type union counts as a sender. The direction
 * that matters holds: when someone wires an unsent event, or removes the last
 * sender of a sent one, this spec goes red until the map is changed with it.
 */

const API_SRC = join(__dirname, '..');
const CATALOG_FILES = new Set([
  'notification/notification-event.catalog.ts',
  'notification/notification-copy.catalog.ts',
]);

function listProductionTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      out.push(...listProductionTs(full));
      continue;
    }
    if (
      entry.endsWith('.ts') &&
      !entry.endsWith('.d.ts') &&
      !entry.endsWith('.spec.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

/** Blank comments out, keeping offsets, so a key named in prose never counts. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, ' '),
  );
}

function literalPattern(key: string): RegExp {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(['"\`])${escaped}\\1`);
}

const SOURCES = listProductionTs(API_SRC)
  .map((file) => ({
    file: relative(API_SRC, file).split('\\').join('/'),
    source: stripComments(readFileSync(file, 'utf8')),
  }))
  .filter(({ file }) => !CATALOG_FILES.has(file));

function sendersOf(key: NotificationEventKey): string[] {
  const pattern = literalPattern(key);
  return SOURCES.filter(({ source }) => pattern.test(source)).map(
    ({ file }) => file,
  );
}

describe('notification event wiring (#5723)', () => {
  it('reads real source: the walk finds the known senders', () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(sendersOf('security.new_sign_in')).toContain(
      'auth/auth.controller.ts',
    );
    expect(sendersOf('cashback.tracked')).toContain(
      'involve/conversion-ingest.service.ts',
    );
  });

  it('ignores a key that appears only in a comment', () => {
    const pattern = literalPattern('cashback.confirmed');
    expect(
      pattern.test(stripComments('// No cashback.confirmed notice here')),
    ).toBe(false);
    expect(pattern.test(stripComments("event: 'cashback.confirmed',"))).toBe(
      true,
    );
  });

  it('lists every catalog key once in the sent-by-code map', () => {
    expect(Object.keys(NOTIFICATION_EVENT_SENT_BY_CODE).sort()).toEqual(
      [...NOTIFICATION_EVENT_KEYS].sort(),
    );
  });

  it.each(NOTIFICATION_EVENT_KEYS.map((key) => [key]))(
    '%s: sent by code exactly when production source sends it',
    (key) => {
      const senders = sendersOf(key);
      expect({ key, sentByCode: senders.length > 0, senders }).toEqual({
        key,
        sentByCode: NOTIFICATION_EVENT_SENT_BY_CODE[key],
        senders,
      });
    },
  );

  it('today only cashback.confirmed is not sent (#4158 removed its sender; #3107 brings it back)', () => {
    expect(
      NOTIFICATION_EVENT_KEYS.filter(
        (key) => !NOTIFICATION_EVENT_SENT_BY_CODE[key],
      ),
    ).toEqual(['cashback.confirmed']);
  });
});
