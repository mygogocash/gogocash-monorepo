import {
  isLineAutoAckDue,
  isLineReplyAckEnabled,
  isLineReplyDefinitelyUnsent,
  LINE_AUTO_ACK_COOLDOWN_MS,
  renderLineAutoAck,
} from './support-line-auto-ack';
import {
  formatSupportHoursWindow,
  isWithinSupportHours,
  readSupportHours,
  type SupportHours,
} from './support-hours';
import {
  LINE_REPLY_TIMEOUT_MS,
  LINE_REPLY_URL,
  replyLineText,
} from './support-provider-client';

/**
 * S5 (plan 2026-09-27 §8.1): the free LINE `replyToken` acknowledgement.
 * Pure pieces — the gate, the 12h cooldown, the copy table, the support-hours
 * config and the Reply API client. The webhook wiring is covered in
 * `support-inbox-hardening.spec.ts` (S5 block).
 */

const WEEKDAYS_9_TO_6 = JSON.stringify({
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
  open: '09:00',
  close: '18:00',
});

function hours(raw: string = WEEKDAYS_9_TO_6): SupportHours {
  const { hours: parsed } = readSupportHours({ SUPPORT_HOURS_JSON: raw });
  if (!parsed) throw new Error('fixture must parse');
  return parsed;
}

/** 2026-09-28 is a Monday. Bangkok is UTC+7 all year. */
const MONDAY_10_BKK = new Date('2026-09-28T03:00:00.000Z');
const MONDAY_20_BKK = new Date('2026-09-28T13:00:00.000Z');
const SATURDAY_10_BKK = new Date('2026-10-03T03:00:00.000Z');

describe('LINE_REPLY_ACK_ENABLED gate', () => {
  it('opens only on the literal "1"', () => {
    expect(isLineReplyAckEnabled({ LINE_REPLY_ACK_ENABLED: '1' })).toBe(true);
    for (const value of [undefined, '', '0', 'true', ' 1 ', 'yes']) {
      expect(isLineReplyAckEnabled({ LINE_REPLY_ACK_ENABLED: value })).toBe(
        false,
      );
    }
  });

  it('defaults to off when the variable is absent', () => {
    expect(isLineReplyAckEnabled({})).toBe(false);
  });
});

describe('12h cooldown per thread', () => {
  const now = new Date('2026-09-27T12:00:00.000Z');

  it('is due for a thread that was never acknowledged', () => {
    expect(isLineAutoAckDue(null, now)).toBe(true);
    expect(isLineAutoAckDue(undefined, now)).toBe(true);
  });

  it('is not due within 12h of the last ack, including exactly 12h', () => {
    expect(LINE_AUTO_ACK_COOLDOWN_MS).toBe(12 * 60 * 60 * 1000);
    expect(isLineAutoAckDue(new Date(now.getTime() - 60_000), now)).toBe(false);
    expect(
      isLineAutoAckDue(
        new Date(now.getTime() - LINE_AUTO_ACK_COOLDOWN_MS),
        now,
      ),
    ).toBe(false);
  });

  it('is due once the last ack is older than 12h', () => {
    expect(
      isLineAutoAckDue(
        new Date(now.getTime() - LINE_AUTO_ACK_COOLDOWN_MS - 1),
        now,
      ),
    ).toBe(true);
  });

  it('frees the slot only when LINE definitely did not send the reply', () => {
    const failed = (
      reason: 'not_configured' | 'http_error' | 'timeout' | 'network',
      status: number | null = null,
    ) => isLineReplyDefinitelyUnsent({ ok: false, reason, status });

    // No call made, or LINE refused the request (4xx): nothing was delivered.
    expect(failed('not_configured')).toBe(true);
    for (const status of [400, 401, 403, 429, 499]) {
      expect(failed('http_error', status)).toBe(true);
    }
    // A timeout, a network error or a 5xx may come after LINE delivered it.
    expect(failed('timeout')).toBe(false);
    expect(failed('network')).toBe(false);
    for (const status of [500, 502, 503, 504]) {
      expect(failed('http_error', status)).toBe(false);
    }
    expect(
      isLineReplyDefinitelyUnsent({ ok: true, reason: null, status: 200 }),
    ).toBe(false);
  });

  it('treats a last ack in the future (clock skew) as not due', () => {
    expect(isLineAutoAckDue(new Date(now.getTime() + 60_000), now)).toBe(false);
  });
});

describe('SUPPORT_HOURS_JSON', () => {
  it('is unset (no hours, not invalid) when the variable is missing or blank', () => {
    expect(readSupportHours({})).toEqual({ hours: null, invalid: false });
    expect(readSupportHours({ SUPPORT_HOURS_JSON: '  ' })).toEqual({
      hours: null,
      invalid: false,
    });
  });

  it('parses days in week order with a same-day window', () => {
    const parsed = hours(
      JSON.stringify({ days: ['fri', 'mon'], open: '09:30', close: '17:00' }),
    );
    expect(parsed.days).toEqual(['mon', 'fri']);
    expect(parsed.open).toBe('09:30');
    expect(parsed.close).toBe('17:00');
  });

  it.each([
    ['not JSON', '{days:'],
    ['an array', '[]'],
    ['no days', JSON.stringify({ days: [], open: '09:00', close: '18:00' })],
    [
      'an unknown day',
      JSON.stringify({
        days: ['mon', 'funday'],
        open: '09:00',
        close: '18:00',
      }),
    ],
    [
      'a repeated day',
      JSON.stringify({ days: ['mon', 'mon'], open: '09:00', close: '18:00' }),
    ],
    [
      'a bad time',
      JSON.stringify({ days: ['mon'], open: '9am', close: '18:00' }),
    ],
    ['24:00', JSON.stringify({ days: ['mon'], open: '09:00', close: '24:00' })],
    [
      'an overnight window',
      JSON.stringify({ days: ['mon'], open: '22:00', close: '06:00' }),
    ],
    [
      'an empty window',
      JSON.stringify({ days: ['mon'], open: '09:00', close: '09:00' }),
    ],
    [
      'an unknown key (a timezone we would silently ignore)',
      JSON.stringify({
        days: ['mon'],
        open: '09:00',
        close: '18:00',
        tz: 'Asia/Ho_Chi_Minh',
      }),
    ],
  ])('treats %s as invalid, so no hours copy is shown', (_label, raw) => {
    expect(readSupportHours({ SUPPORT_HOURS_JSON: raw })).toEqual({
      hours: null,
      invalid: true,
    });
  });

  it('knows whether Bangkok time is inside the window', () => {
    const weekdays = hours();
    expect(isWithinSupportHours(weekdays, MONDAY_10_BKK)).toBe(true);
    expect(isWithinSupportHours(weekdays, MONDAY_20_BKK)).toBe(false);
    expect(isWithinSupportHours(weekdays, SATURDAY_10_BKK)).toBe(false);
    // Opening minute is inside, closing minute is outside.
    expect(
      isWithinSupportHours(weekdays, new Date('2026-09-28T02:00:00.000Z')),
    ).toBe(true);
    expect(
      isWithinSupportHours(weekdays, new Date('2026-09-28T11:00:00.000Z')),
    ).toBe(false);
  });

  it('formats a contiguous run as a range, all seven days as "every day", and gaps as a list', () => {
    expect(formatSupportHoursWindow(hours(), 'en')).toBe(
      'Mon–Fri, 09:00–18:00 (GMT+7)',
    );
    const everyDay = hours(
      JSON.stringify({
        days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        open: '10:00',
        close: '20:00',
      }),
    );
    expect(formatSupportHoursWindow(everyDay, 'en')).toBe(
      'every day, 10:00–20:00 (GMT+7)',
    );
    const gaps = hours(
      JSON.stringify({
        days: ['mon', 'wed', 'fri'],
        open: '09:00',
        close: '12:00',
      }),
    );
    expect(formatSupportHoursWindow(gaps, 'en')).toBe(
      'Mon, Wed, Fri, 09:00–12:00 (GMT+7)',
    );
    expect(formatSupportHoursWindow(hours(), 'th')).toBe(
      'วันจันทร์–วันศุกร์ 09:00–18:00 น. (เวลาประเทศไทย)',
    );
  });

  it('formats the window in English for a locale support does not write in (vi)', () => {
    // Owner decision 2026-09-27: support is English and Thai only for now.
    expect(formatSupportHoursWindow(hours(), 'vi')).toBe(
      'Mon–Fri, 09:00–18:00 (GMT+7)',
    );
  });
});

describe('LINE auto-ack copy', () => {
  it('is the plain acknowledgement with no hours and no ETA when hours are not configured', () => {
    expect(renderLineAutoAck('en', null, MONDAY_10_BKK)).toEqual({
      text: 'Thanks — your message is with our team.',
      hours: 'unset',
    });
    for (const locale of ['en', 'th', 'vi'] as const) {
      const { text } = renderLineAutoAck(locale, null, MONDAY_10_BKK);
      expect(text.trim().length).toBeGreaterThan(0);
      // No digits at all: no time, no duration, no promised date.
      expect(text).not.toMatch(/\d/);
    }
  });

  it('adds the configured hours inside support hours', () => {
    expect(renderLineAutoAck('en', hours(), MONDAY_10_BKK)).toEqual({
      text: 'Thanks — your message is with our team. Support hours: Mon–Fri, 09:00–18:00 (GMT+7).',
      hours: 'open',
    });
  });

  it('says it is offline (never when it will answer) outside support hours', () => {
    const rendered = renderLineAutoAck('en', hours(), SATURDAY_10_BKK);
    expect(rendered).toEqual({
      text: "Thanks — your message is with our team. We're offline right now. Support hours: Mon–Fri, 09:00–18:00 (GMT+7).",
      hours: 'offline',
    });
    expect(rendered.text).not.toMatch(/within|minute|hour\b|tomorrow|soon/i);
  });

  it('renders Thai from the same config', () => {
    expect(renderLineAutoAck('th', hours(), MONDAY_20_BKK).text).toBe(
      'ขอบคุณที่ติดต่อเรา ทีมงานได้รับข้อความของคุณแล้ว ขณะนี้อยู่นอกเวลาทำการ เวลาทำการ: วันจันทร์–วันศุกร์ 09:00–18:00 น. (เวลาประเทศไทย)',
    );
  });

  it('answers a vi member in English (support is English and Thai only)', () => {
    for (const [config, now] of [
      [null, MONDAY_10_BKK],
      [hours(), MONDAY_10_BKK],
      [hours(), SATURDAY_10_BKK],
    ] as const) {
      expect(renderLineAutoAck('vi', config, now)).toEqual(
        renderLineAutoAck('en', config, now),
      );
    }
    expect(renderLineAutoAck('vi', hours(), MONDAY_10_BKK).text).toBe(
      'Thanks — your message is with our team. Support hours: Mon–Fri, 09:00–18:00 (GMT+7).',
    );
  });

  it('carries no link and no promotion (no app link until owner question Q3)', () => {
    for (const locale of ['en', 'th', 'vi'] as const) {
      for (const config of [null, hours()]) {
        const { text } = renderLineAutoAck(locale, config, SATURDAY_10_BKK);
        expect(text).not.toMatch(/https?:|www\.|\.co\b|download|cashback|%|฿/i);
      }
    }
  });
});

describe('replyLineText (LINE Reply API)', () => {
  it('posts one text message to the Reply endpoint with a 2s timeout', async () => {
    const post = jest.fn(async () => ({ ok: true, status: 200 }));
    await expect(
      replyLineText({
        channelToken: ' line-token ',
        replyToken: 'reply-token-1',
        text: 'Thanks',
        post,
      }),
    ).resolves.toEqual({ ok: true, reason: null, status: 200 });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(LINE_REPLY_URL, {
      headers: {
        Authorization: 'Bearer line-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        replyToken: 'reply-token-1',
        messages: [{ type: 'text', text: 'Thanks' }],
      }),
      timeoutMs: LINE_REPLY_TIMEOUT_MS,
    });
    expect(LINE_REPLY_URL).toBe('https://api.line.me/v2/bot/message/reply');
    expect(LINE_REPLY_TIMEOUT_MS).toBe(2_000);
  });

  it('reports an HTTP failure with its status instead of throwing', async () => {
    const post = jest.fn(async () => ({ ok: false, status: 400 }));
    await expect(
      replyLineText({
        channelToken: 't',
        replyToken: 'r',
        text: 'x',
        post,
      }),
    ).resolves.toEqual({ ok: false, reason: 'http_error', status: 400 });
  });

  it('reports a timeout and a network error without the transport text', async () => {
    const timeout = jest.fn(async () => {
      throw Object.assign(new Error('secret-bearing detail'), {
        name: 'TimeoutError',
      });
    });
    const network = jest.fn(async () => {
      throw new Error('ECONNRESET secret-bearing detail');
    });
    const a = await replyLineText({
      channelToken: 't',
      replyToken: 'r',
      text: 'x',
      post: timeout,
    });
    const b = await replyLineText({
      channelToken: 't',
      replyToken: 'r',
      text: 'x',
      post: network,
    });
    expect(a).toEqual({ ok: false, reason: 'timeout', status: null });
    expect(b).toEqual({ ok: false, reason: 'network', status: null });
    expect(JSON.stringify([a, b])).not.toContain('secret-bearing');
  });

  it('makes no call when the channel token is missing', async () => {
    const post = jest.fn(async () => ({ ok: true, status: 200 }));
    await expect(
      replyLineText({ channelToken: '  ', replyToken: 'r', text: 'x', post }),
    ).resolves.toEqual({ ok: false, reason: 'not_configured', status: null });
    expect(post).not.toHaveBeenCalled();
  });
});
