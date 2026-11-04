/**
 * Missing conversions (redesign Page 5, #3512, #4371): what one claim shows,
 * read from the API's claim. Pure functions, so the list row, the frames, the
 * panel and the tests agree on one reading.
 *
 * The money rule (guide README): a claim goes to the partner only. The
 * partner pays GoGoCash, then the member can withdraw. Nothing here pays the
 * member, and the progress always shows that order.
 *
 * Paid (#3502, BE-24): the API tells a claim the partner paid from one it
 * only approved through `partnerSettlement.partnerPaid`, true only while the
 * partner's own paid word is still on the conversion. That is the same rule
 * the API's `paid` frame counts with, so a row and its frame agree while the
 * paid check reads every approved claim. Past the API's cap (the newest 200
 * approved) the frames are bounds and say so (`stageCounts().capped`).
 * List rows and the detail both carry `trackedConversions` and
 * `partnerSettlement`.
 */
import {
  cutMoney2,
  type AdminV2MissingOrderPartner,
  type AdminV2MissingOrderStage,
  type AdminV2MissingOrderStageCounts,
  type MissingOrderClaim,
  type MissingOrderPartnerSettlement,
  type MissingOrderPartnerTracking,
  type MissingOrderStatus,
  type MissingOrderTrackedConversion,
} from "@gogocash/contracts";

import { privateMediaUrl } from "@/utils/helper";

import {
  formatDateTimeLine,
  formatDateTimeParts,
  formatMoney,
} from "../format";
import type { ProgressStep, StepState } from "../ui/ProgressSteps";
import { CLAIM_STEP_TITLES } from "../ui/ProgressSteps";
import type { StatusName } from "../ui/statusTones";

export type ClaimStage =
  "new" | "tracking" | "submitted" | "approved" | "paid" | "rejected";

export const STAGE_PILL: Record<ClaimStage, StatusName> = {
  new: "New",
  tracking: "Tracking",
  submitted: "Submitted",
  approved: "Approved",
  paid: "Paid",
  rejected: "Rejected",
};

/** True only when the partner's paid word is known (the API's `isPartnerPaid`). */
function partnerPaid(claim: MissingOrderClaim): boolean {
  return claim.partnerSettlement?.partnerPaid === true;
}

/**
 * `tracking`: a New claim whose order the partner had already tracked before
 * the claim (the claimant's own conversion is the order). `paid`: an
 * approved claim whose partner conversion says the partner paid GoGoCash;
 * any other approved claim is `approved`, not paid yet.
 */
export function claimStage(claim: MissingOrderClaim): ClaimStage {
  switch (claim.status) {
    case "under_review":
      return "submitted";
    case "approved":
      return partnerPaid(claim) ? "paid" : "approved";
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

/**
 * The caption line under the status pill, or undefined for none: the submit
 * date, "Not paid yet" on an approved claim, or the partner's reason.
 */
export function statusSub(claim: MissingOrderClaim): string | undefined {
  const stage = claimStage(claim);
  if (stage === "submitted" && claim.partnerSubmittedAt) {
    return formatDateTimeParts(claim.partnerSubmittedAt).date;
  }
  if (stage === "approved") return "Not paid yet";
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

/**
 * A conversion's status as a pill. A settlement's `paid` without the known
 * paid word reads Approved: Paid needs `partnerPaid` (`partnerAnswer`).
 */
const CONVERSION_PILL: Record<string, StatusName> = {
  approved: "Approved",
  paid: "Approved",
  rejected: "Rejected",
  pending: "Pending",
};

function latestTracked(
  claim: MissingOrderClaim,
): MissingOrderTrackedConversion | null {
  return claim.trackedConversions?.[0] ?? null;
}

/** The member's cashback line in "Partner's answer". */
type PartnerCashback = { text: string; tone?: "accent" | "muted" };

export type PartnerAnswer = {
  conversionIds: string[];
  status: StatusName | null;
  /**
   * "Updated" when the partner conversion says when its status last changed;
   * otherwise "Converted" for an order tracked before the claim, or "Linked"
   * for a partner record.
   */
  dateLabel: "Converted" | "Linked" | "Updated";
  date: string | null;
  /** Null when there is no partner conversion to price, or it was rejected. */
  cashback: PartnerCashback | null;
  reason: string | null;
};

type AnswerBase = Pick<
  PartnerAnswer,
  "conversionIds" | "status" | "dateLabel" | "date"
>;

function trackedBase(claim: MissingOrderClaim): AnswerBase | null {
  const tracked = latestTracked(claim);
  if (!tracked) return null;
  return {
    conversionIds: tracked.conversionId ? [tracked.conversionId] : [],
    status: CONVERSION_PILL[tracked.status] ?? null,
    dateLabel: "Converted",
    date: tracked.convertedAt,
  };
}

function recordBase(claim: MissingOrderClaim): AnswerBase | null {
  const record = claim.partnerRecord;
  if (!record) return null;
  return {
    conversionIds: record.conversionIds.filter(Boolean),
    status: CONVERSION_PILL[record.status] ?? null,
    dateLabel: "Linked",
    date: record.linkedAt,
  };
}

/**
 * The member's cashback, cut to 2 decimals and never rounded (#3106), the way
 * the wallet and the classic page show it: the API can send an uncut sum
 * (24.958 is 24.95, not 24.96). Null when it is not priced, so the panel says
 * "Not known yet", never a zero.
 */
function settlementMoney(
  claim: MissingOrderClaim,
  settlement: MissingOrderPartnerSettlement,
): string | null {
  const cashback = settlement.cashback;
  if (typeof cashback !== "number" || !Number.isFinite(cashback)) return null;
  return formatMoney(
    cutMoney2(cashback).toFixed(2),
    settlement.currency || claim.currency || "THB",
  );
}

/**
 * What the wallet would do with the member's cashback. Only a partner-paid
 * claim says "withdrawable" (founder, 2 Nov 2026): a folded approved row can
 * pass the wallet's own gate before the partner's paid word is known, and
 * then the line says the partner has not paid yet, next to step 5's "Only
 * after this is the member paid", and makes no claim about the wallet.
 * Unpriced cashback is "Not known yet", never a zero; a rejected conversion
 * has none.
 */
function cashbackLine(
  claim: MissingOrderClaim,
  settlement: MissingOrderPartnerSettlement,
): PartnerCashback | null {
  if (claim.status === "rejected" || settlement.payment === "rejected") {
    return null;
  }
  const money = settlementMoney(claim, settlement);
  if (!money) return { text: "Not known yet", tone: "muted" };
  if (settlement.withdrawable) {
    return settlement.partnerPaid
      ? { text: `${money} · withdrawable`, tone: "accent" }
      : { text: `${money} · waiting for the partner to pay` };
  }
  return {
    text: settlement.partnerPaid
      ? `${money} · not withdrawable yet`
      : `${money} · not withdrawable until the partner pays`,
  };
}

/**
 * The partner's own answer for the order: its conversion, the status the
 * partner gave it (Paid only on the known paid word), when that status last
 * changed and the member's cashback, from `partnerSettlement` (#3502). With
 * no settlement it falls back to the conversion the partner tracked before
 * the claim (Tracking), or the record the partner-record sync linked
 * (#3115). Null when the partner has not answered.
 */
export function partnerAnswer(claim: MissingOrderClaim): PartnerAnswer | null {
  const reason =
    claim.status === "rejected" ? claim.rejectionReason?.trim() || null : null;
  const base =
    claimStage(claim) === "tracking" ? trackedBase(claim) : recordBase(claim);
  const settlement = claim.partnerSettlement;
  if (!settlement) return base ? { ...base, cashback: null, reason } : null;
  const ids = settlement.conversionIds.filter(Boolean);
  return {
    conversionIds: ids.length > 0 ? ids : (base?.conversionIds ?? []),
    status: settlement.partnerPaid
      ? "Paid"
      : (CONVERSION_PILL[settlement.payment] ?? null),
    dateLabel: settlement.updatedAt ? "Updated" : (base?.dateLabel ?? "Linked"),
    date: settlement.updatedAt ?? base?.date ?? null,
    cashback: cashbackLine(claim, settlement),
    reason,
  };
}

const STEP_DECIDES = "The partner decides, on its own conversion";
const STEP_PAYS = "Only after this is the member paid";
const STEP_NEVER = "Never paid from this page";

/**
 * Steps 4 and 5 once the partner paid GoGoCash: step 4 is done with when the
 * partner's status changed; step 5 is done only when the wallet would pay the
 * member, with the cashback when it is priced.
 */
function paidSteps(claim: MissingOrderClaim): {
  reached: 4 | 5;
  step4: string | undefined;
  step5: string;
} | null {
  const settlement = claim.partnerSettlement;
  if (!settlement || !partnerPaid(claim)) return null;
  const step4 = settlement.updatedAt
    ? formatDateTimeLine(settlement.updatedAt)
    : undefined;
  if (!settlement.withdrawable) {
    return { reached: 4, step4, step5: "Not withdrawable yet" };
  }
  const money = settlementMoney(claim, settlement);
  return {
    reached: 5,
    step4,
    step5: money
      ? `${money} cashback is withdrawable`
      : "Cashback is withdrawable",
  };
}

function conversionWord(ids: readonly string[]): string | null {
  if (ids.length === 0) return null;
  return `${ids.length > 1 ? "Conversions" : "Conversion"} ${ids.join(", ")}`;
}

/** What the partner decided on its own conversion, for step 3. */
type PartnerDecision = "approved" | "rejected" | "pending";

/**
 * The settlement's reading of the order (`payment`, the API's combined
 * reading of every line: paid over approved over pending over rejected), so
 * the steps and "Partner's answer" read the same line. Null with no
 * settlement. Paid is approved here; steps 4 and 5 follow `paidSteps`.
 */
function settlementDecision(claim: MissingOrderClaim): PartnerDecision | null {
  const payment = claim.partnerSettlement?.payment;
  if (!payment) return null;
  return payment === "paid" ? "approved" : payment;
}

/** A tracked conversion's status (`paid` reads as `approved`). */
function trackedDecision(
  tracked: MissingOrderTrackedConversion | null,
): PartnerDecision {
  if (tracked?.status === "approved") return "approved";
  if (tracked?.status === "rejected") return "rejected";
  return "pending";
}

/**
 * The five steps, always in the money rule's order: filed, the partner has
 * the order, the partner approved, the partner paid GoGoCash, the member can
 * withdraw. A Tracking claim follows the conversion the partner already
 * reported, so step 2 reads "Tracked automatically, before the claim". A
 * Submitted claim follows the partner's conversion too: it stays Submitted
 * until the partner-record sync links the record, while the API already
 * sends that conversion (R73 keeps the sync in dry-run). Tracking and
 * Submitted steps read `partnerSettlement` first, the same line "Partner's
 * answer" shows. Steps 4 and 5 are done only on the partner's known paid
 * word (`paidSteps`).
 */
export function claimProgress(claim: MissingOrderClaim): ProgressStep[] {
  const stage = claimStage(claim);
  const filed = formatDateTimeLine(claim.submittedDate);
  const partner = partnerName(claim);
  let reached: number;
  let step2: string | undefined;
  let step3: string | undefined;
  let step4: string | undefined = STEP_PAYS;
  let step5: string = STEP_NEVER;
  let failed = false;
  const paid = paidSteps(claim);

  if (stage === "tracking") {
    const tracked = latestTracked(claim);
    step2 = tracked?.conversionId
      ? `Tracked automatically, before the claim · conversion ${tracked.conversionId}`
      : "Tracked automatically, before the claim";
    const decision = settlementDecision(claim) ?? trackedDecision(tracked);
    if (decision === "approved") {
      reached = 3;
      step3 = "Approved";
      if (paid) ({ reached, step4, step5 } = paid);
    } else if (decision === "rejected") {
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
      const settlement = claim.partnerSettlement;
      const decision = settlementDecision(claim) ?? "pending";
      const settled = conversionWord(
        settlement?.conversionIds.filter(Boolean) ?? [],
      );
      if (decision === "approved") {
        reached = 3;
        // Step 4 carries the time a paid conversion changed; on an approved
        // one that time is the approval.
        const when =
          settlement?.payment === "approved" && settlement.updatedAt
            ? formatDateTimeLine(settlement.updatedAt)
            : null;
        step3 = [settled ?? "Approved", when].filter(Boolean).join(" · ");
        if (paid) ({ reached, step4, step5 } = paid);
      } else if (decision === "rejected") {
        reached = 2;
        failed = true;
        step3 = ["Rejected", settled].filter(Boolean).join(" · ");
      } else {
        reached = 2;
        step3 = STEP_DECIDES;
      }
    } else if (stage === "approved" || stage === "paid") {
      reached = 3;
      const when = claim.resolvedAt
        ? formatDateTimeLine(claim.resolvedAt)
        : null;
      step3 = [ids ?? "Approved", when].filter(Boolean).join(" · ");
      if (paid) ({ reached, step4, step5 } = paid);
    } else {
      reached = 2;
      failed = true;
      const reason = claim.rejectionReason?.trim();
      step3 = reason ? `Rejected · ${reason}` : "Rejected";
    }
  }

  const subs = [filed, step2, step3, step4, step5];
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

/** The list's Status filter: one of the API's frames (`stage`), or "" for all. */
export type StageFilter = "" | AdminV2MissingOrderStage;

const STAGE_FILTER_LABEL: Record<StageFilter, string> = {
  "": "All",
  to_send: "To send",
  submitted: "Submitted",
  approved: "Approved",
  paid: "Paid",
  rejected: "Rejected",
  // The classic page's view since #4294 (#3115, D27).
  no_answer: "No partner answer (30+ days)",
};

/** In the frames' order, then the no-answer view, which has no frame. */
export const STAGE_FILTER_OPTIONS = (
  [
    "",
    "to_send",
    "submitted",
    "approved",
    "paid",
    "rejected",
    "no_answer",
  ] as const satisfies readonly StageFilter[]
).map((value) => ({ value, label: STAGE_FILTER_LABEL[value] }));

/** The list's caption line for the chosen view. */
export function stageFilterCaption(
  stage: StageFilter,
  rangeDays: string | null,
): string {
  const ranged = rangeDays ? ` filed in the last ${rangeDays}` : "";
  const head =
    stage === "no_answer"
      ? `Claims submitted 30 or more days ago with no partner answer${ranged}, oldest submitted first.`
      : `${STAGE_FILTER_LABEL[stage]} claims${ranged}, newest filed first.`;
  return `${head} Sale amounts are what the member paid the shop, not cashback.`;
}

/** The Partner filter: the API's partner networks, or "" for all. */
export type PartnerFilter = "" | AdminV2MissingOrderPartner;

const PARTNER_FILTER_LABEL: Record<PartnerFilter, string> = {
  "": "All partners",
  involve: "Involve Asia",
  optimise: "Optimise",
  accesstrade: "AccessTrade",
  impact: "Impact",
  manual: "Manual",
};

export const PARTNER_FILTER_OPTIONS = (
  [
    "",
    "involve",
    "optimise",
    "accesstrade",
    "impact",
    "manual",
  ] as const satisfies readonly PartnerFilter[]
).map((value) => ({ value, label: PARTNER_FILTER_LABEL[value] }));

/**
 * What `GET /admin/missing-orders/stats` answers that the frames read
 * (`AdminV2MissingOrderStats`); an older API may send no `byStage`, or no
 * `noAnswer` in it.
 */
type MissingOrderStatsRead = {
  byStatus?: Partial<Record<MissingOrderStatus, number>>;
  byStage?: Omit<AdminV2MissingOrderStageCounts, "noAnswer"> & {
    noAnswer?: number;
  };
  stageCountCapped?: boolean;
};

/**
 * The frames' counts. `approved` is approved and not paid yet, `paid` the
 * partner's known paid word, both from the API's `byStage`. An API with no
 * `byStage` cannot split them, so both are null (shown as "—"), never a
 * guess. `capped`: the split read only the newest approved claims, so
 * `approved` is at most and `paid` at least the true count.
 */
export function stageCounts(stats: MissingOrderStatsRead): {
  toSend: number;
  submitted: number;
  approved: number | null;
  paid: number | null;
  rejected: number;
  noAnswer: number | null;
  capped: boolean;
} {
  const by = stats.byStatus ?? {};
  const stage = stats.byStage;
  return {
    toSend: stage?.toSend ?? by.pending ?? 0,
    submitted: stage?.submitted ?? by.under_review ?? 0,
    approved: stage ? stage.approved : null,
    paid: stage ? stage.paid : null,
    rejected: stage?.rejected ?? by.rejected ?? 0,
    noAnswer: stage?.noAnswer ?? null,
    capped: stats.stageCountCapped === true,
  };
}
