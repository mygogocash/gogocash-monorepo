import type { Types } from 'mongoose';

/** Purges the account's rows, counts deletions, and propagates store errors. */
export abstract class UserErasurePort {
  abstract deleteQuestActivity(actorKey: string): Promise<ErasureDeleteCount>;
  abstract deleteWithdrawMethods(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount>;
  abstract deleteDataExportClaim(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount>;
  abstract deleteNotificationLedger(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount>;
  abstract deletePushDevices(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount>;
  abstract deleteNotificationPreferences(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount>;
  abstract deletePushRetries(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount>;
}

export type ErasureDeleteCount = { deletedCount: number };
