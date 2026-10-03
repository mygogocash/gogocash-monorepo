import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';

import { SolanaRailState } from './schemas/solana-rail-state.schema';

/**
 * What the sender needs from the watcher (contract v0 §9 table, §9.3 step 3,
 * D-W6): the baseline exists for this vault, and the `solana_watcher`
 * heartbeat is at most 300 s old. No money moves while nobody is watching.
 *
 * Read through this small interface because the watcher itself is built in
 * parallel (A6, #2990): until its document and heartbeat exist, both answers
 * are false and the sender holds. Every read error is false (fail closed).
 */
export interface SolanaWatcherSignals {
  hasBaseline(vault: string): Promise<boolean>;
  isHeartbeatFresh(now: Date): Promise<boolean>;
}

export const SOLANA_WATCHER_SIGNALS = 'SOLANA_WATCHER_SIGNALS';

const WATCHER_ID = 'watcher';
const U64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;

/** A §6.8 u64 counter: a decimal string (or a safe non-negative integer). */
function isCounter(value: unknown): boolean {
  if (typeof value === 'string') {
    return U64_DECIMAL.test(value) && BigInt(value) < 2n ** 64n;
  }
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

@Injectable()
export class SolanaWatcherSignalsReader implements SolanaWatcherSignals {
  private readonly logger = new Logger(SolanaWatcherSignalsReader.name);

  constructor(
    @InjectModel(SolanaRailState.name)
    private readonly model: Model<SolanaRailState>,
    private readonly heartbeat: SolanaFlowHeartbeatService,
  ) {}

  async hasBaseline(vault: string): Promise<boolean> {
    try {
      // Lean: the watcher fields belong to the A6 schema, not to this one.
      const doc = (await this.model
        .findOne({ _id: WATCHER_ID })
        .lean()
        .exec()) as unknown as Record<string, unknown> | null;
      return (
        doc !== null &&
        doc.vault === vault &&
        isCounter(doc.baseline_claim_count) &&
        isCounter(doc.baseline_total_claimed)
      );
    } catch (error) {
      this.logger.warn(
        `solana_watcher_baseline_read_failed fail_closed=true error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return false;
    }
  }

  isHeartbeatFresh(now: Date): Promise<boolean> {
    return this.heartbeat.isWatcherFresh(now);
  }
}
