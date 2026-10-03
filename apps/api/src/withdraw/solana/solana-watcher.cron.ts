import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../../common/legacy-cron-gate';
import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';

import { SolanaWatcherService } from './solana-watcher.service';

/**
 * The Solana receipt watcher's schedule (contract v0 §9.3): every 60 s, on
 * the CRON owner only (`gogocash-worker` in production, the preview API on
 * preview). Each tick runs through the `solana_watcher` heartbeat (§9.6): a
 * tick that runs stamps it, a gated tick writes nothing, a failed tick
 * records `failed`. The sender holds while that heartbeat is older than
 * 300 s (D-W6).
 *
 * With no SOLANA_* configuration the tick is gated before any read: no RPC
 * client, no database access, no heartbeat write.
 */
@Injectable()
export class SolanaWatcherCron {
  private readonly logger = new Logger(SolanaWatcherCron.name);
  private running = false;

  constructor(
    private readonly watcher: SolanaWatcherService,
    private readonly heartbeat: SolanaFlowHeartbeatService,
  ) {}

  @Interval(60_000)
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    // A slow RPC can stretch a tick; never run two at once in one process.
    if (this.running) return;
    this.running = true;
    try {
      await this.heartbeat.record('solana_watcher', () => this.watcher.tick());
    } catch (error) {
      // The class name only: an RPC transport error can echo the secret URL.
      this.logger.warn(
        `solana_watcher_tick_failed error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    } finally {
      this.running = false;
    }
  }
}
