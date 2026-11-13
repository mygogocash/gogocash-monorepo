import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  serializeReferralFunnel,
  shapeReferralFunnel,
} from './referral-funnel';
import { ReferralsService } from './referrals.service';

const TALLY = [
  { step: 'link_opened', device: 'iphone', count: 60 },
  { step: 'link_opened', device: 'samsung', count: 40 },
  { step: 'inviter_shown', device: 'iphone', count: 55 },
  { step: 'inviter_shown', device: 'samsung', count: 30 },
  { step: 'consent_shown', device: 'iphone', count: 50 },
  { step: 'signup_completed', device: 'iphone', count: 20 },
  { step: 'signup_completed', device: 'samsung', count: 5 },
];

describe('shapeReferralFunnel', () => {
  it('given a sparse tally > then every step still appears, in order', () => {
    const shaped = shapeReferralFunnel({ range: '30d', tally: TALLY });

    expect(shaped.steps.map((s) => s.step)).toEqual([
      'link_opened',
      'inviter_shown',
      'consent_shown',
      'consent_declined',
      'consent_accepted',
      'signup_started',
      'signup_completed',
      'phone_verified',
      'first_activation',
      'first_conversion_approved',
    ]);
  });

  /*
   * A step nobody reached is a real answer — "nobody got that far" — and the
   * most important one on the chart. Leaving it out would let a total collapse
   * look like a step that was never built.
   */
  it('given a step nobody reached > then it reads zero rather than vanishing', () => {
    const shaped = shapeReferralFunnel({ range: '30d', tally: TALLY });
    const declined = shaped.steps.find((s) => s.step === 'consent_declined');

    expect(declined?.reached).toBe(0);
  });

  it('given counts split by device > then each step totals across them', () => {
    const shaped = shapeReferralFunnel({ range: '30d', tally: TALLY });

    expect(shaped.steps[0]).toMatchObject({
      step: 'link_opened',
      reached: 100,
    });
    expect(shaped.steps[1]).toMatchObject({
      step: 'inviter_shown',
      reached: 85,
    });
  });

  it('given consecutive steps > then the loss between them is stated', () => {
    const shaped = shapeReferralFunnel({ range: '30d', tally: TALLY });

    expect(shaped.steps[1]).toMatchObject({ lost: 15, lostPercent: 15 });
  });

  /*
   * The first step has nothing above it, so it has no loss. Reporting 0 would
   * read as "nobody was lost here", which is a different and false claim.
   */
  it('given the first step > then it has no loss at all, not a loss of zero', () => {
    const shaped = shapeReferralFunnel({ range: '30d', tally: TALLY });

    expect(shaped.steps[0].lost).toBeNull();
    expect(shaped.steps[0].lostPercent).toBeNull();
  });

  /*
   * Steps are reached-counts, and a later step can out-count an earlier one
   * when a browser reports out of order or a row lands late. A negative loss is
   * never a real answer, and a percentage over 100 is never a readable one.
   */
  it('given a later step out-counting an earlier one > then the loss floors at zero', () => {
    const shaped = shapeReferralFunnel({
      range: '30d',
      tally: [
        { step: 'link_opened', device: 'iphone', count: 10 },
        { step: 'inviter_shown', device: 'iphone', count: 14 },
      ],
    });

    expect(shaped.steps[1].lost).toBe(0);
    expect(shaped.steps[1].lostPercent).toBe(0);
  });

  it('given nobody reached the step above > then the percentage is unknown, not zero', () => {
    const shaped = shapeReferralFunnel({ range: '30d', tally: [] });

    expect(shaped.steps[1].lostPercent).toBeNull();
    expect(shaped.steps[1].reached).toBe(0);
  });

  it('given devices > then each is opened, joined and its rate, busiest first', () => {
    const shaped = shapeReferralFunnel({ range: '30d', tally: TALLY });

    expect(shaped.devices).toEqual([
      { device: 'iphone', opened: 60, joined: 20, joinPercent: 33 },
      { device: 'samsung', opened: 40, joined: 5, joinPercent: 13 },
    ]);
  });

  /*
   * A device nobody opened on cannot have a join rate. An em dash on the screen
   * is a different fact from 0%.
   */
  it('given a device with no opens > then its rate is unknown', () => {
    const shaped = shapeReferralFunnel({
      range: '30d',
      tally: [{ step: 'signup_completed', device: 'mac', count: 2 }],
    });

    expect(shaped.devices[0]).toMatchObject({
      device: 'mac',
      opened: 0,
      joinPercent: null,
    });
  });

  it('given codes > then only the ones losing people are listed, worst first', () => {
    const shaped = shapeReferralFunnel({
      deadLinks: [
        { referralCode: 'HEALTHY', opened: 50, shown: 50 },
        { referralCode: 'MILD', opened: 20, shown: 14 },
        { referralCode: 'DEAD', opened: 90, shown: 3 },
      ],
      range: '30d',
      tally: [],
    });

    expect(shaped.deadLinks).toEqual([
      { referralCode: 'DEAD', opened: 90, shown: 3, deadPercent: 97 },
      { referralCode: 'MILD', opened: 20, shown: 14, deadPercent: 30 },
    ]);
  });

  it('given what we hold > then it is passed through as the retention proof', () => {
    const nextDeletion = new Date('2026-12-14T00:00:00.000Z');
    const shaped = shapeReferralFunnel({
      holding: { nextDeletion, visitors: 2431 },
      range: '30d',
      tally: [],
    });

    expect(shaped.holding).toEqual({ nextDeletion, visitors: 2431 });
  });

  it('given nothing at all > then it is an honest empty answer, not a crash', () => {
    const shaped = shapeReferralFunnel({ range: 'all', tally: [] });

    expect(shaped.range).toBe('all');
    expect(shaped.steps).toHaveLength(10);
    expect(shaped.devices).toEqual([]);
    expect(shaped.deadLinks).toEqual([]);
    expect(shaped.holding).toEqual({ nextDeletion: null, visitors: 0 });
  });
});

describe('serializeReferralFunnel', () => {
  /*
   * The sibling route on this controller answers in snake_case. Two casings on
   * one controller is an inconsistency every reader pays for.
   */
  it('given a shaped funnel > then the wire shape matches its neighbours', () => {
    const wire = serializeReferralFunnel(
      shapeReferralFunnel({
        deadLinks: [{ referralCode: 'DEAD', opened: 90, shown: 3 }],
        holding: { nextDeletion: null, visitors: 7 },
        range: '30d',
        tally: TALLY,
      }),
    );

    expect(wire.steps[1]).toEqual({
      step: 'inviter_shown',
      reached: 85,
      lost: 15,
      lost_percent: 15,
    });
    expect(wire.devices[0]).toEqual({
      device: 'iphone',
      opened: 60,
      joined: 20,
      join_percent: 33,
    });
    expect(wire.dead_links[0]).toEqual({
      referral_code: 'DEAD',
      opened: 90,
      shown: 3,
      dead_percent: 97,
    });
    expect(wire.holding).toEqual({ visitors: 7, next_deletion: null });
  });
});

/*
 * #5540: the funnel reads the dashboard's presets, which count whole Bangkok
 * days. Its tally is keyed by Bangkok day, so 7d is seven day keys, today
 * included, and the dead-link opens run from 00:00 on the first of them.
 */
describe('ReferralsService.getFunnel window', () => {
  it('reads 7d as the 7 whole Bangkok days up to now: seven day keys of the tally, and the link opens since 00:00 on the first', async () => {
    // 00:01 on 15/10/2026 in Bangkok; UTC still reads 14/10.
    jest.useFakeTimers({ now: new Date('2026-10-14T17:01:00.000Z') });
    try {
      const tally = jest.fn().mockResolvedValue([]);
      const visits = jest.fn().mockResolvedValue([]);
      const opens = jest.fn().mockResolvedValue([]);
      const service = new ReferralsService(
        {} as never,
        {} as never,
        {} as never,
        { aggregate: tally } as never,
        { aggregate: visits } as never,
        { aggregate: opens } as never,
      );

      await service.getFunnel({ range: '7d' }, HQ_ACCESS);

      expect(tally.mock.calls[0]?.[0]?.[0]).toEqual({
        $match: { day: { $gte: '2026-10-09', $lte: '2026-10-15' } },
      });
      expect(opens.mock.calls[0]?.[0]?.[0]).toEqual({
        $match: {
          createdAt: {
            $gte: new Date('2026-10-08T17:00:00.000Z'),
            $lte: new Date('2026-10-14T17:01:00.000Z'),
          },
        },
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

/*
 * #5233: the dead-link list was cut before it was sorted. `$group` hands the
 * codes back in no order, `$limit: 20` kept the first twenty of them, and only
 * afterwards did the shaper drop the healthy ones and sort worst first. With
 * more than twenty busy codes the panel showed an arbitrary twenty, and could
 * say "No invite code lost anyone in this period." while dead codes existed.
 * The query has to drop the healthy codes and sort worst first BEFORE it
 * limits. What the stages do to real rows is pinned against a real MongoDB in
 * referral-funnel-dead-links.mongo.spec.ts (`npm run test:mongo`); CI skips that
 * file, so this one pins the order of the stages.
 */
describe('ReferralsService.getFunnel dead-link query (#5233)', () => {
  async function deadLinkPipeline(): Promise<Record<string, unknown>[]> {
    const opens = jest.fn().mockResolvedValue([]);
    const service = new ReferralsService(
      {} as never,
      {} as never,
      {} as never,
      { aggregate: jest.fn().mockResolvedValue([]) } as never,
      { aggregate: jest.fn().mockResolvedValue([]) } as never,
      { aggregate: opens } as never,
    );
    await service.getFunnel({ range: 'all' }, HQ_ACCESS);
    return opens.mock.calls[0]?.[0] as Record<string, unknown>[];
  }

  /** The stage's operator: every stage is an object with one `$` key. */
  const operatorOf = (stage: Record<string, unknown>) => Object.keys(stage)[0];

  it('drops the codes that lost nobody before it limits, so a healthy code never takes a place', async () => {
    const pipeline = await deadLinkPipeline();
    const healthyFilter = pipeline.findIndex(
      (stage) =>
        JSON.stringify(stage) ===
        JSON.stringify({ $match: { $expr: { $lt: ['$shown', '$opened'] } } }),
    );
    const limit = pipeline.findIndex((stage) => operatorOf(stage) === '$limit');

    expect(healthyFilter).toBeGreaterThan(-1);
    expect(limit).toBeGreaterThan(healthyFilter);
  });

  it('sorts worst first, then most opens, then code, before it limits', async () => {
    const pipeline = await deadLinkPipeline();
    const sort = pipeline.findIndex((stage) => operatorOf(stage) === '$sort');
    const limit = pipeline.findIndex((stage) => operatorOf(stage) === '$limit');

    expect(sort).toBeGreaterThan(-1);
    expect(limit).toBeGreaterThan(sort);
    // One object, so the key order is the sort order.
    expect(pipeline[sort]).toEqual({
      $sort: { deadPercent: -1, opened: -1, _id: 1 },
    });
    expect(Object.keys(pipeline[sort].$sort as object)).toEqual([
      'deadPercent',
      'opened',
      '_id',
    ]);
    expect(pipeline[limit]).toEqual({ $limit: 20 });
  });

  it('computes the rate it sorts by before the sort, and does not send it on', async () => {
    const pipeline = await deadLinkPipeline();
    const addFields = pipeline.findIndex(
      (stage) => operatorOf(stage) === '$addFields',
    );
    const sort = pipeline.findIndex((stage) => operatorOf(stage) === '$sort');
    const last = pipeline[pipeline.length - 1];

    expect(addFields).toBeGreaterThan(-1);
    expect(addFields).toBeLessThan(sort);
    expect(Object.keys(pipeline[addFields].$addFields as object)).toEqual([
      'deadPercent',
    ]);
    // The rows keep the shape the shaper reads: code, opens, shown.
    expect(last).toEqual({
      $project: { _id: 0, opened: 1, referralCode: '$_id', shown: 1 },
    });
  });

  it('keeps the floor under a busy code before it filters or sorts', async () => {
    const pipeline = await deadLinkPipeline();
    const floor = pipeline.findIndex(
      (stage) =>
        JSON.stringify(stage) ===
        JSON.stringify({ $match: { opened: { $gte: 5 } } }),
    );
    const sort = pipeline.findIndex((stage) => operatorOf(stage) === '$sort');

    expect(floor).toBeGreaterThan(-1);
    expect(floor).toBeLessThan(sort);
  });
});

describe('shapeReferralFunnel dead-link ties (#5233)', () => {
  /*
   * The query breaks a tie on the code with MongoDB's default string order,
   * which is by code unit. The shaper has to break it the same way, or the
   * twenty the query keeps and the order the shaper shows could disagree at the
   * cut. `localeCompare` put `a1B2C3` before `A1B2C3` and `B1A2C3`.
   */
  it('given equal rates and opens > then codes tie-break in code-unit order, as the query does', () => {
    const shaped = shapeReferralFunnel({
      deadLinks: [
        { referralCode: 'a1B2C3', opened: 10, shown: 5 },
        { referralCode: 'B1A2C3', opened: 10, shown: 5 },
        { referralCode: 'A1B2C3', opened: 10, shown: 5 },
      ],
      range: '30d',
      tally: [],
    });

    expect(shaped.deadLinks.map((link) => link.referralCode)).toEqual([
      'A1B2C3',
      'B1A2C3',
      'a1B2C3',
    ]);
  });

  it('given equal rates > then the busier code comes first, whatever the codes', () => {
    const shaped = shapeReferralFunnel({
      deadLinks: [
        { referralCode: 'AAAAAA', opened: 6, shown: 3 },
        { referralCode: 'ZZZZZZ', opened: 12, shown: 6 },
      ],
      range: '30d',
      tally: [],
    });

    expect(shaped.deadLinks.map((link) => link.referralCode)).toEqual([
      'ZZZZZZ',
      'AAAAAA',
    ]);
  });
});
