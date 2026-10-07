import { Injectable, Logger, Optional } from '@nestjs/common';

import { isConversionSaveFailureAlertEnabled } from './conversion-save-failure-enabled';
import { bangkokDayWindow } from './ops-daily-report.service';
import { OpsAlertService } from './ops-alert.service';
import { PartnerOrderNoticeService } from './partner-order-notice.service';

/**
 * #3133 F3 — record a save failure on the notice log and (when flagged) page
 * ops. Never throws: postback ACK must stay 200.
 */
@Injectable()
export class ConversionSaveFailureAlert {
  private readonly logger = new Logger(ConversionSaveFailureAlert.name);

  constructor(
    private readonly notices: PartnerOrderNoticeService,
    @Optional() private readonly opsAlerts?: OpsAlertService,
  ) {}

  async recordAndMaybeAlert(input: {
    readonly reason: string;
    readonly conversionRef?: string;
    readonly offerId?: number;
    readonly now?: Date;
  }): Promise<void> {
    const reason = input.reason.trim().slice(0, 120) || 'save_failed';
    await this.notices.record({
      outcome: 'save_failed',
      reason,
      conversionRef: input.conversionRef,
      offerId: input.offerId,
      receivedAt: input.now,
    });

    if (!isConversionSaveFailureAlertEnabled() || !this.opsAlerts) return;

    try {
      const now = input.now ?? new Date();
      const day = bangkokDayWindow(now).day;
      const ref = (input.conversionRef ?? 'unknown').trim().slice(0, 64);
      await this.opsAlerts.dispatch({
        event: 'ops.conversion.save_failed',
        occurrenceId: `conversion-save-failed:${day}:${ref}:${reason}`,
        vars: {
          reason,
          reference: ref === 'unknown' ? undefined : ref,
          occurredAt: now.toISOString(),
          machine: 'involve',
        },
      });
    } catch (error) {
      this.logger.warn(
        `conversion_save_failure_alert_failed reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }
}
