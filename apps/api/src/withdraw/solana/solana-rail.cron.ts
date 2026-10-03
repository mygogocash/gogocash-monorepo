import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import { SolanaReconcilerService } from './solana-reconciler.service';
import { SolanaSenderService } from './solana-sender.service';

/** Sender every 5 s, reconciler every 10 s (contract v0 §9 table, D-W1). */
export const SOLANA_SENDER_INTERVAL_MS = 5_000;
export const SOLANA_RECONCILER_INTERVAL_MS = 10_000;

/**
 * The Solana rail's scheduled loops (contract v0 §9). Both run only on the
 * cron owner: each handler opens with the legacy cron gate, so the web
 * service (`CRON_ENABLED=false`) never sends or reconciles. Every other gate
 * (rail switches, latch, config, signer, watcher) is the loops' own; with no
 * SOLANA_* env a tick returns before any database read or network call.
 *
 * A failed tick is logged by its error class only (an RPC error could echo
 * the URL, which is a secret) and never escapes the scheduler.
 */
@Injectable()
export class SolanaRailCron {
  private readonly logger = new Logger(SolanaRailCron.name);

  constructor(
    private readonly sender: SolanaSenderService,
    private readonly reconciler: SolanaReconcilerService,
  ) {}

  @Interval(SOLANA_SENDER_INTERVAL_MS)
  async runSender(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    await this.sender.tick().catch((error: unknown) => {
      this.logFailure('sender', error);
    });
  }

  @Interval(SOLANA_RECONCILER_INTERVAL_MS)
  async runReconciler(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    await this.reconciler.tick().catch((error: unknown) => {
      this.logFailure('reconciler', error);
    });
  }

  private logFailure(loop: 'sender' | 'reconciler', error: unknown): void {
    this.logger.error(
      `solana_${loop}_tick_failed error=${
        error instanceof Error ? error.name : 'unknown'
      }`,
    );
  }
}
