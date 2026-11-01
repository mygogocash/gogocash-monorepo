import {
  impactCatalogueRefreshMode,
  impactPartnerTerms,
  planImpactCatalogueRefresh,
} from './impact-catalogue-refresh';

const NOW = new Date('2026-10-29T22:00:00.000Z');

const event = (fields: Record<string, unknown>) => ({
  EventTypeName: 'Online Sale',
  EventCategory: 'SALE',
  ...fields,
});

const contract = (
  campaignId: string | number,
  events: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  Id: `C-${campaignId}`,
  CampaignId: String(campaignId),
  Status: 'ACTIVE',
  HasCampaignTerms: false,
  Terms: { Currency: 'USD', EventPayouts: events },
  ...extra,
});

const stamped = (labels: string[]) => ({
  commissions: labels.map((label) => ({ Commission: label })),
  partner_last_synced_at: NOW,
  partner_last_sync_state: 'succeeded',
  partner_last_sync_error: null,
});

describe('impactCatalogueRefreshMode (#3111 slice 3)', () => {
  it('writes only for the literal 1, and runs dry only for dry-run', () => {
    expect(impactCatalogueRefreshMode('1')).toBe('apply');
    expect(impactCatalogueRefreshMode('dry-run')).toBe('dry-run');
    for (const raw of [
      undefined,
      '',
      '0',
      'true',
      ' 1',
      '1 ',
      'DRY-RUN',
      'dry_run',
    ]) {
      expect(impactCatalogueRefreshMode(raw)).toBe('off');
    }
  });
});

describe('impactPartnerTerms (#3111 slice 3)', () => {
  it('reads a plain percent in the label form the member-rate check reads', () => {
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: '5.00' })])),
    ).toEqual({
      labels: ['5%'],
    });
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: '7.5%' })])),
    ).toEqual({
      labels: ['7.5%'],
    });
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: 12 })])),
    ).toEqual({
      labels: ['12%'],
    });
  });

  it('reads a plain amount in the contract currency, and an event that pays 0 adds nothing', () => {
    expect(
      impactPartnerTerms(
        contract(1, [
          event({ DefaultPayout: '50' }),
          event({ EventTypeName: 'Sign Up', DefaultPayout: '0.00' }),
        ]),
      ),
    ).toEqual({ labels: ['USD 50.00'] });
  });

  it('lists each paying event once, in order', () => {
    expect(
      impactPartnerTerms(
        contract(1, [
          event({ DefaultPayoutRate: '8' }),
          event({ DefaultPayoutRate: '3' }),
          event({ DefaultPayoutRate: '8.00' }),
        ]),
      ),
    ).toEqual({ labels: ['8%', '3%'] });
  });

  it('skips a contract with campaign-level terms', () => {
    for (const flag of [true, 'true']) {
      expect(
        impactPartnerTerms(
          contract(1, [event({ DefaultPayoutRate: '5' })], {
            HasCampaignTerms: flag,
          }),
        ),
      ).toEqual({ skip: 'campaign_terms' });
    }
  });

  it('skips conditional groups, adjustments and bonus tiers', () => {
    for (const extra of [
      { PayoutGroups: [{ Id: 'g1', PayoutRate: '10' }] },
      { PayoutAdjustments: [{ Id: 'a1', Direction: 'INCREASE', Rate: '2' }] },
      {
        PerformanceBonus: {
          Tiers: [{ RevenueThreshold: '1000', PayoutRate: '7' }],
        },
      },
    ]) {
      expect(
        impactPartnerTerms(
          contract(1, [event({ DefaultPayoutRate: '5', ...extra })]),
        ),
      ).toEqual({ skip: 'terms_conditional' });
    }
  });

  it('never guesses a rate', () => {
    const unreadable = { skip: 'terms_unreadable' };
    // Under 1 cannot be told apart from a fraction (0.05 for 5%).
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: '0.05' })])),
    ).toEqual({ skip: 'rate_under_one' });
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: '150' })])),
    ).toEqual(unreadable);
    expect(
      impactPartnerTerms(
        contract(1, [event({ DefaultPayoutRate: '5', DefaultPayout: '10' })]),
      ),
    ).toEqual(unreadable);
    expect(
      impactPartnerTerms(
        contract(1, [event({ DefaultPayoutRate: 'five percent' })]),
      ),
    ).toEqual(unreadable);
    expect(impactPartnerTerms(contract(1, [event({})]))).toEqual(unreadable);
    expect(impactPartnerTerms(contract(1, []))).toEqual(unreadable);
    expect(
      impactPartnerTerms({
        ...contract(1, []),
        Terms: {
          Currency: 'dollars',
          EventPayouts: [event({ DefaultPayout: '50' })],
        },
      }),
    ).toEqual(unreadable);
    expect(impactPartnerTerms({ CampaignId: '1', Status: 'ACTIVE' })).toEqual(
      unreadable,
    );
  });

  it('counts a rate under 1 as rate_under_one, never as a label, and reads 1 itself as 1%', () => {
    for (const rate of ['0.5', '0.99']) {
      expect(
        impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: rate })])),
      ).toEqual({ skip: 'rate_under_one' });
    }
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: '1' })])),
    ).toEqual({ labels: ['1%'] });
  });

  it('cuts a partner percent or amount to 2 decimals, never rounds it up, as the other sync paths do', () => {
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: '7.125' })])),
    ).toEqual({ labels: ['7.12%'] });
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayout: '50.125' })])),
    ).toEqual({ labels: ['USD 50.12'] });
  });

  it('PIN: given only events that pay 0 > then there is nothing to write', () => {
    expect(
      impactPartnerTerms(contract(1, [event({ DefaultPayoutRate: '0' })])),
    ).toEqual({
      skip: 'terms_unreadable',
    });
  });
});

describe('planImpactCatalogueRefresh (#3111 slice 3)', () => {
  const stored = [
    { offer_id: 50251, commissions: [{ Commission: '35% - 45%' }] },
    { offer_id: 50252, commissions: [{ Commission: '5%' }] },
    { offer_id: 50253, commissions: [{ Commission: '10%' }] },
    { offer_id: 50254 },
    { offer_id: 50255, commissions: [{ Commission: '6%' }] },
  ];
  const contracts = [
    contract(50251, [event({ DefaultPayoutRate: '40.00' })]),
    contract(50252, [event({ DefaultPayoutRate: '5' })]),
    contract(50254, [event({ DefaultPayoutRate: '3' })]),
    contract(50254, [event({ DefaultPayoutRate: '4' })], { Id: 'C-50254-b' }),
    contract(50255, [
      event({
        DefaultPayoutRate: '6',
        PayoutGroups: [{ Id: 'g', PayoutRate: '9' }],
      }),
    ]),
    contract(60000, [event({ DefaultPayoutRate: '9' })]),
    contract(50256, [event({ DefaultPayoutRate: '9' })], { Status: 'EXPIRED' }),
    contract('abc', [event({ DefaultPayoutRate: '9' })]),
  ];

  it('refreshes only stored programmes with one readable ACTIVE contract, setting exactly the terms and the stamps', () => {
    const plan = planImpactCatalogueRefresh({ stored, contracts, now: NOW });
    expect(plan.updates).toEqual([
      {
        offer_id: 50251,
        from: ['35% - 45%'],
        to: ['40%'],
        changed: true,
        $set: stamped(['40%']),
      },
      {
        offer_id: 50252,
        from: ['5%'],
        to: ['5%'],
        changed: false,
        $set: stamped(['5%']),
      },
    ]);
    for (const update of plan.updates) {
      expect(Object.keys(update.$set).sort()).toEqual([
        'commissions',
        'partner_last_sync_error',
        'partner_last_sync_state',
        'partner_last_synced_at',
      ]);
    }
  });

  it('counts every stored programme it did not refresh and every contract it did not use; a programme only Impact lists is never planned', () => {
    const plan = planImpactCatalogueRefresh({ stored, contracts, now: NOW });
    expect(plan.counts).toEqual({
      stored: 5,
      contracts: 8,
      refreshed: 2,
      changed: 1,
      unchanged: 1,
      no_active_contract: 1,
      ambiguous_contracts: 1,
      campaign_terms: 0,
      terms_conditional: 1,
      terms_unreadable: 0,
      rate_under_one: 0,
      payout_groups_field_seen: 1,
      not_stored: 1,
      contract_unreadable: 1,
    });
    expect(plan.noActiveContract).toEqual([50253]);
    expect(plan.updates.map((update) => update.offer_id)).not.toContain(60000);
  });

  it('reports every rate under 1 as rate_under_one and writes nothing', () => {
    const plan = planImpactCatalogueRefresh({
      stored: [{ offer_id: 1 }, { offer_id: 2 }],
      contracts: [
        contract(1, [event({ DefaultPayoutRate: '0.05' })]),
        contract(2, [event({ DefaultPayoutRate: '0.5' })]),
      ],
      now: NOW,
    });
    expect(plan.updates).toEqual([]);
    expect(plan.counts.rate_under_one).toBe(2);
    expect(plan.counts.terms_unreadable).toBe(0);
  });

  it('reports payout_groups_field_seen 0 when no contract carries PayoutGroups', () => {
    const plan = planImpactCatalogueRefresh({
      stored: [{ offer_id: 1 }],
      contracts: [contract(1, [event({ DefaultPayoutRate: '5' })])],
      now: NOW,
    });
    expect(plan.counts.payout_groups_field_seen).toBe(0);
  });

  it('counts a contract whose events carry PayoutGroups even when the list is empty, and still reads its plain rate', () => {
    const plan = planImpactCatalogueRefresh({
      stored: [{ offer_id: 1 }],
      contracts: [
        contract(1, [event({ DefaultPayoutRate: '5', PayoutGroups: [] })]),
      ],
      now: NOW,
    });
    expect(plan.counts.payout_groups_field_seen).toBe(1);
    expect(plan.updates.map((update) => update.to)).toEqual([['5%']]);
  });
});
