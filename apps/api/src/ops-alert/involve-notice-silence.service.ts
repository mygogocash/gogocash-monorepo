import { Injectable, Logger } from '@nestjs/common';

import { OpsAlertService } from './ops-alert.service';
import {
  INVOLVE_NOTICE_PARTNER,
  INVOLVE_NOTICE_SILENCE_AFTER_MS,
  bangkokDayKey,
  isInvolveNoticeSilenceAlertEnabled,
} from './partner-order-notice';
import { PartnerOrderNoticeService } from './partner-order-notice.service';

export type InvolveNoticeSilenceStatus =
  | 'disabled'
  | 'no_notices_yet'
  | 'healthy'
  | 'alerted'
  | 'failed';

/**
 * #3133 C1 — alert when no Involve order notice has arrived for 24 hours.
 *
 * Gaps of up to ~17 hours are normal (owner, 2 Oct 2026). A silent stop would
 * otherwise go unseen because the postback path only ACKs and never pages.
 *
 * OPT-IN via `INVOLVE_NOTICE_SILENCE_ALERT_ENABLED`. No documents yet is not
 * an alert (same idiom as the scheduler watchdog): a fresh environment has
 * never received a notice, and paging every empty env trains people to ignore
 * the real stall.
 */
@Injectable()
export class InvolveNoticeSilenceService {
  private readonly logger = new Logger(InvolveNoticeSilenceService.name);

  constructor(
    private readonly notices: PartnerOrderNoticeService,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async checkAndAlert(
    now: Date = new Date(),
  ): Promise<{ status: InvolveNoticeSilenceStatus; hoursSilent?: number }> {
    if (!isInvolveNoticeSilenceAlertEnabled()) {
      return { status: 'disabled' };
    }

    try {
      const latest = await this.notices.latestInvolveReceivedAt();
      if (!latest) {
        return { status: 'no_notices_yet' };
      }

      const silentMs = now.getTime() - latest.getTime();
      if (silentMs < INVOLVE_NOTICE_SILENCE_AFTER_MS) {
        return {
          status: 'healthy',
          hoursSilent: Math.floor(silentMs / (60 * 60 * 1000)),
        };
      }

      const hoursSilent = Math.floor(silentMs / (60 * 60 * 1000));
      const day = bangkokDayKey(now);
      await this.opsAlerts.dispatch({
        event: 'ops.conversion.involve_notice_silence',
        // Day-bucketed so an ongoing stall re-pages once a Bangkok day.
        occurrenceId: `involve-notice-silence:${day}`,
        vars: {
          count: String(hoursSilent),
          machine: INVOLVE_NOTICE_PARTNER,
          occurredAt: latest.toISOString(),
          occurredAtFailure: now.toISOString(),
          threshold: '24',
        },
      });
      this.logger.error(
        `Involve order notices silent for ${hoursSilent}h; last at ${latest.toISOString()}.`,
      );
      return { status: 'alerted', hoursSilent };
    } catch (error) {
      this.logger.error(
        'Involve notice silence check failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { status: 'failed' };
    }
  }
}
