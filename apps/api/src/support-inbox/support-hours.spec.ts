import {
  parseSupportHoursValue,
  readSupportHours,
  supportHoursSummary,
  type SupportHours,
} from './support-hours';

/**
 * `support-hours.ts` is the one `SUPPORT_HOURS_JSON` parser for both the LINE
 * auto-ack (S5) and the in-app chat (S10). Parsing, the open check and the
 * window phrase are covered in `support-line-auto-ack.spec.ts`; this file
 * covers the in-app summary and the stored-window validator.
 */

const WEEKDAYS_9_TO_6 = JSON.stringify({
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
  open: '09:00',
  close: '18:00',
});

/** Bangkok wall-clock time as a UTC instant. */
const bkk = (iso: string) => new Date(`${iso}+07:00`);

// 2026-09-28 is a Monday.
const MONDAY_10AM = bkk('2026-09-28T10:00:00');
const MONDAY_8PM = bkk('2026-09-28T20:00:00');
const MONDAY_7AM = bkk('2026-09-28T07:00:00');
const SATURDAY_NOON = bkk('2026-10-03T12:00:00');

function weekdays(): SupportHours {
  const { hours } = readSupportHours({ SUPPORT_HOURS_JSON: WEEKDAYS_9_TO_6 });
  if (!hours) throw new Error('fixture must parse');
  return hours;
}

describe('supportHoursSummary (GET /support/chat support_hours)', () => {
  it('is null when hours are not configured', () => {
    expect(supportHoursSummary(null, MONDAY_10AM, 'en')).toBeNull();
  });

  it('reports open now with no next opening during the window', () => {
    expect(supportHoursSummary(weekdays(), MONDAY_10AM, 'en')).toEqual({
      open_now: true,
      next_open_at: null,
      label: 'Mon–Fri, 09:00–18:00 (GMT+7)',
    });
  });

  it('gives the next configured opening out of hours (Bangkok time)', () => {
    const hours = weekdays();
    expect(supportHoursSummary(hours, MONDAY_8PM, 'en')).toMatchObject({
      open_now: false,
      next_open_at: bkk('2026-09-29T09:00:00').toISOString(),
    });
    // Before opening on an open day: later the same day.
    expect(supportHoursSummary(hours, MONDAY_7AM, 'en')).toMatchObject({
      open_now: false,
      next_open_at: bkk('2026-09-28T09:00:00').toISOString(),
    });
    // Saturday rolls over the weekend to Monday 09:00.
    expect(supportHoursSummary(hours, SATURDAY_NOON, 'en')).toMatchObject({
      open_now: false,
      next_open_at: bkk('2026-10-05T09:00:00').toISOString(),
    });
  });

  it('labels the window in the reader locale', () => {
    expect(supportHoursSummary(weekdays(), MONDAY_10AM, 'th')?.label).toBe(
      'วันจันทร์–วันศุกร์ 09:00–18:00 น. (เวลาประเทศไทย)',
    );
  });

  it('labels the window in English for a vi reader (support is English and Thai only)', () => {
    expect(supportHoursSummary(weekdays(), MONDAY_10AM, 'vi')?.label).toBe(
      'Mon–Fri, 09:00–18:00 (GMT+7)',
    );
  });
});

describe('parseSupportHoursValue (a window stored in system_vars)', () => {
  it('accepts the same shape as SUPPORT_HOURS_JSON', () => {
    expect(
      parseSupportHoursValue({
        days: ['fri', 'mon'],
        open: '09:00',
        close: '18:00',
      }),
    ).toEqual({ days: ['mon', 'fri'], open: '09:00', close: '18:00' });
  });

  it.each([
    ['null', null],
    ['missing days', { days: null, open: '09:00', close: '18:00' }],
    ['an unknown day', { days: ['mon', 'x'], open: '09:00', close: '18:00' }],
    ['a bad time', { days: ['mon'], open: '9am', close: '18:00' }],
    ['an extra key', { days: ['mon'], open: '09:00', close: '18:00', tz: 1 }],
  ])('refuses %s', (_label, value) => {
    expect(parseSupportHoursValue(value)).toBeNull();
  });
});
