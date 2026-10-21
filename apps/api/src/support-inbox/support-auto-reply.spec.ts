import {
  buildAckReply,
  buildClosedLine,
  buildCouponHelp,
  buildStatusAnswer,
  renderSupportSystemBody,
} from './support-auto-reply';
import { readSupportHours, type SupportHours } from './support-hours';

/**
 * S10 (plan 2026-09-27 §7): free in-app auto-replies only state truths —
 * hours only when configured, never an ETA, and a status answer is the source
 * record's own status.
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

/**
 * Hours parsing and the `support_hours` summary are covered with the shared
 * parser (`support-hours.spec.ts`, `support-line-auto-ack.spec.ts`).
 */
function weekdayHours(): SupportHours {
  const { hours } = readSupportHours({ SUPPORT_HOURS_JSON: WEEKDAYS_9_TO_6 });
  if (!hours) throw new Error('fixture must parse');
  return hours;
}

/** Words that would promise a reply time. None may appear in any copy. */
const ETA_WORDS =
  /\b(within|minutes?|hours? from|soon|shortly|asap|reply by|respond by|we'll reply|we will reply)\b/i;

describe('ack auto-reply', () => {
  it('is only the thank-you line when hours are not configured', () => {
    const draft = buildAckReply(null, MONDAY_10AM);
    expect(draft).toEqual({
      system_code: 'ack',
      body: 'Thanks — your message is with our team.',
      system_vars: { hours: 'unset' },
    });
  });

  it('adds the configured window in hours, and the offline line out of hours', () => {
    const hours = weekdayHours();
    expect(buildAckReply(hours, MONDAY_10AM).body).toBe(
      'Thanks — your message is with our team. Support hours: Mon–Fri, 09:00–18:00 (GMT+7).',
    );
    expect(buildAckReply(hours, MONDAY_8PM).body).toBe(
      "Thanks — your message is with our team. We're offline right now. Support hours: Mon–Fri, 09:00–18:00 (GMT+7).",
    );
  });

  it('never promises a reply time in any locale', () => {
    const hours = weekdayHours();
    for (const now of [MONDAY_10AM, MONDAY_8PM]) {
      const draft = buildAckReply(hours, now);
      for (const locale of ['en', 'th', 'vi'] as const) {
        const text = renderSupportSystemBody(
          { systemCode: draft.system_code, systemVars: draft.system_vars },
          locale,
        );
        expect(text).toBeTruthy();
        expect(text).not.toMatch(ETA_WORDS);
      }
    }
  });

  it('stores ids and enum values only in system_vars', () => {
    const hours = weekdayHours();
    const vars = buildAckReply(hours, MONDAY_8PM).system_vars;
    expect(vars).toEqual({
      hours: 'offline',
      hours_days: 'mon,tue,wed,thu,fri',
      hours_open: '09:00',
      hours_close: '18:00',
    });
  });

  it('re-renders in the reader locale from system_vars', () => {
    const draft = buildAckReply(null, MONDAY_10AM);
    expect(
      renderSupportSystemBody(
        { systemCode: 'ack', systemVars: draft.system_vars },
        'th',
      ),
    ).toBe('ขอบคุณที่ติดต่อเรา ทีมงานได้รับข้อความของคุณแล้ว');
  });
});

describe('status answer (source status only)', () => {
  const occurred = bkk('2026-09-20T15:00:00');

  // #3115 (owner decision 2 Oct 2026): the member reads Submitted (filed),
  // Reviewing (sent to the partner), then Confirmed / Rejected from the
  // partner's own record, the same words as the app's claim list.
  it.each([
    ['pending', 'Submitted', 'submitted'],
    ['under_review', 'Reviewing', 'reviewing'],
    ['approved', 'Confirmed', 'confirmed'],
    ['rejected', 'Rejected', 'rejected'],
  ])(
    '#3115 > quotes a missing-order status %s as %s',
    (raw, label, statusKey) => {
      const draft = buildStatusAnswer('missing_order', {
        shop_name: 'Lazada',
        source_status: raw,
        occurred_at: occurred,
      });
      expect(draft.body).toBe(`Claim for Lazada on 20 Sept 2026: ${label}.`);
      expect(draft.system_vars).toEqual({
        context_type: 'missing_order',
        status_key: statusKey,
      });
    },
  );

  it.each([
    ['pending', 'Pending'],
    ['awaiting_payout_details', 'Payout details needed'],
    ['approved', 'Approved'],
    ['paid', 'Paid'],
    ['completed', 'Completed'],
    ['rejected', 'Rejected'],
    // #3113: the bank sent the transfer back; the money is in Available.
    ['returned', 'Returned by your bank'],
  ])('quotes a withdrawal status %s as %s', (raw, label) => {
    const draft = buildStatusAnswer('withdrawal', {
      source_status: raw,
      occurred_at: occurred,
    });
    expect(draft.body).toBe(`Withdrawal on 20 Sept 2026: ${label}.`);
  });

  it('never guesses an unknown status', () => {
    const draft = buildStatusAnswer('withdrawal', {
      source_status: 'something_new',
      occurred_at: occurred,
    });
    expect(draft.body).toBe('Withdrawal on 20 Sept 2026: Status unavailable.');
    expect(draft.system_vars.status_key).toBe('unknown');
  });

  it('adds no next step, promise or date beyond the source record', () => {
    const draft = buildStatusAnswer('missing_order', {
      shop_name: null,
      source_status: 'pending',
      occurred_at: occurred,
    });
    expect(draft.body).toBe('Claim on 20 Sept 2026: Submitted.');
    expect(draft.body).not.toMatch(ETA_WORDS);
    expect(draft.body).not.toMatch(/will|expect|next/i);
  });

  it('renders the answer in the reader locale from the stored snapshot', () => {
    const draft = buildStatusAnswer('withdrawal', {
      source_status: 'paid',
      occurred_at: occurred,
    });
    const text = renderSupportSystemBody(
      {
        systemCode: 'status_answer',
        systemVars: draft.system_vars,
        snapshot: { source_status: 'paid', occurred_at: occurred },
      },
      'th',
    );
    expect(text).toContain('จ่ายแล้ว');
  });

  it('renders a returned transfer in Thai (#3113)', () => {
    const draft = buildStatusAnswer('withdrawal', {
      source_status: 'returned',
      occurred_at: occurred,
    });
    const text = renderSupportSystemBody(
      {
        systemCode: 'status_answer',
        systemVars: draft.system_vars,
        snapshot: { source_status: 'returned', occurred_at: occurred },
      },
      'th',
    );
    expect(text).toContain('ธนาคารตีกลับ');
  });
});

describe('reader locales (owner decision 2026-09-27: English and Thai only)', () => {
  const occurred = bkk('2026-09-20T15:00:00');
  const snapshot = {
    shop_name: 'Lazada',
    source_status: 'paid',
    occurred_at: occurred,
  };
  const drafts = () => [
    buildAckReply(null, MONDAY_10AM),
    buildAckReply(weekdayHours(), MONDAY_10AM),
    buildAckReply(weekdayHours(), MONDAY_8PM),
    buildStatusAnswer('withdrawal', snapshot),
    buildStatusAnswer('missing_order', snapshot),
    buildCouponHelp(),
    buildClosedLine('staff'),
  ];

  it('gives a vi member every server line in English', () => {
    for (const draft of drafts()) {
      const input = {
        systemCode: draft.system_code,
        systemVars: draft.system_vars,
        snapshot,
      };
      const vi = renderSupportSystemBody(input, 'vi');
      expect(vi).toBe(renderSupportSystemBody(input, 'en'));
      expect(vi).toBe(draft.body);
    }
  });

  it('still writes every server line in Thai for a th member', () => {
    for (const draft of drafts()) {
      const th = renderSupportSystemBody(
        {
          systemCode: draft.system_code,
          systemVars: draft.system_vars,
          snapshot,
        },
        'th',
      );
      expect(th).toMatch(/[฀-๿]/);
      expect(th).not.toBe(draft.body);
    }
  });
});

describe('other server lines', () => {
  it('coupon help and the closed line have stable codes and English fallbacks', () => {
    expect(buildCouponHelp()).toMatchObject({
      system_code: 'coupon_help',
      system_vars: { topic: 'coupon' },
    });
    expect(buildClosedLine('staff')).toEqual({
      system_code: 'closed',
      body: 'Conversation closed',
      system_vars: { resolved_via: 'staff' },
    });
  });

  it('returns null for an unknown code so the stored body is used', () => {
    expect(
      renderSupportSystemBody({ systemCode: 'nope', systemVars: {} }, 'en'),
    ).toBeNull();
  });
});
