import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { SchedulerHeartbeatWatchdogService } from './scheduler-heartbeat-watchdog.service';
import { SolanaFlowHeartbeatService } from './solana-flow-heartbeat.service';

/**
 * Deliberately NOT gated by isLegacyCronEnabled() (exempted in
 * legacy-cron-gate.sweep as a liveness watchdog): its whole purpose is to run
 * on the services that do NOT own the crons — the CRON_ENABLED=false web
 * service is the one that must notice a dead worker, because the dead worker
 * cannot report itself. Running on the worker too is harmless: while the
 * worker is alive its own heartbeat is never stale, and the ops-alert
 * delivery ledger dedupes concurrent ticks across services and replicas.
 *
 * The same tick also runs the Solana rail's stale reader (contract v0 §9.6),
 * for the same reason: the loops it watches run on the worker. It reads
 * nothing unless SOLANA_WITHDRAW_ENABLED is 'true' on this service and a loop
 * has registered its key, and the kill switch below stops it too.
 */
@Injectable()
export class SchedulerHeartbeatWatchdogCron {
  private readonly logger = new Logger(SchedulerHeartbeatWatchdogCron.name);

  constructor(
    private readonly watchdog: SchedulerHeartbeatWatchdogService,
    private readonly solanaFlows: SolanaFlowHeartbeatService,
  ) {}

  @Interval('scheduler-heartbeat-watchdog', 5 * 60_000)
  async run(): Promise<void> {
    // Kill switch (see knowledge/delivery/kill-switches.md): only the literal
    // string 'false' disables — the watchdog is the alarm on the money crons,
    // so it must not be silenceable by an env typo.
    if (process.env.SCHEDULER_WATCHDOG_ENABLED === 'false') return;
    try {
      await this.watchdog.checkAndAlert();
    } catch (error) {
      this.logger.error(
        'Scheduler heartbeat watchdog tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
    // Separate try: a failed scheduler check must not hide a stalled payout
    // loop, nor the other way round.
    try {
      await this.solanaFlows.checkAndAlertStale();
    } catch (error) {
      // The name only: this path reads payout state, and the message is not
      // needed to know the read failed.
      this.logger.error(
        `Solana flow stale check failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }
}
