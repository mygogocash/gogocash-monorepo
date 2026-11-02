/**
 * Page 41 · Stuck tracking links (#4229) — list frames, clearable wording,
 * and refusal sentences. Pure helpers; the page owns the network.
 */
import type {
  AdminV2StuckClearRefusal,
  AdminV2StuckReservationRow,
} from "@gogocash/contracts";

export type StuckFrameKey = "stuck" | "clearable" | "review";

export type StuckFrameCounts = {
  stuck: number;
  clearable: number;
  review: number;
};

/** Longest stuck first (board 1A). */
export function sortLongestStuckFirst(
  rows: readonly AdminV2StuckReservationRow[],
): AdminV2StuckReservationRow[] {
  return [...rows].sort((a, b) => {
    const hours = b.stuck_for_hours - a.stuck_for_hours;
    if (hours !== 0) return hours;
    return a.reservation_id.localeCompare(b.reservation_id);
  });
}

export function stuckFrameCounts(
  rows: readonly AdminV2StuckReservationRow[],
): StuckFrameCounts {
  let clearable = 0;
  let review = 0;
  for (const row of rows) {
    if (row.clearable) clearable += 1;
    else review += 1;
  }
  return { stuck: rows.length, clearable, review };
}

export function filterByStuckFrame(
  rows: readonly AdminV2StuckReservationRow[],
  frame: StuckFrameKey | null,
): AdminV2StuckReservationRow[] {
  if (frame === "clearable") return rows.filter((row) => row.clearable);
  if (frame === "review") return rows.filter((row) => !row.clearable);
  return [...rows];
}

export function clearableIds(
  rows: readonly AdminV2StuckReservationRow[],
): string[] {
  return rows.filter((row) => row.clearable).map((row) => row.reservation_id);
}

/** Shop line on each row: offer and merchant. */
export function stuckShopLine(row: AdminV2StuckReservationRow): string {
  return `Offer ${row.offer_id} · merchant ${row.merchant_id}`;
}

/** "Stuck for 26.0 hours" — one decimal as the API sends. */
export function stuckForWords(hours: number): string {
  const value = Number.isFinite(hours) ? hours : 0;
  const label = value === 1 ? "hour" : "hours";
  return `Stuck for ${value} ${label}`;
}

/**
 * Why a row cannot be cleared, in plain words. `clearable` is authoritative;
 * the branches only explain the common causes.
 */
export function stuckBlockedReason(
  row: AdminV2StuckReservationRow,
): string | null {
  if (row.clearable) return null;
  if (row.provider_status_code !== null) {
    return `The partner responded (${row.provider_status_code}) — this attempt is not uncertain.`;
  }
  if (row.deeplink_evidence === "review_required") {
    return "Evidence needs review — investigate before clearing.";
  }
  if (row.deeplink_evidence === "exact_trusted" || row.has_deeplink) {
    return "A link was already issued to this member — clearing could hand out a second one.";
  }
  return "This row cannot be cleared for a reason this screen does not recognize yet.";
}

/** Batch / single clear CTA: "Clear the 4 that can be cleared". */
export function clearBatchLabel(count: number): string {
  if (count <= 0) return "Nothing to clear";
  if (count === 1) return "Clear the 1 that can be cleared";
  return `Clear the ${count} that can be cleared`;
}

export function clearConfirmTitle(count: number): string {
  if (count === 1) return "Clear this stuck link?";
  return `Clear the ${count} that can be cleared?`;
}

export function clearConfirmConsequence(count: number): string {
  if (count === 1) {
    return "The member can try opening the shop again. They will not get a second tracking link from this clear.";
  }
  return `The ${count} members can try opening the shop again. None of them will get a second tracking link from this clear.`;
}

export function refusalReasonWords(reason: AdminV2StuckClearRefusal): string {
  switch (reason) {
    case "not_stuck":
      return "it is not stuck anymore — the lease has not expired or the row already moved on";
    case "provider_status_code_present":
      return "the partner responded, so this attempt was never unanswered";
    case "deeplink_exists":
      return "a link was already issued to this member — clearing could hand out a second one";
    case "deeplink_review_required":
      return "evidence needs review — investigate before changing this reservation";
    case "auto_adoption_not_proven":
      return "automatic adoption could not prove one exact trusted link — manual review is required";
    case "not_found":
      return "the reservation could not be found — it may already have been cleared";
    default: {
      const _exhaustive: never = reason;
      return `the API refused (${String(_exhaustive)})`;
    }
  }
}
