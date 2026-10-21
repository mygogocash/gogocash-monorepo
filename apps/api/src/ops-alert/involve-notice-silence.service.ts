import { Injectable, Logger } from '@nestjs/common';

import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import { OpsAlertService } from './ops-alert.service';
import {
  INVOLVE_NOTICE_PARTNER,
  INVOLVE_NOTICE_SILENCE_AFTER_MS,
  INVOLVE_NOTICE_SILENCE_HOURS,
  bangkokDayKey,
  isInvolveNoticeSilenceAlertEnabled,
} from './partner-order-notice';
import { PartnerOrderNoticeService } from './partner-order-notice.service';

export type InvolveNoticeSilenceStatus =
  'disabled' | 'no_notices_yet' | 'healthy' | 'alerted' | 'failed';

const HOUR_MS = 60 * 60 * 1000;

/**
 * #3133 C1 — alert when no Involve order notice has arrived for 24 hours.
 *
 * Gaps of up to ~17 hours are normal (owner, 2 Oct 2026). The postback path
 * only answers Involve and never pages, so a silent stop would otherwise go
 * unseen.
 *
 * OPT-IN via `INVOLVE_NOTICE_SILENCE_ALERT_ENABLED=1`. An environment that has
 * never logged a notice is not alerted (the scheduler watchdog's rule): paging
 * every empty environment teaches people to ignore the real stall. Read only:
 * it writes nothing but the delivery ledger row `OpsAlertService` keeps.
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
      const latest = await this.notices.latestReceivedAt(
        INVOLVE_NOTICE_PARTNER,
      );
      if (!latest) {
        return { status: 'no_notices_yet' };
      }

      const silentMs = now.getTime() - latest.getTime();
      const hoursSilent = Math.max(0, Math.floor(silentMs / HOUR_MS));
      if (silentMs < INVOLVE_NOTICE_SILENCE_AFTER_MS) {
        return { status: 'healthy', hoursSilent };
      }

      const result = await this.opsAlerts.dispatch({
        event: 'ops.conversion.involve_notice_silence',
        // One email per stall per Bangkok day: the hourly check finds the
        // same stall again and the delivery ledger drops it as a duplicate.
        occurrenceId: `involve-notice-silence:${latest.toISOString()}:${bangkokDayKey(now)}`,
        vars: {
          count: String(hoursSilent),
          machine: partnerLabel(INVOLVE_NOTICE_PARTNER),
          occurredAt: latest.toISOString(),
          occurredAtFailure: now.toISOString(),
        },
      });
      this.logger.warn(
        `involve_notice_silence hours=${hoursSilent} threshold=${INVOLVE_NOTICE_SILENCE_HOURS} dispatch=${result.status}`,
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
