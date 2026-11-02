import type { InvolveTrackingHopClass, TrackingLivenessRow } from "@/types/api";

import type { ChartColor } from "../ui/SummaryFrames";
import type { StatusTone } from "../ui/statusTones";

/** The four frames on board 1A that filter the list. */
export const LIVENESS_FRAME_HOPS = [
  "merchant",
  "paused_interstitial",
  "identity_remap",
  "never_probed",
] as const satisfies readonly InvolveTrackingHopClass[];

export type LivenessFrameHop = (typeof LIVENESS_FRAME_HOPS)[number];

export type LivenessSource = TrackingLivenessRow["source"];

/** Board words for where a tracking link lands. */
export function hopLandingWords(hop: InvolveTrackingHopClass): string {
  switch (hop) {
    case "merchant":
      return "Lands on the shop";
    case "paused_interstitial":
      return "Stops at a paused page";
    case "identity_remap":
      return "Partner moved the link";
    case "never_probed":
      return "Not tested yet";
    case "unknown":
      return "Could not tell";
    default: {
      const _exhaustive: never = hop;
      return _exhaustive;
    }
  }
}

/** Frame colours for the four 1A filters. */
export function hopFrameColor(hop: LivenessFrameHop): ChartColor {
  switch (hop) {
    case "merchant":
      return "green";
    case "paused_interstitial":
      return "gold";
    case "identity_remap":
      return "blue";
    case "never_probed":
      return "grey";
    default: {
      const _exhaustive: never = hop;
      return _exhaustive;
    }
  }
}

export function sourceLabel(source: LivenessSource): string {
  switch (source) {
    case "involve":
      return "Involve";
    case "accesstrade":
      return "AccessTrade";
    case "optimise":
      return "Optimise";
    case "impact":
      return "Impact";
    default: {
      const _exhaustive: never = source;
      return _exhaustive;
    }
  }
}

export function sourceTone(source: LivenessSource): StatusTone {
  switch (source) {
    case "involve":
      return "info";
    case "accesstrade":
      return "plus";
    case "optimise":
      return "warning";
    case "impact":
      return "violet";
    default: {
      const _exhaustive: never = source;
      return _exhaustive;
    }
  }
}

/** Members see the brand when partner availability is available. */
export function membersVisibility(
  availability: TrackingLivenessRow["partner_availability"],
): { label: string; tone: StatusTone } {
  if (availability === "available") {
    return { label: "Shown", tone: "positive" };
  }
  if (availability === "unavailable") {
    return { label: "Hidden", tone: "danger" };
  }
  return { label: "Unknown", tone: "neutral" };
}

/**
 * Problems first: paused, moved, could-not-tell, not tested, then lands on
 * the shop. Stable within a class by offer name.
 */
const PROBLEM_ORDER: Record<InvolveTrackingHopClass, number> = {
  paused_interstitial: 0,
  identity_remap: 1,
  unknown: 2,
  never_probed: 3,
  merchant: 4,
};

export function sortProblemsFirst(
  rows: readonly TrackingLivenessRow[],
): TrackingLivenessRow[] {
  return [...rows].sort((a, b) => {
    const byHop = PROBLEM_ORDER[a.hop_class] - PROBLEM_ORDER[b.hop_class];
    if (byHop !== 0) return byHop;
    const nameA = (a.offer_name_display || a.offer_name).toLowerCase();
    const nameB = (b.offer_name_display || b.offer_name).toLowerCase();
    return nameA.localeCompare(nameB);
  });
}

export function brandTitle(row: TrackingLivenessRow): string {
  return row.offer_name_display || row.offer_name;
}

/** Offer id line; when the partner remapped, show old → new. */
export function offerIdLine(row: TrackingLivenessRow): string {
  if (row.provider_offer_id && row.provider_offer_id !== row.offer_id) {
    return `${row.offer_id} → ${row.provider_offer_id}`;
  }
  return String(row.offer_id);
}

/**
 * The one primary row action from the boards: Re-link a moved Involve link,
 * or Show again a brand that lands on the shop again. Probe is secondary.
 */
export type LivenessRowAction =
  | { kind: "relink"; label: "Re-link" }
  | { kind: "show_again"; label: "Show again" }
  | { kind: "test"; label: "Test again" }
  | { kind: "none"; label: null };

export function primaryRowAction(row: TrackingLivenessRow): LivenessRowAction {
  if (row.can_relink) {
    return { kind: "relink", label: "Re-link" };
  }
  if (row.can_unhide && row.hop_class === "merchant") {
    return { kind: "show_again", label: "Show again" };
  }
  if (row.hop_class !== "never_probed") {
    return { kind: "test", label: "Test again" };
  }
  return { kind: "test", label: "Test again" };
}

/** Relink and Involve-feed sync stay Involve-only on the server. */
export function isInvolveSource(source: LivenessSource): boolean {
  return source === "involve";
}

export function summaryCount(
  summary: Record<string, number | string | null> | undefined,
  key: LivenessFrameHop | "unknown" | "unavailable_count",
): number {
  const value = summary?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
