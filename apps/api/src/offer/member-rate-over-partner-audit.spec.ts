import {
  classifyMemberRates,
  formatMemberRateReport,
  memberCeiling,
  parsePartnerRate,
  runMemberRateAudit,
  type MemberRateOfferRow,
} from '../../scripts/audit-member-rate-over-partner';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';

/*
 * #3129 item 4: a one-time, read-only scan for live brands whose member rate
 * is above what the partner pays after the platform fee. The member rate must
 * never exceed partner × (1 − fee), cut (never rounded up) to 2 decimals.
 */

function offer(patch: Partial<MemberRateOfferRow>): MemberRateOfferRow {
  return {
    source: 'involve',
    offer_id: 1,
    offer_name: 'Shop',
    commission_store: 0,
    commissions: [],
    product_type: [],
    ...patch,
  };
}

describe('parsePartnerRate (#3129)', () => {
  it('reads percents, ranges (their top) and currency amounts', () => {
    expect(parsePartnerRate('4.2%')).toEqual({ kind: 'percent', value: 4.2 });
    expect(parsePartnerRate('0.49% - 2.45%')).toEqual({
      kind: 'percent',
      value: 2.45,
    });
    expect(parsePartnerRate('USD 9.10')).toEqual({
      kind: 'amount',
      currency: 'USD',
      value: 9.1,
    });
    expect(parsePartnerRate('THB 1,050')).toEqual({
      kind: 'amount',
      currency: 'THB',
      value: 1050,
    });
    expect(parsePartnerRate(5)).toEqual({ kind: 'percent', value: 5 });
    expect(parsePartnerRate('n/a')).toBeNull();
    expect(parsePartnerRate('')).toBeNull();
  });
});

describe('memberCeiling (#3129)', () => {
  it('cuts to 2 decimals and never rounds up', () => {
    // 1.05 × 0.7 = 0.735: Math.round would give 0.74, the cut is 0.73.
    expect(memberCeiling(1.05, 30)).toBe(0.73);
    expect(memberCeiling(4.2, 30)).toBe(2.94);
    expect(memberCeiling(0.98, 30)).toBe(0.68);
    expect(memberCeiling(9.1, 30)).toBe(6.37);
    expect(memberCeiling(25.2, 30)).toBe(17.64);
    expect(memberCeiling(21, 30)).toBe(14.7);
  });
});

describe('classifyMemberRates (#3129)', () => {
  it('Agoda: store and rows at 4.9 against a 4.2% partner top > over_ceiling, ceiling 2.94', () => {
    const result = classifyMemberRates(
      offer({
        offer_id: 4883,
        offer_name: 'Agoda',
        commission_store: 4.9,
        commissions: [
          { Commission: '4.2%' },
          { Commission: '3.5%' },
          { Commission: '1.05%' },
        ],
        product_type: [
          { name: 'Hotels', commission_info: '4.9' },
          { name: 'Activities', commission_info: '4.9' },
        ],
      }),
      30,
    );
    expect(result.status).toBe('over_ceiling');
    expect(result.percent_ceiling).toBe(2.94);
    expect(result.findings.map((f) => f.field)).toEqual([
      'commission_store',
      'product_type:Hotels',
      'product_type:Activities',
    ]);
  });

  it('Express VPN: store 100 with partner amounts > fixed_amount_shown_as_percent, Team 14.7, amounts 6.37 / 17.64', () => {
    const result = classifyMemberRates(
      offer({
        offer_id: 4819,
        offer_name: 'Express VPN',
        commission_store: 100,
        commissions: [
          {
            '1-month ExpressVPN package': 'USD 9.10',
            '12-month ExpressVPN package': 'USD 25.20',
            'Team plans': '21%',
          },
        ],
      }),
      30,
    );
    expect(result.status).toBe('fixed_amount_shown_as_percent');
    expect(result.percent_ceiling).toBe(14.7);
    expect(result.amount_ceilings).toEqual({ USD: 17.64 });
    expect(result.findings[0]).toMatchObject({
      field: 'commission_store',
      member: '100%',
      ceiling: '14.7%',
    });
  });

  it('Airpaz: 0.98 against a 0.98% partner > over_ceiling (ceiling 0.68)', () => {
    const result = classifyMemberRates(
      offer({ commission_store: 0.98, commissions: [{ Commission: '0.98%' }] }),
      30,
    );
    expect(result.status).toBe('over_ceiling');
    expect(result.percent_ceiling).toBe(0.68);
  });

  it('Adidas: 2.94 against a 4.2% partner > ok', () => {
    const result = classifyMemberRates(
      offer({ commission_store: 2.94, commissions: [{ Commission: '4.2%' }] }),
      30,
    );
    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
  });

  it('flights: 0.74 against 1.05% is over (cut is 0.73), 0.73 is ok', () => {
    const over = classifyMemberRates(
      offer({ commission_store: 0.74, commissions: [{ Commission: '1.05%' }] }),
      30,
    );
    const ok = classifyMemberRates(
      offer({ commission_store: 0.73, commissions: [{ Commission: '1.05%' }] }),
      30,
    );
    expect(over.status).toBe('over_ceiling');
    expect(ok.status).toBe('ok');
  });

  it('a cash row typed at the partner amount (USD 9.10) > over_ceiling against USD 6.37', () => {
    const result = classifyMemberRates(
      offer({
        commission_store: 0,
        commissions: [{ '1-month plan': 'USD 9.10' }],
        product_type: [
          {
            name: '1-month plan',
            pay_in: 'cash',
            amount: 9.1,
            currency: 'USD',
          },
        ],
      }),
      30,
    );
    expect(result.status).toBe('over_ceiling');
    expect(result.findings).toEqual([
      expect.objectContaining({
        field: 'product_type:1-month plan',
        member: 'USD 9.10',
        ceiling: 'USD 6.37',
      }),
    ]);
  });

  it('a cash row at the member amount (USD 6.37) > ok', () => {
    const result = classifyMemberRates(
      offer({
        commissions: [{ '1-month plan': 'USD 9.10' }],
        product_type: [
          {
            name: '1-month plan',
            pay_in: 'cash',
            amount: 6.37,
            currency: 'USD',
          },
        ],
      }),
      30,
    );
    expect(result.status).toBe('ok');
  });

  it('no readable partner rate > not_checkable, never ok', () => {
    const result = classifyMemberRates(
      offer({ commission_store: 5, commissions: [{ Commission: 'varies' }] }),
      30,
    );
    expect(result.status).toBe('not_checkable');
  });

  it('a row whose rate is only under the feed key `minimum` is checked, as the app shows it', () => {
    // The app reads `commission_info ?? minimum` (#516), so a feed-written
    // row with no `commission_info` is still a rate members see.
    const result = classifyMemberRates(
      offer({
        commissions: [{ Commission: '4.2%' }],
        product_type: [{ name: 'Hotels', minimum: '4.2' }],
      }),
      30,
    );
    expect(result.status).toBe('over_ceiling');
    expect(result.findings).toEqual([
      expect.objectContaining({
        field: 'product_type:Hotels',
        member: '4.2%',
        ceiling: '2.94%',
      }),
    ]);
  });

  it('`commission_info` wins over `minimum` when a row has both', () => {
    const result = classifyMemberRates(
      offer({
        commissions: [{ Commission: '4.2%' }],
        product_type: [
          { name: 'Hotels', commission_info: '2.94', minimum: '4.2' },
        ],
      }),
      30,
    );
    expect(result.status).toBe('ok');
  });

  it('a tagline row (a heading with no rate) is never checked', () => {
    const result = classifyMemberRates(
      offer({
        commission_store: 2.94,
        commissions: [{ Commission: '4.2%' }],
        product_type: [
          { name: 'Hotels and homes', is_tagline: true, commission_info: '10' },
        ],
      }),
      30,
    );
    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
  });

  it('an upsize above the partner ceiling is over_ceiling, and the stored upsize is not rewritten', () => {
    const row = offer({
      commission_store: 2.94,
      commissions: [{ Commission: '4.2%' }],
      upsize_special_commission: 4.9,
      upsize_product_types: [{ name: 'Hotels', commission_info: '4.2' }],
    });
    const result = classifyMemberRates(row, 30);
    expect(result.status).toBe('over_ceiling');
    expect(result.findings.map((finding) => finding.field)).toEqual([
      'upsize_special_commission',
      'upsize_product_type:Hotels',
    ]);
    expect(row.upsize_special_commission).toBe(4.9);
  });

  it('an Xtra shop stored above its partner fraction is over_ceiling; one in sync is ok', () => {
    const over = classifyMemberRates(
      offer({
        commission_store: 2.94,
        commissions: [{ Commission: '4.2%' }],
        xtra_shops: [
          {
            shopName: 'Boosted',
            cashbackRate: 0.05,
            commissionRateRaw: '0.042',
          },
        ],
      }),
      30,
    );
    const ok = classifyMemberRates(
      offer({
        commission_store: 2.94,
        commissions: [{ Commission: '4.2%' }],
        xtra_shops: [
          {
            shopName: 'Boosted',
            cashbackRate: 0.042,
            commissionRateRaw: '0.042',
          },
        ],
      }),
      30,
    );
    expect(over.status).toBe('over_ceiling');
    expect(over.findings).toEqual([
      expect.objectContaining({
        field: 'xtra:Boosted',
        member: '3.5%',
        ceiling: '2.94%',
      }),
    ]);
    expect(ok.status).toBe('ok');
  });

  it('a member amount in a currency the partner does not pay in > not_checkable for that row', () => {
    const result = classifyMemberRates(
      offer({
        commissions: [{ Commission: '4%' }],
        product_type: [
          { name: 'Plan', pay_in: 'cash', amount: 50, currency: 'THB' },
        ],
      }),
      30,
    );
    expect(result.status).toBe('not_checkable');
  });
});

describe('formatMemberRateReport (#3129)', () => {
  it('lists the fix per row and says nothing was written', () => {
    const report = formatMemberRateReport({
      feePercent: 30,
      results: [
        classifyMemberRates(
          offer({
            offer_id: 4883,
            offer_name: 'Agoda',
            commission_store: 4.9,
            commissions: [{ Commission: '4.2%' }],
          }),
          30,
        ),
      ],
    });
    expect(report).toMatch(/involve:4883 Agoda/);
    expect(report).toMatch(/commission_store 4\.9% > 2\.94%/);
    expect(report).toMatch(/read-only/i);
  });
});

describe('runMemberRateAudit (#3129)', () => {
  // #5525 (P15 in #5498's review): the audit reads offers through a
  // projection, and the limit reads each partner value on the row's network
  // (`source`, #5491). With `source` dropped from the projection, the
  // AccessTrade live row's limit was 70 again and every spec passed, because
  // their fake answered every field. This one answers only the projected
  // fields, as Mongo does.
  it('reads each live offer on its network: the AccessTrade live row with Cashback 4% is over its 3.5 limit, never under 70 (#5525, P15)', async () => {
    const stored: Record<string, Record<string, unknown>[]> = {
      feerates: [{ system: 30 }],
      offers: [
        {
          _id: '507f1f77bcf86cd799439012',
          source: 'accesstrade',
          offer_id: 7001,
          offer_name: 'Lazada',
          commission_store: 4,
          commissions: [{ CPA_SALES: '5%' }, { CPC: '100' }],
          product_type: [],
        },
      ],
    };
    const db: ReadOnlyAuditDb = {
      collection: (name) => ({
        find: (_filter, projection) => {
          const rows = (stored[name] ?? []).map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(
                ([key]) => key === '_id' || projection[key] === 1,
              ),
            ),
          );
          return Object.assign(
            (async function* () {
              yield* rows;
            })(),
            { toArray: async () => rows },
          );
        },
        countDocuments: async () => 0,
      }),
    };

    const summary = await runMemberRateAudit(db);

    expect(summary.results).toEqual([
      expect.objectContaining({
        source: 'accesstrade',
        offer_id: 7001,
        status: 'over_ceiling',
        percent_ceiling: 3.5,
      }),
    ]);
  });

  it('reads only live offers and the system fee, and classifies them', async () => {
    const calls: { name: string; filter: unknown }[] = [];
    const db: ReadOnlyAuditDb = {
      collection: (name) => ({
        find: (filter) => {
          calls.push({ name, filter });
          const rows =
            name === 'feerates'
              ? [{ system: 25 }]
              : name === 'offers'
                ? [
                    offer({
                      offer_id: 7,
                      commission_store: 3.2,
                      commissions: [{ Commission: '4.2%' }],
                    }),
                  ]
                : [];
          return Object.assign(
            (async function* () {
              yield* rows;
            })(),
            { toArray: async () => rows },
          );
        },
        countDocuments: async () => 0,
      }),
    };

    const summary = await runMemberRateAudit(db);

    expect(summary.feePercent).toBe(25);
    // 4.2 × 0.75 = 3.15, so 3.2 is over.
    expect(summary.results[0].status).toBe('over_ceiling');
    const offersCall = calls.find((call) => call.name === 'offers');
    expect(JSON.stringify(offersCall?.filter)).toContain('pending_review');
    const shopsCall = calls.find((call) => call.name === 'involve_shops');
    expect(shopsCall?.filter).toEqual({
      active: true,
      source: 'involve_shopeextra',
    });
  });

  it('flags an upsize on a live offer and an Xtra shop that drifted, and writes nothing', async () => {
    const calls: string[] = [];
    const offerId = '507f1f77bcf86cd799439011';
    const db: ReadOnlyAuditDb = {
      collection: (name) => ({
        find: () => {
          calls.push(name);
          const rows =
            name === 'feerates'
              ? [{ system: 30 }]
              : name === 'offers'
                ? [
                    {
                      _id: offerId,
                      source: 'involve',
                      offer_id: 5031,
                      offer_name: 'Shopee',
                      commission_store: 2.94,
                      commissions: [{ Commission: '4.2%' }],
                      upsize_special_commission: 4.9,
                    },
                  ]
                : name === 'involve_shops'
                  ? [
                      {
                        shopId: 1001,
                        shopName: 'Boosted',
                        cashbackRate: 0.05,
                        commissionRateRaw: '0.042',
                        offerId,
                      },
                      {
                        shopId: 2002,
                        shopName: 'Orphan',
                        cashbackRate: 0.05,
                        commissionRateRaw: '0.042',
                        offerId: 'missing-parent',
                      },
                    ]
                  : [];
          return Object.assign(
            (async function* () {
              yield* rows;
            })(),
            { toArray: async () => rows },
          );
        },
        countDocuments: async () => 0,
      }),
    };

    const summary = await runMemberRateAudit(db);

    expect(calls).toEqual(['feerates', 'offers', 'involve_shops']);
    expect(summary.results.map((result) => result.status)).toEqual([
      'over_ceiling',
      'over_ceiling',
    ]);
    expect(summary.results[0].findings.map((finding) => finding.field)).toEqual(
      ['upsize_special_commission', 'xtra:Boosted'],
    );
    expect(summary.results[1]).toMatchObject({
      source: 'involve_shopeextra',
      offer_id: 2002,
      name: 'Orphan',
    });
    expect(summary.results[1].findings[0]?.field).toBe('xtra:Orphan');
  });

  it('falls back to a 30% fee when no fee row exists', async () => {
    const db: ReadOnlyAuditDb = {
      collection: () => ({
        find: () =>
          Object.assign(
            (async function* () {
              /* no rows */
            })(),
            { toArray: async () => [] },
          ),
        countDocuments: async () => 0,
      }),
    };
    expect((await runMemberRateAudit(db)).feePercent).toBe(30);
  });
});
