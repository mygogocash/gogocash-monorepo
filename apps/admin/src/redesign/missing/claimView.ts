/**
 * Missing conversions (redesign Page 5, #3512): what one claim shows, read
 * from the API's claim as it is today. Pure functions, so the list row, the
 * panel and the tests agree on one reading.
 *
 * The money rule (guide README): a claim goes to the partner only. The
 * partner pays GoGoCash, then the member can withdraw. Nothing here pays the
 * member, and the progress always shows that order.
 *
 * What the API cannot tell yet (#3502): a claim the partner has paid still
 * reads `approved`, so Paid is never shown and Approved carries no "Not paid
 * yet" line; and list rows carry no tracked conversions, so Tracking shows in
 * the panel only.
 */
import type {
  MissingOrderClaim,
  MissingOrderPartnerTracking,
  MissingOrderTrackedConversion,
} from "@gogocash/contracts";

import { privateMediaUrl } from "@/utils/helper";

import { formatDateTimeLine, formatDateTimeParts } from "../format";
import type { ProgressStep, StepState } from "../ui/ProgressSteps";
import { CLAIM_STEP_TITLES } from "../ui/ProgressSteps";
import type { StatusName } from "../ui/statusTones";

/** The stages the API can tell apart today. */
export type ClaimStage =
  "new" | "tracking" | "submitted" | "approved" | "rejected";

export const STAGE_PILL: Record<ClaimStage, StatusName> = {
  new: "New",
  tracking: "Tracking",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
};

/**
 * `tracking`: a New claim whose order the partner had already tracked before
 * the claim (the claimant's own conversion is the order). Only the detail
 * read carries `trackedConversions`.
 */
export function claimStage(claim: MissingOrderClaim): ClaimStage {
  switch (claim.status) {
    case "under_review":
      return "submitted";
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    default:
      return (claim.trackedConversions?.length ?? 0) > 0 ? "tracking" : "new";
  }
}

/**
 * The tracking note under the order ID, plain caption text, never a pill.
 * `failed`: the member tapped Shop Now but our link failed. `none`: no Shop
 * Now tap before the purchase. Null when the claim was tracked, or when the
 * API sent no tracking read at all.
 */
export type TrackingNote = "failed" | "none";

export function trackingNote(claim: MissingOrderClaim): TrackingNote | null {
  const tracking = claim.partnerTracking;
  if (!tracking || tracking.found) return null;
  return (tracking.failedTapCount ?? 0) > 0 ? "failed" : "none";
}

export const TRACKING_NOTE_TEXT: Record<TrackingNote, string> = {
  failed: "*Shop Now link failed",
  none: "*No tracking found",
};

/** The partner the order went through, when known. */
export function partnerName(claim: MissingOrderClaim): string | null {
  const tracking = claim.partnerTracking;
  if (!tracking || trackingNote(claim) === "none") return null;
  return tracking.partner?.trim() || null;
}

/**
 * A New claim can be filed with the partner when the member tapped Shop Now
 * (owner, 15 Oct 2026). A claim marked "*No tracking found" has nothing to
 * send.
 */
export function canFileWithPartner(claim: MissingOrderClaim): boolean {
  return claimStage(claim) === "new" && trackingNote(claim) !== "none";
}

export function fileTickText(claim: MissingOrderClaim): string {
  const partner = partnerName(claim);
  return partner
    ? `I filed this order in ${partner}'s Missing Conversion Tool.`
    : "I filed this order in the partner's Missing Conversion Tool.";
}

/**
 * The claim's purchase date. The member picks a calendar day, stored as UTC
 * midnight, so only the day part is read: it never shifts a day by time zone.
 */
export function purchaseDay(claim: MissingOrderClaim): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(claim.purchaseDate)?.[0];
  return formatDateTimeParts(day ?? claim.purchaseDate).date;
}

/** The caption line under the status pill, or undefined for none. */
export function statusSub(claim: MissingOrderClaim): string | undefined {
  const stage = claimStage(claim);
  if (stage === "submitted" && claim.partnerSubmittedAt) {
    return formatDateTimeParts(claim.partnerSubmittedAt).date;
  }
  if (stage === "rejected" && claim.rejectionReason?.trim()) {
    return claim.rejectionReason.trim();
  }
  return undefined;
}

/** "Submitted to Involve Asia by ploy.k · 13/10/2026 · 10:20". */
export function submittedLine(claim: MissingOrderClaim): string | null {
  if (!claim.partnerSubmittedAt && !claim.partnerSubmittedByName) return null;
  const to = claim.partnerSubmittedTo?.trim();
  const by = claim.partnerSubmittedByName?.trim();
  const head = [
    to ? `Submitted to ${to}` : "Submitted to the partner",
    by ? `by ${by}` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return claim.partnerSubmittedAt
    ? `${head} · ${formatDateTimeLine(claim.partnerSubmittedAt)}`
    : head;
}

const CONVERSION_PILL: Record<string, StatusName> = {
  approved: "Approved",
  rejected: "Rejected",
  pending: "Pending",
};

function latestTracked(
  claim: MissingOrderClaim,
): MissingOrderTrackedConversion | null {
  return claim.trackedConversions?.[0] ?? null;
}

export type PartnerAnswer = {
  conversionIds: string[];
  status: StatusName | null;
  /** "Converted" for an order tracked before the claim, "Linked" for a partner record. */
  dateLabel: "Converted" | "Linked";
  date: string | null;
  reason: string | null;
};

/**
 * The partner's own record for the order: the conversion it tracked before
 * the claim (Tracking), or the record the partner-record sync linked
 * (#3115). Null when the partner has not answered.
 */
export function partnerAnswer(claim: MissingOrderClaim): PartnerAnswer | null {
  const reason =
    claim.status === "rejected" ? claim.rejectionReason?.trim() || null : null;
  if (claimStage(claim) === "tracking") {
    const tracked = latestTracked(claim);
    if (!tracked) return null;
    return {
      conversionIds: tracked.conversionId ? [tracked.conversionId] : [],
      status: CONVERSION_PILL[tracked.status] ?? null,
      dateLabel: "Converted",
      date: tracked.convertedAt,
      reason: null,
    };
  }
  const record = claim.partnerRecord;
  if (!record) return null;
  return {
    conversionIds: record.conversionIds.filter(Boolean),
    status: CONVERSION_PILL[record.status] ?? null,
    dateLabel: "Linked",
    date: record.linkedAt,
    reason,
  };
}

const STEP_DECIDES = "The partner decides, on its own conversion";
const STEP_PAYS = "Only after this is the member paid";
const STEP_NEVER = "Never paid from this page";

function conversionWord(ids: readonly string[]): string | null {
  if (ids.length === 0) return null;
  return `${ids.length > 1 ? "Conversions" : "Conversion"} ${ids.join(", ")}`;
}

/**
 * The five steps, always in the money rule's order: filed, the partner has
 * the order, the partner approved, the partner paid GoGoCash, the member can
 * withdraw. A Tracking claim follows the conversion the partner already
 * reported, so step 2 reads "Tracked automatically, before the claim".
 */
export function claimProgress(claim: MissingOrderClaim): ProgressStep[] {
  const stage = claimStage(claim);
  const filed = formatDateTimeLine(claim.submittedDate);
  const partner = partnerName(claim);
  let reached: number;
  let step2: string | undefined;
  let step3: string | undefined;
  let failed = false;

  if (stage === "tracking") {
    const tracked = latestTracked(claim);
    step2 = tracked?.conversionId
      ? `Tracked automatically, before the claim · conversion ${tracked.conversionId}`
      : "Tracked automatically, before the claim";
    if (tracked?.status === "approved") {
      reached = 3;
      step3 = "Approved";
    } else if (tracked?.status === "rejected") {
      reached = 2;
      failed = true;
      step3 = "Rejected";
    } else {
      reached = 2;
      step3 = STEP_DECIDES;
    }
  } else if (stage === "new") {
    reached = 1;
    step2 =
      trackingNote(claim) === "none"
        ? "Not yet: no tracking found, so there is nothing to send"
        : `Not yet: file it in ${partner ? `${partner}'s` : "the partner's"} Missing Conversion Tool, then tick it as submitted`;
    step3 = STEP_DECIDES;
  } else {
    step2 = submittedLine(claim) ?? undefined;
    const ids = conversionWord(claim.partnerRecord?.conversionIds ?? []);
    if (stage === "submitted") {
      reached = 2;
      step3 = STEP_DECIDES;
    } else if (stage === "approved") {
      reached = 3;
      const when = claim.resolvedAt
        ? formatDateTimeLine(claim.resolvedAt)
        : null;
      step3 = [ids ?? "Approved", when].filter(Boolean).join(" · ");
    } else {
      reached = 2;
      failed = true;
      const reason = claim.rejectionReason?.trim();
      step3 = reason ? `Rejected · ${reason}` : "Rejected";
    }
  }

  const subs = [filed, step2, step3, STEP_PAYS, STEP_NEVER];
  const stateOf = (n: number): StepState => {
    if (failed && n === 3) return "failed";
    if (n <= reached) return "done";
    if (n === reached + 1 && !failed) return "current";
    return "todo";
  };
  return CLAIM_STEP_TITLES.map((title, index) => ({
    title,
    sub: subs[index],
    state: stateOf(index + 1),
  }));
}

/**
 * "2 failed taps · last 17/09/2026 · 21:40", or null when the failed taps are
 * not known (no count, or a lower bound of zero), so the row stays hidden.
 */
export function failedTapsText(
  tracking: MissingOrderPartnerTracking,
): string | null {
  const failed = tracking.failedTapCount;
  if (failed == null || failed === 0) return null;
  const capped = tracking.failedTapCountCapped === true;
  const head = `${failed}${capped ? "+" : ""} failed tap${failed === 1 && !capped ? "" : "s"}`;
  return tracking.lastFailedTapAt
    ? `${head} · last ${formatDateTimeLine(tracking.lastFailedTapAt)}`
    : head;
}

/** The member tag our links carry in Sub ID 1, entered in the partner's tool (#3115). */
export function memberTag(claim: MissingOrderClaim): string {
  return `user_id:${claim.userId.trim()}`;
}

/**
 * Proof refs are private uploads, read through the admin's media stream; a
 * legacy bare Drive id shows as its Drive thumbnail.
 */
export function proofUrl(ref: string): string {
  return privateMediaUrl(ref);
}
