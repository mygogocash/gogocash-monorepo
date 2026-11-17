import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  SupportMessage,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  SupportRetentionPort,
  type SupportRetentionDuePage,
  type SupportRetentionDueThread,
} from './support-retention.port';

type DueThreadRow = {
  _id: Types.ObjectId;
  gogocash_user_id?: Types.ObjectId | null;
  retain_until: Date;
};

/**
 * `SupportRetentionPort` on MongoDB, the `support_threads` and
 * `support_messages` collections (#6468 Part 3). Each method sends the
 * command `SupportRetentionService` sent before the move, call for call: the
 * same filters, sort, limit and projection, a lean read, and no `.exec()`.
 * The ids cross the port as hex; the driver still sees `ObjectId`s. A store
 * failure is left to throw. Nothing here logs.
 */
@Injectable()
export class MongoSupportRetentionAdapter extends SupportRetentionPort {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
  ) {
    super();
  }

  async countUnscheduledThreads(): Promise<number> {
    return await this.threads.countDocuments({ retain_until: null });
  }

  async listDueThreads(
    page: SupportRetentionDuePage,
  ): Promise<SupportRetentionDueThread[]> {
    const after = page.after;
    // Keyset paging on (retain_until, _id), so kept threads (open disputes)
    // at the front can never stall the run.
    const rows = (await this.threads
      .find({
        retain_until: { $lte: page.now },
        ...(after
          ? {
              $or: [
                { retain_until: { $gt: after.retainUntil } },
                {
                  retain_until: after.retainUntil,
                  _id: { $gt: new Types.ObjectId(after.id) },
                },
              ],
            }
          : {}),
      })
      .sort({ retain_until: 1, _id: 1 })
      .limit(page.limit)
      .select({ _id: 1, gogocash_user_id: 1, retain_until: 1 })
      .lean()) as unknown as DueThreadRow[];
    return rows.map((row) => ({
      id: String(row._id),
      memberId: row.gogocash_user_id ? String(row.gogocash_user_id) : null,
      retainUntil: row.retain_until,
    }));
  }

  async countMessagesOf(threadId: string): Promise<number> {
    return await this.messages.countDocuments({
      thread_id: new Types.ObjectId(threadId),
    });
  }

  async deleteMessagesUpTo(
    threadId: string,
    retainUntil: Date,
  ): Promise<number> {
    const removed = await this.messages.deleteMany({
      thread_id: new Types.ObjectId(threadId),
      $or: [
        { createdAt: { $lte: retainUntil } },
        { createdAt: { $exists: false } },
      ],
    });
    return removed.deletedCount ?? 0;
  }

  async deleteThreadIfUnmoved(
    threadId: string,
    retainUntil: Date,
  ): Promise<boolean> {
    const removed = await this.threads.deleteOne({
      _id: new Types.ObjectId(threadId),
      retain_until: retainUntil,
    });
    return Boolean(removed.deletedCount);
  }

  async deleteMessagesOf(threadId: string): Promise<number> {
    const removed = await this.messages.deleteMany({
      thread_id: new Types.ObjectId(threadId),
    });
    return removed.deletedCount ?? 0;
  }
}

/** The retention port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_RETENTION_PORT_PROVIDER: Provider = {
  provide: SupportRetentionPort,
  useClass: MongoSupportRetentionAdapter,
};
