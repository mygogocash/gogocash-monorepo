import { Injectable, Logger, Optional } from '@nestjs/common';

import {
  bonusDebtRowFrom,
  summariseBonusDebt,
  type BonusDebtSummary,
} from 'src/point/referral-bonus-watch';
import { ReferralDigestsPort } from './referral-digests.port';

/** One night, for the "did anything run?" half of the answer. */
const MARKING_WINDOW_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ReferralDebtReportService {
  private readonly logger = new Logger(ReferralDebtReportService.name);

  constructor(
    /**
     * The marked purchases, the fee singleton and the partner shops' live Max
     * cap (#6401 Part 11). Optional: with no port the report answers null.
     */
    @Optional()
    private readonly digests?: ReferralDigestsPort,
  ) {}

  /**
   * One night's answer: how much inviter bonus is owed and unpaid.
   *
   * Returns null rather than throwing when it cannot answer. This runs inside
   * the daily "everything is fine" note, and that note's ABSENCE is how an
   * operator learns the scheduler died — so a report that threw would delete
   * the note and manufacture a false emergency.
   */
  async report(now: Date = new Date()): Promise<BonusDebtSummary | null> {
    if (!this.digests) {
      return null;
    }
    try {
      const since = new Date(now.getTime() - MARKING_WINDOW_MS);
      const [fee, livePercent, docs, purchasesFinished] = await Promise.all([
        this.digests.feeSettings(),
        this.digests.referralBonusPercent(),
        // Only rows the payout writer has marked.
        this.digests.markedPurchases(),
        this.digests.countFinishedPurchases(since),
      ]);

      // One offers read for every marked row, never one per row.
      const offerMaxCaps = await this.digests.offerMaxCaps(docs ?? []);
      const rows = (docs ?? []).map((doc) =>
        bonusDebtRowFrom(fee as never, doc as never, offerMaxCaps),
      );

      return summariseBonusDebt({
        rows,
        livePercent,
        counts: {
          purchasesFinished: Number(purchasesFinished ?? 0),
          /*
           * Proof of life, counted from the same rows rather than a second
           * query: any mark written in the window means the machinery ran.
           */
          recordsWritten: (docs ?? []).filter((doc) => {
            const at = (doc as { updatedAt?: Date }).updatedAt;
            return at instanceof Date && at.getTime() >= since.getTime();
          }).length,
        },
        now,
      });
    } catch (error) {
      this.logger.warn(
        `Referral debt report failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }
}
