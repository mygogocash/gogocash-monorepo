import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import { PdpaExportRetentionService } from './pdpa-export-retention.service';

/**
 * #2227 — daily deletion of PDPA export objects whose signed link has expired.
 *
 * Daily is enough: the sweep's grace period already exceeds a day's drift, and
 * the exposure this closes is measured in "forever", not hours. Offset off the
 * minute boundary like the other in-process jobs so ticks do not contend.
 *
 * Ownership decided by the CRON_ENABLED gate: the stack with CRON_ENABLED=false
 * skips this, keeping the sweep single-owned. The sweep itself is idempotent —
 * a concurrent second run finds the objects already gone and deletes nothing.
 */
@Injectable()
export class PdpaExportRetentionCron {
  private readonly logger = new Logger(PdpaExportRetentionCron.name);

  constructor(private readonly retention: PdpaExportRetentionService) {}

  @Cron('50 10 3 * * *')
  async run(): Promise<void> {
    if (!isLegacyCronJobEnabled('pdpa_export_retention')) return;
    try {
      const result = await this.retention.sweepExpiredExports(new Date());
      this.logger.log(
        `PDPA export retention sweep: scanned=${result.scanned} deleted=${result.deleted} kept=${result.kept} unparseable=${result.unparseable}`,
      );
    } catch (error) {
      this.logger.error(
        'PDPA export retention sweep failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
