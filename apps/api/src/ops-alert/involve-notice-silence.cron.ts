import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';

/**
 * Every hour at :20 Asia/Bangkok (#3133 C1).
 *
 * Offset off the hour so it does not contend with the 06:00 digests. The
 * silence window is 24h, so hourly is enough; the occurrence id is the
 * Bangkok date, so a second tick the same day is `skipped_duplicate`.
 */
@Injectable()
export class InvolveNoticeSilenceCron {
  private readonly logger = new Logger(InvolveNoticeSilenceCron.name);

  constructor(private readonly silence: InvolveNoticeSilenceService) {}

  @Cron('0 20 * * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    try {
      const result = await this.silence.sweepAndAlert();
      this.logger.log(
        `Involve notice silence: status=${result.status} silentForMs=${result.silentForMs ?? 'n/a'}`,
      );
    } catch (error) {
      this.logger.error(
        'Involve notice silence cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
