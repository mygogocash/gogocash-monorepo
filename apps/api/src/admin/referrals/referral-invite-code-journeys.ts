import {
  ADMIN_V2_INVITE_CODE_JOURNEYS_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
  type AdminV2InviteCodeJourney,
  type AdminV2InviteCodeJourneysResponse,
} from '@gogocash/contracts';

import { openedBeforeJoining, storedDate } from 'src/user/referral-attribution';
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
 * cannot reach this shape. A row counts only when that member opened it
 * before their account was made, the rule every reader of converted rows
 * shares (`openedBeforeJoining`). Pure shaping, no database and no clock,
 * like the one-friend journey beside it, whose step rules it reuses.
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
  joinedAt: Date,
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
    // When the account was made, not the later sign-in that converted this
    // row (which can come days after, from another phone).
    joined_at: joinedAt.toISOString(),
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
 * The answer: one journey per row a friend in `friends` opened before their
 * account was made, whose account was made inside the window; the most
 * recent account first, counted in full and listed up to the cap.
 *
 * `friends` holds only the friends in scope, each with `User.createdAt` as
 * stored. A friend with no readable creation time is left out: nothing can
 * be judged against it.
 */
export function shapeInviteCodeJourneys(input: {
  code: string;
  since: Date;
  visits: readonly InviteCodeJourneyVisit[];
  friends: ReadonlyMap<string, unknown>;
  capped?: boolean;
}): AdminV2InviteCodeJourneysResponse {
  const listed: { journey: AdminV2InviteCodeJourney; joinedAt: number }[] = [];
  for (const visit of input.visits) {
    const friendId = memberIdOf(visit?.converted_user_id);
    if (!friendId || !input.friends.has(friendId)) continue;
    const joinedAt = storedDate(input.friends.get(friendId));
    if (!joinedAt || joinedAt.getTime() < input.since.getTime()) continue;
    // A link opened after the account was made is an existing member tapping
    // a share; sign-ins before #2826 converted rows like that (#2819).
    if (!openedBeforeJoining(visit, joinedAt)) continue;
    const journey = journeyOf(visit, friendId, joinedAt);
    if (journey) listed.push({ journey, joinedAt: joinedAt.getTime() });
  }
  // The sort is stable: one friend's rows keep the read's order, the latest
  // conversion first.
  listed.sort((a, b) => b.joinedAt - a.joinedAt);
  const journeys = listed.map((row) => row.journey);
  return {
    code: input.code,
    window_days: ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
    since: input.since.toISOString(),
    total: journeys.length,
    total_capped: input.capped === true,
    journeys: journeys.slice(0, ADMIN_V2_INVITE_CODE_JOURNEYS_MAX),
  };
}

/**
 * What the service hands the controller: the answer, and the member whose
 * invite was searched, for the access log only (never in the answer).
 */
export interface InviteCodeJourneysSearch {
  answer: AdminV2InviteCodeJourneysResponse;
  inviterId: string | null;
}
