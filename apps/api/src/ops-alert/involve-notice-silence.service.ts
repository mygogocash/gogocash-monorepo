import { Injectable, Logger } from '@nestjs/common';

import { isInvolveNoticeSilenceAlertEnabled } from './involve-notice-silence-enabled';
import { bangkokDayWindow } from './ops-daily-report.service';
import { OpsAlertService } from './ops-alert.service';
import { PartnerOrderNoticeService } from './partner-order-notice.service';

/** 24 hours — owner decision 2 Oct 2026 (#3133 C1). */
export const INVOLVE_NOTICE_SILENCE_MS = 24 * 60 * 60 * 1000;

/**
 * #3133 C1 — alert when no Involve order notice has arrived for 24 hours.
 *
 * Gaps of up to ~17 hours are normal; 24h is the chosen tripwire. Opt-in via
 * `INVOLVE_NOTICE_SILENCE_ALERT_ENABLED=true`. One email per Bangkok day while
 * the silence lasts (occurrence id is the date).
 */
@Injectable()
export class InvolveNoticeSilenceService {
  private readonly logger = new Logger(InvolveNoticeSilenceService.name);

  constructor(
    private readonly notices: PartnerOrderNoticeService,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async sweepAndAlert(now: Date = new Date()): Promise<{
    status: 'sent' | 'skipped' | 'noop' | 'disabled' | 'failed';
    silentForMs: number | null;
  }> {
    if (!isInvolveNoticeSilenceAlertEnabled()) {
      return { status: 'disabled', silentForMs: null };
    }

    try {
      const latest = await this.notices.latestInvolveReceivedAt();
      // No notice ever recorded: the log itself is new. Do not page until we
      // have seen at least one Involve notice in this environment.
      if (!latest) {
        return { status: 'noop', silentForMs: null };
      }

      const silentForMs = now.getTime() - latest.getTime();
      if (silentForMs < INVOLVE_NOTICE_SILENCE_MS) {
        return { status: 'noop', silentForMs };
      }

      const window = bangkokDayWindow(now);
      const hours = Math.floor(silentForMs / (60 * 60 * 1000));
      const result = await this.opsAlerts.dispatch({
        event: 'ops.conversion.involve_notice_silence',
        occurrenceId: `involve-notice-silence:${window.day}`,
        vars: {
          count: String(hours),
          occurredAt: latest.toISOString(),
          occurredAtFailure: now.toISOString(),
          machine: 'involve',
        },
      });

      if (result.status === 'sent') return { status: 'sent', silentForMs };
      if (result.status === 'skipped_duplicate') {
        return { status: 'skipped', silentForMs };
      }
      this.logger.warn(
        `Involve notice silence alert not sent (${result.status}).`,
      );
      return { status: 'failed', silentForMs };
    } catch (error) {
      this.logger.error(
        'Involve notice silence sweep failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { status: 'failed', silentForMs: null };
    }
  }
}
