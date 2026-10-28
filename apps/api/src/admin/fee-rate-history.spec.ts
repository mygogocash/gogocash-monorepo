import {
  diffFeeRate,
  summarizeFeeRateChanges,
  toFeeRateHistoryEntry,
} from './fee-rate-history';

const TH = {
  id: 'r-th',
  countryCode: 'TH',
  currency: 'THB',
  feeWithdraw: 20,
  minimumWithdraw: 50,
  max_cap_mode: 'percent',
  max_cap_percent: 30,
  max_cap_amount: 0,
  max_cap_currency: 'THB',
};
const US = {
  id: 'r-us',
  countryCode: 'US',
  currency: 'USD',
  feeWithdraw: 1,
  minimumWithdraw: 5,
  max_cap_mode: 'percent',
  max_cap_percent: 30,
  max_cap_amount: 0,
  max_cap_currency: 'USD',
};

const stored = {
  _id: 'fee-1',
  system: 30,
  referral_bonus_percent: 10,
  global_withdraw_fee: 20,
  global_minimum_withdraw: 50,
  global_withdraw_currency: 'THB',
  global_max_cap_mode: 'percent',
  global_max_cap_percent: 30,
  global_max_cap_amount: 0,
  global_max_cap_currency: 'THB',
  fee_withdraw_thb: 20,
  minimum_withdraw_thb: 50,
  fee_withdraw_usd: 1,
  minimum_withdraw_usd: 5,
  withdraw_regions: [TH, US],
};

describe('diffFeeRate', () => {
  it('records the cashback fee as a percent, old to new', () => {
    expect(diffFeeRate(stored, { system: 28 })).toEqual([
      { field: 'system', from: 30, to: 28, from_unit: '%', to_unit: '%' },
    ]);
  });

  it('records nothing when the save moves nothing', () => {
    expect(
      diffFeeRate(stored, {
        system: 30,
        global_withdraw_fee: 20,
        global_withdraw_currency: 'THB',
        withdraw_regions: [{ ...TH }, { ...US }],
        fee_withdraw_thb: 20,
      }),
    ).toEqual([]);
  });

  it('gives each default withdrawal amount the currency it was in on each side', () => {
    expect(
      diffFeeRate(stored, {
        global_withdraw_fee: 1,
        global_withdraw_currency: 'USD',
      }),
    ).toEqual([
      {
        field: 'global_withdraw_fee',
        from: 20,
        to: 1,
        from_unit: 'THB',
        to_unit: 'USD',
      },
      { field: 'global_withdraw_currency', from: 'THB', to: 'USD' },
    ]);
  });

  it('records a country value under the country, matched by row id', () => {
    expect(
      diffFeeRate(stored, {
        withdraw_regions: [{ ...TH, minimumWithdraw: 100 }, US],
        minimum_withdraw_thb: 100,
      }),
    ).toEqual([
      {
        field: 'withdraw_regions.minimumWithdraw',
        country: 'TH',
        from: 50,
        to: 100,
        from_unit: 'THB',
        to_unit: 'THB',
      },
    ]);
  });

  it('matches a row whose id changed by its country and currency', () => {
    expect(
      diffFeeRate(stored, {
        withdraw_regions: [TH, { ...US, id: 'fresh-id', feeWithdraw: 2 }],
      }),
    ).toEqual([
      {
        field: 'withdraw_regions.feeWithdraw',
        country: 'US',
        from: 1,
        to: 2,
        from_unit: 'USD',
        to_unit: 'USD',
      },
    ]);
  });

  it('records an added and a removed country with their fee and minimum', () => {
    const cambodia = {
      id: 'r-kh',
      countryCode: 'KH',
      currency: 'USD',
      feeWithdraw: 1,
      minimumWithdraw: 5,
    };
    expect(diffFeeRate(stored, { withdraw_regions: [TH, cambodia] })).toEqual([
      {
        field: 'withdraw_regions',
        country: 'KH',
        from: null,
        to: { currency: 'USD', feeWithdraw: 1, minimumWithdraw: 5 },
      },
      {
        field: 'withdraw_regions',
        country: 'US',
        from: { currency: 'USD', feeWithdraw: 1, minimumWithdraw: 5 },
        to: null,
      },
    ]);
  });

  it('does not read schema defaults a stored record predates as changes', () => {
    const legacy = {
      system: 30,
      withdraw_regions: [
        {
          id: 'r-th',
          countryCode: 'TH',
          currency: 'THB',
          feeWithdraw: 20,
          minimumWithdraw: 50,
        },
      ],
    };
    expect(
      diffFeeRate(legacy, {
        global_max_cap_mode: 'percent',
        global_max_cap_percent: 0,
        global_max_cap_amount: 0,
        global_max_cap_currency: 'THB',
        withdraw_regions: [
          {
            id: 'r-th',
            countryCode: 'TH',
            currency: 'THB',
            feeWithdraw: 20,
            minimumWithdraw: 50,
            max_cap_mode: 'percent',
            max_cap_percent: 0,
            max_cap_amount: 0,
            max_cap_currency: 'THB',
          },
        ],
      }),
    ).toEqual([]);
  });

  it('records the flat THB/USD columns only when the save sends no country rows', () => {
    expect(diffFeeRate(stored, { fee_withdraw_thb: 25 })).toEqual([
      {
        field: 'fee_withdraw_thb',
        from: 20,
        to: 25,
        from_unit: 'THB',
        to_unit: 'THB',
      },
    ]);
    expect(
      diffFeeRate(stored, {
        fee_withdraw_thb: 25,
        withdraw_regions: [{ ...TH, feeWithdraw: 25 }, US],
      }).map((change) => change.field),
    ).toEqual(['withdraw_regions.feeWithdraw']);
  });

  it('treats a first save with no stored record as every sent value set from nothing', () => {
    expect(diffFeeRate(null, { system: 30 })).toEqual([
      { field: 'system', from: null, to: 30, from_unit: '%', to_unit: '%' },
    ]);
  });

  it('records a changed withdrawal processing time in business days', () => {
    expect(
      diffFeeRate(stored, {
        withdraw_processing_days_min: 4,
        withdraw_processing_days_max: 5,
      }),
    ).toEqual([
      {
        field: 'withdraw_processing_days_min',
        from: 3,
        to: 4,
        from_unit: 'business days',
        to_unit: 'business days',
      },
    ]);
  });

  it('names the processing time change with its label', () => {
    const changes = diffFeeRate(stored, {
      withdraw_processing_days_min: 4,
      withdraw_processing_days_max: 5,
    });
    expect(summarizeFeeRateChanges(changes)).toBe(
      'Fee structure: Withdrawal processing time, from (business days) 3 business days → 4 business days',
    );
  });

  it('records no change when a record that predates the fields is saved with 3 and 5', () => {
    expect(
      diffFeeRate(stored, {
        withdraw_processing_days_min: 3,
        withdraw_processing_days_max: 5,
      }),
    ).toEqual([]);
  });
});

describe('summarizeFeeRateChanges', () => {
  it('reads each change as label, old value and new value', () => {
    expect(
      summarizeFeeRateChanges([
        { field: 'system', from: 30, to: 28, from_unit: '%', to_unit: '%' },
        {
          field: 'withdraw_regions.minimumWithdraw',
          country: 'TH',
          from: 100,
          to: 50,
          from_unit: 'THB',
          to_unit: 'THB',
        },
        {
          field: 'withdraw_regions',
          country: 'MM',
          from: null,
          to: { currency: 'USD', feeWithdraw: 1, minimumWithdraw: 5 },
        },
      ]),
    ).toBe(
      'Fee structure: Cashback fee 30% → 28%; Minimum withdrawal · TH 100 THB → 50 THB; Added MM (1 USD fee, 5 USD minimum)',
    );
  });

  it('caps a long save at six changes and counts the rest', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      field: 'system',
      from: i,
      to: i + 1,
      from_unit: '%',
      to_unit: '%',
    }));
    expect(summarizeFeeRateChanges(many)).toMatch(/; and 2 more$/);
  });
});

describe('toFeeRateHistoryEntry', () => {
  it('maps an activity row to who, when and what changed', () => {
    const occurred = new Date('2026-10-02T09:42:00.000Z');
    const changes = [
      { field: 'system', from: 30, to: 28, from_unit: '%', to_unit: '%' },
    ];
    expect(
      toFeeRateHistoryEntry({
        _id: 'evt-1',
        occurred_at: occurred,
        actor_id: 'admin-7',
        actor_label: 'ploy.k',
        metadata: { changes, actor_role: 'superadmin' },
      }),
    ).toEqual({
      id: 'evt-1',
      occurred_at: '2026-10-02T09:42:00.000Z',
      actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
      changes,
    });
  });

  it('survives a row without metadata', () => {
    expect(toFeeRateHistoryEntry({ _id: 'evt-2' })).toEqual({
      id: 'evt-2',
      occurred_at: null,
      actor: { id: null, label: null, role: null },
      changes: [],
    });
  });
});
