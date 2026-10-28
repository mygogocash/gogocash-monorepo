import { Types } from 'mongoose';

import {
  CALIBRATION_MIN_MEMBERS,
  calibrateClock,
  calibrationOrderOf,
  CLICK_MATCH_WINDOW_MS,
  matchClick,
  memberClickQuery,
  NEARBY_CLICK_WINDOW_MS,
  nearestClickGap,
  orderQuery,
  parseClickReport,
  unattributedOrderEligibility,
  XTRA_CLICK_READ_LIMIT,
  xtraClickQuery,
} from './unattributed-click-match';

const MEMBER_A = 'a'.repeat(24);
const MEMBER_B = 'b'.repeat(24);
const MEMBER_C = 'c'.repeat(24);
const OFFER = 5031;
const CLICK = new Date('2026-07-28T06:03:12.000Z');
const at = (offsetSeconds: number) =>
  new Date(CLICK.getTime() + offsetSeconds * 1000);

/** An Xtra click record as the read projects it. */
const xtra = (
  userId: string,
  seconds: number[],
  overrides: Record<string, unknown> = {},
) => ({
  user_id: userId,
  offer_id: OFFER,
  source: 'involve_xtra_click',
  click_date: seconds.map((value) => at(value)),
  ...overrides,
});

const matched = (
  userId: string,
  signedSeconds: number,
  otherMembers = 0,
  otherClicks = 0,
) => ({
  outcome: 'matched',
  user_id: userId,
  seconds_apart: Math.abs(signedSeconds),
  signed_seconds: signedSeconds,
  other_members_within_15m: otherMembers,
  other_clicks_within_15m: otherClicks,
});

describe('parseClickReport (#3095 step 2b)', () => {
  it('given a header in any order with extra columns > then it reads each order, its click time and the partner device, referrer and source', () => {
    const report = parseClickReport(
      'Device,Click_Time,Conversion_ID,Referrer,Source\r\niOS,2026-07-28T14:03:12+08:00,123456789,gogocash.co,lazadaSmart_offer_page\n\n,2026-07-28T14:05:00+08:00,987654321,,\n',
    );

    expect(report.refused).toEqual([]);
    expect(report.rows).toEqual([
      {
        conversion_id: '123456789',
        click_at: CLICK,
        partner_device: 'iOS',
        partner_referrer: 'gogocash.co',
        partner_source: 'lazadaSmart_offer_page',
      },
      {
        conversion_id: '987654321',
        click_at: new Date('2026-07-28T06:05:00.000Z'),
      },
    ]);
  });

  it('given a click time without an offset > then that line is refused', () => {
    const report = parseClickReport(
      'conversion_id,click_time\n123,2026-07-28 14:03:12\n124,2026-07-28T14:03:12\n',
    );

    expect(report.rows).toEqual([]);
    expect(report.refused).toEqual([
      { line: 2, reason: 'bad_click_time' },
      { line: 3, reason: 'bad_click_time' },
    ]);
  });

  it('given a bad or repeated conversion id > then that line is refused and the first one is kept', () => {
    const report = parseClickReport(
      'conversion_id,click_time\nabc,2026-07-28T06:03:12Z\n123,2026-07-28T06:03:12Z\n123,2026-07-28T06:04:12Z\n',
    );

    expect(report.rows).toEqual([{ conversion_id: '123', click_at: CLICK }]);
    expect(report.refused).toEqual([
      { line: 2, reason: 'bad_conversion_id' },
      { line: 4, reason: 'duplicate_conversion_id' },
    ]);
  });

  it('given no conversion_id or click_time column > then it throws', () => {
    expect(() => parseClickReport('id,time\n1,2026-07-28T06:03:12Z\n')).toThrow(
      'The report needs conversion_id and click_time columns.',
    );
    expect(() => parseClickReport('')).toThrow(
      'The report needs conversion_id and click_time columns.',
    );
  });

  it('given a date that does not exist > then that line is refused, never moved to another day', () => {
    const report = parseClickReport(
      'conversion_id,click_time\n201,2026-02-30T10:00:00+07:00\n202,2026-13-01T00:00:00+07:00\n203,2026-07-28T24:00:00+07:00\n204,2026-07-28T13:03:12+07:00\n',
    );

    expect(report.rows).toEqual([{ conversion_id: '204', click_at: CLICK }]);
    expect(report.refused).toEqual([
      { line: 2, reason: 'bad_click_time' },
      { line: 3, reason: 'bad_click_time' },
      { line: 4, reason: 'bad_click_time' },
    ]);
  });

  it('given a conversion id longer than 15 digits > then that line is refused', () => {
    const report = parseClickReport(
      'conversion_id,click_time\n123456789012345,2026-07-28T06:03:12Z\n1234567890123456,2026-07-28T06:03:12Z\n',
    );

    expect(report.rows).toEqual([
      { conversion_id: '123456789012345', click_at: CLICK },
    ]);
    expect(report.refused).toEqual([{ line: 3, reason: 'bad_conversion_id' }]);
  });

  it('given a line with more or fewer cells than the header > then that line is refused', () => {
    const report = parseClickReport(
      'conversion_id,click_time\n301,2026-07-28T06:03:12Z,extra\n302\n303,2026-07-28T06:03:12Z\n',
    );

    expect(report.rows).toEqual([{ conversion_id: '303', click_at: CLICK }]);
    expect(report.refused).toEqual([
      { line: 2, reason: 'bad_cell_count' },
      { line: 3, reason: 'bad_cell_count' },
    ]);
  });

  it('given click times with more than one UTC offset > then the whole report is refused and the offsets found are named', () => {
    expect(() =>
      parseClickReport(
        'conversion_id,click_time\n401,2026-07-28T13:03:12+07:00\n402,2026-07-28T14:03:12+08:00\n',
      ),
    ).toThrow(
      'The click times carry more than one UTC offset (+07:00, +08:00).',
    );
  });
});

describe('unattributedOrderEligibility (#3095 step 2b)', () => {
  const held = (overrides: Record<string, unknown> = {}) => ({
    source: 'involve',
    conversion_status: 'quarantined',
    flag_reason: 'unattributed_manual_link',
    offer_id: 5031,
    raw: { original_conversion_status: 'approved' },
    ...overrides,
  });
  const approved = {
    eligible: true,
    offer_id: 5031,
    partner_status: 'approved',
  };

  it('given a held untagged Involve order the partner approved or left pending > then it can be matched', () => {
    expect(unattributedOrderEligibility([held()])).toEqual(approved);
    expect(
      unattributedOrderEligibility([
        held({
          source: undefined,
          raw: { original_conversion_status: 'pending' },
        }),
      ]),
    ).toEqual({ eligible: true, offer_id: 5031, partner_status: 'pending' });
    expect(unattributedOrderEligibility([held({ source: null })])).toEqual(
      approved,
    );
  });

  it('given no row or two rows for the id > then it is not matched', () => {
    expect(unattributedOrderEligibility([])).toEqual({
      eligible: false,
      reason: 'not_found',
    });
    expect(unattributedOrderEligibility([held(), held()])).toEqual({
      eligible: false,
      reason: 'ambiguous_conversion_id',
    });
  });

  it('given another network, status or hold > then it is not matched', () => {
    expect(
      unattributedOrderEligibility([held({ source: 'optimise' })]),
    ).toEqual({ eligible: false, reason: 'not_involve' });
    expect(
      unattributedOrderEligibility([held({ conversion_status: 'approved' })]),
    ).toEqual({ eligible: false, reason: 'not_held_untagged' });
    expect(
      unattributedOrderEligibility([
        held({ flag_reason: 'unmatched_attribution' }),
      ]),
    ).toEqual({ eligible: false, reason: 'not_held_untagged' });
  });

  it('given an order that already has a member > then it is never matched to another', () => {
    for (const member of [
      { user_id: 'c'.repeat(24) },
      { aff_sub1: `user_id:${'c'.repeat(24)}` },
      { attribution_source: 'member_claim' },
    ]) {
      expect(unattributedOrderEligibility([held(member)])).toEqual({
        eligible: false,
        reason: 'already_has_member',
      });
    }
  });

  it('given a partner rejection or no recorded partner status > then it is not matched', () => {
    expect(
      unattributedOrderEligibility([
        held({ raw: { original_conversion_status: 'rejected' } }),
      ]),
    ).toEqual({
      eligible: false,
      reason: 'partner_status_not_payable',
      partner_status: 'rejected',
    });
    expect(unattributedOrderEligibility([held({ raw: {} })])).toEqual({
      eligible: false,
      reason: 'partner_status_not_payable',
    });
  });

  it('given no usable offer id > then it is not matched', () => {
    expect(unattributedOrderEligibility([held({ offer_id: null })])).toEqual({
      eligible: false,
      reason: 'no_offer',
      partner_status: 'approved',
    });
  });

  it('given an order already paid, waiting for an FX rate, or held for a second reason > then it is not matched', () => {
    for (const paid of [
      { add_point: true },
      { legacy_point_payout_key: 'key' },
      { legacy_point_reconciled_at: new Date('2026-08-01T00:00:00.000Z') },
      { quest_payout_key: 'key' },
      { referral_bonus_payout_key: 'key' },
    ]) {
      expect(unattributedOrderEligibility([held(paid)])).toEqual({
        eligible: false,
        reason: 'already_paid',
      });
    }
    expect(
      unattributedOrderEligibility([
        held({ add_point: false, quest_payout_key: '' }),
      ]),
    ).toEqual(approved);
    expect(
      unattributedOrderEligibility([held({ ingest_fx_pending: true })]),
    ).toEqual({ eligible: false, reason: 'fx_pending' });
    expect(
      unattributedOrderEligibility([
        held({
          raw: {
            original_conversion_status: 'approved',
            original_flag_reason: 'predates_mint',
          },
        }),
      ]),
    ).toEqual({ eligible: false, reason: 'other_hold_recorded' });
  });

  it('given an amount or a name the integrity guard holds > then it is not matched', () => {
    for (const restored of [
      { payout: 10_000_001 },
      { offer_name: 'reward_conversion_quest' },
    ]) {
      expect(unattributedOrderEligibility([held(restored)])).toEqual({
        eligible: false,
        reason: 'integrity_hold',
        partner_status: 'approved',
      });
    }
    expect(
      unattributedOrderEligibility([held({ payout: 120.5, sale_amount: 900 })]),
    ).toEqual(approved);
  });
});

describe('matchClick (#3095 step 2b)', () => {
  it('given exactly one member who clicked this programme within two minutes > then that member is the match, with the signed gap and the members nearby', () => {
    expect(
      matchClick(CLICK, OFFER, [
        xtra(MEMBER_A, [-3600, 45]),
        xtra(MEMBER_B, [600]),
      ]),
    ).toEqual(matched(MEMBER_A, 45, 1, 1));
  });

  it('given a click exactly two minutes away > then it counts, and one second more does not', () => {
    expect(CLICK_MATCH_WINDOW_MS).toBe(120_000);
    expect(matchClick(CLICK, OFFER, [xtra(MEMBER_A, [-120])])).toEqual(
      matched(MEMBER_A, -120),
    );
    expect(matchClick(CLICK, OFFER, [xtra(MEMBER_A, [121])])).toEqual({
      outcome: 'no_click',
    });
  });

  it('given two members within the window > then it never picks one', () => {
    expect(
      matchClick(CLICK, OFFER, [xtra(MEMBER_A, [10]), xtra(MEMBER_B, [-30])]),
    ).toEqual({ outcome: 'ambiguous', members: 2 });
  });

  it('given the same member on two rows > then it is one match, at the closest click, the earlier one on a tie', () => {
    expect(
      matchClick(CLICK, OFFER, [
        xtra(MEMBER_A, [90]),
        xtra(MEMBER_A.toUpperCase(), [-20]),
      ]),
    ).toEqual(matched(MEMBER_A, -20));
    expect(matchClick(CLICK, OFFER, [xtra(MEMBER_A, [30, -30])])).toEqual(
      matched(MEMBER_A, -30),
    );
  });

  it('given no click, stored times as text, or unusable rows > then only usable clicks count', () => {
    expect(matchClick(CLICK, OFFER, [])).toEqual({ outcome: 'no_click' });
    expect(
      matchClick(CLICK, OFFER, [
        xtra(MEMBER_A, [], { click_date: [at(30).toISOString()] }),
      ]),
    ).toEqual(matched(MEMBER_A, 30));
    expect(
      matchClick(CLICK, OFFER, [
        xtra('not-a-member', [5]),
        xtra(MEMBER_B, [], { click_date: 'not a list' }),
        xtra(MEMBER_B, [], { click_date: ['not a date'] }),
      ]),
    ).toEqual({ outcome: 'no_click' });
  });

  it('given a click time that is not a real date > then it matches nothing and says why', () => {
    expect(
      matchClick(new Date('not a date'), OFFER, [xtra(MEMBER_A, [5])]),
    ).toEqual({ outcome: 'refused', reason: 'bad_click_time' });
  });

  it('given a click on another programme, or a click record that is not an Xtra click > then it never counts', () => {
    expect(
      matchClick(CLICK, OFFER, [
        xtra(MEMBER_A, [5], { offer_id: 4445 }),
        xtra(MEMBER_B, [5], { source: 'involve' }),
        xtra(MEMBER_C, [5], { source: 'optimise' }),
      ]),
    ).toEqual({ outcome: 'no_click' });
  });

  it('given other members near a match > then they are counted up to 15 minutes either side, never named', () => {
    expect(NEARBY_CLICK_WINDOW_MS).toBe(900_000);
    const match = matchClick(CLICK, OFFER, [
      xtra(MEMBER_A, [10]),
      xtra(MEMBER_B, [-900, 899]),
      xtra(MEMBER_C, [901]),
    ]);

    expect(match).toEqual(matched(MEMBER_A, 10, 1, 2));
    expect(JSON.stringify(match)).not.toContain(MEMBER_B);
  });
});

describe('the reads (#3108 review)', () => {
  it('the Xtra click read names the programme and the Xtra source, reaches 15 minutes past both ends, and asks for one row more than it takes', () => {
    expect(XTRA_CLICK_READ_LIMIT).toBe(2000);
    expect(xtraClickQuery(OFFER, [at(3600), CLICK])).toEqual({
      filter: {
        source: 'involve_xtra_click',
        offer_id: OFFER,
        click_date: { $elemMatch: { $gte: at(-900), $lte: at(4500) } },
      },
      projection: { _id: 0, user_id: 1, offer_id: 1, source: 1, click_date: 1 },
      limit: 2001,
    });
  });

  it('the order read asks for two rows, so a conversion id stored twice is seen, and only for the fields the fences and the evidence need', () => {
    expect(orderQuery('123456789')).toEqual({
      filter: { conversion_id: 123456789 },
      projection: {
        source: 1,
        conversion_status: 1,
        flag_reason: 1,
        user_id: 1,
        aff_sub1: 1,
        attribution_source: 1,
        offer_id: 1,
        offer_name: 1,
        payout: 1,
        sale_amount: 1,
        add_point: 1,
        ingest_fx_pending: 1,
        legacy_point_payout_key: 1,
        legacy_point_reconciled_at: 1,
        quest_payout_key: 1,
        referral_bonus_payout_key: 1,
        'raw.original_conversion_status': 1,
        'raw.original_flag_reason': 1,
        adv_sub1: 1,
        adv_sub2: 1,
        adv_sub3: 1,
        adv_sub4: 1,
        adv_sub5: 1,
      },
      limit: 2,
    });
  });

  it('the clock-check read is one member on one programme, any Involve source, a day either side', () => {
    const query = memberClickQuery(
      { user_id: MEMBER_A, offer_id: 4445 },
      CLICK,
    );
    const { user_id, ...filter } = query.filter;

    expect(user_id).toBeInstanceOf(Types.ObjectId);
    expect(String(user_id)).toBe(MEMBER_A);
    expect(filter).toEqual({
      offer_id: 4445,
      source: { $in: ['involve', 'involve_xtra_click', null] },
      click_date: { $elemMatch: { $gte: at(-86_400), $lte: at(86_400) } },
    });
    expect(query.projection).toEqual({
      _id: 0,
      user_id: 1,
      offer_id: 1,
      source: 1,
      click_date: 1,
    });
    expect(query.limit).toBe(50);
  });
});

describe('the clock check (#3108 review)', () => {
  /** A distinct member id per number. */
  const memberNo = (value: number) => value.toString(16).padStart(24, '0');
  /** A tagged order's reading with this gap at zero and no shift that agrees. */
  const reading = (member: string, gapMs: number) => ({
    user_id: member,
    gaps_ms: new Map<number, number | null>([[0, gapMs]]),
  });
  const tagged = (overrides: Record<string, unknown> = {}) => ({
    source: 'involve',
    conversion_status: 'approved',
    user_id: MEMBER_A.toUpperCase(),
    offer_id: 4445,
    ...overrides,
  });

  it('given an order the partner tagged with one Involve member > then it checks the clock, and nothing else does', () => {
    expect(calibrationOrderOf([tagged()])).toEqual({
      user_id: MEMBER_A,
      offer_id: 4445,
    });
    expect(
      calibrationOrderOf([
        tagged({
          user_id: undefined,
          aff_sub1: `user_id:${MEMBER_B}`,
          source: null,
        }),
      ]),
    ).toEqual({ user_id: MEMBER_B, offer_id: 4445 });
    for (const rows of [
      [],
      [tagged(), tagged()],
      [tagged({ source: 'optimise' })],
      [tagged({ conversion_status: 'quarantined' })],
      [tagged({ attribution_source: 'member_claim' })],
      [tagged({ user_id: 'guest' })],
      [tagged({ offer_id: null })],
    ]) {
      expect(calibrationOrderOf(rows)).toBeNull();
    }
  });

  it('given the member click records > then the nearest one on that programme gives the signed gap, a day either side at most', () => {
    const order = { user_id: MEMBER_A, offer_id: 4445 };
    const mine = (
      seconds: number[],
      overrides: Record<string, unknown> = {},
    ) => ({
      user_id: MEMBER_A,
      offer_id: 4445,
      source: 'involve',
      click_date: seconds.map((value) => at(value)),
      ...overrides,
    });

    expect(
      nearestClickGap(CLICK, order, [
        mine([-3, 40]),
        mine([0], { user_id: MEMBER_B }),
        mine([0], { offer_id: 5031 }),
        mine([0], { source: 'optimise' }),
      ]),
    ).toBe(-3000);
    expect(
      nearestClickGap(CLICK, order, [
        mine([5], { source: undefined }),
        mine([-5], { source: 'involve_xtra_click' }),
      ]),
    ).toBe(-5000);
    expect(nearestClickGap(CLICK, order, [mine([86_400])])).toBe(86_400_000);
    expect(nearestClickGap(CLICK, order, [mine([86_401])])).toBeNull();
    expect(
      nearestClickGap(new Date('not a date'), order, [mine([0])]),
    ).toBeNull();
  });

  it('given at least five tagged orders within ten seconds from five different members and a median within ten seconds > then the report is calibrated', () => {
    expect(CALIBRATION_MIN_MEMBERS).toBe(5);
    expect(
      calibrateClock(7, [
        reading(memberNo(1), 7_200_000),
        reading(memberNo(2), -2000),
        reading(memberNo(3), 4000),
        reading(memberNo(4), 0),
        reading(memberNo(5), -1000),
        reading(memberNo(6), 3000),
      ]),
    ).toEqual({
      tagged_orders: 7,
      with_click_record: 6,
      within_10_seconds: 5,
      members_within_10_seconds: 5,
      median_gap_seconds: 1.5,
      p10_gap_seconds: -2,
      p90_gap_seconds: 7200,
      calibrated: true,
    });
    expect(
      calibrateClock(
        5,
        [10_000, -10_000, 10_000, -10_000, 10_000].map((gap, index) =>
          reading(memberNo(index + 1), gap),
        ),
      ),
    ).toMatchObject({
      within_10_seconds: 5,
      members_within_10_seconds: 5,
      median_gap_seconds: 10,
      calibrated: true,
    });
  });

  it('given a wrong offset > then the median shows it and the report is not calibrated', () => {
    expect(
      calibrateClock(
        5,
        [3_598_000, 3_600_000, 3_601_000, 3_602_000, 3_605_000].map(
          (gap, index) => reading(memberNo(index + 1), gap),
        ),
      ),
    ).toEqual({
      tagged_orders: 5,
      with_click_record: 5,
      within_10_seconds: 0,
      members_within_10_seconds: 0,
      median_gap_seconds: 3601,
      p10_gap_seconds: 3598,
      p90_gap_seconds: 3605,
      calibrated: false,
      reason: 'members_below_minimum',
      detail:
        "Member ids are printed only when at least 5 tagged orders from different members are within 10 seconds of our click record, the median gap is within 10 seconds either side, and no whole-hour shift (up to 14 hours) of the partner's click times agrees with as many members. This report has 0 members within 10 seconds (0 of 5 tagged orders) and a median gap of 3601 seconds. Check the click time offset, or add the tagged orders of the same report window.",
    });
  });

  it('given fewer than five tagged orders within ten seconds > then it is not calibrated, even with a small median', () => {
    expect(
      calibrateClock(
        4,
        [-1000, 0, 1000, 2000].map((gap, index) =>
          reading(memberNo(index + 1), gap),
        ),
      ),
    ).toMatchObject({
      within_10_seconds: 4,
      members_within_10_seconds: 4,
      median_gap_seconds: 0.5,
      calibrated: false,
      reason: 'members_below_minimum',
    });
    expect(
      calibrateClock(
        5,
        [10_001, 10_001, 10_001, 10_001, 10_001].map((gap, index) =>
          reading(memberNo(index + 1), gap),
        ),
      ),
    ).toMatchObject({
      within_10_seconds: 0,
      members_within_10_seconds: 0,
      calibrated: false,
    });
  });

  it('given five tagged orders within ten seconds but most far off > then the median keeps it uncalibrated', () => {
    expect(
      calibrateClock(
        11,
        [
          0, 0, 0, 0, 0, 5_000_000, 5_000_000, 5_000_000, 5_000_000, 5_000_000,
          5_000_000,
        ].map((gap, index) => reading(memberNo(index + 1), gap)),
      ),
    ).toMatchObject({
      within_10_seconds: 5,
      members_within_10_seconds: 5,
      median_gap_seconds: 5000,
      calibrated: false,
      reason: 'median_gap_too_large',
    });
  });

  it('given no tagged order with a click record > then it is not calibrated and says so', () => {
    expect(calibrateClock(0, [])).toEqual({
      tagged_orders: 0,
      with_click_record: 0,
      within_10_seconds: 0,
      members_within_10_seconds: 0,
      median_gap_seconds: null,
      p10_gap_seconds: null,
      p90_gap_seconds: null,
      calibrated: false,
      reason: 'members_below_minimum',
      detail:
        "Member ids are printed only when at least 5 tagged orders from different members are within 10 seconds of our click record, the median gap is within 10 seconds either side, and no whole-hour shift (up to 14 hours) of the partner's click times agrees with as many members. This report has 0 members within 10 seconds (0 of 0 tagged orders) and a median gap of none. Check the click time offset, or add the tagged orders of the same report window.",
    });
  });
});
