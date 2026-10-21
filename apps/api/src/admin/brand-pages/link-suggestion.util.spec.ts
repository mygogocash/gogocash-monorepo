import type { ProgrammeView } from './brand-page.util';
import {
  CLOSE_CALL_POINTS,
  suggestMainLink,
  type LinkHealth,
} from './link-suggestion.util';

function view(overrides: Partial<ProgrammeView>): ProgrammeView {
  return {
    offer_id: 'a',
    name: 'A',
    partner: 'Involve Asia',
    source: 'involve',
    state: 'live',
    highest_rate: null,
    total_approval_days: 60,
    approval_is_default: false,
    is_main: false,
    is_worldwide: false,
    countries: ['TH'],
    main_in: [],
    ...overrides,
  };
}

const OK: LinkHealth = {
  cashback_allowed: true,
  partner_last_sync_state: 'succeeded',
  partner_last_synced_at: new Date('2026-09-28T05:00:00Z'),
};

function run(
  links: ProgrammeView[],
  health: Record<string, LinkHealth> = {},
  currentMainId: string | null = null,
) {
  return suggestMainLink({
    country: 'TH',
    links,
    currentMainId,
    healthOf: (id) => health[id] ?? OK,
  });
}

describe('suggestMainLink', () => {
  it('given two live links > then the higher rate is suggested', () => {
    const s = run([
      view({ offer_id: 'low', name: 'Low', highest_rate: 1.2 }),
      view({ offer_id: 'high', name: 'High', highest_rate: 3.4 }),
    ]);

    expect(s.suggested_offer_id).toBe('high');
    expect(s.reason).toBe('highest_rate');
    expect(s.candidates.map((c) => c.offer_id)).toEqual(['high', 'low']);
  });

  it(`given rates within ${CLOSE_CALL_POINTS} point > then the shorter total approval wins`, () => {
    const s = run([
      view({
        offer_id: 'slow',
        highest_rate: 2.05,
        total_approval_days: 105,
      }),
      view({ offer_id: 'fast', highest_rate: 1.95, total_approval_days: 45 }),
    ]);

    expect(s.suggested_offer_id).toBe('fast');
    expect(s.reason).toBe('close_call_shorter_approval');
  });

  it('given a close call where the top rate is also the fastest > then the reason is still the rate', () => {
    const s = run([
      view({ offer_id: 'top', highest_rate: 2.0, total_approval_days: 30 }),
      view({ offer_id: 'near', highest_rate: 1.95, total_approval_days: 60 }),
    ]);

    expect(s.suggested_offer_id).toBe('top');
    expect(s.reason).toBe('highest_rate');
  });

  it('given rates just over 0.1 point apart > then the higher rate wins even if slower', () => {
    const s = run([
      view({ offer_id: 'slow', highest_rate: 2.2, total_approval_days: 105 }),
      view({ offer_id: 'fast', highest_rate: 2.0, total_approval_days: 45 }),
    ]);

    expect(s.suggested_offer_id).toBe('slow');
    expect(s.reason).toBe('highest_rate');
  });

  it('given rates exactly 0.1 point apart (float noise) > then it is still a close call', () => {
    const s = run([
      view({ offer_id: 'slow', highest_rate: 0.3, total_approval_days: 90 }),
      view({ offer_id: 'fast', highest_rate: 0.2, total_approval_days: 30 }),
    ]);

    expect(s.suggested_offer_id).toBe('fast');
  });

  it('given equal rates and equal approval > then it is a tie, settled by name', () => {
    const s = run([
      view({ offer_id: 'b', name: 'Beta', highest_rate: 2 }),
      view({ offer_id: 'a', name: 'Alpha', highest_rate: 2 }),
    ]);

    expect(s.suggested_offer_id).toBe('a');
    expect(s.reason).toBe('tie');
  });

  it('given a switched-off link with a higher headline rate (KOL, #2874) > then it is never suggested', () => {
    const s = run([
      view({ offer_id: 'cps', highest_rate: 0.29 }),
      view({ offer_id: 'kol', highest_rate: 18.13, state: 'inactive' }),
    ]);

    expect(s.suggested_offer_id).toBe('cps');
    expect(s.reason).toBe('only_eligible_link');
    const kol = s.candidates.find((c) => c.offer_id === 'kol');
    expect(kol).toMatchObject({ eligible: false, excluded_reason: 'not_live' });
  });

  it('given a live link the partner does not allow cashback on (KOL 5030) > then it is never suggested, and says why', () => {
    const s = run([
      view({ offer_id: 'cps', highest_rate: 0.29 }),
      view({
        offer_id: 'kol',
        highest_rate: 18.13,
        state: 'cashback_not_allowed',
      }),
    ]);

    expect(s.suggested_offer_id).toBe('cps');
    expect(s.reason).toBe('only_eligible_link');
    const kol = s.candidates.find((c) => c.offer_id === 'kol');
    expect(kol).toMatchObject({
      eligible: false,
      excluded_reason: 'cashback_not_allowed',
      warnings: [],
    });
  });

  it('given a link whose taps keep failing (mint circuit open) > then it is left out', () => {
    const s = run(
      [
        view({ offer_id: 'ok', highest_rate: 1 }),
        view({ offer_id: 'broken', highest_rate: 5 }),
      ],
      {
        broken: {
          ...OK,
          consecutive_mint_failures: 12,
          mint_circuit_last_failure_at: new Date('2026-09-28T04:00:00Z'),
        },
      },
    );

    expect(s.suggested_offer_id).toBe('ok');
    expect(s.candidates.find((c) => c.offer_id === 'broken')).toMatchObject({
      eligible: false,
      excluded_reason: 'taps_failing',
      recent_tap_failures: 12,
      last_tap_failure_at: '2026-09-28T04:00:00.000Z',
    });
  });

  it('given a few failed taps below the circuit > then the link can win but is flagged', () => {
    const s = run(
      [
        view({ offer_id: 'ok', highest_rate: 1 }),
        view({ offer_id: 'flaky', highest_rate: 5 }),
      ],
      { flaky: { ...OK, consecutive_mint_failures: 3 } },
    );

    expect(s.suggested_offer_id).toBe('flaky');
    expect(s.candidates[0].warnings).toEqual(['recent_tap_failures']);
  });

  it('given the partner no longer lists the link at the last rate check > then it is left out', () => {
    const s = run(
      [
        view({ offer_id: 'ok', highest_rate: 1 }),
        view({ offer_id: 'gone', highest_rate: 5 }),
      ],
      {
        gone: {
          cashback_allowed: true,
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_no_confirmed_commercial_data',
        },
      },
    );

    expect(s.suggested_offer_id).toBe('ok');
    expect(s.candidates.find((c) => c.offer_id === 'gone')).toMatchObject({
      excluded_reason: 'partner_not_listing',
    });
  });

  it('given a partner outage at the last rate check > then the link stays in, flagged as unchecked', () => {
    const s = run(
      [
        view({ offer_id: 'ok', highest_rate: 1 }),
        view({ offer_id: 'down', highest_rate: 5 }),
      ],
      {
        down: {
          cashback_allowed: true,
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_request_failed',
          partner_last_synced_at: new Date('2026-09-20T05:00:00Z'),
        },
      },
    );

    expect(s.suggested_offer_id).toBe('down');
    expect(s.candidates[0]).toMatchObject({
      warnings: ['rate_check_failed'],
      last_rate_check: {
        state: 'failed',
        error: 'provider_request_failed',
        last_success_at: '2026-09-20T05:00:00.000Z',
      },
    });
  });

  it('given a link never rate-checked > then it is flagged', () => {
    const s = run([view({ offer_id: 'x', highest_rate: 1 })], {
      x: { cashback_allowed: true },
    });

    expect(s.candidates[0].warnings).toEqual(['rate_never_checked']);
    expect(s.candidates[0].last_rate_check.state).toBe('never');
  });

  it('given a link with no member rate > then it cannot be suggested', () => {
    const s = run([
      view({ offer_id: 'blank', highest_rate: null }),
      view({ offer_id: 'rated', highest_rate: 0.5 }),
    ]);

    expect(s.suggested_offer_id).toBe('rated');
    expect(
      s.candidates.find((c) => c.offer_id === 'blank')?.excluded_reason,
    ).toBe('no_member_rate');
  });

  it.each([
    ['not answered yet (null, a new partner row)', null],
    ['never asked (a row from before the question)', undefined],
  ])(
    'given a live link whose "Partner allows cashback" is %s (#3112) > then it is left out, even with the top rate',
    (_label, answer) => {
      const s = run(
        [
          view({ offer_id: 'answered', highest_rate: 1 }),
          view({ offer_id: 'unanswered', highest_rate: 9 }),
        ],
        { unanswered: { ...OK, cashback_allowed: answer } },
      );

      expect(s.suggested_offer_id).toBe('answered');
      expect(s.reason).toBe('only_eligible_link');
      expect(
        s.candidates.find((c) => c.offer_id === 'unanswered'),
      ).toMatchObject({
        eligible: false,
        excluded_reason: 'cashback_unanswered',
        warnings: [],
      });
    },
  );

  it('given a link with no health record at all > then it is left out as unanswered rather than trusted', () => {
    const s = suggestMainLink({
      country: 'TH',
      links: [view({ offer_id: 'a', highest_rate: 3 })],
      currentMainId: null,
      healthOf: () => ({}),
    });

    expect(s.suggested_offer_id).toBeNull();
    expect(s.candidates[0].excluded_reason).toBe('cashback_unanswered');
  });

  it('given a switched-off link that is also unanswered > then switched off is the reason shown', () => {
    const s = run(
      [view({ offer_id: 'off', state: 'inactive', highest_rate: 2 })],
      { off: { cashback_allowed: null } },
    );

    expect(s.candidates[0].excluded_reason).toBe('not_live');
  });

  it('given only links that cannot be used > then nothing is suggested and the current main link is kept as it is', () => {
    const s = run(
      [
        view({ offer_id: 'main', highest_rate: 2 }),
        view({ offer_id: 'other', highest_rate: 3 }),
      ],
      {
        main: { ...OK, cashback_allowed: null },
        other: { ...OK, cashback_allowed: null },
      },
      'main',
    );

    expect(s).toMatchObject({
      suggested_offer_id: null,
      current_main_offer_id: 'main',
      matches_main: false,
      reason: 'no_eligible_link',
    });
  });

  it('given no link can be suggested > then there is no suggestion', () => {
    const s = run([
      view({ offer_id: 'a', state: 'inactive', highest_rate: 1 }),
      view({ offer_id: 'b', highest_rate: null }),
    ]);

    expect(s.suggested_offer_id).toBeNull();
    expect(s.reason).toBe('no_eligible_link');
    expect(s.matches_main).toBe(false);
  });

  it('given the suggestion is already the main link > then it says so', () => {
    const s = run(
      [
        view({ offer_id: 'a', highest_rate: 3 }),
        view({ offer_id: 'b', highest_rate: 1 }),
      ],
      {},
      'a',
    );

    expect(s.current_main_offer_id).toBe('a');
    expect(s.matches_main).toBe(true);
  });

  it('given eligible links from two partners > then the rates are marked as not directly comparable', () => {
    const s = run([
      view({ offer_id: 'a', highest_rate: 3, source: 'involve' }),
      view({ offer_id: 'b', highest_rate: 1, source: 'accesstrade' }),
    ]);

    expect(s.rates_comparable).toBe(false);
    expect(
      run([view({ offer_id: 'a', highest_rate: 3 })]).rates_comparable,
    ).toBe(true);
  });
});
