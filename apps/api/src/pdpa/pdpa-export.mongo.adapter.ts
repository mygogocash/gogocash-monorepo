import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  PdpaExportPort,
  type CountedExportRequest,
  type ExportRequestInsert,
  type ExportSlotClaim,
} from './pdpa-export.port';
import { DataExportClaim } from './schemas/data-export-claim.schema';
import { DataExportRequest } from './schemas/data-export-request.schema';

/**
 * `PdpaExportPort` on MongoDB (#6399 Part 3). The commands are the ones
 * `PdpaExportService` sent before the move: `updateOne` upsert for the
 * slot, `deleteOne` to give it back, `create` for the request row, and
 * `findOne` + `sort` + `lean` (no `exec`) for the 24-hour check. A held
 * slot is a duplicate key of code 11000 only, as the service treated it.
 */
@Injectable()
export class MongoPdpaExportAdapter extends PdpaExportPort {
  constructor(
    @InjectModel(DataExportRequest.name)
    private readonly requestModel: Model<DataExportRequest>,
    @InjectModel(DataExportClaim.name)
    private readonly claimModel: Model<DataExportClaim>,
  ) {
    super();
  }

  async claimSlot(input: ExportSlotClaim): Promise<'claimed' | 'held'> {
    try {
      await this.claimModel.updateOne(
        {
          _id: new Types.ObjectId(input.memberId),
          claimedAt: { $lt: input.staleBefore },
        },
        { $set: { claimedAt: input.now, token: input.token } },
        { upsert: true },
      );
      return 'claimed';
    } catch (error: unknown) {
      if (isDuplicateKey(error)) return 'held';
      throw error;
    }
  }

  async releaseSlot(memberId: string, token: string): Promise<void> {
    await this.claimModel.deleteOne({
      _id: new Types.ObjectId(memberId),
      token,
    });
  }

  async insertRequest(row: ExportRequestInsert): Promise<{ id: string }> {
    const created =
      row.status === 'failed'
        ? await this.requestModel.create({
            userId: new Types.ObjectId(row.userId),
            requestedAt: row.requestedAt,
            status: 'failed',
            sizeBytes: row.sizeBytes,
            mayHaveBeenDelivered: row.mayHaveBeenDelivered,
          })
        : await this.requestModel.create({
            userId: new Types.ObjectId(row.userId),
            requestedAt: row.requestedAt,
            delivery: row.delivery,
            status: 'sent',
            sizeBytes: row.sizeBytes,
          });
    return { id: String(created._id) };
  }

  async findLatestCounted(
    userId: string,
    since: Date,
  ): Promise<CountedExportRequest | null> {
    const recent = (await this.requestModel
      .findOne({
        userId: new Types.ObjectId(userId),
        requestedAt: { $gte: since },
        $or: [{ status: 'sent' }, { mayHaveBeenDelivered: true }],
      })
      .sort({ requestedAt: -1 })
      .lean()) as {
      status?: string;
      mayHaveBeenDelivered?: boolean;
    } | null;
    if (!recent) return null;
    const answer: CountedExportRequest = { status: String(recent.status) };
    if (typeof recent.mayHaveBeenDelivered === 'boolean') {
      answer.mayHaveBeenDelivered = recent.mayHaveBeenDelivered;
    }
    return answer;
  }
}

/** The code `PdpaExportService` treated as a held slot before the move. */
function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

export const PDPA_EXPORT_PORT_PROVIDER: Provider = {
  provide: PdpaExportPort,
  useClass: MongoPdpaExportAdapter,
};
