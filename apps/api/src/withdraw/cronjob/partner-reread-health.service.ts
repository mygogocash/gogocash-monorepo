import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  advancePartnerRereadHealth,
  emptyPartnerRereadHealthState,
  type PartnerRereadHealthAlert,
  type PartnerRereadHealthState,
  type PartnerRereadRunOutcome,
} from './partner-reread-health';
import {
  PartnerRereadHealthRecord,
  type PartnerRereadHealthDocument,
} from './schemas/partner-reread-health.schema';

const DEFAULT_PARTNER = 'involve';

/**
 * Records partner re-read outcomes and emails ops when the API is down or
 * returns 0 rows for too long (#3110 / #3127 F3).
 *
 * Never throws to callers: a mail or Mongo blip must not fail the reconcile
 * after the partner pull already succeeded.
 */
@Injectable()
export class PartnerRereadHealthService {
  private readonly logger = new Logger(PartnerRereadHealthService.name);

  constructor(
    @Optional()
    @InjectModel(PartnerRereadHealthRecord.name)
    private readonly healthModel?: Model<PartnerRereadHealthDocument>,
    @Optional() private readonly opsAlerts?: OpsAlertService,
  ) {}

  async recordRun(
    outcome: PartnerRereadRunOutcome,
    partner: string = DEFAULT_PARTNER,
    now: Date = new Date(),
  ): Promise<{ alert: PartnerRereadHealthAlert | null }> {
    try {
      const previous = await this.load(partner);
      const { state, alert } = advancePartnerRereadHealth(
        previous,
        outcome,
        now,
      );
      await this.save(partner, state);
      if (alert) {
        await this.dispatch(alert, partner, now);
      }
      return { alert };
    } catch (err) {
      this.logger.warn(
        `partner_reread_health_record_failed partner=${partner}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { alert: null };
    }
  }

  private async load(partner: string): Promise<PartnerRereadHealthState> {
    if (!this.healthModel) return emptyPartnerRereadHealthState();
    const row = await this.healthModel.findById(partner).lean().exec();
    if (!row) return emptyPartnerRereadHealthState();
    return {
      consecutiveFailures: Number(row.consecutive_failures ?? 0),
      consecutiveZeroRowRuns: Number(row.consecutive_zero_row_runs ?? 0),
      firstZeroRowAt: row.first_zero_row_at
        ? new Date(row.first_zero_row_at)
        : null,
      lastOutcome: row.last_outcome ?? null,
    };
  }

  private async save(
    partner: string,
    state: PartnerRereadHealthState,
  ): Promise<void> {
    if (!this.healthModel) return;
    await this.healthModel.updateOne(
      { _id: partner },
      {
        $set: {
          consecutive_failures: state.consecutiveFailures,
          consecutive_zero_row_runs: state.consecutiveZeroRowRuns,
          first_zero_row_at: state.firstZeroRowAt,
          last_outcome: state.lastOutcome,
        },
      },
      { upsert: true },
    );
  }

  private async dispatch(
    alert: PartnerRereadHealthAlert,
    partner: string,
    now: Date,
  ): Promise<void> {
    if (!this.opsAlerts) return;
    const day = now.toISOString().slice(0, 10);
    if (alert.type === 'consecutive_failures') {
      await this.opsAlerts.dispatch({
        event: 'ops.conversion.partner_reread_unhealthy',
        occurrenceId: `partner-reread-fail:${partner}:${day}:${alert.consecutiveFailures}`,
        vars: {
          machine: partner,
          count: String(alert.consecutiveFailures),
          failures: alert.reason.slice(0, 200),
          machineAction:
            'Check the partner API and the worker purchase_pull logs. A failed month fails the whole re-read run.',
        },
      });
      return;
    }
    const hours = Math.floor(alert.zeroRowForMs / (60 * 60 * 1000));
    await this.opsAlerts.dispatch({
      event: 'ops.conversion.partner_reread_unhealthy',
      occurrenceId: `partner-reread-zero:${partner}:${day}`,
      vars: {
        machine: partner,
        count: String(alert.consecutiveZeroRowRuns),
        failures: `0 rows for ${hours}h`,
        machineAction:
          'Partner returned no conversions on re-read for 24 hours. Confirm credentials and the date window, then re-run the nightly sweep.',
      },
    });
  }
}
