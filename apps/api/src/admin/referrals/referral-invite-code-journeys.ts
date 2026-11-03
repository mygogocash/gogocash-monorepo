import {
  ADMIN_V2_INVITE_CODE_JOURNEYS_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
  type AdminV2InviteCodeJourney,
  type AdminV2InviteCodeJourneysResponse,
} from '@gogocash/contracts';

import { isReferralLinkShape } from 'src/user/referral-link-open';

import {
  buildReferralJourney,
  type ReferralJourneyVisit,
} from './referral-journey';

/**
 * One invite code's journeys for page 46's side panel (#4971, BE-19).
 *
 * Joined friends only (founder decision, 1 Nov 2026): every row read here
 * already carries the member it turned into, so a visitor who never joined
 * cannot reach this shape. Pure shaping, no database and no clock, like the
 * one-friend journey beside it, whose step rules it reuses.
 */

const MS_DAY = 86_400_000;

/** The visit fields the search reads. Never the view id: that thread stays in the collection. */
export const INVITE_CODE_JOURNEY_FIELDS =
  '_id consent_granted converted_at converted_user_id device first_seen_at last_seen_at link_shape referral_code steps_reached trail';

export type InviteCodeJourneyVisit = ReferralJourneyVisit & {
  converted_user_id?: unknown;
};

/** The start of the record window, counted back from the request. */
export function inviteCodeJourneysSince(now: Date): Date {
  return new Date(
    now.getTime() - ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS * MS_DAY,
  );
}

/** A member id as 24 hex, or '' for anything that is not one. */
export function memberIdOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /^[0-9a-f]{24}$/i.test(text) ? text.toLowerCase() : '';
}

function journeyOf(
  visit: InviteCodeJourneyVisit,
  friendId: string,
): AdminV2InviteCodeJourney | null {
  const [journey] = buildReferralJourney([visit]);
  if (!journey?.convertedAt) return null;
  // Times on the way in need the friend's agreement (founder rule, 15 Sep
  // 2026). Every writer already keeps the trail for agreed rows only; this
  // read holds the line too, and leaves out the landing times every row
  // carries, so no time before the join reaches the screen without it. The
  // join itself is a member fact and always shows.
  const timed = journey.consentGranted;
  const when = (value: Date | null) =>
    timed ? (value?.toISOString() ?? null) : null;
  return {
    friend_id: friendId,
    joined_at: journey.convertedAt.toISOString(),
    device: journey.device,
    link_shape: isReferralLinkShape(journey.linkShape)
      ? journey.linkShape
      : null,
    consent_granted: journey.consentGranted,
    first_seen_at: when(journey.firstSeenAt),
    last_seen_at: when(journey.lastSeenAt),
    steps: journey.steps.map((row) => ({
      step: row.step,
      reached: row.reached,
      reached_at: when(row.reachedAt),
    })),
    stopped_at: journey.stoppedAt,
  };
}

/**
 * The answer: the visits in the order given (most recent join first), less
 * any friend outside `inScope`, counted in full and listed up to the cap.
 */
export function shapeInviteCodeJourneys(input: {
  code: string;
  since: Date;
  visits: readonly InviteCodeJourneyVisit[];
  inScope: ReadonlySet<string>;
}): AdminV2InviteCodeJourneysResponse {
  const journeys: AdminV2InviteCodeJourney[] = [];
  for (const visit of input.visits) {
    const friendId = memberIdOf(visit?.converted_user_id);
    if (!friendId || !input.inScope.has(friendId)) continue;
    const journey = journeyOf(visit, friendId);
    if (journey) journeys.push(journey);
  }
  return {
    code: input.code,
    window_days: ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
    since: input.since.toISOString(),
    total: journeys.length,
    journeys: journeys.slice(0, ADMIN_V2_INVITE_CODE_JOURNEYS_MAX),
  };
}
