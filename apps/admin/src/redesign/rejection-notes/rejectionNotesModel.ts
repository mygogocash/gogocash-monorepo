/**
 * Page 19 · Rejection notes (#4204): the words and sums the page draws, kept
 * out of the components so each rule has one test.
 */
import {
  isConversionRejectionReasonType,
  type AdminV2SavedRejectionNote,
  type AdminV2UnmappedRejectionNote,
  type ConversionRejectionReasonType,
} from "@gogocash/contracts";

import { REJECTION_REASON_TYPE_LABEL } from "@/lib/api/rejectionReasonsApi";

import { formatDateTimeLine } from "../format";
import type { FilterBarOption } from "../ui/FilterBar";

export type RejectionNotesTab = "waiting" | "saved";

/** Rows asked for per list, as the classic page asks. The API caps at 500. */
export const REJECTION_NOTES_LIMIT = 200;

export const REJECTION_NOTES_PATH = "/conversion/rejection-notes";
export const SAVED_NOTES_PATH = `${REJECTION_NOTES_PATH}?tab=saved`;

/** `?tab=saved` is the Saved notes tab (1D); anything else is Waiting (1A). */
export function parseRejectionNotesTab(
  value: string | null,
): RejectionNotesTab {
  return value === "saved" ? "saved" : "waiting";
}

/** The team's words for a type. A type added later reads as Other (contract rule). */
export function reasonTypeLabel(type: unknown): string {
  return REJECTION_REASON_TYPE_LABEL[
    isConversionRejectionReasonType(type) ? type : "other"
  ];
}

const PARTNER_NAMES: Readonly<Record<string, string>> = {
  involve: "Involve Asia",
  optimise: "Optimise",
  accesstrade: "Accesstrade",
  impact: "Impact",
};

/** The partner network's name; an unknown one as the API sent it. */
export function partnerName(source: string | null): string {
  const key = (source ?? "").trim();
  if (!key) return "Unknown partner";
  return PARTNER_NAMES[key.toLowerCase()] ?? key;
}

const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** `1,476`. */
export function formatCount(value: number): string {
  return COUNT.format(Number.isFinite(value) ? value : 0);
}

function countWords(value: number, one: string, many: string): string {
  return `${formatCount(value)} ${value === 1 ? one : many}`;
}

/** The two frames: notes waiting, and the rejected orders behind them. */
export function waitingTotals(rows: readonly AdminV2UnmappedRejectionNote[]): {
  notes: number;
  orders: number;
} {
  return {
    notes: rows.length,
    orders: rows.reduce(
      (sum, row) =>
        sum + (Number.isFinite(row.sightings) ? Math.max(0, row.sightings) : 0),
      0,
    ),
  };
}

/** The note in quotes, as the board writes it. */
export function quotedNote(text: string): string {
  return `“${text}”`;
}

/** A saved note's text: the partner's own words, else the matched key. */
export function savedNoteText(row: AdminV2SavedRejectionNote): string {
  return row.sample_note?.trim() || row.note_key;
}

/** "Involve Asia · 1,476 orders · Last seen 27/10/2026 · 16:10". */
export function noteSummary(row: AdminV2UnmappedRejectionNote): string {
  return [
    partnerName(row.source),
    countWords(row.sightings, "order", "orders"),
    `Last seen ${formatDateTimeLine(row.last_seen_at)}`,
  ].join(" · ");
}

/** All partners, then each partner on the list once, by name. */
export function partnerOptions(
  rows: readonly AdminV2UnmappedRejectionNote[],
): FilterBarOption[] {
  const seen = new Map<string, string>();
  for (const row of rows) {
    if (!seen.has(row.source)) seen.set(row.source, partnerName(row.source));
  }
  return [
    { value: "", label: "All partners" },
    ...[...seen.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
}

/**
 * The partner filter and the search on the loaded list (the server has
 * neither). Every word typed must be in the note, in any case.
 */
export function filterWaitingNotes(
  rows: readonly AdminV2UnmappedRejectionNote[],
  filters: { partner: string; search: string },
): AdminV2UnmappedRejectionNote[] {
  const words = filters.search.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (filters.partner && row.source !== filters.partner) return false;
    if (words.length === 0) return true;
    const text = `${row.sample_note} ${row.note_key}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * 1B: the type, the type it replaced when another admin saved this note
 * first, and what the save reaches. The server types only orders ingested
 * after the save (`mapNote`); the orders already seen were stored as Other
 * and keep it until the backfill re-types them, so the message says so.
 */
export function savedMessage(input: {
  type: ConversionRejectionReasonType;
  previous_type: ConversionRejectionReasonType | null;
  sightings: number;
}): string {
  const parts = [`Saved as ${quotedNote(reasonTypeLabel(input.type))}.`];
  if (input.previous_type && input.previous_type !== input.type) {
    parts.push(`It was ${quotedNote(reasonTypeLabel(input.previous_type))}.`);
  }
  parts.push("Rejected orders with this note get it from now on.");
  const seen = Number.isFinite(input.sightings) ? input.sightings : 0;
  if (seen > 0 && input.type !== "other") {
    parts.push(
      seen === 1
        ? `The 1 already seen keeps ${quotedNote(reasonTypeLabel("other"))} until it is re-typed.`
        : `The ${formatCount(seen)} already seen keep ${quotedNote(reasonTypeLabel("other"))} until they are re-typed.`,
    );
  }
  return parts.join(" ");
}

/** The orders frame's foot: the cap first, else what members see. */
export function waitingOrdersFoot(noteCount: number): string {
  return noteCount >= REJECTION_NOTES_LIMIT
    ? `Counted from the ${REJECTION_NOTES_LIMIT} notes shown`
    : "Members see “Other” on these orders";
}

/** Under Saved notes when the list is cut at the cap; the newest saves come first. */
export function savedNotesCapLine(noteCount: number): string | null {
  return noteCount >= REJECTION_NOTES_LIMIT
    ? `Showing the ${REJECTION_NOTES_LIMIT} most recently saved`
    : null;
}

/** 1D: the new type and the one it replaced. */
export function changedMessage(input: {
  type: ConversionRejectionReasonType;
  previous_type: ConversionRejectionReasonType | null;
}): string {
  const now = `Changed to ${quotedNote(reasonTypeLabel(input.type))}.`;
  return input.previous_type
    ? `${now} It was ${quotedNote(reasonTypeLabel(input.previous_type))}.`
    : now;
}

/** "admin@gogocash.co · 20/10/2026 · 14:00"; a removed admin keeps their id. */
export function savedByLine(
  row: Pick<
    AdminV2SavedRejectionNote,
    "mapped_by" | "mapped_by_label" | "mapped_at"
  >,
): string {
  const who =
    row.mapped_by_label?.trim() ||
    `Admin ${row.mapped_by} (no longer an admin)`;
  return `${who} · ${formatDateTimeLine(row.mapped_at)}`;
}

/** The Conversions list, filtered to one example order. */
export function exampleOrderHref(conversionId: number): string {
  return `/conversion?key=conversion_id&search=${encodeURIComponent(String(conversionId))}`;
}

/**
 * A 404 on the saved list means the API in use has no such route yet (#4201
 * not deployed there): the board shows "Waiting on the server", never
 * "Could not load". The admin axios client rejects with the response itself.
 */
export function isRouteNotLive(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}
