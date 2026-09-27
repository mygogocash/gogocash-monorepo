import {
  bangkokMonthKey,
  bangkokMonthWindows,
  estimateLineCost,
  foldSupportMessageGroups,
  medianFirstResponseByMonth,
  readLineCostConfig,
  type SupportMessageGroup,
} from './channel-usage-report';

function group(
  partial: Partial<SupportMessageGroup> & {
    channel: string;
    direction: string;
    count: number;
  },
): SupportMessageGroup {
  return {
    month: '2026-09',
    delivery_kind: null,
    delivery_state: null,
    kind: null,
    outcome: null,
    staff: false,
    ...partial,
  };
}

describe('bangkokMonthKey', () => {
  it('puts 16:59:59Z on the last UTC day of a month into that month', () => {
    expect(bangkokMonthKey(new Date('2026-08-31T16:59:59.999Z'))).toBe(
      '2026-08',
    );
  });

  it('puts 17:00Z on the last UTC day into the NEXT Bangkok month (UTC+7)', () => {
    expect(bangkokMonthKey(new Date('2026-08-31T17:00:00.000Z'))).toBe(
      '2026-09',
    );
  });
});

describe('bangkokMonthWindows', () => {
  it('returns the current Bangkok month first, then older months', () => {
    const windows = bangkokMonthWindows(new Date('2026-09-27T05:00:00Z'), 3);
    expect(windows.map((w) => w.month)).toEqual([
      '2026-09',
      '2026-08',
      '2026-07',
    ]);
  });

  it('bounds each month at Bangkok midnight (17:00Z the previous UTC day)', () => {
    const [september] = bangkokMonthWindows(
      new Date('2026-09-27T05:00:00Z'),
      1,
    );
    expect(september.start.toISOString()).toBe('2026-08-31T17:00:00.000Z');
    expect(september.end.toISOString()).toBe('2026-09-30T17:00:00.000Z');
  });

  it('crosses a year boundary', () => {
    const windows = bangkokMonthWindows(new Date('2026-01-10T00:00:00Z'), 2);
    expect(windows.map((w) => w.month)).toEqual(['2026-01', '2025-12']);
    expect(windows[1].start.toISOString()).toBe('2025-11-30T17:00:00.000Z');
    expect(windows[1].end.toISOString()).toBe(windows[0].start.toISOString());
  });

  it('treats 2026-09-30T17:30Z as October in Bangkok', () => {
    const [current] = bangkokMonthWindows(new Date('2026-09-30T17:30:00Z'), 1);
    expect(current.month).toBe('2026-10');
  });
});

describe('foldSupportMessageGroups', () => {
  it('counts LINE outbound rows without delivery_kind (pre-S4) as paid Push', () => {
    const folded = foldSupportMessageGroups([
      group({ channel: 'line_oa', direction: 'outbound', count: 4 }),
      group({
        channel: 'line_oa',
        direction: 'outbound',
        delivery_kind: 'line_push',
        count: 3,
      }),
      group({
        channel: 'line_oa',
        direction: 'outbound',
        delivery_kind: 'line_reply',
        count: 2,
      }),
      group({ channel: 'line_oa', direction: 'inbound', count: 9 }),
    ]);

    expect(folded.get('2026-09')).toMatchObject({
      line: { inbox_push_sent: 7, reply_ack_sent: 2, inbound: 9 },
    });
  });

  it('counts Messenger outbound rows without delivery_kind as messenger_send', () => {
    const folded = foldSupportMessageGroups([
      group({ channel: 'messenger', direction: 'outbound', count: 2 }),
      group({
        channel: 'messenger',
        direction: 'outbound',
        delivery_kind: 'messenger_send',
        count: 1,
      }),
      group({ channel: 'messenger', direction: 'inbound', count: 5 }),
    ]);

    expect(folded.get('2026-09')).toMatchObject({
      messenger: { sent: 3, inbound: 5 },
    });
  });

  it('never counts a failed or still-pending outbound row as sent', () => {
    const folded = foldSupportMessageGroups([
      group({
        channel: 'line_oa',
        direction: 'outbound',
        delivery_kind: 'line_push',
        delivery_state: 'failed',
        count: 5,
      }),
      group({
        channel: 'line_oa',
        direction: 'outbound',
        delivery_kind: 'line_push',
        delivery_state: 'pending',
        count: 1,
      }),
      group({
        channel: 'line_oa',
        direction: 'outbound',
        delivery_kind: 'line_push',
        delivery_state: 'sent',
        count: 2,
      }),
      group({
        channel: 'messenger',
        direction: 'outbound',
        delivery_state: 'failed',
        count: 4,
      }),
    ]);

    expect(folded.get('2026-09')).toMatchObject({
      line: { inbox_push_sent: 2 },
      messenger: { sent: 0 },
    });
  });

  it('splits in-app rows into member messages, staff replies, auto-replies and self-serve outcomes', () => {
    const folded = foldSupportMessageGroups([
      group({
        channel: 'in_app',
        direction: 'inbound',
        kind: 'text',
        count: 6,
      }),
      group({
        channel: 'in_app',
        direction: 'inbound',
        kind: 'self_serve_outcome',
        outcome: 'helped',
        count: 2,
      }),
      group({
        channel: 'in_app',
        direction: 'inbound',
        kind: 'self_serve_outcome',
        outcome: 'need_help',
        count: 1,
      }),
      group({
        channel: 'in_app',
        direction: 'outbound',
        kind: 'text',
        staff: true,
        delivery_kind: 'in_app',
        count: 4,
      }),
      group({
        channel: 'in_app',
        direction: 'outbound',
        kind: 'auto_reply',
        count: 3,
      }),
      group({
        channel: 'in_app',
        direction: 'outbound',
        kind: 'system',
        count: 8,
      }),
    ]);

    expect(folded.get('2026-09')).toMatchObject({
      in_app: {
        member_messages: 9,
        staff_replies: 4,
        auto_replies: 3,
        self_serve_resolved: 2,
      },
    });
  });

  it('ignores channels it does not know rather than guessing', () => {
    const folded = foldSupportMessageGroups([
      group({ channel: 'telegram', direction: 'outbound', count: 50 }),
    ]);
    expect(folded.get('2026-09')).toMatchObject({
      line: { inbox_push_sent: 0, reply_ack_sent: 0, inbound: 0 },
      messenger: { sent: 0, inbound: 0 },
    });
  });

  it('keeps months separate', () => {
    const folded = foldSupportMessageGroups([
      group({
        month: '2026-08',
        channel: 'line_oa',
        direction: 'inbound',
        count: 1,
      }),
      group({
        month: '2026-09',
        channel: 'line_oa',
        direction: 'inbound',
        count: 2,
      }),
    ]);
    expect(folded.get('2026-08')?.line.inbound).toBe(1);
    expect(folded.get('2026-09')?.line.inbound).toBe(2);
  });
});

describe('medianFirstResponseByMonth', () => {
  const thread = 'a'.repeat(24);
  const other = 'b'.repeat(24);
  const at = (iso: string) => new Date(iso);

  it('measures from the first waiting member message to the next staff reply', () => {
    const medians = medianFirstResponseByMonth([
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'text',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-10T03:00:00Z'),
      },
      // A second message while still waiting does not restart the clock.
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'text',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-10T03:01:00Z'),
      },
      // An auto-reply is not a staff response.
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'auto_reply',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-10T03:00:01Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        createdAt: at('2026-09-10T03:02:00Z'),
      },
    ]);
    expect(medians.get('2026-09')).toBe(120);
  });

  it('takes the median across turns and threads', () => {
    const medians = medianFirstResponseByMonth([
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'text',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-01T00:00:00Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        createdAt: at('2026-09-01T00:00:10Z'),
      },
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'text',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-02T00:00:00Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        createdAt: at('2026-09-02T00:01:40Z'),
      },
      {
        thread_id: other,
        direction: 'inbound',
        kind: 'self_serve_outcome',
        outcome: 'need_help',
        staff: false,
        createdAt: at('2026-09-03T00:00:00Z'),
      },
      {
        thread_id: other,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        createdAt: at('2026-09-03T00:16:40Z'),
      },
    ]);
    // samples 10s, 100s, 1000s -> median 100s
    expect(medians.get('2026-09')).toBe(100);
  });

  it('does not start the clock on structured self-serve taps', () => {
    const medians = medianFirstResponseByMonth([
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'topic',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-01T00:00:00Z'),
      },
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'self_serve_outcome',
        outcome: 'helped',
        staff: false,
        createdAt: at('2026-09-01T00:00:05Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        createdAt: at('2026-09-01T01:00:00Z'),
      },
    ]);
    expect(medians.has('2026-09')).toBe(false);
  });

  // Deliberate change (LOW 8): samples are bucketed by the month of the staff
  // REPLY, so every answered wait counts exactly once, in the month it was
  // answered, whatever window the card asks for.
  it('buckets by the Bangkok month of the staff reply', () => {
    const medians = medianFirstResponseByMonth([
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'text',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-30T16:59:00Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        createdAt: at('2026-09-30T17:01:00Z'),
      },
    ]);
    expect(medians.get('2026-10')).toBe(120);
    expect(medians.has('2026-09')).toBe(false);
  });

  it('only a sent staff reply ends the wait; pending and failed claims do not', () => {
    const medians = medianFirstResponseByMonth([
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'text',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-10T03:00:00Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        delivery_state: 'pending',
        createdAt: at('2026-09-10T03:01:00Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        delivery_state: 'failed',
        createdAt: at('2026-09-10T03:02:00Z'),
      },
      {
        thread_id: thread,
        direction: 'outbound',
        kind: 'text',
        outcome: null,
        staff: true,
        delivery_state: 'sent',
        createdAt: at('2026-09-10T03:05:00Z'),
      },
    ]);
    expect(medians.get('2026-09')).toBe(300);
  });

  it('counts a wait that began before the window when the reply is inside it', () => {
    // Window: September in Bangkok (2026-08-31T17:00Z .. 2026-09-30T17:00Z).
    const window = {
      start: at('2026-08-31T17:00:00Z'),
      end: at('2026-09-30T17:00:00Z'),
    };
    const medians = medianFirstResponseByMonth(
      [
        {
          thread_id: thread,
          direction: 'inbound',
          kind: 'text',
          outcome: null,
          staff: false,
          createdAt: at('2026-08-31T10:00:00Z'),
        },
        {
          thread_id: thread,
          direction: 'outbound',
          kind: 'text',
          outcome: null,
          staff: true,
          createdAt: at('2026-09-01T00:00:00Z'),
        },
        // Answered entirely before the window: lookback context only.
        {
          thread_id: other,
          direction: 'inbound',
          kind: 'text',
          outcome: null,
          staff: false,
          createdAt: at('2026-08-20T00:00:00Z'),
        },
        {
          thread_id: other,
          direction: 'outbound',
          kind: 'text',
          outcome: null,
          staff: true,
          createdAt: at('2026-08-20T00:10:00Z'),
        },
      ],
      window,
    );
    expect(medians.get('2026-09')).toBe(14 * 60 * 60);
    expect(medians.has('2026-08')).toBe(false);
  });

  it('leaves unanswered waits out instead of inventing a response time', () => {
    const medians = medianFirstResponseByMonth([
      {
        thread_id: thread,
        direction: 'inbound',
        kind: 'text',
        outcome: null,
        staff: false,
        createdAt: at('2026-09-01T00:00:00Z'),
      },
    ]);
    expect(medians.size).toBe(0);
  });
});

describe('readLineCostConfig', () => {
  it('parses non-negative integer satang and message counts', () => {
    expect(
      readLineCostConfig({
        LINE_EXTRA_MESSAGE_PRICE_SATANG: '10',
        LINE_PLAN_FEE_SATANG: '128000',
        LINE_PLAN_FREE_QUOTA: '15000',
      }),
    ).toEqual({
      overage_price_satang: 10,
      plan_fee_satang: 128000,
      free_quota_override: 15000,
    });
  });

  it('treats unset, blank, negative, decimal and junk values as absent', () => {
    for (const bad of [undefined, '', ' ', '-1', '0.1', '10 THB', '1e3']) {
      expect(
        readLineCostConfig({
          LINE_EXTRA_MESSAGE_PRICE_SATANG: bad,
          LINE_PLAN_FEE_SATANG: bad,
          LINE_PLAN_FREE_QUOTA: bad,
        }),
      ).toEqual({
        overage_price_satang: null,
        plan_fee_satang: null,
        free_quota_override: null,
      });
    }
  });

  it('accepts an explicit zero plan fee (free plan)', () => {
    expect(
      readLineCostConfig({ LINE_PLAN_FEE_SATANG: '0' }).plan_fee_satang,
    ).toBe(0);
  });
});

describe('estimateLineCost', () => {
  const snapshot = {
    quota_type: 'limited' as const,
    quota_value: 15000,
    total_usage: 16000,
  };

  it('returns null with missing overage_price when the price env is unset', () => {
    expect(
      estimateLineCost(snapshot, {
        overage_price_satang: null,
        plan_fee_satang: 0,
        free_quota_override: null,
      }),
    ).toEqual({
      amount_satang: null,
      basis: 'est',
      missing: ['overage_price'],
    });
  });

  it('lists every missing input when nothing is configured', () => {
    expect(
      estimateLineCost(null, {
        overage_price_satang: null,
        plan_fee_satang: null,
        free_quota_override: null,
      }),
    ).toEqual({
      amount_satang: null,
      basis: 'est',
      missing: ['overage_price', 'plan_fee', 'quota_consumed', 'free_quota'],
    });
  });

  it('applies max(0, consumed - free) x price + fee', () => {
    expect(
      estimateLineCost(snapshot, {
        overage_price_satang: 10,
        plan_fee_satang: 128000,
        free_quota_override: null,
      }),
    ).toEqual({ amount_satang: 1000 * 10 + 128000, basis: 'est', missing: [] });
  });

  it('never goes negative under the free quota', () => {
    expect(
      estimateLineCost(
        { ...snapshot, total_usage: 100 },
        {
          overage_price_satang: 10,
          plan_fee_satang: 0,
          free_quota_override: null,
        },
      ).amount_satang,
    ).toBe(0);
  });

  it('prefers the owner-confirmed free quota over the LINE target limit', () => {
    expect(
      estimateLineCost(snapshot, {
        overage_price_satang: 10,
        plan_fee_satang: 0,
        free_quota_override: 16000,
      }).amount_satang,
    ).toBe(0);
  });

  // LOW 10: until the owner supplies the plan fee (Q1), the card can still
  // show the overage part, labelled as such and never as the full bill.
  it('estimates the overage only, labelled overage_est, when the plan fee is unknown', () => {
    expect(
      estimateLineCost(snapshot, {
        overage_price_satang: 10,
        plan_fee_satang: null,
        free_quota_override: null,
      }),
    ).toEqual({
      amount_satang: 1000 * 10,
      basis: 'overage_est',
      missing: ['plan_fee'],
    });
  });

  it('gives no overage estimate without the overage price, even with a plan fee', () => {
    expect(
      estimateLineCost(snapshot, {
        overage_price_satang: null,
        plan_fee_satang: null,
        free_quota_override: null,
      }),
    ).toEqual({
      amount_satang: null,
      basis: 'est',
      missing: ['overage_price', 'plan_fee'],
    });
  });

  it('reports free_quota missing when LINE has no target limit and no override is set', () => {
    expect(
      estimateLineCost(
        { quota_type: 'none', quota_value: null, total_usage: 20000 },
        {
          overage_price_satang: 10,
          plan_fee_satang: 0,
          free_quota_override: null,
        },
      ),
    ).toEqual({ amount_satang: null, basis: 'est', missing: ['free_quota'] });
  });
});
