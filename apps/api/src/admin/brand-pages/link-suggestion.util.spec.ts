import { memberCashbackRate } from 'src/offer/member-cashback-rate';

import type { ProgrammeView } from './brand-page.util';
import {
  autoPickMainLink,
  autoPickSummary,
  CLOSE_CALL_POINTS,
  storedPickBrokenReason,
  suggestMainLink,
  type AutoPickExisting,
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
    max_cap: null,
    currency: 'THB',
    total_approval_days: 60,
    approval_is_default: false,
    tracking_days: 30,
    confirm_days: 30,
    flow_type: 'three_step',
    state_at: null,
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
  now?: Date,
) {
  // The suggestion reads each link's member rate from the offer's own
  // fields (#3129), as the brand page passes the offer. These cases give
  // the stored Cashback % through the view's highest_rate.
  const stored = (id: string) =>
    links.find((l) => l.offer_id === id)?.highest_rate ?? 0;
  return suggestMainLink({
    country: 'TH',
    links,
    currentMainId,
    healthOf: (id) => ({ commission_store: stored(id), ...(health[id] ?? OK) }),
    now,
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
      null,
      new Date('2026-09-28T05:00:00Z'),
    );

    expect(s.suggested_offer_id).toBe('ok');
    expect(s.candidates.find((c) => c.offer_id === 'broken')).toMatchObject({
      eligible: false,
      excluded_reason: 'taps_failing',
      recent_tap_failures: 12,
      last_tap_failure_at: '2026-09-28T04:00:00.000Z',
    });
  });

  it('given a link whose mint circuit cooldown (> 6h) has expired (half-open) > then it is eligible again with a warning', () => {
    const s = run(
      [
        view({ offer_id: 'ok', highest_rate: 1 }),
        view({ offer_id: 'half_open', highest_rate: 5 }),
      ],
      {
        half_open: {
          ...OK,
          consecutive_mint_failures: 10,
          mint_circuit_last_failure_at: new Date('2026-09-28T04:00:00Z'),
        },
      },
      null,
      new Date('2026-09-28T11:00:00Z'),
    );

    expect(s.suggested_offer_id).toBe('half_open');
    expect(s.candidates.find((c) => c.offer_id === 'half_open')).toMatchObject({
      eligible: true,
      excluded_reason: null,
      warnings: ['recent_tap_failures'],
      recent_tap_failures: 10,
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

  it('given a link whose Cashback % is 0 but a product-type row shows 6.66% (#3129) > then it can be suggested, at the rate the app shows', () => {
    const rowsHealth: LinkHealth = {
      ...OK,
      commission_store: 0,
      product_type: [{ name: 'All products', commission_info: '6.66' }],
    };
    const s = run(
      [
        view({ offer_id: 'rows', name: 'Rows', highest_rate: null }),
        view({ offer_id: 'flat', name: 'Flat', highest_rate: 2 }),
      ],
      { rows: rowsHealth },
    );

    expect(s.suggested_offer_id).toBe('rows');
    expect(s.reason).toBe('highest_rate');
    expect(s.rates_comparable).toBe(true);
    const rows = s.candidates.find((c) => c.offer_id === 'rows');
    expect(rows).toMatchObject({
      eligible: true,
      excluded_reason: null,
      rate: 6.66,
      member_rate: '6.66%',
    });
    expect(rows?.member_rate).toBe(memberCashbackRate(rowsHealth));
  });

  it('given Cashback % above 0 beside a higher product-type row > then the Cashback % is the rate, as the app shows it', () => {
    const s = run(
      [
        view({ offer_id: 'cs', highest_rate: 1.5 }),
        view({ offer_id: 'other', highest_rate: 1 }),
      ],
      {
        cs: {
          ...OK,
          commission_store: 1.5,
          product_type: [{ commission_info: '9' }],
        },
      },
    );

    expect(s.suggested_offer_id).toBe('cs');
    expect(s.candidates.find((c) => c.offer_id === 'cs')).toMatchObject({
      rate: 1.5,
      member_rate: '1.5%',
    });
  });

  it('given the only usable link pays a fixed amount (USD 6.37) > then it is suggested and shows the amount', () => {
    const s = run(
      [
        view({ offer_id: 'cash', highest_rate: null }),
        view({ offer_id: 'off', state: 'inactive', highest_rate: 3 }),
      ],
      {
        cash: {
          ...OK,
          commission_store: 0,
          product_type: [
            { name: 'Plan', pay_in: 'cash', amount: 6.37, currency: 'USD' },
          ],
        },
      },
    );

    expect(s.suggested_offer_id).toBe('cash');
    expect(s.reason).toBe('only_eligible_link');
    expect(s.rates_comparable).toBe(true);
    expect(s.candidates.find((c) => c.offer_id === 'cash')).toMatchObject({
      eligible: true,
      rate: null,
      member_rate: 'USD 6.37',
    });
  });

  it('given two usable links where one pays a fixed amount > then nothing is suggested, because a fixed amount has no percent to rank', () => {
    const s = run(
      [
        view({ offer_id: 'pct', highest_rate: 2 }),
        view({ offer_id: 'cash', highest_rate: null }),
      ],
      {
        cash: {
          ...OK,
          commission_store: 0,
          product_type: [
            { name: 'Plan', pay_in: 'cash', amount: 6.37, currency: 'USD' },
          ],
        },
      },
    );

    expect(s).toMatchObject({
      suggested_offer_id: null,
      reason: 'rates_not_comparable',
      rates_comparable: false,
      matches_main: false,
    });
    expect(s.candidates.map((c) => [c.offer_id, c.eligible])).toEqual([
      ['pct', true],
      ['cash', true],
    ]);
  });

  it.each([
    ['a range', [{ commission_info: '0.49% - 2.45%' }]],
    ['a tagline', [{ is_tagline: true, commission_info: '5' }]],
  ])(
    'given product-type rows the app does not show and Cashback % 0 > then the link still has no member rate',
    (_label, rows) => {
      const s = run(
        [
          view({ offer_id: 'x', highest_rate: null }),
          view({ offer_id: 'y', highest_rate: 1 }),
        ],
        { x: { ...OK, commission_store: 0, product_type: rows } },
      );

      expect(s.candidates.find((c) => c.offer_id === 'x')).toMatchObject({
        excluded_reason: 'no_member_rate',
      });
      expect(s.suggested_offer_id).toBe('y');
    },
  );

  it('given usable links from two partners > then nothing is suggested, the reason says the rates cannot be compared, and the current main link is left as it is', () => {
    const s = run(
      [
        view({ offer_id: 'inv', highest_rate: 3 }),
        view({
          offer_id: 'at',
          partner: 'AccessTrade',
          source: 'accesstrade',
          highest_rate: 1,
        }),
      ],
      {},
      'at',
    );

    expect(s).toMatchObject({
      suggested_offer_id: null,
      reason: 'rates_not_comparable',
      rates_comparable: false,
      current_main_offer_id: 'at',
      matches_main: false,
    });
    expect(s.candidates.map((c) => [c.offer_id, c.eligible])).toEqual([
      ['inv', true],
      ['at', true],
    ]);
  });

  it('given two partners where only one link is usable > then that link is suggested, as there is nothing to compare', () => {
    const s = run(
      [
        view({ offer_id: 'inv', highest_rate: 1 }),
        view({ offer_id: 'at', source: 'accesstrade', highest_rate: 5 }),
      ],
      { at: { ...OK, cashback_allowed: null } },
    );

    expect(s.suggested_offer_id).toBe('inv');
    expect(s.reason).toBe('only_eligible_link');
    expect(s.rates_comparable).toBe(true);
  });
});

/**
 * #3883: the system sets the Primary by itself where nobody has chosen one,
 * with the same rule as the suggestion. It never chooses between partners
 * (founder, 30 Oct: Lazada TH waits for an admin) and never replaces a choice
 * that is already made (D13: an admin's pick stays; the daily check only
 * suggests).
 */
describe('autoPickMainLink (#3883)', () => {
  function pick(
    links: ProgrammeView[],
    options: { health?: Record<string, LinkHealth>; chosen?: boolean } = {},
  ) {
    const stored = (id: string) =>
      links.find((l) => l.offer_id === id)?.highest_rate ?? 0;
    return autoPickMainLink({
      country: 'TH',
      links,
      chosen: options.chosen ?? false,
      healthOf: (id) => ({
        commission_store: stored(id),
        ...(options.health?.[id] ?? OK),
      }),
    });
  }

  it('given two live links from one partner and nothing chosen > then the best member rate is picked', () => {
    const p = pick([
      view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 3.5 }),
      view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 15 }),
    ]);

    expect(p).toMatchObject({
      country: 'TH',
      offer_id: 'cps',
      reason: 'highest_rate',
      skipped: null,
    });
    expect(p.candidate).toMatchObject({ offer_id: 'cps', member_rate: '15%' });
  });

  it(`given rates within ${CLOSE_CALL_POINTS} point > then the shorter approval is picked`, () => {
    const p = pick([
      view({ offer_id: 'slow', highest_rate: 2.05, total_approval_days: 105 }),
      view({ offer_id: 'fast', highest_rate: 1.95, total_approval_days: 45 }),
    ]);

    expect(p).toMatchObject({
      offer_id: 'fast',
      reason: 'close_call_shorter_approval',
    });
  });

  it('given a choice already made (a saved order or a stored pick) > then nothing is picked, even when another link pays more', () => {
    const p = pick(
      [
        view({ offer_id: 'app', highest_rate: 3.5 }),
        view({ offer_id: 'cps', highest_rate: 15 }),
      ],
      { chosen: true },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_chosen' });
  });

  it('given live links from two partners (Lazada TH) > then nothing is picked, and an admin chooses', () => {
    const p = pick([
      view({ offer_id: 'inv', highest_rate: 8.5 }),
      view({
        offer_id: 'at',
        partner: 'AccessTrade',
        source: 'accesstrade',
        highest_rate: 6,
      }),
    ]);

    expect(p).toMatchObject({ offer_id: null, skipped: 'several_partners' });
  });

  it('given two partners live where only one link could serve today > then nothing is picked either: the system never chooses a partner', () => {
    const p = pick(
      [
        view({ offer_id: 'inv', highest_rate: 8.5 }),
        view({ offer_id: 'at', source: 'accesstrade', highest_rate: 6 }),
      ],
      { health: { at: { ...OK, cashback_allowed: null } } },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'several_partners' });
  });

  // #3883 review round 1 (Medium): a link of another partner that is only
  // switched off, paused, hidden or waiting for review can come back live
  // without an admin. Picking now would leave that country with the system's
  // choice between partners once it does, and no admin asked.
  it.each(['inactive', 'hidden_by_partner', 'pending_review'] as const)(
    "given another partner's link that is %s > then it still counts as a partner, and nothing is picked",
    (state) => {
      const p = pick([
        view({ offer_id: 'cps', highest_rate: 15 }),
        view({ offer_id: 'app', highest_rate: 3.5 }),
        view({
          offer_id: 'at',
          source: 'accesstrade',
          state,
          highest_rate: 20,
        }),
      ]);

      expect(p).toMatchObject({ offer_id: null, skipped: 'several_partners' });
    },
  );

  it.each(['rejected', 'cashback_not_allowed'] as const)(
    "given another partner's link that is %s > then it does not count, and the live links of one partner are ranked",
    (state) => {
      const p = pick([
        view({ offer_id: 'cps', highest_rate: 15 }),
        view({ offer_id: 'app', highest_rate: 3.5 }),
        view({
          offer_id: 'at',
          source: 'accesstrade',
          state,
          highest_rate: 20,
        }),
      ]);

      expect(p).toMatchObject({ offer_id: 'cps', reason: 'highest_rate' });
    },
  );

  it('given one live link > then there is no choice to make: that link is used already', () => {
    const p = pick([
      view({ offer_id: 'cps', highest_rate: 15 }),
      view({ offer_id: 'kol', highest_rate: 18, state: 'inactive' }),
    ]);

    expect(p).toMatchObject({ offer_id: null, skipped: 'not_a_choice' });
  });

  it('given two live links where only one could serve today > then that one is picked', () => {
    const p = pick(
      [
        view({ offer_id: 'cps', highest_rate: 15 }),
        view({ offer_id: 'app', highest_rate: 3.5 }),
      ],
      { health: { cps: { ...OK, cashback_allowed: null } } },
    );

    expect(p).toMatchObject({
      offer_id: 'app',
      reason: 'only_eligible_link',
    });
  });

  it('given no live link that could serve today > then nothing is picked', () => {
    const p = pick(
      [
        view({ offer_id: 'cps', highest_rate: 15 }),
        view({ offer_id: 'app', highest_rate: 3.5 }),
      ],
      {
        health: {
          cps: { ...OK, cashback_allowed: null },
          app: { ...OK, consecutive_mint_failures: 10 },
        },
      },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'no_eligible_link' });
  });

  it('given one partner where one link pays a fixed amount > then nothing is picked, because the rates cannot be ranked', () => {
    const p = pick(
      [
        view({ offer_id: 'pct', highest_rate: 3 }),
        view({ offer_id: 'fixed', highest_rate: null }),
      ],
      {
        health: {
          fixed: {
            ...OK,
            commission_store: 0,
            product_type: [
              { name: 'Plan', pay_in: 'cash', amount: 6.37, currency: 'USD' },
            ],
          },
        },
      },
    );

    expect(p).toMatchObject({
      offer_id: null,
      skipped: 'rates_not_comparable',
    });
  });
});

describe('autoPickMainLink, left to an admin (#3883 review round 1)', () => {
  // The founder decides before the switch goes on; until then the job only
  // picks where the page's own suggestion is plain. Each of these can be
  // relaxed later.
  function pick(
    links: ProgrammeView[],
    health: Record<string, LinkHealth> = {},
  ) {
    const stored = (id: string) =>
      links.find((l) => l.offer_id === id)?.highest_rate ?? 0;
    return autoPickMainLink({
      country: 'TH',
      links,
      chosen: false,
      healthOf: (id) => ({
        commission_store: stored(id),
        ...(health[id] ?? OK),
      }),
    });
  }

  it('given the top two tie on rate and approval, so only the name decides > then nothing is picked', () => {
    const p = pick([
      view({ offer_id: 'b', name: 'Shopee TH - B', highest_rate: 4 }),
      view({ offer_id: 'a', name: 'Shopee TH - A', highest_rate: 4 }),
    ]);

    expect(p).toMatchObject({ offer_id: null, skipped: 'name_tie' });
  });

  it.each([
    ['never checked', { ...OK, partner_last_sync_state: null }],
    [
      'last check failed',
      {
        ...OK,
        partner_last_sync_state: 'failed',
        partner_last_sync_error: 'provider_request_failed',
      },
    ],
  ] as const)(
    "given the winner's rate was %s > then nothing is picked",
    (_label, health) => {
      const p = pick(
        [
          view({ offer_id: 'cps', highest_rate: 15 }),
          view({ offer_id: 'app', highest_rate: 3.5 }),
        ],
        { cps: health as LinkHealth },
      );

      expect(p).toMatchObject({ offer_id: null, skipped: 'rate_unchecked' });
    },
  );

  it("given only the runner-up's rate is unchecked > then the checked winner is still picked", () => {
    const p = pick(
      [
        view({ offer_id: 'cps', highest_rate: 15 }),
        view({ offer_id: 'app', highest_rate: 3.5 }),
      ],
      { app: { ...OK, partner_last_sync_state: null } },
    );

    expect(p).toMatchObject({ offer_id: 'cps', reason: 'highest_rate' });
  });

  it.each([
    ['KOL', { offer_name: 'Shopee TH (KOL) - CPS' }],
    ['Bonus', { offer_name: 'Shopee TH (Bonus) - CPS' }],
    [
      'Non-deeplinkable',
      { offer_name_display: 'Taobao (Non-deeplinkable) - CPS' },
    ],
  ] as const)(
    'given the winner is a %s sub-programme > then nothing is picked',
    (_label, names) => {
      const p = pick(
        [
          view({ offer_id: 'kol', highest_rate: 18 }),
          view({ offer_id: 'cps', highest_rate: 15 }),
        ],
        { kol: { ...OK, ...names } },
      );

      expect(p).toMatchObject({ offer_id: null, skipped: 'sub_programme' });
    },
  );

  it('given a sub-programme that is not the winner > then the main programme is still picked', () => {
    const p = pick(
      [
        view({ offer_id: 'cps', highest_rate: 15 }),
        view({ offer_id: 'kol', highest_rate: 12 }),
      ],
      {
        cps: { ...OK, offer_name: 'Shopee TH - CPS' },
        kol: { ...OK, offer_name: 'Shopee TH (KOL) - CPS' },
      },
    );

    expect(p).toMatchObject({ offer_id: 'cps', reason: 'highest_rate' });
  });
});

describe('autoPickSummary (#3883)', () => {
  const candidate = {
    name: 'Shopee TH - CPS',
    member_rate: '15%',
    total_approval_days: 105,
  };

  it.each([
    [
      'highest_rate',
      'Made Shopee TH - CPS primary in Thailand, where none was chosen: it has the highest member rate (15%)',
    ],
    [
      'close_call_shorter_approval',
      'Made Shopee TH - CPS primary in Thailand, where none was chosen: its member rate (15%) is within 0.1 point of the highest and its approval is the shortest (105 days)',
    ],
    [
      'only_eligible_link',
      'Made Shopee TH - CPS primary in Thailand, where none was chosen: it is the only program there that can serve members',
    ],
  ] as const)('given %s > then the history line says why', (reason, line) => {
    expect(
      autoPickSummary({ country: 'TH', reason, candidate: candidate as never }),
    ).toBe(line);
  });

  it.each([
    [
      {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'admin' as const,
        reason: 'not_live' as const,
      },
      'highest_rate' as const,
      'Made Shopee TH - CPS primary in Thailand (replaced Shopee TH - App, no longer live): it has the highest member rate (15%)',
    ],
    [
      {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'admin' as const,
        reason: 'cashback_not_allowed' as const,
      },
      'highest_rate' as const,
      'Made Shopee TH - CPS primary in Thailand (replaced Shopee TH - App, cashback not allowed): it has the highest member rate (15%)',
    ],
    [
      {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'admin' as const,
        reason: 'taps_failing' as const,
      },
      'only_eligible_link' as const,
      'Made Shopee TH - CPS primary in Thailand (replaced Shopee TH - App, taps failing): it is the only program there that can serve members',
    ],
    [
      {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'admin' as const,
        reason: 'partner_not_listing' as const,
      },
      'only_eligible_link' as const,
      'Made Shopee TH - CPS primary in Thailand (replaced Shopee TH - App, no longer listed by partner): it is the only program there that can serve members',
    ],
    [
      {
        offer_id: 'deleted',
        name: null,
        by: 'admin' as const,
        reason: 'gone' as const,
      },
      'highest_rate' as const,
      'Made Shopee TH - CPS primary in Thailand (replaced the previous primary, no longer part of this country): it has the highest member rate (15%)',
    ],
    [
      {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'system' as const,
        reason: 'better_link' as const,
      },
      'highest_rate' as const,
      "Made Shopee TH - CPS primary in Thailand (replaced the system's pick Shopee TH - App): it has the highest member rate (15%)",
    ],
    [
      {
        offer_id: 'app',
        name: null,
        by: 'system' as const,
        reason: 'better_link' as const,
      },
      'highest_rate' as const,
      "Made Shopee TH - CPS primary in Thailand (replaced the system's previous pick): it has the highest member rate (15%)",
    ],
  ])(
    'given replacement %o > then the history line names what was replaced and why',
    (replaced, reason, line) => {
      expect(
        autoPickSummary({
          country: 'TH',
          reason,
          candidate: candidate as never,
          replaced,
        }),
      ).toBe(line);
    },
  );
});

describe('storedPickBrokenReason (#3883 Option A)', () => {
  it('given a missing link > then it is gone', () => {
    expect(storedPickBrokenReason(undefined, {})).toBe('gone');
  });

  it('given cashback_not_allowed > then it is cashback_not_allowed', () => {
    expect(
      storedPickBrokenReason(view({ state: 'cashback_not_allowed' }), OK),
    ).toBe('cashback_not_allowed');
  });

  it.each([
    'inactive',
    'hidden_by_partner',
    'pending_review',
    'rejected',
  ] as const)('given state %s > then it is not_live', (state) => {
    expect(storedPickBrokenReason(view({ state }), OK)).toBe('not_live');
  });

  it('given taps failing at or above threshold (even on a legacy unanswered link) > then it is taps_failing', () => {
    expect(
      storedPickBrokenReason(view({ state: 'live' }), {
        cashback_allowed: undefined,
        consecutive_mint_failures: 10,
      }),
    ).toBe('taps_failing');
  });

  it('given taps failing within the 6-hour cooldown > then it is taps_failing', () => {
    const now = new Date('2026-11-06T22:30:00.000Z');
    expect(
      storedPickBrokenReason(
        view({ state: 'live' }),
        {
          ...OK,
          consecutive_mint_failures: 10,
          mint_circuit_last_failure_at: new Date(
            now.getTime() - 2 * 60 * 60 * 1000,
          ),
        },
        now,
      ),
    ).toBe('taps_failing');
  });

  it('given taps failing past the 6-hour cooldown (half-open after auto-return) > then it is working (null)', () => {
    const now = new Date('2026-11-06T22:30:00.000Z');
    expect(
      storedPickBrokenReason(
        view({ state: 'live' }),
        {
          ...OK,
          consecutive_mint_failures: 10,
          mint_circuit_last_failure_at: new Date(
            now.getTime() - 7 * 60 * 60 * 1000,
          ),
        },
        now,
      ),
    ).toBeNull();
  });

  it('given partner no longer listing at last check (even on a legacy unanswered link) > then it is partner_not_listing', () => {
    expect(
      storedPickBrokenReason(view({ state: 'live' }), {
        cashback_allowed: undefined,
        partner_last_sync_state: 'failed',
        partner_last_sync_error: 'provider_no_confirmed_commercial_data',
      }),
    ).toBe('partner_not_listing');
  });

  it.each([
    ['live and healthy', OK],
    [
      'legacy unanswered cashback_allowed',
      { ...OK, cashback_allowed: undefined },
    ],
    [
      'few tap failures below threshold',
      { ...OK, consecutive_mint_failures: 9 },
    ],
    [
      'partner outage at last check',
      {
        ...OK,
        partner_last_sync_state: 'failed',
        partner_last_sync_error: 'provider_request_failed',
      },
    ],
    ['never rate-checked', { cashback_allowed: true }],
    ['live with no member rate', { ...OK, commission_store: 0 }],
  ])('given a working link (%s) > then it returns null', (_label, health) => {
    expect(storedPickBrokenReason(view({ state: 'live' }), health)).toBeNull();
  });
});

describe('autoPickMainLink Option A replacement rules (#3883)', () => {
  function pick(
    links: ProgrammeView[],
    options: {
      health?: Record<string, LinkHealth>;
      existing?: AutoPickExisting;
      now?: Date;
    } = {},
  ) {
    const stored = (id: string) =>
      links.find((l) => l.offer_id === id)?.highest_rate ?? 0;
    return autoPickMainLink({
      country: 'TH',
      links,
      existing: options.existing ?? { kind: 'none' },
      now: options.now,
      healthOf: (id) => ({
        commission_store: stored(id),
        ...(options.health?.[id] ?? OK),
      }),
    });
  }

  it('given a saved program order > then nothing is picked, even when a link pays more or breaks', () => {
    const p = pick(
      [
        view({ offer_id: 'app', state: 'inactive', highest_rate: 3.5 }),
        view({ offer_id: 'cps', highest_rate: 15 }),
        view({ offer_id: 'mall', highest_rate: 9 }),
      ],
      { existing: { kind: 'saved_order' } },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_chosen' });
  });

  it('given a working admin pick > then it stays, even when another link pays far more', () => {
    const p = pick(
      [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 3.5 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 15 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' } },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_chosen' });
  });

  it('given a working legacy admin pick with unanswered cashback_allowed > then it stays (existing picks untouched)', () => {
    const p = pick(
      [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 15 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 3.5 }),
      ],
      {
        existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' },
        health: { app: { ...OK, cashback_allowed: undefined } },
      },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_chosen' });
  });

  it.each([
    ['inactive', 'not_live'],
    ['hidden_by_partner', 'not_live'],
    ['pending_review', 'not_live'],
    ['rejected', 'not_live'],
    ['cashback_not_allowed', 'cashback_not_allowed'],
  ] as const)(
    'given an admin pick in state %s beside two live links > then it is replaced by the best live link',
    (state, replacedReason) => {
      const p = pick(
        [
          view({
            offer_id: 'app',
            name: 'Shopee TH - App',
            state,
            highest_rate: 20,
          }),
          view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 15 }),
          view({ offer_id: 'mall', name: 'Shopee TH - Mall', highest_rate: 9 }),
        ],
        { existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' } },
      );

      expect(p).toMatchObject({
        offer_id: 'cps',
        reason: 'highest_rate',
        skipped: null,
        replaced: {
          offer_id: 'app',
          name: 'Shopee TH - App',
          by: 'admin',
          reason: replacedReason,
        },
      });
    },
  );

  it('given a live admin pick whose taps keep failing > then it is replaced by the remaining eligible link', () => {
    const now = new Date('2026-11-06T22:30:00.000Z');
    const p = pick(
      [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 15 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 3.5 }),
      ],
      {
        existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' },
        now,
        health: {
          app: {
            ...OK,
            consecutive_mint_failures: 10,
            mint_circuit_last_failure_at: new Date(
              now.getTime() - 60 * 60 * 1000,
            ),
          },
        },
      },
    );

    expect(p).toMatchObject({
      offer_id: 'cps',
      reason: 'only_eligible_link',
      replaced: {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'admin',
        reason: 'taps_failing',
      },
    });
  });

  it('given a live admin pick past the 6-hour mint-circuit cooldown (half-open after auto-return) > then it stays (already_chosen)', () => {
    const now = new Date('2026-11-06T22:30:00.000Z');
    const p = pick(
      [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 15 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 3.5 }),
      ],
      {
        existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' },
        now,
        health: {
          app: {
            ...OK,
            consecutive_mint_failures: 10,
            mint_circuit_last_failure_at: new Date(
              now.getTime() - 7 * 60 * 60 * 1000,
            ),
          },
        },
      },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_chosen' });
  });

  it('given a live admin pick the partner no longer lists > then it is replaced', () => {
    const p = pick(
      [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 15 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 3.5 }),
      ],
      {
        existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' },
        health: {
          app: {
            ...OK,
            partner_last_sync_state: 'failed',
            partner_last_sync_error: 'provider_no_confirmed_commercial_data',
          },
        },
      },
    );

    expect(p).toMatchObject({
      offer_id: 'cps',
      reason: 'only_eligible_link',
      replaced: {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'admin',
        reason: 'partner_not_listing',
      },
    });
  });

  it('given a stored admin pick whose offer is gone from the country > then it is replaced', () => {
    const p = pick(
      [
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 15 }),
        view({ offer_id: 'mall', name: 'Shopee TH - Mall', highest_rate: 9 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'deleted', by: 'admin' } },
    );

    expect(p).toMatchObject({
      offer_id: 'cps',
      reason: 'highest_rate',
      replaced: {
        offer_id: 'deleted',
        name: null,
        by: 'admin',
        reason: 'gone',
      },
    });
  });

  it('given a broken admin pick in a two-partner country (Lazada TH) > then nothing is picked', () => {
    const p = pick(
      [
        view({ offer_id: 'app', state: 'inactive', highest_rate: 8 }),
        view({ offer_id: 'inv', source: 'involve', highest_rate: 15 }),
        view({ offer_id: 'at', source: 'accesstrade', highest_rate: 6 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' } },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'several_partners' });
  });

  it('given a broken admin pick with only one live link left > then not_a_choice (that link is used already)', () => {
    const p = pick(
      [
        view({ offer_id: 'app', state: 'inactive', highest_rate: 15 }),
        view({ offer_id: 'cps', highest_rate: 3.5 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'app', by: 'admin' } },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'not_a_choice' });
  });

  it('given the system pick is still the winner > then skipped as already_best', () => {
    const p = pick(
      [
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 15 }),
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 3.5 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'cps', by: 'system' } },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_best' });
  });

  it('given the system pick is still the winner during a transient rate-check outage > then skipped as already_best', () => {
    const p = pick(
      [
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 15 }),
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 3.5 }),
      ],
      {
        existing: { kind: 'stored_pick', offer_id: 'cps', by: 'system' },
        health: {
          cps: {
            ...OK,
            partner_last_sync_state: 'failed',
            partner_last_sync_error: 'provider_request_failed',
          },
        },
      },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_best' });
  });

  it('given the system pick is beaten by more than 0.1 point > then it is replaced', () => {
    const p = pick(
      [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 4.0 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 4.11 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'app', by: 'system' } },
    );

    expect(p).toMatchObject({
      offer_id: 'cps',
      reason: 'highest_rate',
      skipped: null,
      replaced: {
        offer_id: 'app',
        name: 'Shopee TH - App',
        by: 'system',
        reason: 'better_link',
      },
    });
  });

  it('given the system pick is beaten by two close-call links (> 0.1 point above it) > then the faster winner replaces it', () => {
    const p = pick(
      [
        view({
          offer_id: 'old',
          name: 'Shopee TH - Old',
          highest_rate: 3.0,
          total_approval_days: 30,
        }),
        view({
          offer_id: 'slow',
          name: 'Shopee TH - Slow',
          highest_rate: 5.0,
          total_approval_days: 105,
        }),
        view({
          offer_id: 'fast',
          name: 'Shopee TH - Fast',
          highest_rate: 4.95,
          total_approval_days: 30,
        }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'old', by: 'system' } },
    );

    expect(p).toMatchObject({
      offer_id: 'fast',
      reason: 'close_call_shorter_approval',
      replaced: {
        offer_id: 'old',
        name: 'Shopee TH - Old',
        by: 'system',
        reason: 'better_link',
      },
    });
  });

  it.each([
    ['0.05 point higher, same approval', 4.0, 60, 4.05, 60],
    ['exactly 0.1 point higher (0.3 vs 0.2 float noise)', 0.2, 60, 0.3, 60],
    ['exactly 0.1 point higher (2.1 vs 2.0 float noise)', 2.0, 60, 2.1, 60],
    ['close-call shorter approval within 0.1 point', 2.05, 105, 1.95, 45],
    ['same rate with shorter approval (0 point diff)', 2.0, 105, 2.0, 30],
  ])(
    'given the system pick and a winner within the 0.1-point band (%s) > then it stays (within_close_call)',
    (_label, curRate, curDays, newRate, newDays) => {
      const p = pick(
        [
          view({
            offer_id: 'cur',
            highest_rate: curRate,
            total_approval_days: curDays,
          }),
          view({
            offer_id: 'other',
            highest_rate: newRate,
            total_approval_days: newDays,
          }),
        ],
        { existing: { kind: 'stored_pick', offer_id: 'cur', by: 'system' } },
      );

      expect(p).toMatchObject({ offer_id: null, skipped: 'within_close_call' });
    },
  );

  it('given the system pick stops working > then it is replaced even if the replacement has a lower rate', () => {
    const p = pick(
      [
        view({
          offer_id: 'cps',
          name: 'Shopee TH - CPS',
          state: 'hidden_by_partner',
          highest_rate: 15,
        }),
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 3.5 }),
        view({ offer_id: 'mall', name: 'Shopee TH - Mall', highest_rate: 2.0 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'cps', by: 'system' } },
    );

    expect(p).toMatchObject({
      offer_id: 'app',
      reason: 'highest_rate',
      replaced: {
        offer_id: 'cps',
        name: 'Shopee TH - CPS',
        by: 'system',
        reason: 'not_live',
      },
    });
  });

  it('given the system pick loses its member rate > then it is replaced by the eligible link', () => {
    const p = pick(
      [
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: null }),
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 3.5 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'cps', by: 'system' } },
    );

    expect(p).toMatchObject({
      offer_id: 'app',
      reason: 'only_eligible_link',
      replaced: {
        offer_id: 'cps',
        name: 'Shopee TH - CPS',
        by: 'system',
        reason: 'better_link',
      },
    });
  });

  it('given the system pick is beaten by an unchecked or sub-programme link > then it is NOT replaced', () => {
    const unchecked = pick(
      [
        view({ offer_id: 'app', highest_rate: 3.5 }),
        view({ offer_id: 'cps', highest_rate: 15 }),
      ],
      {
        existing: { kind: 'stored_pick', offer_id: 'app', by: 'system' },
        health: { cps: { ...OK, partner_last_sync_state: null } },
      },
    );
    expect(unchecked).toMatchObject({
      offer_id: null,
      skipped: 'rate_unchecked',
    });

    const sub = pick(
      [
        view({ offer_id: 'app', highest_rate: 3.5 }),
        view({ offer_id: 'kol', highest_rate: 18 }),
      ],
      {
        existing: { kind: 'stored_pick', offer_id: 'app', by: 'system' },
        health: { kol: { ...OK, offer_name: 'Shopee TH (KOL) - CPS' } },
      },
    );
    expect(sub).toMatchObject({ offer_id: null, skipped: 'sub_programme' });
  });

  it('given the system pick ties on rate and approval with another link > then skipped as name_tie (no flip)', () => {
    const p = pick(
      [
        view({ offer_id: 'b', name: 'Shopee TH - B', highest_rate: 4 }),
        view({ offer_id: 'a', name: 'Shopee TH - A', highest_rate: 4 }),
      ],
      { existing: { kind: 'stored_pick', offer_id: 'b', by: 'system' } },
    );

    expect(p).toMatchObject({ offer_id: null, skipped: 'name_tie' });
  });

  it('given a working half-open system pick (> 6h mint-circuit cooldown) > then it stays primary as already_best instead of downgrading to a lower link', () => {
    const now = new Date('2026-11-05T12:00:00.000Z');
    const p = autoPickMainLink({
      country: 'TH',
      links: [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 15 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 3.5 }),
      ],
      existing: { kind: 'stored_pick', offer_id: 'app', by: 'system' },
      healthOf: (id) =>
        id === 'app'
          ? {
              ...OK,
              commission_store: 15,
              consecutive_mint_failures: 10,
              mint_circuit_last_failure_at: new Date(
                now.getTime() - 7 * 60 * 60 * 1000,
              ),
            }
          : { ...OK, commission_store: 3.5 },
      now,
    });

    expect(p).toMatchObject({ offer_id: null, skipped: 'already_best' });
  });

  it('given a half-open auto-returned link (> 6h cooldown) beats the system pick > then it can reclaim primary', () => {
    const now = new Date('2026-11-05T12:00:00.000Z');
    const p = autoPickMainLink({
      country: 'TH',
      links: [
        view({ offer_id: 'app', name: 'Shopee TH - App', highest_rate: 15 }),
        view({ offer_id: 'cps', name: 'Shopee TH - CPS', highest_rate: 3.5 }),
      ],
      existing: { kind: 'stored_pick', offer_id: 'cps', by: 'system' },
      healthOf: (id) =>
        id === 'app'
          ? {
              ...OK,
              commission_store: 15,
              consecutive_mint_failures: 10,
              mint_circuit_last_failure_at: new Date(
                now.getTime() - 7 * 60 * 60 * 1000,
              ),
            }
          : { ...OK, commission_store: 3.5 },
      now,
    });

    expect(p).toMatchObject({
      offer_id: 'app',
      reason: 'highest_rate',
      replaced: {
        offer_id: 'cps',
        name: 'Shopee TH - CPS',
        by: 'system',
        reason: 'better_link',
      },
    });
  });
});
