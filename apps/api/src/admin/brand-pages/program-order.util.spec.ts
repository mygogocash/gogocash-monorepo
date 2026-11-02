import type { ProgrammeView } from './brand-page.util';
import {
  countryOrder,
  defaultOrder,
  moveInOrder,
  orderChangeSummary,
  placeWord,
  programInUse,
  savedOrderFor,
} from './program-order.util';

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
    approval_is_default: true,
    tracking_days: 30,
    confirm_days: 30,
    flow_type: 'three_step',
    state_at: null,
    is_main: false,
    is_worldwide: false,
    countries: ['TH'],
    main_in: [],
    cashback_answered: true,
    taps_failing: false,
    ...overrides,
  };
}

const CPS = view({
  offer_id: 'cps',
  name: 'Shopee TH - CPS',
  highest_rate: 15,
});
const APP = view({
  offer_id: 'app',
  name: 'Shopee TH - App',
  highest_rate: 3.5,
});
const KOL = view({
  offer_id: 'kol',
  name: 'Shopee TH - KOL',
  state: 'inactive',
  highest_rate: 12.69,
});
const COUPON = view({
  offer_id: 'coupon',
  name: 'Shopee TH - Coupons',
  partner: 'Optimise',
  source: 'optimise',
  state: 'cashback_not_allowed',
  highest_rate: 1.4,
});
const NEW = view({
  offer_id: 'new',
  name: 'Shopee TH NEW',
  state: 'hidden_by_partner',
  highest_rate: 5.49,
});
const MALL = view({
  offer_id: 'mall',
  name: 'Shopee TH - Mall',
  partner: 'AccessTrade',
  source: 'accesstrade',
  state: 'pending_review',
  highest_rate: 5.6,
});
const SHOPEE_TH = [MALL, KOL, APP, CPS, NEW, COUPON];

describe('placeWord', () => {
  it('given each place > then it reads as the drawing: Primary, then 2nd, 3rd, 4th and so on', () => {
    expect(
      [0, 1, 2, 3, 4, 10, 11, 12, 13, 20, 21, 22, 23].map(placeWord),
    ).toEqual([
      'Primary',
      '2nd',
      '3rd',
      '4th',
      '5th',
      '11th',
      '12th',
      '13th',
      '14th',
      '21st',
      '22nd',
      '23rd',
      '24th',
    ]);
  });
});

describe('defaultOrder', () => {
  it('given no saved order > then it is the main link first, then Live, Inactive, Paused, Waiting, each by the highest rate', () => {
    expect(defaultOrder(SHOPEE_TH, 'cps')).toEqual([
      'cps',
      'app',
      'kol',
      'coupon',
      'new',
      'mall',
    ]);
  });

  it('given no main link > then the live programs still lead, best rate first', () => {
    expect(defaultOrder(SHOPEE_TH, null)).toEqual([
      'cps',
      'app',
      'kol',
      'coupon',
      'new',
      'mall',
    ]);
    expect(defaultOrder(SHOPEE_TH, 'app')[0]).toBe('app');
  });

  it('given two programs with the same rate > then A to Z decides, so the order never depends on the query', () => {
    const b = view({ offer_id: 'b', name: 'B', highest_rate: 2 });
    const a = view({ offer_id: 'z', name: 'A', highest_rate: 2 });
    expect(defaultOrder([b, a], null)).toEqual(['z', 'b']);
  });
});

describe('countryOrder', () => {
  it('given a saved order > then it is kept, and a program that joined since goes at the end', () => {
    expect(
      countryOrder(SHOPEE_TH, ['app', 'cps', 'kol', 'coupon', 'new'], null),
    ).toEqual(['app', 'cps', 'kol', 'coupon', 'new', 'mall']);
  });

  it('given a saved program that left the country or the brand > then it drops out, and a repeat counts once', () => {
    expect(
      countryOrder([CPS, APP], ['gone', 'app', 'app', 'cps'], null),
    ).toEqual(['app', 'cps']);
  });

  it('given no saved order > then it is the first order, today’s list order', () => {
    expect(countryOrder(SHOPEE_TH, null, 'cps')).toEqual(
      defaultOrder(SHOPEE_TH, 'cps'),
    );
  });
});

describe('programInUse', () => {
  const byId = new Map(SHOPEE_TH.map((p) => [p.offer_id, p]));
  const order = ['cps', 'app', 'kol', 'coupon', 'new', 'mall'];

  it('given a live Primary > then customers get the Primary', () => {
    expect(programInUse(order, byId)).toBe('cps');
  });

  it('given the Primary paused by the partner > then the next live program in the order takes over', () => {
    const paused = new Map(byId);
    paused.set('cps', { ...CPS, state: 'hidden_by_partner' });
    expect(programInUse(order, paused)).toBe('app');
  });

  it('given the Primary switched off, or set to cashback not allowed > then the next live program takes over', () => {
    for (const state of ['inactive', 'cashback_not_allowed'] as const) {
      const off = new Map(byId);
      off.set('cps', { ...CPS, state });
      expect(programInUse(order, off)).toBe('app');
    }
  });

  it('given the Primary’s taps failing > then the next live program takes over', () => {
    const failing = new Map(byId);
    failing.set('cps', { ...CPS, taps_failing: true });
    expect(programInUse(order, failing)).toBe('app');
  });

  it('given the next live program on another partner > then it still takes over, because the admin chose the order', () => {
    const otherPartner = new Map(byId);
    otherPartner.set('cps', { ...CPS, state: 'inactive' });
    otherPartner.set('app', {
      ...APP,
      partner: 'AccessTrade',
      source: 'accesstrade',
    });
    expect(programInUse(order, otherPartner)).toBe('app');
  });

  it('given the next live program without a "Partner allows cashback" answer > then it is skipped, as Make main link refuses it', () => {
    const unanswered = new Map(byId);
    unanswered.set('cps', { ...CPS, state: 'inactive' });
    unanswered.set('app', { ...APP, cashback_answered: false });
    expect(programInUse(order, unanswered)).toBeNull();
  });

  it('given no program that can serve > then customers get none', () => {
    const none = new Map(byId);
    none.set('cps', { ...CPS, state: 'inactive' });
    none.set('app', { ...APP, state: 'inactive' });
    expect(programInUse(order, none)).toBeNull();
  });
});

describe('moveInOrder', () => {
  const order = ['cps', 'app', 'kol', 'coupon'];

  it('given a move up > then the programs between shift down by one', () => {
    expect(moveInOrder(order, 'coupon', 1)).toEqual([
      'cps',
      'coupon',
      'app',
      'kol',
    ]);
  });

  it('given a move down > then the programs between shift up by one', () => {
    expect(moveInOrder(order, 'cps', 2)).toEqual([
      'app',
      'kol',
      'cps',
      'coupon',
    ]);
  });

  it('given a move to Primary > then the old Primary becomes 2nd', () => {
    expect(moveInOrder(order, 'kol', 0)).toEqual([
      'kol',
      'cps',
      'app',
      'coupon',
    ]);
  });
});

describe('savedOrderFor', () => {
  it('given two saves for one country > then the latest one counts, and other countries are ignored', () => {
    const older = {
      country: 'TH',
      offer_ids: ['a'],
      set_at: new Date('2026-10-01T00:00:00Z'),
    };
    const newer = {
      country: 'TH',
      offer_ids: ['b'],
      set_at: new Date('2026-10-02T00:00:00Z'),
    };
    const sg = { country: 'SG', offer_ids: ['c'] };
    expect(savedOrderFor([newer, sg, older], 'TH')).toBe(newer);
    // The latest wins wherever it sits: first, last or in between.
    const middle = {
      country: 'TH',
      offer_ids: ['m'],
      set_at: new Date('2026-10-01T12:00:00Z'),
    };
    expect(savedOrderFor([older, newer, middle], 'TH')).toBe(newer);
    expect(savedOrderFor([older, middle, newer], 'TH')).toBe(newer);
    expect(savedOrderFor([sg], 'TH')).toBeNull();
    expect(savedOrderFor(undefined, 'TH')).toBeNull();
  });
});

describe('orderChangeSummary', () => {
  it('given a move to Primary > then it reads as the drawing, naming the old Primary', () => {
    expect(
      orderChangeSummary({
        name: 'Shopee TH - App',
        country: 'TH',
        from: 1,
        to: 0,
        previousPrimary: 'Shopee TH - CPS',
        newPrimary: 'Shopee TH - App',
      }),
    ).toBe('Made Shopee TH - App primary in Thailand (was Shopee TH - CPS)');
  });

  it('given the first Primary of a country > then there is no "was"', () => {
    expect(
      orderChangeSummary({
        name: 'Lazada TH - CPS',
        country: 'TH',
        from: 1,
        to: 0,
        previousPrimary: null,
        newPrimary: 'Lazada TH - CPS',
      }),
    ).toBe('Made Lazada TH - CPS primary in Thailand');
  });

  it('given a move to another place > then it says the new and the old place', () => {
    expect(
      orderChangeSummary({
        name: 'Shopee TH - KOL',
        country: 'TH',
        from: 2,
        to: 1,
        previousPrimary: 'Shopee TH - CPS',
        newPrimary: 'Shopee TH - CPS',
      }),
    ).toBe('Moved Shopee TH - KOL to 2nd in Thailand (was 3rd)');
  });

  it('given the Primary moved down > then it also says which program is primary now', () => {
    expect(
      orderChangeSummary({
        name: 'Shopee TH - CPS',
        country: 'SG',
        from: 0,
        to: 2,
        previousPrimary: 'Shopee TH - CPS',
        newPrimary: 'Shopee TH - App',
      }),
    ).toBe(
      'Moved Shopee TH - CPS to 3rd in Singapore (was Primary), so Shopee TH - App is primary',
    );
  });
});
