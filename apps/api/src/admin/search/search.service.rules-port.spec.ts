import { BadRequestException, ForbiddenException } from '@nestjs/common';

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type { SearchRulesPort } from './search-rules.port';
import { SearchService } from './search.service';

/**
 * #6402 Part 25b: `SearchService`'s search rule and boost rule methods on a
 * stub `SearchRulesPort`, in CI. Each method checks a rule id before the call
 * that uses it and hands it on as 24-hex text, hands a shop id on as the
 * service holds it, calls the port in main's order with main's write
 * objects, hands the port's rows on, and stops at the first failure: every
 * port call (the second shop read of a route too) and every audit append
 * fail alone below, as a rejection and, for the port, as a throw at the
 * call, and nothing after the failed call runs.
 */
const RULE_ID = '6425f8000000000000000001';
const UPPER_RULE_ID = '6425F8000000000000000ABC';
const SHOP = '6425f9000000000000000001';
const UPPER_SHOP = '6425F9000000000000000ABC';
const ACTOR = { id: 'admin-1', label: 'Ops' };
const COUNTRY_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

type PortMethod = keyof SearchRulesPort;

function setUp() {
  const rules = {
    listRules: jest.fn(),
    activeRules: jest.fn(),
    listBoostRules: jest.fn(),
    rule: jest.fn(),
    ruleOfferId: jest.fn(),
    addRule: jest.fn(),
    updateRule: jest.fn(),
    deleteRule: jest.fn(),
    offerMarkets: jest.fn(),
    offersWithNamesAndMarkets: jest.fn(),
    offerNames: jest.fn(),
    offerMarketsOf: jest.fn(),
  } satisfies Record<PortMethod, jest.Mock>;
  // The terms half is not called here (#6402 Part 25a's spec covers it).
  const terms = {};
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const service = new SearchService(
    terms as never,
    rules as never,
    adminActivity as never,
  );
  /** Every port call and audit append, in the order made. */
  const order = () =>
    [
      ...Object.entries(rules).flatMap(([name, fn]) =>
        fn.mock.invocationCallOrder.map((at) => [at, name] as const),
      ),
      ...adminActivity.append.mock.invocationCallOrder.map(
        (at) => [at, 'audit'] as const,
      ),
    ]
      .sort((a, b) => a[0] - b[0])
      .map(([, name]) => name);
  return { rules, adminActivity, service, order };
}

const ruleRow = (overrides: Record<string, unknown> = {}) => ({
  _id: RULE_ID,
  offer_id: SHOP,
  treatment: 'boost',
  keywords: ['travel'],
  weight: 2,
  boost_weight: 2,
  is_active: true,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  ...overrides,
});
const thaiShop = { _id: SHOP, countries_iso: ['TH'] };
const newRule = {
  offer_id: SHOP,
  treatment: 'boost' as const,
  keywords: [' Travel ', 'travel'],
  weight: 2,
  is_active: true,
};

describe('SearchService on the search rules port (#6402 Part 25b)', () => {
  describe('ids', () => {
    it('updateRule reads, updates and audits by the rule id as 24-hex text, with the very patch whose keys it audits', async () => {
      const { rules, adminActivity, service, order } = setUp();
      rules.rule.mockResolvedValue(ruleRow());
      rules.updateRule.mockResolvedValue(ruleRow({ is_active: false }));
      rules.activeRules.mockResolvedValue([]);
      rules.offerNames.mockResolvedValue([]);

      const answer = await service.updateRule(
        UPPER_RULE_ID,
        { is_active: false, weight: undefined },
        undefined,
        ACTOR,
      );

      expect(order()).toEqual([
        'rule',
        'updateRule',
        'audit',
        'activeRules',
        'offerNames',
      ]);
      expect(rules.rule.mock.calls).toEqual([[UPPER_RULE_ID.toLowerCase()]]);
      const [id, patch] = rules.updateRule.mock.calls[0];
      expect(id).toBe(UPPER_RULE_ID.toLowerCase());
      expect(patch).toStrictEqual({ is_active: false });
      expect(answer).toStrictEqual({
        ...ruleRow({ is_active: false }),
        clashes: [],
      });
      expect(adminActivity.append.mock.calls[0][0]).toMatchObject({
        action: 'search_rule.updated',
        entity_id: UPPER_RULE_ID,
        metadata: { changes: [{ field: 'is_active', from: true, to: false }] },
      });
    });

    it.each([
      ['deleteRule', (s: SearchService) => s.deleteRule(UPPER_RULE_ID)],
      [
        'deleteBoostRule',
        (s: SearchService) => s.deleteBoostRule(UPPER_RULE_ID),
      ],
    ])('%s deletes by the rule id as 24-hex text', async (_name, run) => {
      const { rules, service } = setUp();
      rules.rule.mockResolvedValue(null);
      rules.deleteRule.mockResolvedValue(undefined);

      await expect(run(service)).resolves.toStrictEqual({ success: true });
      expect(rules.deleteRule.mock.calls).toEqual([
        [UPPER_RULE_ID.toLowerCase()],
      ]);
    });

    it("a country team's update reads the stored shop by the rule id as 24-hex text, and checks that shop id as stored", async () => {
      const { rules, service, order } = setUp();
      rules.ruleOfferId.mockResolvedValue({
        _id: RULE_ID,
        offer_id: UPPER_SHOP,
      });
      rules.offerMarkets.mockResolvedValue(thaiShop);
      rules.updateRule.mockResolvedValue(ruleRow());

      await service.updateBoostRule(
        UPPER_RULE_ID,
        { reason: 'r' },
        COUNTRY_TEAM,
      );

      expect(order()).toEqual(['ruleOfferId', 'offerMarkets', 'updateRule']);
      expect(rules.ruleOfferId.mock.calls).toEqual([
        [UPPER_RULE_ID.toLowerCase()],
      ]);
      expect(rules.offerMarkets.mock.calls).toEqual([[UPPER_SHOP]]);
    });

    it('checks a shop id from the request as sent, upper case kept', async () => {
      const { rules, service } = setUp();
      rules.offerMarkets.mockResolvedValue(thaiShop);
      rules.addRule.mockResolvedValue(ruleRow());

      await service.createBoostRule({ offer_id: UPPER_SHOP }, COUNTRY_TEAM);

      expect(rules.offerMarkets.mock.calls).toEqual([[UPPER_SHOP]]);
    });

    it.each([
      [
        'updateRule',
        'search rule id',
        undefined,
        (s: SearchService, id: string, a?: AdminGeoAccess) =>
          s.updateRule(id, { is_active: false }, a),
      ],
      [
        'deleteRule',
        'search rule id',
        undefined,
        (s: SearchService, id: string, a?: AdminGeoAccess) =>
          s.deleteRule(id, a),
      ],
      [
        'updateBoostRule',
        'boost rule id',
        undefined,
        (s: SearchService, id: string, a?: AdminGeoAccess) =>
          s.updateBoostRule(id, { reason: 'r' }, a),
      ],
      [
        'deleteBoostRule',
        'boost rule id',
        undefined,
        (s: SearchService, id: string, a?: AdminGeoAccess) =>
          s.deleteBoostRule(id, a),
      ],
      // A country team's stored-shop check reads the rule first, under its label.
      [
        'updateBoostRule',
        'search rule id',
        COUNTRY_TEAM,
        (s: SearchService, id: string, a?: AdminGeoAccess) =>
          s.updateBoostRule(id, { reason: 'r' }, a),
      ],
      [
        'deleteBoostRule',
        'search rule id',
        COUNTRY_TEAM,
        (s: SearchService, id: string, a?: AdminGeoAccess) =>
          s.deleteBoostRule(id, a),
      ],
      [
        'deleteRule',
        'search rule id',
        COUNTRY_TEAM,
        (s: SearchService, id: string, a?: AdminGeoAccess) =>
          s.deleteRule(id, a),
      ],
    ] as const)(
      '%s refuses an id that is not an id with "The %s you provided is not valid." before any call (%#)',
      async (_name, label, access, run) => {
        for (const id of ['not-an-id', '6425f800000000000000000', '']) {
          const { service, order } = setUp();
          await expect(run(service, id, access)).rejects.toThrow(
            new BadRequestException(`The ${label} you provided is not valid.`),
          );
          expect(order()).toEqual([]);
        }
      },
    );

    it("a country team's rule update that names a shop checks that shop before it checks the rule id", async () => {
      const { rules, service, order } = setUp();
      rules.offerMarkets.mockResolvedValue(thaiShop);

      await expect(
        service.updateRule('not-an-id', { offer_id: SHOP }, COUNTRY_TEAM),
      ).rejects.toThrow(
        new BadRequestException(
          'The search rule id you provided is not valid.',
        ),
      );
      expect(order()).toEqual(['offerMarkets']);
    });
  });

  describe('what the service writes', () => {
    it("createRule adds main's object, in main's key order, audits from the stored row and answers it with the clashes", async () => {
      const { rules, adminActivity, service } = setUp();
      const stored = ruleRow({ note: 'kept' });
      rules.addRule.mockResolvedValue(stored);
      // A pinned peer on the same word beats the new boost rule.
      const peer = ruleRow({ _id: 'peer', treatment: 'pinned', weight: 5 });
      rules.activeRules.mockResolvedValue([peer]);
      rules.offerNames.mockResolvedValue([
        { _id: SHOP, offer_name: 'Synthetic Shop' },
      ]);

      const answer = await service.createRule(newRule, undefined, ACTOR);

      expect(JSON.stringify(rules.addRule.mock.calls[0][0])).toBe(
        JSON.stringify({
          offer_id: SHOP,
          treatment: 'boost',
          keywords: ['travel'],
          weight: 2,
          boost_weight: 2,
          is_active: true,
        }),
      );
      const winner = {
        id: 'peer',
        offer_id: SHOP,
        offer_name: 'Synthetic Shop',
        treatment: 'pinned',
        weight: 5,
        created_at: '2026-11-01T00:00:00.000Z',
      };
      expect(answer).toStrictEqual({
        ...stored,
        clashes: [
          { keyword: 'travel', draft_wins: false, winner, others: [winner] },
        ],
      });
      expect(adminActivity.append.mock.calls[0][0]).toMatchObject({
        action: 'search_rule.created',
        entity_id: RULE_ID,
      });
      expect(rules.activeRules).toHaveBeenCalledTimes(1);
    });

    it('createRule leaves out the weights a pinned rule without a weight has none of', async () => {
      const { rules, service } = setUp();
      rules.addRule.mockResolvedValue(ruleRow({ treatment: 'pinned' }));
      rules.activeRules.mockResolvedValue([]);
      rules.offerNames.mockResolvedValue([]);

      await service.createRule({
        offer_id: SHOP,
        treatment: 'pinned',
        keywords: ['hotel'],
      });

      expect(JSON.stringify(rules.addRule.mock.calls[0][0])).toBe(
        JSON.stringify({
          offer_id: SHOP,
          treatment: 'pinned',
          keywords: ['hotel'],
          is_active: true,
        }),
      );
    });

    it('createBoostRule adds the request with the boost treatment and its weight, in that order, and answers the stored row itself', async () => {
      const { rules, service, order } = setUp();
      const stored = ruleRow();
      rules.addRule.mockResolvedValue(stored);
      const data = { offer_id: SHOP, boost_weight: 4, reason: 'r' };

      const answer = await service.createBoostRule(data);

      expect(order()).toEqual(['addRule']);
      expect(JSON.stringify(rules.addRule.mock.calls[0][0])).toBe(
        JSON.stringify({
          offer_id: SHOP,
          boost_weight: 4,
          reason: 'r',
          treatment: 'boost',
          weight: 4,
        }),
      );
      expect(answer).toBe(stored);
    });

    it("updateBoostRule sets main's patch, in main's key order, and answers the port's row itself, or null", async () => {
      const { rules, service, order } = setUp();
      const stored = ruleRow();
      rules.updateRule
        .mockResolvedValueOnce(stored)
        .mockResolvedValueOnce(null);

      const answer = await service.updateBoostRule(RULE_ID, {
        is_active: false,
        reason: 'r',
        boost_weight: 0,
        offer_id: SHOP,
      });

      expect(order()).toEqual(['updateRule']);
      expect(JSON.stringify(rules.updateRule.mock.calls[0][1])).toBe(
        JSON.stringify({
          offer_id: SHOP,
          boost_weight: 0,
          weight: 0,
          reason: 'r',
          is_active: false,
        }),
      );
      expect(answer).toBe(stored);
      await expect(
        service.updateBoostRule(RULE_ID, { reason: 'r' }),
      ).resolves.toBeNull();
    });

    it('updateRule answers null, audits nothing and reads no clash when the port finds no rule to update', async () => {
      const { rules, service, order } = setUp();
      rules.rule.mockResolvedValue(ruleRow());
      rules.updateRule.mockResolvedValue(null);

      await expect(
        service.updateRule(RULE_ID, { is_active: false }, undefined, ACTOR),
      ).resolves.toBeNull();
      expect(order()).toEqual(['rule', 'updateRule']);
    });
  });

  describe('what the service reads', () => {
    it('getBoostRules answers the port rows unchanged for head office, with no shop read', async () => {
      const { rules, service, order } = setUp();
      const rows = [ruleRow(), ruleRow({ _id: 'x' })];
      rules.listBoostRules.mockResolvedValue(rows);

      const answer = await service.getBoostRules();

      expect(answer.data).toBe(rows);
      expect(order()).toEqual(['listBoostRules']);
    });

    it("getBoostRules reads a country team's shops once each, by their valid ids as stored, and keeps the readable rules", async () => {
      const { rules, service } = setUp();
      const vietnam = '6425f9000000000000000002';
      const rows = [
        ruleRow(),
        ruleRow({ _id: 'b', offer_id: vietnam }),
        ruleRow({ _id: 'c', offer_id: SHOP }),
        ruleRow({ _id: 'd', offer_id: 'not-an-object-id' }),
      ];
      rules.listBoostRules.mockResolvedValue(rows);
      rules.offerMarketsOf.mockResolvedValue([
        thaiShop,
        { _id: vietnam, countries_iso: ['VN'] },
      ]);

      const answer = await service.getBoostRules(COUNTRY_TEAM);

      expect(rules.offerMarketsOf.mock.calls).toEqual([[[SHOP, vietnam]]]);
      expect(answer.data).toEqual([rows[0], rows[2]]);
    });

    it('getRules reads the shops of the valid ids once each, in first-seen order, and none when no id is valid', async () => {
      const { rules, service } = setUp();
      const other = '6425f9000000000000000003';
      rules.listRules.mockResolvedValueOnce([
        ruleRow({ offer_id: other }),
        ruleRow({ _id: 'b' }),
        ruleRow({ _id: 'c', offer_id: other }),
        ruleRow({ _id: 'd', offer_id: 'legacy' }),
      ]);
      rules.offersWithNamesAndMarkets.mockResolvedValue([]);

      await service.getRules();

      expect(rules.offersWithNamesAndMarkets.mock.calls).toEqual([
        [[other, SHOP]],
      ]);

      rules.listRules.mockResolvedValueOnce([ruleRow({ offer_id: 'legacy' })]);
      await service.getRules();
      expect(rules.offersWithNamesAndMarkets).toHaveBeenCalledTimes(1);
    });

    it('checkRuleClash reads nothing for no keyword, and the names of the draft shop and each peer shop once', async () => {
      const { rules, service, order } = setUp();
      await expect(
        service.checkRuleClash({
          offer_id: SHOP,
          treatment: 'boost',
          keywords: ['  '],
        }),
      ).resolves.toStrictEqual({ clashes: [] });
      expect(order()).toEqual([]);

      const peerShop = '6425f9000000000000000004';
      rules.activeRules.mockResolvedValue([
        ruleRow({ _id: 'p1', offer_id: peerShop }),
        ruleRow({ _id: 'p2', offer_id: SHOP }),
        ruleRow({ _id: 'p3', offer_id: 'legacy' }),
      ]);
      rules.offerNames.mockResolvedValue([]);

      await service.checkRuleClash({
        offer_id: SHOP,
        treatment: 'boost',
        keywords: ['travel'],
      });

      expect(rules.offerNames.mock.calls).toEqual([[[SHOP, peerShop]]]);
    });

    it("refuses a country team's shop of another market before the write", async () => {
      const { rules, service, order } = setUp();
      rules.offerMarkets.mockResolvedValue({
        _id: SHOP,
        countries_iso: ['VN'],
      });

      await expect(
        service.createRule(newRule, COUNTRY_TEAM, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(order()).toEqual(['offerMarkets']);
    });
  });

  /**
   * Every call of every method, failing alone, both ways: the port's promise
   * rejects, and the port throws at the call. `offerMarkets#2` is the second
   * shop read of a route (the clash check after the write). The service
   * rejects with that very error, and nothing after the failed call runs.
   */
  type Step = string;
  const answers: Partial<Record<PortMethod, unknown>> = {
    listRules: [ruleRow()],
    activeRules: [ruleRow({ _id: 'peer' })],
    listBoostRules: [ruleRow()],
    rule: ruleRow(),
    ruleOfferId: { _id: RULE_ID, offer_id: SHOP },
    addRule: ruleRow(),
    updateRule: ruleRow({ is_active: false }),
    deleteRule: undefined,
    offerMarkets: thaiShop,
    offersWithNamesAndMarkets: [thaiShop],
    offerNames: [{ _id: SHOP, offer_name: 'Synthetic Shop' }],
    offerMarketsOf: [thaiShop],
  };
  const flows: Array<{
    name: string;
    run: (s: SearchService) => Promise<unknown>;
    steps: Step[];
  }> = [
    {
      name: 'getRules',
      run: (s) => s.getRules(COUNTRY_TEAM),
      steps: ['listRules', 'offersWithNamesAndMarkets'],
    },
    {
      name: 'checkRuleClash',
      run: (s) =>
        s.checkRuleClash(
          { offer_id: SHOP, treatment: 'boost', keywords: ['travel'] },
          COUNTRY_TEAM,
        ),
      steps: ['offerMarkets', 'activeRules', 'offerNames'],
    },
    {
      name: 'createRule',
      run: (s) => s.createRule(newRule, COUNTRY_TEAM, ACTOR),
      steps: [
        'offerMarkets',
        'addRule',
        'audit',
        'offerMarkets#2',
        'activeRules',
        'offerNames',
      ],
    },
    {
      name: 'updateRule',
      run: (s) =>
        s.updateRule(RULE_ID, { is_active: false }, COUNTRY_TEAM, ACTOR),
      steps: [
        'ruleOfferId',
        'offerMarkets',
        'rule',
        'updateRule',
        'audit',
        'offerMarkets#2',
        'activeRules',
        'offerNames',
      ],
    },
    {
      name: 'deleteRule',
      run: (s) => s.deleteRule(RULE_ID, COUNTRY_TEAM, ACTOR),
      steps: ['ruleOfferId', 'offerMarkets', 'rule', 'deleteRule', 'audit'],
    },
    {
      name: 'getBoostRules',
      run: (s) => s.getBoostRules(COUNTRY_TEAM),
      steps: ['listBoostRules', 'offerMarketsOf'],
    },
    {
      name: 'createBoostRule',
      run: (s) => s.createBoostRule({ offer_id: SHOP }, COUNTRY_TEAM),
      steps: ['offerMarkets', 'addRule'],
    },
    {
      name: 'updateBoostRule',
      run: (s) => s.updateBoostRule(RULE_ID, { reason: 'r' }, COUNTRY_TEAM),
      steps: ['ruleOfferId', 'offerMarkets', 'updateRule'],
    },
    {
      name: 'deleteBoostRule',
      run: (s) => s.deleteBoostRule(RULE_ID, COUNTRY_TEAM),
      steps: ['ruleOfferId', 'offerMarkets', 'deleteRule'],
    },
  ];
  const nameOf = (step: Step) => step.split('#')[0];

  it.each(flows)('$name calls the port in this order: $steps', async (flow) => {
    const { rules, service, order } = setUp();
    for (const [method, value] of Object.entries(answers)) {
      rules[method as PortMethod].mockResolvedValue(value);
    }

    await flow.run(service);

    expect(order()).toEqual(flow.steps.map(nameOf));
  });

  const cases = flows.flatMap((flow) =>
    flow.steps.flatMap((step, index) =>
      (step === 'audit' ? ['rejects'] : ['rejects', 'throws at the call']).map(
        (how) => [flow.name, step, how, flow, index] as const,
      ),
    ),
  );

  it.each(cases)(
    '%s: when %s %s, the service rejects with that error and nothing after it runs',
    async (_name, step, how, flow, index) => {
      const { rules, adminActivity, service, order } = setUp();
      for (const [method, value] of Object.entries(answers)) {
        rules[method as PortMethod].mockResolvedValue(value);
      }
      const failure = new Error(`${step} failed`);
      const [method, nth = '1'] = step.split('#');
      const target =
        method === 'audit' ? adminActivity.append : rules[method as PortMethod];
      let calls = 0;
      const answer =
        method === 'audit' ? undefined : answers[method as PortMethod];
      target.mockImplementation(() => {
        calls += 1;
        if (calls !== Number(nth)) return Promise.resolve(answer);
        if (how === 'rejects') return Promise.reject(failure);
        throw failure;
      });

      await expect(flow.run(service)).rejects.toBe(failure);
      expect(order()).toEqual(flow.steps.slice(0, index + 1).map(nameOf));
    },
  );
});
