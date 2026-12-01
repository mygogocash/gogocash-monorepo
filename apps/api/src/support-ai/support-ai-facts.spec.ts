import {
  aiFacts,
  aiKnownIssues,
  FACT_STALE_AFTER_DAYS,
  KNOWN_ISSUES,
  SUPPORT_FACTS,
} from './support-ai-facts';

const HOURS = {
  days: ['mon', 'tue', 'wed', 'thu', 'fri'] as const,
  open: '09:00',
  close: '18:00',
};

describe('support AI facts', () => {
  it('gives the owner values with their confirmed day, today in Bangkok', () => {
    // 2026-12-01 23:30 Bangkok is still 1 Dec there.
    const result = aiFacts(new Date('2026-12-01T16:30:00.000Z'), null);
    expect(result.today).toBe('2026-12-01');
    const byKey = Object.fromEntries(result.facts.map((f) => [f.key, f]));
    expect(byKey['withdraw-time']).toEqual({
      key: 'withdraw-time',
      value: 'ภายใน 3–5 วันทำการ',
      confirmed_on: '2026-12-01',
      stale: false,
    });
    expect(byKey['missing-order-form'].value).toBe(
      'https://forms.gle/1d9WzmADZPuRwxtf7',
    );
  });

  it('marks a value stale after the limit so staff re-check it', () => {
    const facts = [
      { key: 'claim-window' as const, value: 'x', confirmed_on: '2026-01-01' },
      { key: 'withdraw-min' as const, value: 'y', confirmed_on: '2026-11-30' },
    ];
    const result = aiFacts(new Date('2026-12-01T05:00:00Z'), null, facts);
    expect(result.facts.map((f) => [f.key, f.stale])).toEqual([
      ['claim-window', true],
      ['withdraw-min', false],
    ]);
    expect(FACT_STALE_AFTER_DAYS).toBe(90);
  });

  it('withholds a monthly value outside the month it was confirmed', () => {
    const facts = [
      {
        key: 'quest-prize' as const,
        value: 'prizes',
        confirmed_on: '2026-12-01',
        monthly: true as const,
      },
    ];
    expect(
      aiFacts(new Date('2026-12-15T05:00:00Z'), null, facts).facts,
    ).toHaveLength(1);
    const january = aiFacts(new Date('2027-01-02T05:00:00Z'), null, facts);
    expect(january.facts).toEqual([]);
    expect(january.not_confirmed).toEqual(['quest-prize']);
  });

  it('says whether support is open now, from the configured hours', () => {
    // Tue 1 Dec 2026, 10:00 Bangkok.
    const open = aiFacts(new Date('2026-12-01T03:00:00Z'), HOURS);
    expect(open.support_hours?.open_now).toBe(true);
    expect(open.support_hours?.window_th).toContain('09:00–18:00');
    // Sat 5 Dec 2026, 10:00 Bangkok.
    expect(
      aiFacts(new Date('2026-12-05T03:00:00Z'), HOURS).support_hours?.open_now,
    ).toBe(false);
  });

  it('gives no hours at all when none are configured', () => {
    expect(aiFacts(new Date(), null).support_hours).toBeNull();
  });

  it('keeps every fact key unique', () => {
    const keys = SUPPORT_FACTS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('support AI known issues', () => {
  it('lists active issues only, without the staff tracking reference', () => {
    const issues = aiKnownIssues([
      ...KNOWN_ISSUES,
      {
        id: 'fixed',
        title: 'old',
        workaround: 'n/a',
        active: false,
        tracked_in: '#1',
      },
    ]);
    expect(issues.map((i) => i.id)).toEqual([
      'mini-app-withdraw-freeze',
      'in-app-missing-order-form',
    ]);
    expect(JSON.stringify(issues)).not.toContain('#5923');
  });
});
