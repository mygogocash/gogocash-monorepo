import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  classifyRejectionReason,
  isConversionRejectionReasonType,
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

/**
 * #3131 — stamp rejection_reason_type on ingest, queue unknown notes, expose
 * admin list + map. Never touches member screens.
 */
@Injectable()
export class RejectionReasonService {
  private readonly logger = new Logger(RejectionReasonService.name);
  private overrideCache:
    | {
        at: number;
        map: Readonly<Partial<Record<string, ConversionRejectionReasonType>>>;
      }
    | undefined;

  constructor(
    @InjectModel(UnmappedRejectionNote.name)
    private readonly unmappedModel: Model<UnmappedRejectionNoteDocument>,
    @InjectModel(RejectionReasonNoteMap.name)
    private readonly mapModel: Model<RejectionReasonNoteMapDocument>,
  ) {}

  async loadOverrides(): Promise<
    Readonly<Partial<Record<string, ConversionRejectionReasonType>>>
  > {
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
   * Mutates `conversion` in place with `rejection_reason_type` when the status
   * is a rejection. Queues unknown notes for the team list. Failures to queue
   * are logged and swallowed — money ingest must not fail closed on a list.
   */
  async stampAndQueue(
    conversion: Record<string, unknown>,
    source = 'involve',
  ): Promise<void> {
    const status = conversion.conversion_status;
    if (!shouldStampRejectionReasonType(status)) {
      return;
    }
    const note = conversion.affiliate_remarks;
    const overrides = await this.loadOverrides();
    const classified = classifyRejectionReason({
      note,
      status,
      overrides,
    });
    conversion.rejection_reason_type = classified.type;

    if (!classified.unmapped || !classified.noteKey) {
      return;
    }
    try {
      await this.recordUnmapped({
        noteKey: classified.noteKey,
        sampleNote:
          typeof note === 'string' ? note.trim() : String(note ?? '').trim(),
        source,
        conversionId: conversion.conversion_id,
      });
    } catch (error) {
      this.logger.warn(
        `unmapped_rejection_note_queue_failed note_key=${classified.noteKey} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  private async recordUnmapped(input: {
    noteKey: string;
    sampleNote: string;
    source: string;
    conversionId: unknown;
  }): Promise<void> {
    const now = new Date();
    const conversionId =
      typeof input.conversionId === 'number'
        ? input.conversionId
        : Number(input.conversionId);
    const hasConversionId = Number.isFinite(conversionId);

    await this.unmappedModel.updateOne(
      { note_key: input.noteKey },
      {
        $set: {
          sample_note: input.sampleNote || input.noteKey,
          source: input.source,
          last_seen_at: now,
          open: true,
        },
        $setOnInsert: {
          note_key: input.noteKey,
          first_seen_at: now,
        },
        $inc: { sightings: 1 },
        ...(hasConversionId
          ? {
              $push: {
                example_conversion_ids: {
                  $each: [conversionId],
                  $slice: -EXAMPLE_CONVERSION_LIMIT,
                },
              },
            }
          : {}),
      },
      { upsert: true },
    );
  }

  async listOpen(limit = 100): Promise<
    Array<{
      note_key: string;
      sample_note: string;
      source: string;
      sightings: number;
      first_seen_at: Date;
      last_seen_at: Date;
      example_conversion_ids: number[];
    }>
  > {
    const rows = await this.unmappedModel
      .find({ open: true })
      .sort({ last_seen_at: -1 })
      .limit(Math.min(Math.max(limit, 1), 500))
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

  async mapNote(input: {
    note: string;
    type: ConversionRejectionReasonType;
    actorId: string;
  }): Promise<{ note_key: string; type: ConversionRejectionReasonType }> {
    const noteKey = partnerNoteKey(input.note);
    if (!noteKey) {
      throw new Error('note_required');
    }
    if (!isConversionRejectionReasonType(input.type)) {
      throw new Error('type_invalid');
    }
    const now = new Date();
    await this.mapModel.findOneAndUpdate(
      { note_key: noteKey },
      {
        $set: {
          note_key: noteKey,
          type: input.type,
          mapped_by: input.actorId,
          mapped_at: now,
        },
      },
      { upsert: true },
    );
    await this.unmappedModel.updateOne(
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
    return { note_key: noteKey, type: input.type };
  }
}
