import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import {
  MINT_LEDGER_RETENTION_ENV,
  mintLedgerRetentionMode,
} from './mint-ledger-retention';
import { MintLedgerRetentionService } from './mint-ledger-retention.service';

/**
 * #3109 (D28). 04:40 Asia/Bangkok, once a day: keep the Involve mint-ledger
 * rows due to expire whose member still has an order on that programme that
 * needs them (see the service for the rules).
 *
 * Gates, in order: `CRON_ENABLED` makes the worker the only runner; the opt-in
 * `MINT_LEDGER_RETENTION_ENABLED` decides whether it writes (`1`), only counts
 * (`dry-run`), or does nothing (anything else, the default). The switch is
 * read on every tick. Logs counts only, never a member or a row. Never throws:
 * a failed tick is retried the next day, and until then rows expire as they
 * did before.
 */
@Injectable()
export class MintLedgerRetentionCron {
  private readonly logger = new Logger(MintLedgerRetentionCron.name);

  constructor(private readonly retention: MintLedgerRetentionService) {}

  @Cron('0 40 4 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    const mode = mintLedgerRetentionMode();
    if (mode === 'off') return;
    try {
      const result = await this.retention.sweep({ apply: mode === 'apply' });
      this.logger.log({ event: 'mint_ledger_retention', mode, ...result });
    } catch (error) {
      this.logger.error(
        `Mint-ledger retention tick failed (${MINT_LEDGER_RETENTION_ENV}=${mode}).`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
