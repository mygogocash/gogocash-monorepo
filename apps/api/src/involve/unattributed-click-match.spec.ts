import {
  CLICK_MATCH_WINDOW_MS,
  matchClick,
  parseClickReport,
  unattributedOrderEligibility,
} from './unattributed-click-match';

const MEMBER_A = 'a'.repeat(24);
const MEMBER_B = 'b'.repeat(24);
const CLICK = new Date('2026-07-28T06:03:12.000Z');
const at = (offsetSeconds: number) =>
  new Date(CLICK.getTime() + offsetSeconds * 1000);

describe('parseClickReport (#3095 step 2b)', () => {
  it('given a header in any order with extra columns > then it reads each order and its click time', () => {
    const report = parseClickReport(
      'Device,Click_Time,Conversion_ID\r\niOS,2026-07-28T14:03:12+08:00,123456789\n\nAndroid,2026-07-28T06:05:00Z,987654321\n',
    );

    expect(report.refused).toEqual([]);
    expect(report.rows).toEqual([
      { conversion_id: '123456789', click_at: CLICK },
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

  it('given a held untagged Involve order the partner approved or left pending > then it can be matched', () => {
    expect(unattributedOrderEligibility([held()])).toEqual({
      eligible: true,
      offer_id: 5031,
      partner_status: 'approved',
    });
    expect(
      unattributedOrderEligibility([
        held({
          source: undefined,
          raw: { original_conversion_status: 'pending' },
        }),
      ]),
    ).toEqual({ eligible: true, offer_id: 5031, partner_status: 'pending' });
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
});

describe('matchClick (#3095 step 2b)', () => {
  it('given exactly one member who clicked this shop within two minutes > then that member is the match', () => {
    expect(
      matchClick(CLICK, [
        { user_id: MEMBER_A, click_date: [at(-3600), at(45)] },
        { user_id: MEMBER_B, click_date: [at(600)] },
      ]),
    ).toEqual({ outcome: 'matched', user_id: MEMBER_A, seconds_apart: 45 });
  });

  it('given a click exactly two minutes away > then it counts, and one second more does not', () => {
    expect(CLICK_MATCH_WINDOW_MS).toBe(120_000);
    expect(
      matchClick(CLICK, [{ user_id: MEMBER_A, click_date: [at(-120)] }]),
    ).toEqual({ outcome: 'matched', user_id: MEMBER_A, seconds_apart: 120 });
    expect(
      matchClick(CLICK, [{ user_id: MEMBER_A, click_date: [at(121)] }]),
    ).toEqual({ outcome: 'no_click' });
  });

  it('given two members within the window > then it never picks one', () => {
    expect(
      matchClick(CLICK, [
        { user_id: MEMBER_A, click_date: [at(10)] },
        { user_id: MEMBER_B, click_date: [at(-30)] },
      ]),
    ).toEqual({ outcome: 'ambiguous', members: 2 });
  });

  it('given the same member on two rows > then it is one match, at the closest click', () => {
    expect(
      matchClick(CLICK, [
        { user_id: MEMBER_A, click_date: [at(90)] },
        { user_id: MEMBER_A.toUpperCase(), click_date: [at(-20)] },
      ]),
    ).toEqual({ outcome: 'matched', user_id: MEMBER_A, seconds_apart: 20 });
  });

  it('given no click, stored times as text, or unusable rows > then only usable clicks count', () => {
    expect(matchClick(CLICK, [])).toEqual({ outcome: 'no_click' });
    expect(
      matchClick(CLICK, [
        { user_id: MEMBER_A, click_date: [at(30).toISOString()] },
      ]),
    ).toEqual({ outcome: 'matched', user_id: MEMBER_A, seconds_apart: 30 });
    expect(
      matchClick(CLICK, [
        { user_id: 'not-a-member', click_date: [at(5)] },
        { user_id: MEMBER_B, click_date: 'not a list' },
        { user_id: MEMBER_B, click_date: ['not a date'] },
      ]),
    ).toEqual({ outcome: 'no_click' });
  });
});
