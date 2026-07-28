import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  PartnerEventReceipt,
  PartnerEventReceiptDocument,
} from './schemas/partner-event-receipt.schema';

/**
 * Best-effort re-attribution of quarantined partner receipts (#1060 Phase 6).
 *
 * When a partner posts an event for an `external_user_id` that isn't linked
 * to any GoGoCash account yet, we cannot resolve it to a `user_id` — the
 * receipt is written with `outcome=quarantined` and
 * `quarantine_reason=PARTNER_IDENTITY_UNLINKED` so it isn't lost. Later,
 * when the user signs in and `UserIdentityService.link()` mints the
 * `(provider, external_user_id)` row, THIS service scans the quarantine
 * pile and stamps every matching receipt with the freshly resolved user_id.
 *
 * Notes on scope:
 *
 * - Phase 6 leaves those re-attributed receipts on `outcome=quarantined`
 *   with `user_id` populated. Phase 8 is what actually promotes them into
 *   the QuestOutbox once ledger writes are wired.
 *
 * - Calls are best-effort. A re-attribution failure MUST NOT fail the
 *   underlying `link()`: the identity link is a stronger money-path
 *   invariant than a delayed reward, and blocking sign-in on a scan of
 *   this collection would be the wrong trade-off.
 *
 * - The scan uses the `partner_event_identity_scan` index
 *   `(identity_provider, external_user_id, outcome)` so a giant pile of
 *   accepted / rejected receipts doesn't turn every link into a table
 *   scan.
 */
@Injectable()
export class PartnerIdentityReattributionService {
  private readonly logger = new Logger(
    PartnerIdentityReattributionService.name,
  );

  constructor(
    @InjectModel(PartnerEventReceipt.name)
    private readonly receiptModel: Model<PartnerEventReceiptDocument>,
  ) {}

  /**
   * Re-attribute every quarantined receipt currently waiting on
   * `(provider, external_user_id)` to `userId`.
   *
   * Returns the number of receipts stamped, so callers can log a single
   * summary line rather than one per receipt. Zero is a valid, common
   * result (most links don't have a pile of pending partner events).
   */
  async reattributeQuarantined(input: {
    userId: Types.ObjectId | string;
    provider: string;
    externalUserId: string;
  }): Promise<number> {
    const provider = String(input.provider ?? '').trim();
    const external = String(input.externalUserId ?? '').trim();
    if (!provider || !external || !input.userId) return 0;

    try {
      const result = await this.receiptModel.updateMany(
        {
          identity_provider: provider,
          external_user_id: external,
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          user_id: null,
        },
        {
          $set: {
            user_id:
              input.userId instanceof Types.ObjectId
                ? input.userId
                : new Types.ObjectId(String(input.userId)),
          },
        },
      );
      const modified = result.modifiedCount ?? 0;
      if (modified > 0) {
        this.logger.log(
          `Re-attributed ${modified} partner receipt(s) for provider=${provider} external=${external}`,
        );
      }
      return modified;
    } catch (error) {
      // Best-effort: swallow so a link() call is never blocked by this scan.
      // The receipts remain quarantined and will be picked up by the next
      // link attempt or a future backfill.
      this.logger.warn(
        `Re-attribution failed for provider=${provider} external=${external}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 0;
    }
  }
}
