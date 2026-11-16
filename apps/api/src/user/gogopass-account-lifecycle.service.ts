import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { GoGoPassAccountLifecyclePort } from './gogopass-account-lifecycle.port';

/**
 * Handles GoGoPass membership and permit anonymization during account erasure.
 *
 * Scope note (#2292): This service manages subscription entitlements and permits
 * for RevenueCat. Cross-collection anonymization (including PDPA consent ACCOUNT_LINK
 * detachment via `PdpaConsentService`, payout methods via `WithdrawMethodModel`, and
 * export files via `PdpaExportRetentionService`) is orchestrated directly by
 * `UserService.purgeDueAccountDeletions`.
 *
 * GoGoPass billing ledger rows (#4069) keep their billing facts and lose the
 * member link and the former RevenueCat id.
 */
@Injectable()
export class GoGoPassAccountLifecycleService {
  constructor(private readonly lifecycle: GoGoPassAccountLifecyclePort) {}

  /**
   * `revenueCatAppUserId` is the member's RevenueCat id as it stands before
   * the user's own id is cleared. Ledger rows that carry it are unlinked even
   * when no member link was ever written for them.
   */
  async prepareAnonymization(
    userId: Types.ObjectId,
    now: Date,
    revenueCatAppUserId?: string,
  ): Promise<void> {
    await this.lifecycle.prepareAnonymization(userId, now, revenueCatAppUserId);
  }
}
