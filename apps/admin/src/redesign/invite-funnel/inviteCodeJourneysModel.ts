import {
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX,
  type AdminV2InviteCodeJourney,
  type AdminV2InviteCodeJourneysResponse,
} from "@gogocash/contracts";

import { REFERRAL_STEP_LABELS } from "@/components/referral/referralFunnelLabels";
import {
  friendlyStatusMessage,
  getApiErrorMessage,
} from "@/lib/getApiErrorMessage";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import type { KeyValueItem } from "../ui/KeyValueList";
import { deviceLabel, formatCount } from "./inviteFunnelModel";

/**
 * Board 1B's words for one invite code's journeys (#5402), from
 * GET /admin/referral-funnel/journeys (BE-19, #4971; contract in
 * packages/contracts/src/admin-v2-brands-marketing.ts). Joined friends only:
 * a visitor who never joined is counted on the funnel, never listed.
 */

/**
 * The three steps the server writes against the member once the account
 * exists, in the 1 Nov ready check's words (#4235). The seven visitor steps
 * keep the shared words of the funnel's bars and the classic journey panel
 * (referralFunnelLabels.ts), so one step reads the same on every screen.
 */
const ACCOUNT_STEP_LABELS: Record<string, string> = {
  phone_verified: "Phone verified",
  first_activation: "First activation",
  first_conversion_approved: "First approved purchase",
};

/** The classic journey panel's words for how the invite arrived (FriendJourneyPanel.tsx). */
const LINK_SHAPE_LABELS: Record<string, string> = {
  liff_state: "LINE link",
  ref: "Short link",
  referral_id: "Full link",
};

const NOT_REACHED = "Not reached";
const NO_STEP_TIME = "Reached, no time";
const NO_TIME = "No time";

/** A step in plain words; a step the API adds later shows as sent, never vanishes. */
export function journeyStepLabel(step: string): string {
  return REFERRAL_STEP_LABELS[step] ?? ACCOUNT_STEP_LABELS[step] ?? step;
}

function linkShapeLabel(shape: string | null): string {
  if (!shape) return EMPTY_VALUE;
  return LINK_SHAPE_LABELS[shape] ?? shape;
}

/**
 * Times before the join exist only with the friend's own agreement (founder
 * rule, 15 Sep). The server already sends none without it; the page draws
 * none either, even if a time ever arrived for such a friend.
 */
function shownTime(
  journey: AdminV2InviteCodeJourney,
  iso: string | null,
): string | null {
  if (!journey.consent_granted || !iso) return null;
  return formatDateTimeLine(iso);
}

function saidNo(journey: AdminV2InviteCodeJourney): boolean {
  return journey.steps.some(
    (step) => step.step === "consent_declined" && step.reached,
  );
}

/**
 * The count, as the server sends it. `total` is exact unless `total_capped`,
 * when one search stopped at its read limit and `total` is a floor: "N or
 * more". The server counts journeys, so a friend who opened the invite on
 * two phones counts twice (#5354 review, a server follow-up). It lists
 * friends in Thailand only, so the words say so (#5416 review): an admin
 * whose friends joined in another market is never told nobody joined.
 */
export function friendsJoinedWords(
  answer: AdminV2InviteCodeJourneysResponse,
): string {
  const count = answer.total_capped
    ? `${formatCount(answer.total)} or more friends`
    : `${formatCount(answer.total)} ${answer.total === 1 ? "friend" : "friends"}`;
  return `${count} in Thailand joined through ${answer.code} in the last ${answer.window_days} days.`;
}

/**
 * One answer lists at most 50, the latest join first. Past that the page
 * says how many show: "50 of N" for an exact total, "50 of N or more" for a
 * capped one. Null when every friend counted is listed.
 */
export function shownWords(
  answer: AdminV2InviteCodeJourneysResponse,
): string | null {
  const shown = formatCount(answer.journeys.length);
  if (answer.total_capped) {
    return `Showing the latest ${shown} of ${formatCount(answer.total)} or more.`;
  }
  if (answer.journeys.length < answer.total) {
    return `Showing the latest ${shown} of ${formatCount(answer.total)}.`;
  }
  return null;
}

/**
 * No friend for this code. The server does not say whether the code exists,
 * so neither do these words; they hold for an unknown code too.
 *
 * A capped read can list nobody too: the server reads the code's latest
 * `ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX` joined records, then drops friends
 * outside Thailand and links opened after joining. The older records were
 * never checked, so the words never say nobody joined (#5416 review).
 */
export function emptyWords(answer: AdminV2InviteCodeJourneysResponse): {
  title: string;
  text: string;
} {
  if (answer.total_capped) {
    return {
      title: `None of the latest ${formatCount(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX)} records for ${answer.code} is a friend in Thailand who joined in the last ${answer.window_days} days`,
      text: "This code has more records than one search reads, so the older ones were not checked. A visitor who never joined is counted on the funnel, never listed.",
    };
  }
  return {
    title: `No friend in Thailand joined through ${answer.code} in the last ${answer.window_days} days`,
    text: "A friend shows here once they create an account after opening this invite. A visitor who never joined is counted on the funnel, never listed.",
  };
}

/** Why one friend's steps carry no time; null for a friend who accepted cookies. */
export function noTimesWords(journey: AdminV2InviteCodeJourney): string | null {
  if (journey.consent_granted) return null;
  const why = saidNo(journey)
    ? "This friend said no to cookies"
    : "This friend did not accept cookies";
  return `${why}, so their steps show no times. Joined is when their account was made.`;
}

/** The list's note for a friend without times; null for a friend who accepted cookies. */
export function cookieNote(journey: AdminV2InviteCodeJourney): string | null {
  if (journey.consent_granted) return null;
  return saidNo(journey)
    ? "Said no to cookies: no times"
    : "Did not accept cookies: no times";
}

/** The list's caption: the device, and how far the friend got. */
export function friendLine(journey: AdminV2InviteCodeJourney): string {
  const furthest = journey.stopped_at
    ? `Furthest step: ${journeyStepLabel(journey.stopped_at)}`
    : "No step recorded";
  return `${deviceLabel(journey.device)} · ${furthest}`;
}

/**
 * Every step the server sends, in its order, reached or not: a list of only
 * what happened would make "never saw the banner" look like "not recorded"
 * (the classic journey panel's rule). A reached step shows its time, or says
 * it has none.
 */
export function stepItems(journey: AdminV2InviteCodeJourney): KeyValueItem[] {
  return journey.steps.map((step): KeyValueItem => {
    const label = journeyStepLabel(step.step);
    if (!step.reached) return { label, value: NOT_REACHED, tone: "muted" };
    const time = shownTime(journey, step.reached_at);
    return time
      ? { label, value: time }
      : { label, value: NO_STEP_TIME, tone: "muted" };
  });
}

/** One friend's facts. The join is the account's own record and always shows. */
export function friendItems(journey: AdminV2InviteCodeJourney): KeyValueItem[] {
  const timeItem = (label: string, iso: string | null): KeyValueItem => {
    const time = shownTime(journey, iso);
    return time
      ? { label, value: time }
      : { label, value: NO_TIME, tone: "muted" };
  };
  const cookies: KeyValueItem = journey.consent_granted
    ? { label: "Cookies", value: "Accepted" }
    : {
        label: "Cookies",
        value: saidNo(journey) ? "Said no" : "No answer",
        tone: "muted",
      };
  return [
    {
      label: "Member ID",
      value: journey.friend_id,
      mono: true,
      copy: { text: journey.friend_id, label: "Copy member ID" },
    },
    { label: "Joined", value: formatDateTimeLine(journey.joined_at) },
    { label: "Device", value: deviceLabel(journey.device) },
    { label: "Link", value: linkShapeLabel(journey.link_shape) },
    cookies,
    timeItem("First opened", journey.first_seen_at),
    timeItem("Last seen", journey.last_seen_at),
  ];
}

export type SearchFailure = {
  /** `invalid`: a 400, the box says why. `refused`: a 403, no Try again. `failed`: anything else. */
  kind: "invalid" | "refused" | "failed";
  /** The server's words as they came (`getApiErrorMessage`). */
  words: string;
};

/**
 * The status of the server's answer: the admin client rejects with the
 * response itself (`status`, `data`); a raw axios error carries `response`.
 */
function statusOf(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const own = (error as { status?: unknown }).status;
  if (typeof own === "number") return own;
  const reply = (error as { response?: { status?: unknown } }).response;
  return typeof reply?.status === "number" ? reply.status : null;
}

/**
 * A search the server did not answer with journeys. A 400 is a code that is
 * not valid; a 403 a refusal (an admin whose markets leave out Thailand),
 * which trying again cannot change (#5363); a 5xx, a timeout at the edge,
 * the rate limit or no answer at all could not load, and can be tried again.
 */
export function searchFailure(error: unknown): SearchFailure {
  const status = statusOf(error);
  if (status === 400) {
    return {
      kind: "invalid",
      words: getApiErrorMessage(error, ADMIN_V2_INVITE_CODE_BAD_MESSAGE),
    };
  }
  if (status === 403) {
    return {
      kind: "refused",
      words: getApiErrorMessage(error, friendlyStatusMessage(403)),
    };
  }
  return { kind: "failed", words: getApiErrorMessage(error) };
}
