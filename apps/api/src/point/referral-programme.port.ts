import type {
  AdminActivityService,
  AppendActivityInput,
} from 'src/admin/activity/admin-activity.service';
import type { TransactionToken } from 'src/data-access/transaction.port';

export type ReferralProgrammeStartLineField =
  'inviter_bonus_started_at' | 'referral_v2_started_at';

export type ReferralProgrammeUpdateSpec = {
  $set: Record<string, unknown>;
  $unset?: Record<string, 1>;
};

/**
 * Persistence port for `ReferralProgrammeService`.
 */
export abstract class ReferralProgrammePort {
  abstract readReferralBonusPercent(): Promise<number | null>;

  abstract readProgrammeRow(): Promise<Record<string, unknown> | null>;

  abstract ensureSingletonAndSetStartLine(
    singletonKey: string,
    field: ReferralProgrammeStartLineField,
    stamp: Date,
  ): Promise<Date | null>;

  abstract updateProgramme(params: {
    filterVersion?: Date;
    update: ReferralProgrammeUpdateSpec;
    tx?: TransactionToken;
  }): Promise<{ matchedCount: number }>;

  abstract updateProgrammeReturningPauseBefore(params: {
    filterVersion?: Date;
    update: ReferralProgrammeUpdateSpec;
    tx: TransactionToken;
  }): Promise<{ matched: boolean; beforePaused: boolean }>;

  abstract recordUpdatedAudit(params: {
    adminActivity: AdminActivityService;
    entry: AppendActivityInput;
    tx: TransactionToken;
  }): Promise<void>;
}
