import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { resolveExpectedSchedulerOwner } from '../common/platform-identity';
import { OpsAlertService } from './ops-alert.service';
import { SchedulerHeartbeat } from './schemas/scheduler-heartbeat.schema';
import { SCHEDULER_HEARTBEAT_INTERVAL_MS } from './scheduler-heartbeat.writer';

/**
 * A heartbeat younger than this counts as a LIVE owner. 20 missed beats
 * (10 min) rides out a worker redeploy — Railway rebuilds the worker image on
 * every api push, and a build window must not page anyone.
 */
export const SCHEDULER_HEARTBEAT_STALE_AFTER_MS =
  20 * SCHEDULER_HEARTBEAT_INTERVAL_MS;

export type SchedulerHeartbeatWatchdogStatus =
  | 'no_heartbeat_document'
  | 'healthy'
  | 'stale_alerted'
  | 'conflict_alerted'
  | 'awaiting_expected_owner'
  | 'owner_missing_alerted';

/** Mask a boot UUID for an email body: enough to correlate, nothing more. */
function maskToken(token: string): string {
  return token.slice(0, 8);
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Infers legacy-cron owner health purely from beat recency across the
 * per-service heartbeat documents:
 *
 *  - ZERO fresh documents (but some exist) — the owner is dead: crash-looped
 *    past restartPolicyMaxRetries, asleep, or never rebooted after a bad
 *    deploy. The money crons are silently not running.
 *  - TWO OR MORE fresh documents — two services have CRON_ENABLED on and
 *    every legacy cron is double-firing. A restart of one service can never
 *    trip this: it overwrites its own service-keyed document.
 *
 * Occurrence identity is day-bucketed on top of the episode identity, so an
 * ongoing outage re-alerts once per UTC day instead of once ever (a single
 * email can get lost over a week-long breakage) while the ops-alert ledger
 * still dedupes concurrent watchdog ticks across services and replicas.
 *
 * NO documents at all is deliberately not an alert while no owner is
 * expected: it means no owner has ever beaten in this environment (the split
 * predates provisioning), and paging every environment that predates the
 * worker would train operators to ignore the alert that matters.
 *
 * SCHEDULER_EXPECTED_OWNER_NAME (migration program P1 step 2) closes that
 * blind spot where it is set: it names the one owner this environment
 * expects. Then an owner that has never beaten, or a single fresh owner that
 * is not the expected one, sends `ops.scheduler.heartbeat_owner_missing` once
 * the expected owner has been missing for one staleness window (counted from
 * this process's first check that found it missing, and restarted whenever it
 * is seen alive), so a handover or a slow first boot does not page. Zero
 * fresh documents and two or more still raise the stale and conflict alarms
 * exactly as without an expectation. Unset, the watchdog behaves exactly as
 * before.
 */
@Injectable()
export class SchedulerHeartbeatWatchdogService {
  private readonly logger = new Logger(SchedulerHeartbeatWatchdogService.name);
  /** When this process first found the expected owner missing; ms since epoch. */
  private expectedOwnerMissingSince: number | undefined;

  constructor(
    @InjectModel(SchedulerHeartbeat.name)
    private readonly heartbeatModel: Model<SchedulerHeartbeat>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async checkAndAlert(
    now: Date = new Date(),
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<SchedulerHeartbeatWatchdogStatus> {
    const docs = await this.heartbeatModel.find().lean();
    const expected = resolveExpectedSchedulerOwner(env);
    if (docs.length === 0 && expected === undefined) {
      return 'no_heartbeat_document';
    }

    const fresh = docs.filter(
      (doc) =>
        now.getTime() - doc.beat_at.getTime() <
        SCHEDULER_HEARTBEAT_STALE_AFTER_MS,
    );

    if (fresh.length === 0 && docs.length > 0) {
      const latest = docs.reduce((a, b) =>
        a.beat_at.getTime() >= b.beat_at.getTime() ? a : b,
      );
      // Episode identity = the last beat that went stale; day bucket
      // re-alerts daily while the same episode persists.
      const occurrenceId = `${latest.beat_at.toISOString()}:${utcDay(now)}`;
      await this.opsAlerts.dispatch({
        event: 'ops.scheduler.heartbeat_stale',
        occurrenceId,
        vars: {
          occurredAt: latest.beat_at.toISOString(),
          items: latest._id,
          reference: maskToken(latest.owner_token),
        },
      });
      this.logger.error(
        `Legacy-cron owner heartbeat stale: last beat ${latest.beat_at.toISOString()} by ${latest._id}.`,
      );
      return 'stale_alerted';
    }

    if (fresh.length >= 2) {
      const names = fresh.map((doc) => doc._id).sort();
      // Episode identity = the set of conflicting services; day bucket bounds
      // an unresolved misconfiguration to one alert per UTC day.
      const occurrenceId = `conflict:${names.join('+')}:${utcDay(now)}`;
      await this.opsAlerts.dispatch({
        event: 'ops.scheduler.heartbeat_conflict',
        occurrenceId,
        vars: {
          count: String(fresh.length),
          occurredAt: now.toISOString(),
          items: names.join(', '),
          reference: fresh
            .map((doc) => maskToken(doc.owner_token))
            .join(' vs '),
        },
      });
      this.logger.error(
        `${names.length} live legacy-cron owners detected: ${names.join(', ')}.`,
      );
      return 'conflict_alerted';
    }

    if (expected === undefined) return 'healthy';
    if (fresh.length === 1 && fresh[0]._id === expected) {
      this.expectedOwnerMissingSince = undefined;
      return 'healthy';
    }
    return this.alertExpectedOwnerMissing(expected, docs, fresh, now);
  }

  /**
   * The expected owner is not the one live owner: it never beat, or another
   * owner beats in its place. Waits one staleness window per episode first.
   */
  private async alertExpectedOwnerMissing(
    expected: string,
    docs: readonly SchedulerHeartbeat[],
    fresh: readonly SchedulerHeartbeat[],
    now: Date,
  ): Promise<SchedulerHeartbeatWatchdogStatus> {
    this.expectedOwnerMissingSince ??= now.getTime();
    if (
      now.getTime() - this.expectedOwnerMissingSince <
      SCHEDULER_HEARTBEAT_STALE_AFTER_MS
    ) {
      return 'awaiting_expected_owner';
    }
    const own = docs.find((doc) => doc._id === expected);
    const instead = fresh.map((doc) => doc._id).sort();
    // Episode identity = the expected owner; the day bucket re-alerts once
    // per UTC day while it stays missing. Names only, never a boot token.
    await this.opsAlerts.dispatch({
      event: 'ops.scheduler.heartbeat_owner_missing',
      occurrenceId: `owner-missing:${expected}:${utcDay(now)}`,
      vars: {
        machine: expected,
        ...(own ? { occurredAt: own.beat_at.toISOString() } : {}),
        ...(instead.length > 0 ? { items: instead.join(', ') } : {}),
        count: String(instead.length),
      },
    });
    this.logger.error(
      `Expected legacy-cron owner ${expected} is not checking in (${
        own ? `last beat ${own.beat_at.toISOString()}` : 'never beaten'
      }); live owners: ${instead.join(', ') || 'none'}.`,
    );
    return 'owner_missing_alerted';
  }
}
