import {
  canAdvanceMemberConversionStatus,
  canAdvanceNetworkConversionStatus,
  confirmedConversionStatusMongoMatch,
  confirmedConversionStatusMongoMatchUserScoped,
  isGoGoCashFundedPayout,
  isPartnerPaidConversion,
  isRejectedNetworkConversionStatus,
  mapMemberConversionStatus,
  mapMemberConversionStatusForRow,
  memberStatusKey,
  memberStatusRank,
  normalizeNetworkConversionStatus,
} from './member-conversion-status';

describe('normalizeNetworkConversionStatus', () => {
  it('trims and lowercases without folding paid', () => {
    expect(normalizeNetworkConversionStatus('  PAID  ')).toBe('paid');
    expect(normalizeNetworkConversionStatus('Approved')).toBe('approved');
  });

  it('given nullish > then returns empty string', () => {
    expect(normalizeNetworkConversionStatus(undefined)).toBe('');
    expect(normalizeNetworkConversionStatus(null)).toBe('');
  });
});

describe('mapMemberConversionStatus (#3107 D1)', () => {
  it.each([
    ['paid', 'Confirmed'],
    ['PAID', 'Confirmed'],
    ['approved', 'Pending'],
    ['pending', 'Pending'],
    ['processing', 'Pending'],
    ['yet_to_consume', 'Pending'],
    ['', 'Pending'],
    ['rejected', 'Rejected'],
    ['reversed', 'Rejected'],
    ['cancelled', 'Rejected'],
    ['declined', 'Rejected'],
    ['failed', 'Rejected'],
  ] as const)('maps %p → %p', (network, member) => {
    expect(mapMemberConversionStatus(network)).toBe(member);
  });

  it('maps quarantined + partner-approved original → Pending (#3095)', () => {
    expect(mapMemberConversionStatus('quarantined', 'approved')).toBe(
      'Pending',
    );
    expect(mapMemberConversionStatus('quarantined', 'paid')).toBe('Pending');
    expect(mapMemberConversionStatus('quarantined', 'pending')).toBe('Pending');
  });

  it('maps quarantined + partner-rejected original → Rejected', () => {
    expect(mapMemberConversionStatus('quarantined', 'rejected')).toBe(
      'Rejected',
    );
    expect(mapMemberConversionStatus('quarantined', 'reversed')).toBe(
      'Rejected',
    );
  });
});

describe('isPartnerPaidConversion (legacy folded raw.status)', () => {
  it('treats stored paid as paid', () => {
    expect(isPartnerPaidConversion({ conversion_status: 'paid' })).toBe(true);
  });

  it('treats approved + raw.status=paid as paid (pre-#3107 fold)', () => {
    expect(
      isPartnerPaidConversion({
        conversion_status: 'approved',
        raw: { status: 'paid', source: 'involve_postback' },
      }),
    ).toBe(true);
  });

  it('does not treat bare approved as paid', () => {
    expect(
      isPartnerPaidConversion({
        conversion_status: 'approved',
        raw: { status: 'approved' },
      }),
    ).toBe(false);
    expect(isPartnerPaidConversion({ conversion_status: 'approved' })).toBe(
      false,
    );
  });

  it('mapMemberConversionStatusForRow upgrades folded paid to Confirmed', () => {
    expect(
      mapMemberConversionStatusForRow({
        conversion_status: 'approved',
        raw: { status: 'paid' },
      }),
    ).toBe('Confirmed');
  });
});

describe('forward-only ladder (#3107 / C1)', () => {
  it('allows Pending → Confirmed / Rejected and same-status updates', () => {
    expect(canAdvanceMemberConversionStatus('Pending', 'Confirmed')).toBe(true);
    expect(canAdvanceMemberConversionStatus('Pending', 'Rejected')).toBe(true);
    expect(canAdvanceMemberConversionStatus('Pending', 'Pending')).toBe(true);
    expect(canAdvanceMemberConversionStatus('Confirmed', 'Confirmed')).toBe(
      true,
    );
    expect(canAdvanceMemberConversionStatus(undefined, 'Pending')).toBe(true);
  });

  it('never moves Confirmed / Rejected back to Pending', () => {
    expect(canAdvanceMemberConversionStatus('Confirmed', 'Pending')).toBe(
      false,
    );
    expect(canAdvanceMemberConversionStatus('Rejected', 'Pending')).toBe(false);
  });

  it('never flips one terminal into the other', () => {
    expect(canAdvanceMemberConversionStatus('Confirmed', 'Rejected')).toBe(
      false,
    );
    expect(canAdvanceMemberConversionStatus('Rejected', 'Confirmed')).toBe(
      false,
    );
  });

  it('blocks a late pending notice after approved when approved was already Confirmed via raw paid', () => {
    expect(
      canAdvanceNetworkConversionStatus('approved', 'pending', {
        fromRaw: { status: 'paid' },
      }),
    ).toBe(false);
  });

  it('allows pending → approved (both Pending on the member ladder)', () => {
    expect(canAdvanceNetworkConversionStatus('pending', 'approved')).toBe(true);
  });

  it('allows approved → paid (Pending → Confirmed)', () => {
    expect(canAdvanceNetworkConversionStatus('approved', 'paid')).toBe(true);
  });

  it('ranks terminals above Pending', () => {
    expect(memberStatusRank('Pending')).toBe(0);
    expect(memberStatusRank('Confirmed')).toBe(1);
    expect(memberStatusRank('Rejected')).toBe(1);
    expect(memberStatusKey('Confirmed')).toBe('confirmed');
  });
});

describe('confirmedConversionStatusMongoMatch (withdrawable = Confirmed)', () => {
  it('matches paid and legacy approved+raw.paid only', () => {
    const match = confirmedConversionStatusMongoMatch();
    expect(match.$or).toEqual(
      expect.arrayContaining([
        { conversion_status: 'paid' },
        { conversion_status: 'approved', 'raw.status': 'paid' },
      ]),
    );
  });

  it('user-scoped matcher is case-tolerant on paid', () => {
    const match = confirmedConversionStatusMongoMatchUserScoped();
    const paidBranch = match.$or.find(
      (branch) =>
        branch.conversion_status instanceof RegExp &&
        !('raw.status' in branch) &&
        !('raw.conversion_status' in branch),
    );
    expect(paidBranch).toBeDefined();
    const paidStatus = paidBranch!.conversion_status as RegExp;
    expect(paidStatus).toBeInstanceOf(RegExp);
    expect(paidStatus.test('PAID')).toBe(true);
    expect(paidStatus.test('approved')).toBe(false);
  });

  it('isRejectedNetworkConversionStatus covers partner endings', () => {
    expect(isRejectedNetworkConversionStatus('reversed')).toBe(true);
    expect(isRejectedNetworkConversionStatus('approved')).toBe(false);
  });
});

/**
 * #3361 follow-up — rewards GoGoCash pays itself (admin rewards, quest prizes)
 * have no partner to pay GGC. Their writers store `approved` plus the
 * server-only `quest_synthetic_reward` marker, and nothing ever moves them to
 * `paid`, so they are settled once approved: Confirmed and withdrawable. Only
 * the marker settles; the reserved offer name alone does not.
 */
describe('GoGoCash-funded rewards are Confirmed once approved', () => {
  const markedReward = {
    conversion_status: 'approved',
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
  };

  // Runs on origin/main too (the mapper existed): RED there, Pending vs Confirmed.
  it('shows an approved admin reward / quest prize as Confirmed', () => {
    expect(mapMemberConversionStatusForRow(markedReward)).toBe('Confirmed');
  });

  it('settles a marked reward whatever the status spelling', () => {
    expect(isGoGoCashFundedPayout(markedReward)).toBe(true);
    expect(
      isGoGoCashFundedPayout({
        ...markedReward,
        conversion_status: ' Approved ',
      }),
    ).toBe(true);
  });

  it('does not settle the reserved quest name without the marker (forged or unreconciled legacy row)', () => {
    const nameOnly = {
      conversion_status: 'approved',
      offer_name: 'reward_conversion_quest',
    };
    expect(isGoGoCashFundedPayout(nameOnly)).toBe(false);
    expect(mapMemberConversionStatusForRow(nameOnly)).toBe('Pending');
  });

  it("does not settle an approved referral bonus (minted before GGC is paid for the friend's purchase)", () => {
    const bonus = {
      conversion_status: 'approved',
      offer_name: 'referral_bonus_conversion',
    };
    expect(isGoGoCashFundedPayout(bonus)).toBe(false);
    expect(mapMemberConversionStatusForRow(bonus)).toBe('Pending');
  });

  it('keeps a partner purchase the partner has not paid yet as Pending', () => {
    const purchase = { conversion_status: 'approved', offer_name: 'Shopee' };
    expect(isGoGoCashFundedPayout(purchase)).toBe(false);
    expect(mapMemberConversionStatusForRow(purchase)).toBe('Pending');
  });

  it('never settles a marked reward that is rejected, pending or quarantined', () => {
    for (const conversion_status of [
      'rejected',
      'pending',
      'quarantined',
      '',
    ]) {
      const row = { ...markedReward, conversion_status };
      expect(isGoGoCashFundedPayout(row)).toBe(false);
      expect(mapMemberConversionStatusForRow(row)).not.toBe('Confirmed');
    }
  });

  it('does not settle an "Extra cashback" row (no marker)', () => {
    const row = { conversion_status: 'approved', offer_name: 'Extra cashback' };
    expect(isGoGoCashFundedPayout(row)).toBe(false);
    expect(mapMemberConversionStatusForRow(row)).toBe('Pending');
  });

  it('exact Mongo match: partner-paid, legacy folded paid, and marked approved rewards only', () => {
    expect(confirmedConversionStatusMongoMatch().$or).toEqual([
      { conversion_status: 'paid' },
      { conversion_status: 'approved', 'raw.status': 'paid' },
      { conversion_status: 'approved', 'raw.conversion_status': 'paid' },
      { conversion_status: 'approved', quest_synthetic_reward: true },
    ]);
  });

  it('user-scoped Mongo match: the reward clause needs the marker and an approved status', () => {
    const rewardClause =
      confirmedConversionStatusMongoMatchUserScoped().$or.find(
        (clause) => 'quest_synthetic_reward' in clause,
      ) as
        | { conversion_status: RegExp; quest_synthetic_reward: unknown }
        | undefined;
    expect(rewardClause).toBeDefined();
    expect(rewardClause!.quest_synthetic_reward).toBe(true);
    expect(rewardClause!.conversion_status.test('Approved')).toBe(true);
    for (const other of ['pending', 'rejected', 'quarantined', 'unapproved']) {
      expect(rewardClause!.conversion_status.test(other)).toBe(false);
    }
  });
});
