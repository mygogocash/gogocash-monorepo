import {
  buildReferralJourney,
  serializeReferralJourney,
} from './referral-journey';

const LANDED = new Date('2026-09-10T02:00:00.000Z');
const BANNER = new Date('2026-09-10T02:00:05.000Z');
const JOINED = new Date('2026-09-10T02:03:00.000Z');

function visit(extra: Record<string, unknown> = {}) {
  return {
    consent_granted: true,
    converted_at: JOINED,
    device: 'iphone',
    first_seen_at: LANDED,
    last_seen_at: JOINED,
    link_shape: 'ref',
    referral_code: 'K7M2QX',
    steps_reached: ['link_opened', 'consent_shown', 'consent_accepted'],
    trail: [
      { at: LANDED, step: 'link_opened' },
      { at: BANNER, step: 'consent_shown' },
    ],
    ...extra,
  };
}

describe('buildReferralJourney', () => {
  it('given no landing > then there is no journey to show', () => {
    expect(buildReferralJourney([])).toEqual([]);
  });

  /*
   * Same rule as the funnel screen: every step always appears, in order, so a
   * gap is visible as a gap. A list that only printed what happened would make
   * "they never saw the banner" look identical to "we never recorded it".
   */
  it('given three steps reached > then all ten still appear, in order', () => {
    const [journey] = buildReferralJourney([visit()]);

    expect(journey.steps.map((s) => s.step)).toEqual([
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
    expect(journey.steps.filter((s) => s.reached).map((s) => s.step)).toEqual([
      'link_opened',
      'consent_shown',
      'consent_accepted',
    ]);
  });

  it('given a timed trail > then each step carries the moment it happened', () => {
    const [journey] = buildReferralJourney([visit()]);
    const byStep = Object.fromEntries(
      journey.steps.map((s) => [s.step, s.reachedAt]),
    );

    expect(byStep.link_opened).toEqual(LANDED);
    expect(byStep.consent_shown).toEqual(BANNER);
  });

  /*
   * The trail is the one field that needs the friend's agreement. Without it a
   * step is still known to have happened — it is in steps_reached — just not
   * when. Showing a reached step with no time is honest; inventing one is not.
   */
  it('given a step reached with no trail entry > then it is reached with no time', () => {
    const [journey] = buildReferralJourney([visit({ trail: [] })]);
    const accepted = journey.steps.find((s) => s.step === 'consent_accepted');

    expect(accepted).toEqual({
      reached: true,
      reachedAt: null,
      step: 'consent_accepted',
    });
  });

  it('given a landing > then it carries the invite, the device and the agreement', () => {
    const [journey] = buildReferralJourney([visit()]);

    expect(journey.referralCode).toBe('K7M2QX');
    expect(journey.device).toBe('iphone');
    expect(journey.linkShape).toBe('ref');
    expect(journey.consentGranted).toBe(true);
    expect(journey.convertedAt).toEqual(JOINED);
  });

  it('given two landings > then the most recent comes first', () => {
    const older = visit({
      first_seen_at: new Date('2026-08-01T02:00:00.000Z'),
      referral_code: 'AAAAAA',
    });

    const journeys = buildReferralJourney([older, visit()]);

    expect(journeys.map((j) => j.referralCode)).toEqual(['K7M2QX', 'AAAAAA']);
  });

  /*
   * The dead spot is the furthest step reached — the same answer the funnel
   * screen gives for a whole day, for one person.
   */
  it('given a friend who stopped at the banner > then that is where they stopped', () => {
    const [journey] = buildReferralJourney([
      visit({ steps_reached: ['link_opened', 'consent_shown'], trail: [] }),
    ]);

    expect(journey.stoppedAt).toBe('consent_shown');
  });

  it('given nothing reached > then there is no stopping point to name', () => {
    const [journey] = buildReferralJourney([
      visit({ steps_reached: [], trail: [] }),
    ]);

    expect(journey.stoppedAt).toBeNull();
  });
});

describe('serializeReferralJourney', () => {
  it('speaks snake_case and ISO dates, like every other admin referral payload', () => {
    const payload = serializeReferralJourney(buildReferralJourney([visit()]));

    expect(payload[0].referral_code).toBe('K7M2QX');
    expect(payload[0].link_shape).toBe('ref');
    expect(payload[0].consent_granted).toBe(true);
    expect(payload[0].stopped_at).toBe('consent_accepted');
    expect(payload[0].converted_at).toBe(JOINED.toISOString());
    expect(payload[0].steps[0]).toEqual({
      reached: true,
      reached_at: LANDED.toISOString(),
      step: 'link_opened',
    });
  });

  it('given no time for a reached step > then the date is null, not invented', () => {
    const payload = serializeReferralJourney(
      buildReferralJourney([visit({ trail: [] })]),
    );

    expect(payload[0].steps[0].reached_at).toBeNull();
  });

  /*
   * #5392: times on the way in need the friend's agreement. A row without it
   * still carries its landing times, and can carry a trail made while the
   * friend agreed, so this is where they stop. The join still shows.
   */
  it('given a visit without consent > then no landing or step time leaves, and the join does', () => {
    const [payload] = serializeReferralJourney(
      buildReferralJourney([visit({ consent_granted: false })]),
    );

    expect(payload.first_seen_at).toBeNull();
    expect(payload.last_seen_at).toBeNull();
    expect(payload.steps.map((step) => step.reached_at)).toEqual(
      payload.steps.map(() => null),
    );
    expect(payload.steps[0]).toEqual({
      reached: true,
      reached_at: null,
      step: 'link_opened',
    });
    expect(payload.converted_at).toBe(JOINED.toISOString());
  });
});
