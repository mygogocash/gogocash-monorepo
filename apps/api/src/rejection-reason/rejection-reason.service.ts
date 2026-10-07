import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  classifyRejectionReason,
  normalizePartnerNoteKey,
} from './rejection-reason.classify';
import {
  isRejectionReasonType,
  type RejectionReasonType,
} from './rejection-reason.types';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapDocument,
} from './schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteDocument,
} from './schemas/unmapped-rejection-note.schema';

/**
 * Stamp `rejection_reason_type` at ingest and maintain the HQ unmapped /
 * override tables (#3131).
 */
@Injectable()
export class RejectionReasonService {
  private readonly logger = new Logger(RejectionReasonService.name);

  private overrideCache: {
    at: number;
    map: ReadonlyMap<string, RejectionReasonType>;
  } | null = null;

  private static readonly OVERRIDE_CACHE_MS = 30_000;

  constructor(
    @InjectModel(UnmappedRejectionNote.name)
    private readonly unmappedModel: Model<UnmappedRejectionNoteDocument>,
    @InjectModel(RejectionReasonNoteMap.name)
    private readonly noteMapModel: Model<RejectionReasonNoteMapDocument>,
  ) {}

  async stampAndQueue(conversion: Record<string, unknown>): Promise<void> {
    try {
      const overrides = await this.loadNoteOverrides();
      const classified = classifyRejectionReason({
        affiliateRemarks:
          typeof conversion.affiliate_remarks === 'string'
            ? conversion.affiliate_remarks
            : '',
        conversionStatus:
          typeof conversion.conversion_status === 'string'
            ? conversion.conversion_status
            : '',
        noteOverrides: overrides,
      });

      if (!classified.type) {
        return;
      }

      conversion.rejection_reason_type = classified.type;

      if (classified.unmapped && classified.noteKey) {
        await this.queueUnmappedNote(
          classified.noteKey,
          String(conversion.affiliate_remarks ?? ''),
        );
      }
    } catch (error) {
      this.logger.warn(
        `rejection_reason_stamp_failed conversion_id=${String(
          conversion.conversion_id,
        )} reason=${error instanceof Error ? error.name : 'UnknownError'}`,
      );
    }
  }

  async loadNoteOverrides(): Promise<ReadonlyMap<string, RejectionReasonType>> {
    const now = Date.now();
    if (
      this.overrideCache &&
      now - this.overrideCache.at < RejectionReasonService.OVERRIDE_CACHE_MS
    ) {
      return this.overrideCache.map;
    }
    const rows = await this.noteMapModel
      .find({}, { note_key: 1, reason_type: 1 })
      .lean()
      .exec();
    const map = new Map<string, RejectionReasonType>();
    for (const row of rows) {
      if (
        typeof row.note_key === 'string' &&
        isRejectionReasonType(row.reason_type)
      ) {
        map.set(row.note_key, row.reason_type);
      }
    }
    this.overrideCache = { at: now, map };
    return map;
  }

  async listUnmapped(limit = 100): Promise<
    Array<{
      note_key: string;
      sample_note: string;
      hit_count: number;
      first_seen_at: Date;
      last_seen_at: Date;
    }>
  > {
    const capped = Math.min(Math.max(1, Math.floor(limit)), 500);
    const rows = await this.unmappedModel
      .find({ mapped_at: { $exists: false } })
      .sort({ last_seen_at: -1 })
      .limit(capped)
      .lean()
      .exec();
    return rows.map((row) => ({
      note_key: row.note_key,
      sample_note: row.sample_note,
      hit_count: row.hit_count,
      first_seen_at: row.first_seen_at,
      last_seen_at: row.last_seen_at,
    }));
  }

  async mapNote(input: {
    note: string;
    reasonType: RejectionReasonType;
    mappedBy?: string;
  }): Promise<{ note_key: string; reason_type: RejectionReasonType }> {
    const noteKey = normalizePartnerNoteKey(input.note);
    if (!noteKey) {
      throw new Error('empty_note');
    }
    if (!isRejectionReasonType(input.reasonType)) {
      throw new Error('invalid_reason_type');
    }
    const now = new Date();
    await this.noteMapModel.findOneAndUpdate(
      { note_key: noteKey },
      {
        $set: {
          note_key: noteKey,
          sample_note: input.note.trim(),
          reason_type: input.reasonType,
          mapped_by: input.mappedBy,
          mapped_at: now,
        },
      },
      { upsert: true },
    );
    await this.unmappedModel.updateOne(
      { note_key: noteKey },
      { $set: { mapped_at: now } },
    );
    this.overrideCache = null;
    return { note_key: noteKey, reason_type: input.reasonType };
  }

  private async queueUnmappedNote(
    noteKey: string,
    sampleNote: string,
  ): Promise<void> {
    const now = new Date();
    await this.unmappedModel.updateOne(
      { note_key: noteKey },
      {
        $set: {
          sample_note: sampleNote.trim() || noteKey,
          last_seen_at: now,
        },
        $setOnInsert: {
          note_key: noteKey,
          first_seen_at: now,
          hit_count: 0,
        },
        $inc: { hit_count: 1 },
        $unset: { mapped_at: 1 },
      },
      { upsert: true },
    );
  }
}
