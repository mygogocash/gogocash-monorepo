import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';

import {
  isDuplicateKeyError,
  OpsAlertService,
} from 'src/ops-alert/ops-alert.service';

import type { SolanaHaltCauseInput } from './solana-chain-probe';
import {
  SolanaRailState,
  type SolanaRailHaltCause,
} from './schemas/solana-rail-state.schema';

const HALT_ID = 'halt';
/** Bounded retries of step 1 + step 2 when a clear races the set (§7.8). */
const MAX_SET_ATTEMPTS = 3;

/**
 * §7.8 read, fail closed: a latch document that does not say `halted: false`
 * is a set latch, and no document is a clear one. The gates, `GET rail`, the
 * resume route and the clear CAS all use this one rule, so a document whose
 * `halted` is missing or not a boolean (a manual edit, a partial restore) is
 * shown as halted and can be resumed, instead of pausing the rail unseen.
 */
export function isSolanaLatchSet(
  doc: { readonly halted?: unknown } | null | undefined,
): boolean {
  return doc !== null && doc !== undefined && doc.halted !== false;
}

export interface SolanaHaltCauseRecord extends SolanaHaltCauseInput {
  /** Which setter recorded it, e.g. `config_pin_check`, `sender`. */
  readonly setBy: string;
  readonly at?: Date;
}

export interface SolanaHaltRecordResult {
  /** True when this call recorded the cause (and so raised the alert). */
  readonly recorded: boolean;
  /** True when this cause set a clear latch (step 1). */
  readonly first: boolean;
}

/**
 * The Solana rail's DB halt latch, `solana_rail_state._id = 'halt'`
 * (contract v0 §7.8). It stops the same things as SOLANA_WITHDRAW_ENABLED.
 *
 * - **Set** by atomic compare-and-set that records every cause, deduplicated
 *   by the cause key, so a condition that persists across ticks is recorded
 *   once and a new event always is. Every newly recorded cause raises its own
 *   CRITICAL `ops.solana.rail_halted`, whether or not the latch was set.
 * - **Read** fails closed: an unreadable latch is a set latch.
 * - **Cleared** only by a CAS on the version the admin acknowledged, inside
 *   the audited `rail/resume` transaction (#2991, `SolanaAdminActionsService`).
 *
 * Logs carry the cause reason and setter only: the key and evidence can hold
 * onchain values, and none of it ever holds a secret or the RPC URL.
 */
@Injectable()
export class SolanaHaltLatchService {
  private readonly logger = new Logger(SolanaHaltLatchService.name);

  constructor(
    @InjectModel(SolanaRailState.name)
    private readonly model: Model<SolanaRailState>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async recordCause(
    input: SolanaHaltCauseRecord,
  ): Promise<SolanaHaltRecordResult> {
    const cause: SolanaRailHaltCause = {
      key: input.key,
      reason: input.reason,
      at: input.at ?? new Date(),
      evidence: { ...input.evidence },
      set_by: input.setBy,
    };

    let outcome: SolanaHaltRecordResult | undefined;
    for (
      let attempt = 0;
      attempt < MAX_SET_ATTEMPTS && !outcome;
      attempt += 1
    ) {
      if (await this.setFirstCause(cause)) {
        outcome = { recorded: true, first: true };
      } else if (await this.addFurtherCause(cause)) {
        outcome = { recorded: true, first: false };
      } else if (await this.causeIsLive(cause.key)) {
        // Zero matched because this key is already a live cause.
        outcome = { recorded: false, first: false };
      }
      // Otherwise a clear ran between the two steps, and possibly another
      // cause re-set the latch after it. "The latch reads set" is not proof
      // this cause was recorded (a real-Mongo race lost it that way), so go
      // round again.
    }
    if (!outcome) {
      // Neither recorded nor present after every attempt: the latch is being
      // cleared and re-set under contention. Never report that as recorded;
      // throw so the setter retries on its next tick.
      throw new Error('solana_rail_halt_record_contended');
    }

    if (outcome.recorded) {
      this.logger.error(
        `solana_rail_halted reason=${cause.reason} set_by=${cause.set_by} first=${outcome.first}`,
      );
      await this.opsAlerts.dispatch({
        event: 'ops.solana.rail_halted',
        // Unique per newly recorded cause: the key is recorded once per latch
        // period, and `at` separates periods. Hashed so the ledger row holds
        // no onchain values.
        occurrenceId: `solana-rail-halted:${createHash('sha256')
          .update(cause.key)
          .digest('hex')
          .slice(0, 32)}:${cause.at.getTime()}`,
        vars: {
          reason: cause.reason,
          machine: cause.set_by,
          occurredAt: cause.at.toISOString(),
        },
      });
    }
    return outcome;
  }

  /** §7.8 read. Any read error counts as halted. */
  async isHalted(): Promise<boolean> {
    try {
      const doc = await this.model
        .findOne({ _id: HALT_ID }, { halted: 1 })
        .lean()
        .exec();
      // A latch document that does not say `false` is not proof of clear.
      return isSolanaLatchSet(doc);
    } catch (error) {
      this.logger.warn(
        `solana_rail_halt_read_failed fail_closed=true error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return true;
    }
  }

  /**
   * The latch document as stored, or null before anything set it (#2991:
   * `GET rail` and the resume route's checks; pass the resume transaction's
   * session to read inside it). Unlike `isHalted`, a read error propagates:
   * these callers report it instead of acting on a guess.
   */
  async read(session?: ClientSession): Promise<{
    halted?: boolean;
    reason?: string;
    at?: Date;
    version?: number;
    causes?: SolanaRailHaltCause[];
  } | null> {
    return this.model
      .findOne(
        { _id: HALT_ID },
        { halted: 1, reason: 1, at: 1, version: 1, causes: 1 },
        session ? { session } : {},
      )
      .lean()
      .exec();
  }

  /**
   * §7.8 clear: CAS on a set latch (`halted` not `false`, `isSolanaLatchSet`;
   * the same as `halted: true` for every document this service writes) at
   * `version: acknowledgedVersion`. The causes are read first and written
   * back as `last_cleared_causes`; the version in the filter guarantees they
   * are the ones the admin saw, since every new cause increments it. Pass the
   * resume route's session to run this inside its transaction.
   */
  async clear(input: {
    readonly acknowledgedVersion: number;
    readonly clearedBy: string;
    readonly clearReason: string;
    readonly at?: Date;
    readonly session?: ClientSession;
  }): Promise<{ cleared: boolean; causes: SolanaRailHaltCause[] }> {
    const options = input.session ? { session: input.session } : {};
    const current = await this.model
      .findOne({ _id: HALT_ID }, null, options)
      .lean()
      .exec();
    if (
      !current ||
      !isSolanaLatchSet(current) ||
      current.version !== input.acknowledgedVersion
    ) {
      return { cleared: false, causes: [] };
    }
    const causes = current.causes ?? [];
    const result = await this.model
      .updateOne(
        {
          _id: HALT_ID,
          halted: { $ne: false },
          version: input.acknowledgedVersion,
        },
        {
          $set: {
            halted: false,
            cleared_by: input.clearedBy,
            cleared_at: input.at ?? new Date(),
            clear_reason: input.clearReason,
            last_cleared_causes: causes,
            causes: [],
          },
          $inc: { version: 1 },
        },
        options,
      )
      .exec();
    return result.matchedCount === 1
      ? { cleared: true, causes }
      : { cleared: false, causes: [] };
  }

  /** Step 1. False when the latch is already set (duplicate key on upsert). */
  private async setFirstCause(cause: SolanaRailHaltCause): Promise<boolean> {
    try {
      await this.model
        .findOneAndUpdate(
          { _id: HALT_ID, halted: { $ne: true } },
          {
            $set: {
              halted: true,
              reason: cause.reason,
              at: cause.at,
              set_by: cause.set_by,
              causes: [cause],
            },
            $inc: { version: 1 },
          },
          { upsert: true },
        )
        .exec();
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw error;
    }
  }

  /** Step 2. False when zero documents matched. */
  private async addFurtherCause(cause: SolanaRailHaltCause): Promise<boolean> {
    const result = await this.model
      .updateOne(
        { _id: HALT_ID, halted: true, 'causes.key': { $ne: cause.key } },
        { $push: { causes: cause }, $inc: { version: 1 } },
      )
      .exec();
    return result.matchedCount === 1;
  }

  /** True when the latch is set and this cause key is one of its causes. */
  private async causeIsLive(key: string): Promise<boolean> {
    const doc = await this.model
      .findOne({ _id: HALT_ID, halted: true, 'causes.key': key }, { _id: 1 })
      .lean()
      .exec();
    return doc !== null && doc !== undefined;
  }
}
