import {
  CLIENT_REPORTABLE_REFERRAL_STEPS,
  REFERRAL_VISIT_STEPS,
  isClientReportableReferralStep,
  isReferralVisitStep,
  recordReferralVisitStep,
  referralVisitFurthestStep,
} from './referral-visit';

const VIEW_ID = 'c:abc123def456';
const NOW = new Date('2026-09-15T04:00:00.000Z'); // 11:00 in Bangkok
const MS_DAY = 86_400_000;

function models(before: { steps_reached?: string[] } | null = null) {
  return {
    visitModel: { findOneAndUpdate: jest.fn().mockResolvedValue(before) },
    funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
  };
}

function baseInput() {
  return {
    consentGranted: false,
    device: 'iphone' as const,
    linkShape: 'ref' as const,
    now: NOW,
    referralCode: 'K7M2QX',
    step: 'link_opened' as const,
    viewId: VIEW_ID,
  };
}

describe('referral visit steps', () => {
  it('given the vocabulary > then it runs landing to signup in order', () => {
    expect(REFERRAL_VISIT_STEPS).toEqual([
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

  it('given steps in any order > then the furthest one is the dead spot', () => {
    expect(referralVisitFurthestStep(['consent_shown', 'link_opened'])).toBe(
      'consent_shown',
    );
    expect(
      referralVisitFurthestStep([
        'signup_started',
        'link_opened',
        'consent_accepted',
      ]),
    ).toBe('signup_started');
  });

  /*
   * Declining then accepting is a real path: a friend closes the box, thinks,
   * and ticks it. They ended up accepting, so accepting has to outrank the
   * refusal or the funnel would file a converted friend as a refusal forever.
   */
  it('given a decline followed by an accept > then the accept is the furthest', () => {
    expect(
      referralVisitFurthestStep(['consent_declined', 'consent_accepted']),
    ).toBe('consent_accepted');
  });

  it('given nothing or junk > then there is no furthest step', () => {
    expect(referralVisitFurthestStep([])).toBeNull();
    expect(referralVisitFurthestStep(['nonsense'])).toBeNull();
  });

  it('given an unknown value > then it is not a step', () => {
    expect(isReferralVisitStep('link_opened')).toBe(true);
    expect(isReferralVisitStep('made_up')).toBe(false);
    expect(isReferralVisitStep(null)).toBe(false);
  });
});

describe('client-reportable steps', () => {
  it('given the list > then it is only what a browser can honestly observe', () => {
    expect(CLIENT_REPORTABLE_REFERRAL_STEPS).toEqual([
      'consent_shown',
      'consent_declined',
      'consent_accepted',
      'signup_started',
    ]);
  });

  /*
   * The endpoint carrying these is public, so the allow-list IS the security
   * boundary. `signup_completed` is the one claim that must never be takeable
   * from a caller: it is the difference between a stranger and a member, and a
   * client able to assert it could manufacture members in the funnel who never
   * created an account.
   */
  it('given the two steps the server owns > then a client may not report them', () => {
    expect(isClientReportableReferralStep('signup_completed')).toBe(false);
    expect(isClientReportableReferralStep('inviter_shown')).toBe(false);
  });

  /*
   * `link_opened` belongs to the landing beacon, which decides `resolved` at the
   * same moment. Letting it in here would split one arrival across two writers.
   */
  it('given the landing step > then a client may not report it here either', () => {
    expect(isClientReportableReferralStep('link_opened')).toBe(false);
  });

  it('given a step a browser can see > then it is allowed', () => {
    expect(isClientReportableReferralStep('consent_declined')).toBe(true);
    expect(isClientReportableReferralStep('signup_started')).toBe(true);
  });

  it('given junk > then it is refused', () => {
    expect(isClientReportableReferralStep('made_up')).toBe(false);
    expect(isClientReportableReferralStep(null)).toBe(false);
  });
});

describe('recordReferralVisitStep', () => {
  it('given a landing > then the visit is written against the view id and code', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [filter] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ referral_code: 'K7M2QX', view_id: VIEW_ID });
  });

  it('given a landing > then the expiry is ninety days from THIS click', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.expires_at).toEqual(
      new Date(NOW.getTime() + 90 * MS_DAY),
    );
  });

  /*
   * The founder's rolling ninety days. A friend who comes back on day eighty is
   * still deciding; their trail must not vanish under them on day ninety.
   */
  it('given a second click much later > then the expiry moves forward again', async () => {
    const deps = models({ steps_reached: ['link_opened'] });
    const later = new Date(NOW.getTime() + 80 * MS_DAY);
    await recordReferralVisitStep(deps, { ...baseInput(), now: later });

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.expires_at).toEqual(
      new Date(later.getTime() + 90 * MS_DAY),
    );
  });

  it('given the device > then it is stored as the bucket it arrived as', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.device).toBe('iphone');
    expect(update.$addToSet).toEqual({ steps_reached: 'link_opened' });
  });

  /*
   * The founder's rule for a friend who has not ticked the box: device, dead
   * spot, and the refusal itself — and nothing else. No timed trail.
   */
  it('given no consent > then no timed trail is kept', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$push).toBeUndefined();
    expect(update.$set.consent_granted).toBe(false);
  });

  it('given consent > then the full timed trail is kept, capped', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, {
      ...baseInput(),
      consentGranted: true,
    });

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.consent_granted).toBe(true);
    expect(update.$push.trail.$each).toEqual([
      { at: NOW, step: 'link_opened' },
    ]);
    expect(update.$push.trail.$slice).toBeLessThan(0);
  });

  it('given a step reached for the first time > then the day tally counts it', async () => {
    const deps = models(null);
    await recordReferralVisitStep(deps, baseInput());

    const [filter, update] = deps.funnelModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      consent_granted: false,
      day: '2026-09-15',
      device: 'iphone',
      step: 'link_opened',
    });
    expect(update.$inc).toEqual({ count: 1 });
  });

  /*
   * The tally is the only thing that survives the ninety-day delete, so it has
   * to mean "people", not "requests". A friend who opens the same link five
   * times is one person who landed, not five.
   */
  it('given a step already reached > then the tally does not count them twice', async () => {
    const deps = models({ steps_reached: ['link_opened'] });
    await recordReferralVisitStep(deps, baseInput());

    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given a new step on a visit that exists > then the tally counts that step', async () => {
    const deps = models({ steps_reached: ['link_opened'] });
    await recordReferralVisitStep(deps, {
      ...baseInput(),
      step: 'consent_declined',
    });

    const [filter] = deps.funnelModel.updateOne.mock.calls[0];
    expect(filter.step).toBe('consent_declined');
  });

  /*
   * An old app build, or storage the browser refuses, means no view id. Losing
   * the person entirely would be worse than counting them, so they are counted
   * and simply cannot be threaded.
   */
  it('given no view id > then the day is still tallied and no visit is written', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, { ...baseInput(), viewId: null });

    expect(deps.visitModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(deps.funnelModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('given a step that is not in the vocabulary > then nothing at all is written', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, {
      ...baseInput(),
      step: 'made_up' as never,
    });

    expect(deps.visitModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given no referral code > then nothing at all is written', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, { ...baseInput(), referralCode: '  ' });

    expect(deps.visitModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  /*
   * Same contract as the link-open beacon: the friend is mid-landing and
   * nothing they can see depends on this. A lost row is always cheaper than an
   * error in front of someone deciding whether to sign up.
   */
  it('given the database fails > then it never throws', async () => {
    const deps = {
      funnelModel: {
        updateOne: jest.fn().mockRejectedValue(new Error('down')),
      },
      visitModel: {
        findOneAndUpdate: jest.fn().mockRejectedValue(new Error('down')),
      },
    };
    await expect(
      recordReferralVisitStep(deps, baseInput()),
    ).resolves.toBeUndefined();
  });

  /*
   * Every visit row is a stranger's row, so every visit row expires. There is
   * no shape of view id that opts out of the ninety days — a member is never
   * threaded here at all (see `resolveReferralViewId`), which is what makes
   * "a visitor's record deletes itself" true with no exceptions to remember.
   */
  it('given any visitor > then the row always carries an expiry', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.expires_at).toBeInstanceOf(Date);
    expect(update.$unset).toBeUndefined();
  });
});
