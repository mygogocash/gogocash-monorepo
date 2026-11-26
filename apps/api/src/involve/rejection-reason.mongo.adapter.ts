import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import type { ConversionRejectionReasonType } from 'src/common/conversion-rejection-reason';

import {
  RejectionReasonPort,
  type RejectionMappingOverrideRow,
  type RejectionMappingStoreRow,
  type RejectionUnmappedStoreRow,
  type RejectionUnmappedSummaryRow,
} from './rejection-reason.port';
import {
  RejectionReasonNoteMap,
  type RejectionReasonNoteMapDocument,
} from './schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  type UnmappedRejectionNoteDocument,
} from './schemas/unmapped-rejection-note.schema';

/**
 * `RejectionReasonPort` on MongoDB (#6398 Part 3). The queries are the ones
 * `RejectionReasonService` sent before the move.
 */
@Injectable()
export class MongoRejectionReasonAdapter extends RejectionReasonPort {
  constructor(
    @InjectModel(UnmappedRejectionNote.name)
    private readonly unmappedModel: Model<UnmappedRejectionNoteDocument>,
    @InjectModel(RejectionReasonNoteMap.name)
    private readonly mapModel: Model<RejectionReasonNoteMapDocument>,
  ) {
    super();
  }

  async loadMappingOverrideRows(): Promise<RejectionMappingOverrideRow[]> {
    return this.mapModel
      .find({}, { note_key: 1, type: 1, _id: 0 })
      .lean()
      .exec();
  }

  async queueUnmapped(input: {
    noteKey: string;
    sampleNote: string;
    source: string;
    conversionId: unknown;
    maxSampleLength: number;
    exampleConversionLimit: number;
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
            input.sampleNote.slice(0, input.maxSampleLength) || input.noteKey,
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
        example_conversion_ids: { $ne: conversionId },
      },
      {
        $inc: { sightings: 1 },
        $push: {
          example_conversion_ids: {
            $each: [conversionId],
            $slice: -input.exampleConversionLimit,
          },
        },
      },
    );
  }

  async listOpenUnmapped(limit: number): Promise<RejectionUnmappedStoreRow[]> {
    return this.unmappedModel
      .find({ open: true })
      .sort({ last_seen_at: -1 })
      .limit(limit)
      .lean()
      .exec();
  }

  async listSavedMappings(limit: number): Promise<RejectionMappingStoreRow[]> {
    return this.mapModel
      .find({})
      .sort({ mapped_at: -1 })
      .limit(limit)
      .lean()
      .exec();
  }

  async findUnmappedSummaries(
    keys: readonly string[],
  ): Promise<RejectionUnmappedSummaryRow[]> {
    return this.unmappedModel
      .find({ note_key: { $in: keys } })
      .lean()
      .exec();
  }

  async upsertMapping(input: {
    noteKey: string;
    type: ConversionRejectionReasonType;
    actorId: string;
    mappedAt: Date;
  }): Promise<RejectionMappingOverrideRow | null> {
    return this.mapModel
      .findOneAndUpdate(
        { note_key: input.noteKey },
        {
          $set: {
            type: input.type,
            mapped_by: input.actorId,
            mapped_at: input.mappedAt,
          },
        },
        { upsert: true, returnDocument: 'before' },
      )
      .lean()
      .exec();
  }

  async closeUnmappedForNote(input: {
    noteKey: string;
    type: ConversionRejectionReasonType;
    actorId: string;
    mappedAt: Date;
  }): Promise<void> {
    await this.unmappedModel.updateMany(
      { note_key: input.noteKey },
      {
        $set: {
          open: false,
          mapped_type: input.type,
          mapped_by: input.actorId,
          mapped_at: input.mappedAt,
        },
      },
    );
  }
}

export const REJECTION_REASON_PORT_PROVIDER: Provider = {
  provide: RejectionReasonPort,
  useClass: MongoRejectionReasonAdapter,
};
