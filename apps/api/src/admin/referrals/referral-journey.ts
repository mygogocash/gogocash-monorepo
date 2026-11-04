import {
  REFERRAL_VISIT_STEPS,
  referralVisitFurthestStep,
  type ReferralVisitStep,
} from '../../user/referral-visit';

/**
 * One invited friend's own path, for the admin screen (A2).
 *
 * The funnel page answers "where do invited friends stop" for a whole market.
 * This answers it for one person: which invite they opened, on what, what they
 * agreed to, every step in order, and when they became a member.
 *
 * Only a friend who CREATED AN ACCOUNT can be looked at this way. A visitor who
 * never signed up has no name, no email and no member page — they exist only as
 * a temporary view id that erases itself. There is deliberately no way to browse
 * those one by one; they are counted, never listed.
 *
 * Pure shaping, no database and no clock, so every rule below is testable on
 * its own — the same split the funnel builder beside it uses.
 */

export interface ReferralJourneyStep {
  reached: boolean;
  /** When it happened, or null: the timed trail needs the friend's agreement. */
  reachedAt: Date | null;
  step: ReferralVisitStep;
}

export interface ReferralJourney {
  consentGranted: boolean;
  convertedAt: Date | null;
  device: string;
  firstSeenAt: Date | null;
  lastSeenAt: Date | null;
  linkShape: string | null;
  referralCode: string;
  steps: ReferralJourneyStep[];
  /** The furthest step reached — this person's own dead spot. */
  stoppedAt: ReferralVisitStep | null;
}

/** The row shape this module reads. Anything else on the record is not its business. */
export interface ReferralJourneyVisit {
  consent_granted?: boolean | null;
  converted_at?: Date | null;
  device?: string | null;
  first_seen_at?: Date | null;
  last_seen_at?: Date | null;
  link_shape?: string | null;
  referral_code?: string | null;
  steps_reached?: readonly string[] | null;
  trail?: readonly { at?: Date | null; step?: string | null }[] | null;
}

function dateOrNull(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

/**
 * The first moment recorded for a step.
 *
 * First rather than last: the trail is capped, so a step reported many times
 * keeps its earliest entry and loses the rest. Reading the last one would drift
 * later every time the cap bit.
 */
function firstTimeOf(
  trail: ReferralJourneyVisit['trail'],
  step: ReferralVisitStep,
): Date | null {
  if (!Array.isArray(trail)) return null;

  let earliest: Date | null = null;
  for (const entry of trail) {
    if (entry?.step !== step) continue;
    const at = dateOrNull(entry?.at);
    if (!at) continue;
    if (earliest === null || at < earliest) earliest = at;
  }
  return earliest;
}

export function buildReferralJourney(
  visits: readonly ReferralJourneyVisit[],
): ReferralJourney[] {
  if (!Array.isArray(visits) || visits.length === 0) return [];

  const journeys = visits.map((visit): ReferralJourney => {
    const reached = new Set<string>(
      Array.isArray(visit?.steps_reached) ? visit.steps_reached : [],
    );

    return {
      consentGranted: visit?.consent_granted === true,
      convertedAt: dateOrNull(visit?.converted_at),
      device: typeof visit?.device === 'string' ? visit.device : 'unknown',
      firstSeenAt: dateOrNull(visit?.first_seen_at),
      lastSeenAt: dateOrNull(visit?.last_seen_at),
      linkShape:
        typeof visit?.link_shape === 'string' ? visit.link_shape : null,
      referralCode:
        typeof visit?.referral_code === 'string' ? visit.referral_code : '',
      /*
       * Every step, always, in the order they can happen. A list of only what
       * occurred would make "they never saw the banner" look the same as "we
       * never recorded it", which is the question this screen exists to answer.
       */
      steps: REFERRAL_VISIT_STEPS.map((step) => ({
        reached: reached.has(step),
        reachedAt: reached.has(step) ? firstTimeOf(visit?.trail, step) : null,
        step,
      })),
      stoppedAt: referralVisitFurthestStep([...reached]),
    };
  });

  // Most recent landing first: an admin opening a friend is asking about the
  // invitation that brought them, and that is the latest one.
  return journeys.sort(
    (a, b) => (b.firstSeenAt?.getTime() ?? 0) - (a.firstSeenAt?.getTime() ?? 0),
  );
}

export interface SerializedReferralJourney {
  consent_granted: boolean;
  converted_at: string | null;
  device: string;
  first_seen_at: string | null;
  last_seen_at: string | null;
  link_shape: string | null;
  referral_code: string;
  steps: { reached: boolean; reached_at: string | null; step: string }[];
  stopped_at: string | null;
}

/**
 * snake_case at the boundary, like every other admin referral payload.
 *
 * Also the one place a time leaves (#5392). Times on the way in need the
 * friend's agreement (owner's decision, 15 Sep 2026), so a visit without it
 * answers no landing time and no step time. The read has to hold this line
 * itself: every row carries its landing times, and the writer sets
 * `consent_granted` on every beacon but adds to the trail only while it is
 * on, so a friend who agreed and later said no keeps the trail they made
 * while agreeing. The order is still the real landing order (the journeys
 * arrive sorted), and becoming a member is a member fact, not a time on the
 * way in, so `converted_at` always shows.
 */
export function serializeReferralJourney(
  journeys: readonly ReferralJourney[],
): SerializedReferralJourney[] {
  return journeys.map((journey) => {
    const agreed = (at: Date | null) =>
      journey.consentGranted ? (at?.toISOString() ?? null) : null;
    return {
      consent_granted: journey.consentGranted,
      converted_at: journey.convertedAt?.toISOString() ?? null,
      device: journey.device,
      first_seen_at: agreed(journey.firstSeenAt),
      last_seen_at: agreed(journey.lastSeenAt),
      link_shape: journey.linkShape,
      referral_code: journey.referralCode,
      steps: journey.steps.map((step) => ({
        reached: step.reached,
        reached_at: agreed(step.reachedAt),
        step: step.step,
      })),
      stopped_at: journey.stoppedAt,
    };
  });
}
