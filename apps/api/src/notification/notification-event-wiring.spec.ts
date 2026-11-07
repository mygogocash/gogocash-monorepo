import {
  readProductionSources,
  valueStrings,
  type SourceFile,
} from 'src/test-support/source-scan';

import {
  NOTIFICATION_EVENT_KEYS,
  NOTIFICATION_EVENT_SENT_BY_CODE,
  type NotificationEventKey,
} from './notification-event.catalog';

/**
 * #5723 (slice 2.1): `NOTIFICATION_EVENT_SENT_BY_CODE` is what the admin's
 * Transactional emails page shows as sent or "Not sent yet", so it must match
 * the code. An event counts as sent when production source other than the two
 * catalogs (the event catalog and its copy) hands its key to code at run time.
 *
 * The source is parsed, not matched as text, so none of these count:
 * - a comment (`point/tasksService.ts` explains in one why nothing sends
 *   `cashback.confirmed`);
 * - a type (`withdraw/withdraw-notification.ts` names all eight withdrawal
 *   events in a type union, which alone used to keep each one marked sent);
 * - a property name, a `case` label or a `===` comparison, which name or test
 *   an event without sending it.
 *
 * So wire an unsent event, or remove the last sender of a sent one, and this
 * spec goes red until the map changes with it. The last `describe` proves the
 * second half on the real source.
 *
 * Limit, accepted: any other value-position literal counts, such as a key in
 * an array of keys. A sender that builds the key at run time
 * (`` `withdrawal.${state}` ``) is not seen, and turns this red the safe way.
 */

const CATALOG_FILES = new Set([
  'notification/notification-event.catalog.ts',
  'notification/notification-copy.catalog.ts',
]);

const ALL_SOURCES = readProductionSources();

/** Only files that name a key somewhere can send one, so only those are parsed. */
function mightSend({ file, text }: SourceFile): boolean {
  return (
    !CATALOG_FILES.has(file) &&
    NOTIFICATION_EVENT_KEYS.some((key) => text.includes(key))
  );
}

interface ScannedFile {
  readonly file: string;
  readonly values: Set<string>;
}

function scan(sources: readonly SourceFile[]): ScannedFile[] {
  return sources.filter(mightSend).map(({ file, text }) => ({
    file,
    values: valueStrings(file, text),
  }));
}

const SCANNED = scan(ALL_SOURCES);

function sendersOf(
  key: NotificationEventKey,
  scanned: readonly ScannedFile[] = SCANNED,
): string[] {
  return scanned
    .filter(({ values }) => values.has(key))
    .map(({ file }) => file);
}

/** Whether one snippet of source hands `key` to code at run time. */
function sends(text: string, key: string): boolean {
  return valueStrings('snippet.ts', text).has(key);
}

describe('notification event wiring (#5723)', () => {
  it('reads real source: the walk finds the known senders', () => {
    expect(ALL_SOURCES.length).toBeGreaterThan(100);
    expect(sendersOf('security.new_sign_in')).toContain(
      'auth/auth.controller.ts',
    );
    expect(sendersOf('cashback.tracked')).toContain(
      'involve/conversion-ingest.service.ts',
    );
    expect(sendersOf('withdrawal.approved')).toEqual([
      'admin/admin.service.ts',
    ]);
  });

  it('ignores a key that appears only in a comment', () => {
    expect(
      sends('// No cashback.confirmed notice here', 'cashback.confirmed'),
    ).toBe(false);
    expect(
      sends("/* 'cashback.confirmed' */ const a = 1;", 'cashback.confirmed'),
    ).toBe(false);
    expect(
      sends("dispatch({ event: 'cashback.confirmed' });", 'cashback.confirmed'),
    ).toBe(true);
  });

  it('ignores a key in a type: a union, an annotation, an assertion', () => {
    expect(
      sends(
        "export type E = | 'withdrawal.approved' | 'withdrawal.paid';",
        'withdrawal.approved',
      ),
    ).toBe(false);
    expect(
      sends(
        "interface I { event: 'withdrawal.approved' }",
        'withdrawal.approved',
      ),
    ).toBe(false);
    expect(
      sends(
        "let event: 'withdrawal.rejected' | undefined; const e = x as 'withdrawal.paid';",
        'withdrawal.rejected',
      ),
    ).toBe(false);
    expect(sends("const e = x as 'withdrawal.paid';", 'withdrawal.paid')).toBe(
      false,
    );
    expect(
      sends(
        "let event: 'withdrawal.rejected' | undefined; event = 'withdrawal.rejected';",
        'withdrawal.rejected',
      ),
    ).toBe(true);
  });

  it('ignores a property name, a case label and a comparison; counts a value', () => {
    expect(
      sends("const m = { 'quest.points_earned': 1 };", 'quest.points_earned'),
    ).toBe(false);
    expect(
      sends("const v = m['quest.points_earned'];", 'quest.points_earned'),
    ).toBe(false);
    expect(
      sends(
        "switch (k) { case 'quest.points_earned': break; }",
        'quest.points_earned',
      ),
    ).toBe(false);
    expect(
      sends("if (k === 'quest.points_earned') {}", 'quest.points_earned'),
    ).toBe(false);
    expect(
      sends(
        'notify(`quest.points_earned`); const t = c ? "a.b" : "c.d";',
        'quest.points_earned',
      ),
    ).toBe(true);
    expect(sends('const t = c ? "a.b" : "c.d";', 'c.d')).toBe(true);
  });

  it('a "//" inside a string never hides the key after it', () => {
    expect(
      sends(
        "const url = 'https://gogocash.co/x'; dispatch({ event: 'cashback.confirmed' });",
        'cashback.confirmed',
      ),
    ).toBe(true);
    expect(
      sends(
        "const glob = 'src/*'; dispatch({ event: 'cashback.confirmed' }); const end = '*/';",
        'cashback.confirmed',
      ),
    ).toBe(true);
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

describe('notification event wiring: removing the last sender goes red (#5723 review M1)', () => {
  /** The real source with one file's text changed. */
  function withChange(
    file: string,
    from: string,
    to: string,
  ): readonly SourceFile[] {
    let changed = false;
    const sources = ALL_SOURCES.map((source) => {
      if (source.file !== file) return source;
      const text = source.text.split(from).join(to);
      changed = text !== source.text;
      return { file, text };
    });
    // The change must land, or this test proves nothing.
    expect({ file, changed }).toEqual({ file, changed: true });
    return sources;
  }

  it('withdrawal.approved: its only sender is gone, and the type union does not stand in for it', () => {
    const scanned = scan(
      withChange(
        'admin/admin.service.ts',
        "withdrawalNotificationInput('withdrawal.approved'",
        "withdrawalNotificationInput('withdrawal.paid'",
      ),
    );
    expect(
      ALL_SOURCES.find(
        ({ file }) => file === 'withdraw/withdraw-notification.ts',
      )?.text,
    ).toContain("| 'withdrawal.approved'");
    expect(sendersOf('withdrawal.approved', scanned)).toEqual([]);
    expect(NOTIFICATION_EVENT_SENT_BY_CODE['withdrawal.approved']).toBe(true);
  });

  it.each([
    ['withdrawal.requested'],
    ['withdrawal.paid'],
    ['withdrawal.rejected'],
    ['withdrawal.returned'],
    ['withdrawal.payout_details_requested'],
    ['withdrawal.payout_details_reminder'],
    ['withdrawal.payout_details_expired'],
  ] as const)('%s: the type union alone is not a sender', (key) => {
    const union = ALL_SOURCES.find(
      ({ file }) => file === 'withdraw/withdraw-notification.ts',
    )!;
    expect(union.text).toContain(`'${key}'`);
    expect(valueStrings(union.file, union.text).has(key)).toBe(false);
    expect(sendersOf(key)).not.toContain(union.file);
    expect(sendersOf(key).length).toBeGreaterThan(0);
  });
});
