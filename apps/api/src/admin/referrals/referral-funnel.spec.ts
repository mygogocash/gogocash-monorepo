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
