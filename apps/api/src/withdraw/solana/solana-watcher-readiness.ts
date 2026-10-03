import { Injectable, Logger } from '@nestjs/common';

import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';

import { SolanaRailStatusService } from './solana-rail-status.service';
import { SolanaWatcherStore } from './solana-watcher-store';

/** Injection token of the reader the sender (A5) gates on. */
export const SOLANA_WATCHER_READINESS = 'SOLANA_WATCHER_READINESS';

/**
 * What the sender needs from the watcher (contract v0 §9 table, §9.3 step 3,
 * D-W6): it holds unless the baseline exists and the watcher heartbeat is
 * fresh, so no money moves while nobody is watching. Both reads fail closed.
 */
export interface SolanaWatcherReadiness {
  /** The baseline exists for the configured vault. */
  watcherBaselineExists(): Promise<boolean>;
  /** The `solana_watcher` heartbeat succeeded at most 300 s ago (§9.6). */
  isWatcherHeartbeatFresh(now?: Date): Promise<boolean>;
}

@Injectable()
export class SolanaWatcherReadinessService implements SolanaWatcherReadiness {
  private readonly logger = new Logger(SolanaWatcherReadinessService.name);

  constructor(
    private readonly store: SolanaWatcherStore,
    private readonly heartbeat: SolanaFlowHeartbeatService,
    private readonly status: SolanaRailStatusService,
  ) {}

  async watcherBaselineExists(): Promise<boolean> {
    // The validated config vault; null before the first status check or when
    // the config cannot name one, and then there is nothing to send from.
    const vault = this.status.current()?.config.vault ?? null;
    if (!vault) return false;
    try {
      const state = await this.store.readState();
      return state?.baseline != null && state.vault === vault;
    } catch (error) {
      this.logger.warn(
        `solana_watcher_baseline_read_failed fail_closed=true error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return false;
    }
  }

  isWatcherHeartbeatFresh(now: Date = new Date()): Promise<boolean> {
    return this.heartbeat.isWatcherFresh(now);
  }
}
