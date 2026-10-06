import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  ScheduledFlowHealth,
  type ScheduledFlowKey,
} from './schemas/scheduled-flow-health.schema';
import type { SolanaFlowKey } from './solana-flow-heartbeat.service';

/**
 * Longest an operator-facing failure reason may be.
 *
 * It is written straight into an email a non-technical reader is expected to
 * act on, so a five-hundred-character driver error would bury the one sentence
 * that matters.
 */
const MAX_REASON = 200;

/** First line only, trimmed: never a stack trace, never a provider payload. */
function readableReason(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : String(error ?? 'unknown error');
  const firstLine = raw.split('\n')[0].trim();
  return firstLine.length > MAX_REASON
    ? `${firstLine.slice(0, MAX_REASON - 1)}…`
    : firstLine || 'unknown error';
}

/**
 * Records whether each reported flow actually ran and worked.
 *
 * The scheduler heartbeat answers "is the machine alive". This answers "is the
 * work getting done" — different questions: a worker can be perfectly alive
 * while the nightly points job throws every single night, and nothing in the
 * system would have said so.
 *
 * Wrap-and-rethrow, never wrap-and-swallow. The job's own failure behaviour is
 * unchanged; this only adds a written record beside it.
 */
@Injectable()
export class ScheduledFlowHealthService {
  private readonly logger = new Logger(ScheduledFlowHealthService.name);

  constructor(
    @InjectModel(ScheduledFlowHealth.name)
    private readonly healthModel: Model<ScheduledFlowHealth>,
  ) {}

  /**
   * Any reported flow except the Solana loops (contract §9.6), which write
   * through `SolanaFlowHeartbeatService.record`: this stores the error
   * message, and an RPC transport error can carry the secret RPC URL.
   */
  async record<T>(
    flow: Exclude<ScheduledFlowKey, SolanaFlowKey>,
    work: () => Promise<T>,
    now: Date = new Date(),
  ): Promise<T> {
    try {
      const result = await work();
      await this.stamp(flow, {
        last_run_at: now,
        last_outcome: 'ok',
        last_ok_at: now,
        // Explicitly cleared: a stale reason beside a healthy flow reads as a
        // current fault.
        last_error: null,
      });
      return result;
    } catch (error) {
      await this.stamp(flow, {
        last_run_at: now,
        last_outcome: 'failed',
        last_error: readableReason(error),
        // `last_ok_at` is deliberately absent, not overwritten: it is what lets
        // the note say how long a flow has been broken.
      });
      throw error;
    }
  }

  private async stamp(
    flow: Exclude<ScheduledFlowKey, SolanaFlowKey>,
    $set: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.healthModel.updateOne(
        { _id: flow },
        { $set },
        { upsert: true },
      );
    } catch (error) {
      // Reporting must never break the work it reports on.
      this.logger.warn(
        `Could not record ${flow} health: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
