import {
  friendHasVerifiedPhone,
  isReferralV2Enabled,
  referralV2AppliesToFriend,
} from './referral-v2';

describe('REFERRAL_V2_ENABLED (#2586)', () => {
  it('given the literal true > is on', () => {
    expect(isReferralV2Enabled('true')).toBe(true);
  });

  it.each([
    undefined,
    '',
    'false',
    'TRUE',
    'True',
    ' true',
    'true ',
    '1',
    'yes',
  ])('given %p > stays off', (raw) => {
    expect(isReferralV2Enabled(raw)).toBe(false);
  });

  it('reads the environment when no value is passed', () => {
    const previous = process.env.REFERRAL_V2_ENABLED;
    try {
      delete process.env.REFERRAL_V2_ENABLED;
      expect(isReferralV2Enabled()).toBe(false);
      process.env.REFERRAL_V2_ENABLED = 'true';
      expect(isReferralV2Enabled()).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.REFERRAL_V2_ENABLED;
      else process.env.REFERRAL_V2_ENABLED = previous;
    }
  });
});

describe('which friends the approved rules apply to (#2586 rule 5)', () => {
  const line = new Date('2026-10-01T00:00:00.000Z');

  it('given a friend who joined after the start line > applies', () => {
    expect(
      referralV2AppliesToFriend({
        enabled: true,
        startedAt: line,
        friendJoinedAt: new Date('2026-10-02T00:00:00.000Z'),
      }),
    ).toBe(true);
  });

  it('given a friend who joined exactly on the line > applies', () => {
    expect(
      referralV2AppliesToFriend({
        enabled: true,
        startedAt: line,
        friendJoinedAt: new Date(line.getTime()),
      }),
    ).toBe(true);
  });

  it('given a friend already in flight when the switch went on > keeps the old rules', () => {
    expect(
      referralV2AppliesToFriend({
        enabled: true,
        startedAt: line,
        friendJoinedAt: new Date(line.getTime() - 1),
      }),
    ).toBe(false);
  });

  it('given the switch is off > keeps the old rules even for a new friend', () => {
    expect(
      referralV2AppliesToFriend({
        enabled: false,
        startedAt: line,
        friendJoinedAt: new Date('2026-10-02T00:00:00.000Z'),
      }),
    ).toBe(false);
  });

  it.each([
    ['no start line', null, new Date('2026-10-02T00:00:00.000Z')],
    ['an unreadable start line', new Date('nope'), new Date()],
    ['no join date', line, null],
    ['an unreadable join date', line, new Date('nope')],
  ])('given %s > keeps the old rules', (_label, startedAt, friendJoinedAt) => {
    expect(
      referralV2AppliesToFriend({
        enabled: true,
        startedAt: startedAt as Date | null,
        friendJoinedAt: friendJoinedAt as Date | null,
      }),
    ).toBe(false);
  });
});

describe('verified phone (#2586 rule 7)', () => {
  it('given a Firebase-verified number > counts', () => {
    expect(
      friendHasVerifiedPhone({ verified_phone_e164: '+66812345678' }),
    ).toBe(true);
  });

  it.each([
    ['no user', null],
    ['no field', {}],
    ['a blank number', { verified_phone_e164: '  ' }],
    ['a non-string', { verified_phone_e164: 66812345678 }],
    ['only an unverified mobile', { mobile: '+66812345678' }],
  ])('given %s > does not count', (_label, friend) => {
    expect(friendHasVerifiedPhone(friend as never)).toBe(false);
  });
});
