import {
  REFERRAL_REWARD_DEFAULTS,
  applyInviterCap,
  resolveInviterRewardSettings,
  validateBonusPeriodPatch,
  validateInviterRewardPatch,
  validateInviterRewardSettings,
} from './referral-reward-settings';

/**
 * The three numbers behind the inviter's reward, now that an operator sets
 * them: the rate, the ceiling on one payout, and how many of a friend's
 * conversions pay at all.
 *
 * MONEY (R0). Every default here is the value a fresh environment starts
 * with, so a wrong one does not misbehave loudly — it quietly pays the wrong
 * amount from the first conversion onwards.
 *
 * The cap is the one with a trap. The owner's screen prints a plain `0`, so
 * nothing on it says which way a zero reads. Read as a literal ceiling it caps
 * every payout at nothing and the shipped default pays inviters zero; read as
 * "no ceiling" the default behaves exactly like today. It has to be the
 * second, and it has to be pinned here rather than left to whoever reads the
 * field next.
 */

describe('inviter reward settings > the defaults a fresh install runs on', () => {
  it('keeps paying what the engine pays today', () => {
    expect(REFERRAL_REWARD_DEFAULTS).toEqual({
      inviter_reward_percent: 15,
      inviter_max_cap: 0,
      inviter_max_conversions: 10,
      friend_purchase_window_days: 90,
      // Off until an operator turns it on: new sign-ups do not qualify (#3101).
      referral_bonus_enabled: false,
      referral_bonus_paused: false,
      // No line until the programme is first switched on, so a fresh install
      // gates nothing — the behaviour that shipped before the line existed.
      inviter_bonus_started_at: null,
      // No period running, so the ordinary per-friend limit applies.
      bonus_period_starts_at: null,
      bonus_period_ends_at: null,
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });
  });

  it('treats the default cap as no ceiling, never as a ceiling of nothing', () => {
    expect(applyInviterCap(21, REFERRAL_REWARD_DEFAULTS.inviter_max_cap)).toBe(
      21,
    );
  });
});

describe('inviter reward settings > the cap', () => {
  it('trims a payout down to the ceiling', () => {
    expect(applyInviterCap(180, 100)).toBe(100);
  });

  it('leaves a payout under the ceiling alone', () => {
    expect(applyInviterCap(42, 100)).toBe(42);
  });

  it('lets a payout exactly on the ceiling through', () => {
    expect(applyInviterCap(100, 100)).toBe(100);
  });

  it('treats zero as no ceiling', () => {
    expect(applyInviterCap(9999, 0)).toBe(9999);
  });

  it('treats a missing cap as no ceiling', () => {
    expect(applyInviterCap(9999, undefined)).toBe(9999);
    expect(applyInviterCap(9999, null)).toBe(9999);
  });

  it('refuses to invent money when the cap is nonsense', () => {
    // A NaN cap must not become Infinity and must not become zero.
    expect(applyInviterCap(50, Number.NaN)).toBe(50);
  });

  it('never returns more than it was given', () => {
    expect(applyInviterCap(50, 500)).toBe(50);
  });
});

describe('inviter reward settings > what an operator may save', () => {
  const ok = {
    inviter_reward_percent: 15,
    inviter_max_cap: 0,
    inviter_max_conversions: 10,
    friend_purchase_window_days: 90,
    referral_bonus_paused: false,
  };

  it('accepts the shipped values', () => {
    expect(validateInviterRewardSettings(ok)).toEqual([]);
  });

  it('accepts a real cap', () => {
    expect(
      validateInviterRewardSettings({ ...ok, inviter_max_cap: 200 }),
    ).toEqual([]);
  });

  it('refuses a rate over 100', () => {
    const errors = validateInviterRewardSettings({
      ...ok,
      inviter_reward_percent: 120,
    });
    expect(errors[0].field).toBe('inviter_reward_percent');
  });

  it('refuses a rate of zero — it would advertise a bonus nobody earns', () => {
    const errors = validateInviterRewardSettings({
      ...ok,
      inviter_reward_percent: 0,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].reason).toMatch(/nobody earns|greater than 0/i);
  });

  it('refuses a negative cap', () => {
    const errors = validateInviterRewardSettings({
      ...ok,
      inviter_max_cap: -1,
    });
    expect(errors[0].field).toBe('inviter_max_cap');
  });

  it('refuses zero conversions — the reward would never pay', () => {
    const errors = validateInviterRewardSettings({
      ...ok,
      inviter_max_conversions: 0,
    });
    expect(errors[0].field).toBe('inviter_max_conversions');
  });

  it('refuses a fractional number of conversions', () => {
    const errors = validateInviterRewardSettings({
      ...ok,
      inviter_max_conversions: 2.5,
    });
    expect(errors[0].field).toBe('inviter_max_conversions');
  });

  it('refuses text where a number belongs', () => {
    const errors = validateInviterRewardSettings({
      ...ok,
      inviter_reward_percent: '15' as never,
    });
    expect(errors[0].field).toBe('inviter_reward_percent');
  });

  it('reports every bad field, not just the first', () => {
    const errors = validateInviterRewardSettings({
      inviter_reward_percent: 0,
      inviter_max_cap: -5,
      inviter_max_conversions: 0,
      friend_purchase_window_days: 0,
    });
    expect(errors.map((e) => e.field).sort()).toEqual([
      'friend_purchase_window_days',
      'inviter_max_cap',
      'inviter_max_conversions',
      'inviter_reward_percent',
    ]);
  });
});

describe('inviter reward settings > reading a stored record', () => {
  it('takes the operator values when they are there', () => {
    expect(
      resolveInviterRewardSettings({
        inviter_reward_percent: 12,
        inviter_max_cap: 250,
        inviter_max_conversions: 5,
      }),
    ).toEqual({
      inviter_reward_percent: 12,
      inviter_max_cap: 250,
      inviter_max_conversions: 5,
      friend_purchase_window_days: 90,
      referral_bonus_enabled: false,
      referral_bonus_paused: false,
      inviter_bonus_started_at: null,
      bonus_period_starts_at: null,
      bonus_period_ends_at: null,
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });
  });

  it('falls back per field, so a half-filled record still runs', () => {
    expect(resolveInviterRewardSettings({ inviter_max_cap: 250 })).toEqual({
      inviter_reward_percent: 15,
      inviter_max_cap: 250,
      inviter_max_conversions: 10,
      friend_purchase_window_days: 90,
      referral_bonus_enabled: false,
      referral_bonus_paused: false,
      inviter_bonus_started_at: null,
      bonus_period_starts_at: null,
      bonus_period_ends_at: null,
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });
  });

  it('falls back on an empty or missing record', () => {
    expect(resolveInviterRewardSettings({})).toEqual(REFERRAL_REWARD_DEFAULTS);
    expect(resolveInviterRewardSettings(null)).toEqual(
      REFERRAL_REWARD_DEFAULTS,
    );
  });

  it('ignores a stored value that would fail validation today', () => {
    /*
     * Rules tighten, and a row saved under an older one must not keep running.
     * A rate above 100 would pay out more than the fee it comes from.
     */
    expect(
      resolveInviterRewardSettings({
        inviter_reward_percent: 150,
        inviter_max_conversions: -3,
      }),
    ).toEqual(REFERRAL_REWARD_DEFAULTS);
  });

  /*
   * A rate of zero is a real answer, not a broken one: it is how an environment
   * switches the bonus off from the fee row, and it predates this record. Read
   * as invalid it falls back to the shipped 15% — so deploying this would start
   * paying a bonus somebody had deliberately stopped. An operator still cannot
   * TYPE a zero; validateInviterRewardSettings keeps refusing that, because
   * there a zero is far more likely to be a slip than a decision.
   */
  it('keeps a rate of zero, rather than resurrecting the bonus at the default', () => {
    expect(
      resolveInviterRewardSettings({ inviter_reward_percent: 0 }),
    ).toMatchObject({ inviter_reward_percent: 0 });
  });

  it('still falls back on a negative rate, which is nobody decision', () => {
    expect(
      resolveInviterRewardSettings({ inviter_reward_percent: -5 }),
    ).toMatchObject({
      inviter_reward_percent: REFERRAL_REWARD_DEFAULTS.inviter_reward_percent,
    });
  });
});

/**
 * The friend's purchase window (#2598).
 *
 * Stated to customers on the referral screen — "They have 90 days from signing
 * up to shop" — so it reads as policy an operator sets, yet it was code-only.
 */
describe('inviter reward settings > the friend purchase window', () => {
  it('defaults to the 90 days the customer copy already promises', () => {
    expect(REFERRAL_REWARD_DEFAULTS.friend_purchase_window_days).toBe(90);
  });

  it('accepts a whole number of days from 1 up', () => {
    expect(
      validateInviterRewardPatch({ friend_purchase_window_days: 60 }),
    ).toEqual([]);
  });

  it.each([0, -1, 2.5])(
    'refuses %p, which no friend could ever satisfy',
    (days) => {
      expect(
        validateInviterRewardPatch({ friend_purchase_window_days: days }),
      ).toEqual([
        expect.objectContaining({ field: 'friend_purchase_window_days' }),
      ]);
    },
  );

  it('falls back to 90 when the stored value is junk', () => {
    expect(
      resolveInviterRewardSettings({
        friend_purchase_window_days: 'soon' as never,
      }),
    ).toMatchObject({ friend_purchase_window_days: 90 });
  });
});

/**
 * The admin Referral bonus switch (#3101).
 *
 * It decides whether a friend who signs up NOW earns their inviter a bonus,
 * and it is copied onto each account at sign-up. It replaced the
 * `REFERRAL_BONUS_ENABLED` environment variable, and keeps that variable's
 * opt-in rule: only the literal `true` is on, so a fresh database, a missing
 * field or a mistyped value never starts qualifying friends.
 */
describe('inviter reward settings > the Referral bonus switch for new sign-ups', () => {
  it('defaults to off', () => {
    expect(REFERRAL_REWARD_DEFAULTS.referral_bonus_enabled).toBe(false);
    expect(resolveInviterRewardSettings(null)).toMatchObject({
      referral_bonus_enabled: false,
    });
  });

  it('reads a stored on', () => {
    expect(
      resolveInviterRewardSettings({ referral_bonus_enabled: true }),
    ).toMatchObject({ referral_bonus_enabled: true });
  });

  it.each([undefined, null, false, 'true', 1])(
    'treats %p as off rather than guessing',
    (stored) => {
      expect(
        resolveInviterRewardSettings({
          referral_bonus_enabled: stored as never,
        }),
      ).toMatchObject({ referral_bonus_enabled: false });
    },
  );

  it('is independent of the emergency hold', () => {
    expect(
      resolveInviterRewardSettings({
        referral_bonus_enabled: true,
        referral_bonus_paused: true,
      }),
    ).toMatchObject({
      referral_bonus_enabled: true,
      referral_bonus_paused: true,
    });
  });
});

/**
 * The emergency hold (#2598, kept by #3101 as the "pay later" button).
 *
 * It holds every referral bonus payment without settling any of them, so
 * nothing owed is lost and the held payments go out once it is released. It
 * never changes who qualifies; that is the Referral bonus switch above.
 */
describe('inviter reward settings > the operator brake', () => {
  it('defaults to not paused, so introducing it changes no payout', () => {
    expect(REFERRAL_REWARD_DEFAULTS.referral_bonus_paused).toBe(false);
  });

  it('reads a stored pause', () => {
    expect(
      resolveInviterRewardSettings({ referral_bonus_paused: true }),
    ).toMatchObject({ referral_bonus_paused: true });
  });

  /*
   * Anything that is not exactly `true` leaves payouts running. The inverse of
   * the env var's idiom, and for the same reason: the unclear case must be the
   * one that does not change what is already happening.
   */
  it.each([undefined, null, 'true', 1])(
    'treats %p as not paused rather than guessing',
    (stored) => {
      expect(
        resolveInviterRewardSettings({
          referral_bonus_paused: stored as never,
        }),
      ).toMatchObject({ referral_bonus_paused: false });
    },
  );
});

describe('resolveInviterRewardSettings > the programme start line', () => {
  const LAUNCH = new Date('2026-10-01T00:00:00.000Z');

  it('given a stored start line > reports it', () => {
    expect(
      resolveInviterRewardSettings({ inviter_bonus_started_at: LAUNCH })
        .inviter_bonus_started_at,
    ).toEqual(LAUNCH);
  });

  it('given a start line stored as a string > reads it as a date', () => {
    expect(
      resolveInviterRewardSettings({
        inviter_bonus_started_at: LAUNCH.toISOString(),
      } as never).inviter_bonus_started_at,
    ).toEqual(LAUNCH);
  });

  it('given no stored start line > reports null, which leaves the gate off', () => {
    expect(
      resolveInviterRewardSettings({}).inviter_bonus_started_at,
    ).toBeNull();
  });

  it('given an unreadable start line > reports null rather than an unusable date', () => {
    expect(
      resolveInviterRewardSettings({
        inviter_bonus_started_at: 'whenever',
      } as never).inviter_bonus_started_at,
    ).toBeNull();
  });
});

describe('resolveInviterRewardSettings > the special bonus period', () => {
  const STARTS = new Date('2026-11-01T00:00:00.000Z');
  const ENDS = new Date('2026-11-30T23:59:59.999Z');

  it('given a stored period > reports both ends', () => {
    const out = resolveInviterRewardSettings({
      bonus_period_starts_at: STARTS,
      bonus_period_ends_at: ENDS,
    } as never);

    expect(out.bonus_period_starts_at).toEqual(STARTS);
    expect(out.bonus_period_ends_at).toEqual(ENDS);
  });

  it('given no period > reports nulls, so the ordinary per-friend limit applies', () => {
    const out = resolveInviterRewardSettings({});

    expect(out.bonus_period_starts_at).toBeNull();
    expect(out.bonus_period_ends_at).toBeNull();
  });

  it('given an unreadable end > reports null for it rather than an unusable date', () => {
    const out = resolveInviterRewardSettings({
      bonus_period_starts_at: STARTS,
      bonus_period_ends_at: 'the end of the month',
    } as never);

    expect(out.bonus_period_starts_at).toEqual(STARTS);
    expect(out.bonus_period_ends_at).toBeNull();
  });
});

describe("resolveInviterRewardSettings > the campaign's own numbers", () => {
  it('given a campaign with its own limits > reports both', () => {
    const out = resolveInviterRewardSettings({
      bonus_period_max_conversions: 25,
      bonus_period_max_cap: 200,
    } as never);

    expect(out.bonus_period_max_conversions).toBe(25);
    expect(out.bonus_period_max_cap).toBe(200);
  });

  it('given a campaign set to unlimited conversions > reports the zero that says so', () => {
    expect(
      resolveInviterRewardSettings({
        bonus_period_max_conversions: 0,
      } as never).bonus_period_max_conversions,
    ).toBe(0);
  });

  it('given a campaign that sets neither > reports nulls, so the everyday numbers apply inside it too', () => {
    const out = resolveInviterRewardSettings({});

    expect(out.bonus_period_max_conversions).toBeNull();
    expect(out.bonus_period_max_cap).toBeNull();
  });

  it('given nonsense in either field > reports null rather than a number nobody chose', () => {
    const out = resolveInviterRewardSettings({
      bonus_period_max_conversions: 'lots',
      bonus_period_max_cap: -5,
    } as never);

    expect(out.bonus_period_max_conversions).toBeNull();
    expect(out.bonus_period_max_cap).toBeNull();
  });
});

describe('validateBonusPeriodPatch', () => {
  const FROM = new Date('2026-11-01T00:00:00.000Z');
  const TO = new Date('2026-11-30T23:59:59.999Z');

  it('given both dates the right way round > accepts them', () => {
    expect(
      validateBonusPeriodPatch({
        bonus_period_starts_at: FROM,
        bonus_period_ends_at: TO,
      }),
    ).toEqual([]);
  });

  it('given no campaign at all > accepts it, because that is how one is switched off', () => {
    expect(validateBonusPeriodPatch({})).toEqual([]);
  });

  it.each([
    ['bonus_period_starts_at', { bonus_period_starts_at: FROM }],
    ['bonus_period_ends_at', { bonus_period_ends_at: TO }],
  ])(
    'given only %s > refuses, because half a period would silently do nothing',
    (_f, patch) => {
      const errors = validateBonusPeriodPatch(patch as never);
      expect(errors).toHaveLength(1);
      expect(errors[0].reason).toMatch(/both/i);
    },
  );

  it('given an end before the start > refuses', () => {
    const errors = validateBonusPeriodPatch({
      bonus_period_starts_at: TO,
      bonus_period_ends_at: FROM,
    });
    expect(errors.map((e) => e.field)).toContain('bonus_period_ends_at');
  });

  it('given a campaign of a single day > accepts it', () => {
    expect(
      validateBonusPeriodPatch({
        bonus_period_starts_at: FROM,
        bonus_period_ends_at: FROM,
      }),
    ).toEqual([]);
  });

  it('given zero earned conversions > accepts it, because that is how unlimited is written', () => {
    expect(
      validateBonusPeriodPatch({
        bonus_period_starts_at: FROM,
        bonus_period_ends_at: TO,
        bonus_period_max_conversions: 0,
      }),
    ).toEqual([]);
  });

  it.each([-1, 2.5])('given %s earned conversions > refuses', (value) => {
    const errors = validateBonusPeriodPatch({
      bonus_period_starts_at: FROM,
      bonus_period_ends_at: TO,
      bonus_period_max_conversions: value,
    });
    expect(errors.map((e) => e.field)).toContain(
      'bonus_period_max_conversions',
    );
  });

  it('given a negative ceiling > refuses', () => {
    const errors = validateBonusPeriodPatch({
      bonus_period_starts_at: FROM,
      bonus_period_ends_at: TO,
      bonus_period_max_cap: -1,
    });
    expect(errors.map((e) => e.field)).toContain('bonus_period_max_cap');
  });

  it('given a ceiling tighter than the everyday one > accepts it, which is the owner call of 2026-09-21', () => {
    expect(
      validateBonusPeriodPatch({
        bonus_period_starts_at: FROM,
        bonus_period_ends_at: TO,
        bonus_period_max_cap: 5,
      }),
    ).toEqual([]);
  });
});
