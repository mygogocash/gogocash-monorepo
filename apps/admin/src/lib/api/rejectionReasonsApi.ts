import {
  CONVERSION_REJECTION_REASON_TYPES,
  isConversionRejectionReasonType,
  type ConversionRejectionReasonType,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

/*
 * #3131 — partner notes on rejected orders that the rules could not sort into
 * a reason type, and the action that gives one a type. HQ only on the API.
 *
 * - `GET /admin/rejection-reasons/unmapped`: `viewer`.
 * - `POST /admin/rejection-reasons/map`: `approver` + conversion:manage,
 *   written to the admin activity log. It sets the type future rejected
 *   orders with that note are given; it never changes a status, an amount or
 *   a payout, and stored orders are re-typed only by the backfill.
 *
 * The note is the partner's own text. It is shown here because this screen is
 * admin-only; members only ever see the type.
 */

/** Rows asked for per load. The API caps the list at 500. */
export const UNMAPPED_REJECTION_NOTES_LIMIT = 200;

/** Team wording for each type, as the owner listed them on #3131. */
export const REJECTION_REASON_TYPE_LABEL: Readonly<
  Record<ConversionRejectionReasonType, string>
> = {
  cancelled_or_returned: "Cancelled or returned",
  another_link: "Bought through another link / not tracked to us",
  item_no_earn: "Item doesn't earn cashback",
  shop_cant_find: "Shop can't find the order",
  repeat: "Repeat order",
  shop_decided: "Shop's decision (fraud check)",
  other: "Other",
};

export const REJECTION_REASON_TYPE_OPTIONS: ReadonlyArray<{
  value: ConversionRejectionReasonType;
  label: string;
}> = CONVERSION_REJECTION_REASON_TYPES.map((value) => ({
  value,
  label: REJECTION_REASON_TYPE_LABEL[value],
}));

export type UnmappedRejectionNote = {
  /** The normalised note the mapping is keyed by. */
  noteKey: string;
  /** The latest note as the partner sent it. Admin only. */
  sampleNote: string;
  /** Partner feed the note came from, e.g. `involve`. */
  source: string;
  /** Rejected orders seen with this note. */
  sightings: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  /** The few most recent conversion ids carrying this note. */
  exampleConversionIds: number[];
};

export type MappedRejectionNote = {
  noteKey: string;
  type: ConversionRejectionReasonType;
  previousType: ConversionRejectionReasonType | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isoOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function toRow(value: unknown): UnmappedRejectionNote[] {
  if (!isRecord(value)) return [];
  const noteKey = typeof value.note_key === "string" ? value.note_key : "";
  if (!noteKey) return [];
  const sightings = Number(value.sightings);
  return [
    {
      noteKey,
      sampleNote:
        typeof value.sample_note === "string" && value.sample_note !== ""
          ? value.sample_note
          : noteKey,
      source: typeof value.source === "string" ? value.source : "",
      sightings:
        Number.isFinite(sightings) && sightings > 0 ? Math.trunc(sightings) : 0,
      firstSeenAt: isoOrNull(value.first_seen_at),
      lastSeenAt: isoOrNull(value.last_seen_at),
      exampleConversionIds: (Array.isArray(value.example_conversion_ids)
        ? value.example_conversion_ids
        : []
      )
        .map(Number)
        .filter((id) => Number.isSafeInteger(id) && id > 0),
    },
  ];
}

/** Open notes, most recently seen first (the API's order). */
export async function listUnmappedRejectionNotes(): Promise<
  UnmappedRejectionNote[]
> {
  const { data } = await client.get<unknown>(
    "/admin/rejection-reasons/unmapped",
    { params: { limit: UNMAPPED_REJECTION_NOTES_LIMIT } },
  );
  const items = isRecord(data) && Array.isArray(data.items) ? data.items : [];
  return items.flatMap(toRow);
}

/**
 * Saves the team's type for a note. Pass the row's `noteKey`: the API keys
 * the mapping by the normalised note, so the key maps the same row the list
 * showed.
 */
export async function mapRejectionNote(input: {
  note: string;
  type: ConversionRejectionReasonType;
}): Promise<MappedRejectionNote> {
  const { data } = await client.post<unknown>("/admin/rejection-reasons/map", {
    note: input.note,
    type: input.type,
  });
  const body = isRecord(data) ? data : {};
  return {
    noteKey: typeof body.note_key === "string" ? body.note_key : input.note,
    type: isConversionRejectionReasonType(body.type) ? body.type : input.type,
    previousType: isConversionRejectionReasonType(body.previous_type)
      ? body.previous_type
      : null,
  };
}
