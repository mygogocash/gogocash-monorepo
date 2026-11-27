import type { ConversionRejectionReasonType } from 'src/common/conversion-rejection-reason';

/**
 * The rejection-reason lists and mappings (#3131), as a port of the data-access
 * layer (#6398 Part 3). `RejectionReasonService` reads and writes the team's
 * note-to-type map and the unsorted-note list through it.
 * `MongoRejectionReasonAdapter` is the MongoDB side. Every adapter runs
 * `rejection-reason.port.contract.ts`.
 */

/** One row of the team's saved note-to-type map, as the override cache reads it. */
export type RejectionMappingOverrideRow = {
  note_key: unknown;
  type: unknown;
};

/** One open or closed row of the unsorted-note list, as the admin list reads it. */
export type RejectionUnmappedStoreRow = {
  note_key: unknown;
  sample_note: unknown;
  source?: unknown;
  sightings?: unknown;
  first_seen_at: Date;
  last_seen_at: Date;
  example_conversion_ids?: unknown;
};

/** One saved mapping row, as the mapped list reads it. */
export type RejectionMappingStoreRow = {
  note_key: unknown;
  type: unknown;
  mapped_by?: unknown;
  mapped_at: Date;
};

/** A closed list row joined for sample text and sightings on the mapped list. */
export type RejectionUnmappedSummaryRow = {
  note_key: unknown;
  sample_note?: unknown;
  source?: unknown;
  sightings?: unknown;
};

export abstract class RejectionReasonPort {
  /** Every saved note-to-type row: `note_key` and `type` only. */
  abstract loadMappingOverrideRows(): Promise<RejectionMappingOverrideRow[]>;

  /**
   * Upserts the list row for the note, then counts the order when `conversionId`
   * is a positive safe integer; otherwise increments sightings once.
   */
  abstract queueUnmapped(input: {
    noteKey: string;
    sampleNote: string;
    source: string;
    conversionId: unknown;
    maxSampleLength: number;
    exampleConversionLimit: number;
  }): Promise<void>;

  /** Open notes, most recently seen first, at most `limit` rows. */
  abstract listOpenUnmapped(
    limit: number,
  ): Promise<RejectionUnmappedStoreRow[]>;

  /** Saved mappings, newest save first, at most `limit` rows. */
  abstract listSavedMappings(
    limit: number,
  ): Promise<RejectionMappingStoreRow[]>;

  /** Closed or open list rows whose `note_key` is one of `keys`. */
  abstract findUnmappedSummaries(
    keys: readonly string[],
  ): Promise<RejectionUnmappedSummaryRow[]>;

  /**
   * Saves the team's type for a note. Returns the row before the write, or
   * null on insert.
   */
  abstract upsertMapping(input: {
    noteKey: string;
    type: ConversionRejectionReasonType;
    actorId: string;
    mappedAt: Date;
  }): Promise<RejectionMappingOverrideRow | null>;

  /** Closes every list row for the note and stamps the mapping metadata. */
  abstract closeUnmappedForNote(input: {
    noteKey: string;
    type: ConversionRejectionReasonType;
    actorId: string;
    mappedAt: Date;
  }): Promise<void>;
}
