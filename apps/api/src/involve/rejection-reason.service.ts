import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import {
  classifyRejectionReason,
  isConversionRejectionReasonType,
  MAX_PARTNER_NOTE_KEY_LENGTH,
  partnerNoteKey,
  shouldStampRejectionReasonType,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';

import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapDocument,
} from './schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteDocument,
} from './schemas/unmapped-rejection-note.schema';

const EXAMPLE_CONVERSION_LIMIT = 5;
const OVERRIDE_CACHE_TTL_MS = 60_000;
const LIST_DEFAULT_LIMIT = 100;
const LIST_MAX_LIMIT = 500;

export type RejectionNoteOverrides = Readonly<
  Partial<Record<string, ConversionRejectionReasonType>>
>;

export type UnmappedRejectionNoteRow = {
  note_key: string;
  sample_note: string;
  source: string;
  sightings: number;
  first_seen_at: Date;
  last_seen_at: Date;
  example_conversion_ids: number[];
};

/** Saved note → type rows for `GET /admin/rejection-reasons/mapped` (#4201). */
export type SavedRejectionNoteRow = {
  note_key: string;
  sample_note: string | null;
  source: string | null;
  type: ConversionRejectionReasonType;
  mapped_by: string;
  mapped_at: Date;
  sightings: number;
};

export class RejectionNoteMapError extends Error {
  constructor(readonly code: 'note_required' | 'type_invalid') {
    super(code);
    this.name = 'RejectionNoteMapError';
  }
}

/**
 * #3131 — rejection reason bookkeeping.
 *
 * - On ingest, `stampAndQueue` writes `rejection_reason_type` onto a rejected
 *   order's payload and puts a note it could not sort on the team list.
 * - For the HQ admin, `listOpen` reads that list and `mapNote` saves a type
 *   for a note.
 *
 * Nothing here reads or writes a status, an amount or a payout, and nothing
 * here can fail an ingest: a list or mapping read that fails is logged and the
 * order is still stored, typed by the built-in rules.
 */
@Injectable()
export class RejectionReasonService {
  private readonly logger = new Logger(RejectionReasonService.name);
  private overrideCache:
    { at: number; map: RejectionNoteOverrides } | undefined;

  constructor(
    @InjectModel(UnmappedRejectionNote.name)
    private readonly unmappedModel: Model<UnmappedRejectionNoteDocument>,
    @InjectModel(RejectionReasonNoteMap.name)
    private readonly mapModel: Model<RejectionReasonNoteMapDocument>,
  ) {}

  /** The team's mappings, cached for a minute per API instance. */
  async loadOverrides(): Promise<RejectionNoteOverrides> {
    const now = Date.now();
    if (
      this.overrideCache &&
      now - this.overrideCache.at < OVERRIDE_CACHE_TTL_MS
    ) {
      return this.overrideCache.map;
    }
    const rows = await this.mapModel
      .find({}, { note_key: 1, type: 1, _id: 0 })
      .lean()
      .exec();
    const map: Partial<Record<string, ConversionRejectionReasonType>> = {};
    for (const row of rows) {
      if (
        typeof row.note_key === 'string' &&
        isConversionRejectionReasonType(row.type)
      ) {
        map[row.note_key] = row.type;
      }
    }
    this.overrideCache = { at: now, map };
    return map;
  }

  /**
   * Sets `rejection_reason_type` on `conversion` (in place) when it is a
   * rejected order, and queues a note the rules could not sort. Any other row
   * is left exactly as it came in. `source` and the order's `raw` payload let
   * an Optimise rejection code or a partner status word type it (#3131 S1).
   */
  async stampAndQueue(
    conversion: Record<string, unknown>,
    source = 'involve',
  ): Promise<void> {
    if (!shouldStampRejectionReasonType(conversion)) {
      return;
    }
    let overrides: RejectionNoteOverrides = {};
    try {
      overrides = await this.loadOverrides();
    } catch (error) {
      this.logger.warn(
        `rejection_reason_overrides_unavailable reason=${errorName(error)}`,
      );
    }
    const note = conversion.affiliate_remarks;
    const classified = classifyRejectionReason({
      note,
      status: conversion.conversion_status,
      overrides,
      source,
      raw: conversion.raw,
    });
    conversion.rejection_reason_type = classified.type;

    if (!classified.unmapped || !classified.noteKey) {
      return;
    }
    try {
      await this.queueUnmapped({
        noteKey: classified.noteKey,
        sampleNote: typeof note === 'string' ? note.trim() : '',
        source,
        conversionId: conversion.conversion_id,
      });
    } catch (error) {
      this.logger.warn(
        `unmapped_rejection_note_queue_failed note_key_length=${classified.noteKey.length} reason=${errorName(error)}`,
      );
    }
  }

  /**
   * Upserts the note's list row, then counts the order.
   *
   * A row the team already closed stays closed (`open` is only set on
   * insert): a note seen again in the minute before the mapping cache
   * refreshes must not reopen it.
   *
   * The nightly re-read sees the same rejected order again and again, so an
   * order is counted once: `sightings` and `example_conversion_ids` only move
   * when the conversion id is not already among the recent examples.
   */
  async queueUnmapped(input: {
    noteKey: string;
    sampleNote: string;
    source: string;
    conversionId: unknown;
  }): Promise<void> {
    const now = new Date();
    const conversionId = Number(input.conversionId);
    const hasConversionId =
      Number.isSafeInteger(conversionId) && conversionId > 0;

    await this.unmappedModel.updateOne(
      { note_key: input.noteKey },
      {
        $set: {
          sample_note:
            input.sampleNote.slice(0, MAX_PARTNER_NOTE_KEY_LENGTH) ||
            input.noteKey,
          source: input.source,
          last_seen_at: now,
        },
        $setOnInsert: {
          first_seen_at: now,
          open: true,
          sightings: 0,
          example_conversion_ids: [],
        },
      },
      { upsert: true },
    );
    if (!hasConversionId) {
      await this.unmappedModel.updateOne(
        { note_key: input.noteKey },
        { $inc: { sightings: 1 } },
      );
      return;
    }
    await this.unmappedModel.updateOne(
      {
        note_key: input.noteKey,
        example_conversion_ids: mongoose.trusted({ $ne: conversionId }),
      },
      {
        $inc: { sightings: 1 },
        $push: {
          example_conversion_ids: mongoose.trusted({
            $each: [conversionId],
            $slice: -EXAMPLE_CONVERSION_LIMIT,
          }),
        },
      },
    );
  }

  /** Open notes, most recently seen first. */
  async listOpen(limit?: number): Promise<UnmappedRejectionNoteRow[]> {
    const bounded = this.boundListLimit(limit);
    const rows = await this.unmappedModel
      .find({ open: true })
      .sort({ last_seen_at: -1 })
      .limit(bounded)
      .lean()
      .exec();
    return rows.map((row) => ({
      note_key: String(row.note_key),
      sample_note: String(row.sample_note),
      source: String(row.source ?? 'involve'),
      sightings: Number(row.sightings) || 0,
      first_seen_at: row.first_seen_at,
      last_seen_at: row.last_seen_at,
      example_conversion_ids: Array.isArray(row.example_conversion_ids)
        ? row.example_conversion_ids.map(Number).filter(Number.isFinite)
        : [],
    }));
  }

  /**
   * Saved note→type mappings, newest save first (#4201 / BE-15). Joins closed
   * unmapped rows for sample_note / source / sightings when the note was once
   * on the unsorted list; typed-before-list notes still appear with nulls and
   * zero sightings.
   */
  async listMapped(limit?: number): Promise<SavedRejectionNoteRow[]> {
    const bounded = this.boundListLimit(limit);
    const maps = await this.mapModel
      .find({})
      .sort({ mapped_at: -1 })
      .limit(bounded)
      .lean()
      .exec();
    if (maps.length === 0) return [];

    const keys = maps.map((row) => String(row.note_key));
    const closed = await this.unmappedModel
      .find({ note_key: mongoose.trusted({ $in: keys }) })
      .lean()
      .exec();
    const byKey = new Map<
      string,
      { sample_note: string; source: string; sightings: number }
    >();
    for (const row of closed) {
      const key = String(row.note_key);
      const existing = byKey.get(key);
      const sightings = Number(row.sightings) || 0;
      if (!existing || sightings > existing.sightings) {
        byKey.set(key, {
          sample_note: String(row.sample_note ?? ''),
          source: String(row.source ?? 'involve'),
          sightings,
        });
      }
    }

    const items: SavedRejectionNoteRow[] = [];
    for (const row of maps) {
      if (!isConversionRejectionReasonType(row.type)) continue;
      const noteKey = String(row.note_key);
      const fromList = byKey.get(noteKey);
      items.push({
        note_key: noteKey,
        sample_note: fromList?.sample_note?.trim()
          ? fromList.sample_note
          : null,
        source: fromList?.source ?? null,
        type: row.type,
        mapped_by: String(row.mapped_by ?? ''),
        mapped_at: row.mapped_at,
        sightings: fromList?.sightings ?? 0,
      });
    }
    return items;
  }

  private boundListLimit(limit?: number): number {
    return typeof limit === 'number' && Number.isFinite(limit)
      ? Math.min(Math.max(Math.trunc(limit), 1), LIST_MAX_LIMIT)
      : LIST_DEFAULT_LIMIT;
  }

  /**
   * Saves the team's type for a note and closes its list row. Affects orders
   * ingested from now on; stored orders are re-typed only by the backfill.
   */
  async mapNote(input: {
    note: string;
    type: ConversionRejectionReasonType;
    actorId: string;
  }): Promise<{
    note_key: string;
    type: ConversionRejectionReasonType;
    previous_type: ConversionRejectionReasonType | null;
  }> {
    const noteKey = partnerNoteKey(
      typeof input.note === 'string' ? input.note : '',
    );
    if (!noteKey) {
      throw new RejectionNoteMapError('note_required');
    }
    if (!isConversionRejectionReasonType(input.type)) {
      throw new RejectionNoteMapError('type_invalid');
    }
    const now = new Date();
    const previous = await this.mapModel
      .findOneAndUpdate(
        { note_key: noteKey },
        {
          $set: {
            type: input.type,
            mapped_by: input.actorId,
            mapped_at: now,
          },
        },
        { upsert: true, returnDocument: 'before' },
      )
      .lean()
      .exec();
    await this.unmappedModel.updateMany(
      { note_key: noteKey },
      {
        $set: {
          open: false,
          mapped_type: input.type,
          mapped_by: input.actorId,
          mapped_at: now,
        },
      },
    );
    this.overrideCache = undefined;
    const previousType = (previous as { type?: unknown } | null)?.type;
    return {
      note_key: noteKey,
      type: input.type,
      previous_type: isConversionRejectionReasonType(previousType)
        ? previousType
        : null,
    };
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
