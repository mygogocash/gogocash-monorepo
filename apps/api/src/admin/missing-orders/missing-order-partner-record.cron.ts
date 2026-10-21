import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import {
  MISSING_ORDER_PARTNER_RECORD_SYNC_ENV,
  MissingOrderPartnerRecordSync,
  partnerRecordSyncMode,
} from './missing-order-partner-record.sync';

/**
 * #3115 — every hour, at minute 20: decide waiting missing-order claims from
 * the partner's own record (see MissingOrderPartnerRecordSync).
 *
 * Two gates: `CRON_ENABLED` makes the worker the only runner, and the opt-in
 * `MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED` decides whether it writes (`1`),
 * only counts (`dry-run`), or does nothing (anything else, the default).
 * Read on every tick. Logs counts only, never a member or an order number.
 * Never throws: a failed tick is retried by the next one.
 */
@Injectable()
export class MissingOrderPartnerRecordCron {
  private readonly logger = new Logger(MissingOrderPartnerRecordCron.name);

  constructor(private readonly sync: MissingOrderPartnerRecordSync) {}

  @Cron('0 20 * * * *')
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    const mode = partnerRecordSyncMode();
    if (mode === 'off') return;
    try {
      const result = await this.sync.run({ apply: mode === 'apply' });
      this.logger.log({
        event: 'missing_order_partner_record_sync',
        mode,
        ...result,
      });
    } catch (error) {
      this.logger.error(
        `Missing-order partner-record sync tick failed (${MISSING_ORDER_PARTNER_RECORD_SYNC_ENV}=${mode}).`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
