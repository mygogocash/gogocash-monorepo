import {
  checkDeploymentBinding,
  evaluateReceiptAccount,
  payoutIdFromHex,
  type Pda,
} from '@gogocash/solana-cashback';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  SolanaFlowHeartbeatService,
  type SolanaFlowTickOutcome,
} from 'src/ops-alert/solana-flow-heartbeat.service';

import { WithdrawTelemetryService } from '../withdraw-telemetry.service';
import {
  transitionSolanaClaim,
  type SolanaClaimRowFacts,
  type SolanaReviewReason,
} from './solana-claim-state';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import { solanaHoldRetryAt } from './solana-hold-schedule';
import {
  SolanaLedgerTransitions,
  type SolanaClaimLedger,
  type SolanaClaimRow,
} from './solana-ledger-transitions';
import {
  SolanaLoopGate,
  type SolanaLoopContext,
  type SolanaLoopGateResult,
} from './solana-loop-gate';
import { SolanaRailAlerts } from './solana-rail-alerts';
import type {
  SolanaReceiptFinalizeHook,
  SolanaReceiptFinalizeOutcome,
  SolanaReceiptFinalizeRequest,
} from './solana-receipt-finalize-hook';
import {
  decideSolanaReconcile,
  type SolanaReconcileDecision,
} from './solana-reconcile-decision';
import {
  SolanaRpcError,
  type SolanaMultipleAccountsRead,
} from './solana-rpc.client';
import { isAlreadyProcessedError } from './solana-send-rpc.client';
import type { SolanaSignatureStatus } from './solana-send-rpc.client';
import { SOLANA_RAIL_CLOCK, solanaReceiptRow } from './solana-sender.service';

/** At most 50 rows per tick (§9 table, D-W1). */
export const SOLANA_RECONCILER_BATCH = 50;
/** `getSignatureStatuses` accepts at most 256 signatures per call. */
const STATUS_CHUNK = 256;
/** Audit actor and latch setter name (§7.8, §9.2). */
const SETTER = 'reconciler';
const ACTOR = 'solana_reconciler';
/** The same, when the watcher found the receipt (§9.3 step 6, T12). */
const WATCHER_SETTER = 'watcher';
const WATCHER_ACTOR = 'solana_watcher';

interface FinalizeActor {
  readonly actor: string;
  readonly setter: string;
}

/** One tick's chain reads, in the §9.2 order. */
interface SolanaReconcileReads {
  readonly epoch: {
    readonly blockHeight: bigint;
    readonly absoluteSlot: bigint;
  };
  readonly receipts: SolanaMultipleAccountsRead;
  readonly statuses: ReadonlyMap<string, SolanaSignatureStatus | null>;
}

const DEAD: ReadonlySet<string> = new Set(['dead', 'failed']);

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

function liveAttemptCount(row: SolanaClaimRow): number {
  return (row.solana_attempts ?? []).filter(
    (attempt) => !DEAD.has(attempt.outcome),
  ).length;
}

/**
 * The finalized-receipt reconciler (contract v0 §9.2), run by
 * `SolanaReconcilerCron` every 10 s on the cron owner only.
 *
 * Gates: its own brake, an attested and complete config and the genesis
 * hash. Not the settlement switches, the master switch or the latch: an
 * onchain receipt is a fact and `paid` is already inside the reserved set
 * (§7.5). Its rebroadcasts need every sender gate as well.
 *
 * Per tick, up to 50 `submitted` rows and `sending` rows past their lease:
 * - an expired lease is T7 (a live attempt) or T8 (none), with no chain read;
 * - a row bound to another deployment is T11 `deployment_mismatch` plus the
 *   latch, with no chain read (§3.8 step 1);
 * - otherwise reads, in order, all at `finalized`: the block height H and
 *   slot S, the receipts with `minContextSlot: S` (a staler answer is an RPC
 *   error), then every attempt's signature status with history. The vendored
 *   receipt evaluator decides `match`, `mismatch` or `absent`, and
 *   `decideSolanaReconcile` the row's step.
 *
 * `match` is T9 in the single paid transaction (`finalize`), then the member
 * notification and telemetry post-commit. A mismatch is never paid: T11, the
 * latch and CRITICAL alerts. An RPC error changes nothing: the tick fails and
 * the rows are read again next time. The reconciler never signs, never
 * creates an attempt and never releases (§9.4).
 */
@Injectable()
export class SolanaReconcilerService implements SolanaReceiptFinalizeHook {
  private readonly logger = new Logger(SolanaReconcilerService.name);
  private readonly clock: () => Date;
  private busy = false;

  constructor(
    @Inject(SolanaLedgerTransitions)
    private readonly ledger: SolanaClaimLedger,
    private readonly gate: SolanaLoopGate,
    private readonly latch: SolanaHaltLatchService,
    private readonly heartbeat: SolanaFlowHeartbeatService,
    private readonly alerts: SolanaRailAlerts,
    private readonly telemetry: WithdrawTelemetryService,
    @Optional() @Inject(SOLANA_RAIL_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async tick(): Promise<SolanaFlowTickOutcome | 'busy'> {
    if (this.busy) return 'busy';
    this.busy = true;
    try {
      const now = this.clock();
      return await this.heartbeat.record(
        'solana_reconciler',
        () => this.runOnce(now),
        now,
      );
    } finally {
      this.busy = false;
    }
  }

  private async runOnce(now: Date): Promise<SolanaFlowTickOutcome> {
    const gate = await this.gate.reconciler();
    if (!gate.open) return 'gated';
    const { context } = gate;
    const rows = await this.ledger.findReconcilable({
      now,
      limit: SOLANA_RECONCILER_BATCH,
    });

    let failure: unknown = null;
    const fail = (row: SolanaClaimRow, error: unknown) => {
      failure ??= error;
      this.logger.error(
        `solana_reconciler_row_failed withdrawal=${String(row._id)} error=${errorName(error)}`,
      );
    };

    const bound: { row: SolanaClaimRow; receipt: Pda }[] = [];
    for (const row of rows) {
      try {
        if (row.solana_claim_state === 'sending') {
          await this.onLeaseExpired(row, now);
          continue;
        }
        const binding = await checkDeploymentBinding(
          solanaReceiptRow(row),
          context.running,
        ).catch(() => ({ ok: false as const, mismatched: ['receiptAddress'] }));
        if (binding.ok === false) {
          await this.recordHalt(
            'deployment_mismatch',
            `deployment_mismatch:${String(row._id)}`,
            {
              withdrawal_id: String(row._id),
              mismatched: binding.mismatched.join(','),
            },
          );
          await this.review(row, 'deployment_mismatch', [], context, now);
          continue;
        }
        bound.push({ row, receipt: binding.receipt });
      } catch (error) {
        fail(row, error);
      }
    }
    if (bound.length > 0) {
      await this.reconcileBound(bound, context, now, fail);
    }
    if (failure) throw failure;
    return 'ran';
  }

  /** T7 / T8: a `sending` row whose lease ran out (§8.2). */
  private async onLeaseExpired(row: SolanaClaimRow, now: Date): Promise<void> {
    const live = liveAttemptCount(row);
    const transition = transitionSolanaClaim(this.facts(row, now), {
      type: 'lease_expired',
    });
    if (!transition.ok) return;
    await this.ledger.leaseExpired({
      id: row._id,
      now,
      attemptCount: row.solana_attempts?.length ?? 0,
      to: live > 0 ? 'submitted' : 'reserved',
    });
  }

  private async reconcileBound(
    bound: readonly { row: SolanaClaimRow; receipt: Pda }[],
    context: SolanaLoopContext,
    now: Date,
    fail: (row: SolanaClaimRow, error: unknown) => void,
  ): Promise<void> {
    const reads = await this.readChain(bound, context, null);

    // The full sender gate runs once per tick. The brakes and the latch are
    // read again before every rebroadcast, so a latch recorded by an earlier
    // row of this tick (receipt mismatch, foreign receipt, a landed bug), or
    // by another loop, stops the rebroadcasts after it (§7.5, §7.8).
    let senderGate: Promise<SolanaLoopGateResult> | null = null;
    const rebroadcastAllowed = async () => {
      senderGate ??= this.gate.sender(now);
      if (!(await senderGate).open) return false;
      return this.gate.senderSwitchesOpen() && !(await this.latch.isHalted());
    };

    for (const [index, { row, receipt }] of bound.entries()) {
      try {
        const decision = this.decide(row, receipt, reads, index, now);
        await this.apply(row, decision, context, now, rebroadcastAllowed);
      } catch (error) {
        fail(row, error);
      }
    }
  }

  /**
   * §9.2 reads, in order, all at `finalized`: the block height H and slot
   * S, then the receipts with `minContextSlot` no older than S (and no
   * older than `minReceiptSlot`, the watcher's own read, when given), then
   * every attempt's status with history, no older than the receipt read. A
   * staler answer is an RPC error: nothing changes.
   */
  private async readChain(
    bound: readonly { row: SolanaClaimRow; receipt: Pda }[],
    context: SolanaLoopContext,
    minReceiptSlot: bigint | null,
  ): Promise<SolanaReconcileReads> {
    const { rpc } = context;
    const epoch = await rpc.getEpochInfo();
    const floor =
      minReceiptSlot !== null && minReceiptSlot > epoch.absoluteSlot
        ? minReceiptSlot
        : epoch.absoluteSlot;
    const receipts = await rpc.getMultipleAccounts(
      bound.map(({ receipt }) => receipt.address),
      { commitment: 'finalized', minContextSlot: floor },
    );
    if (receipts.contextSlot < floor) {
      throw new SolanaRpcError(
        'malformed',
        'Solana RPC answered the receipt read from an older slot',
      );
    }
    const signatures = [
      ...new Set(
        bound.flatMap(({ row }) =>
          (row.solana_attempts ?? []).map((attempt) => attempt.signature),
        ),
      ),
    ];
    const statuses = new Map<string, SolanaSignatureStatus | null>();
    for (let i = 0; i < signatures.length; i += STATUS_CHUNK) {
      const chunk = signatures.slice(i, i + STATUS_CHUNK);
      const answers = await rpc.getSignatureStatuses(chunk);
      // A node behind the receipt read could miss a landing that the receipt
      // already shows, and make our own payout look foreign.
      if (answers.contextSlot < receipts.contextSlot) {
        throw new SolanaRpcError(
          'malformed',
          'Solana RPC answered the status read from an older slot',
        );
      }
      chunk.forEach((signature, index) =>
        statuses.set(signature, answers.statuses[index] ?? null),
      );
    }
    return { epoch, receipts, statuses };
  }

  /** §3.8 on the row's receipt read, then `decideSolanaReconcile`. */
  private decide(
    row: SolanaClaimRow,
    receipt: Pda,
    reads: SolanaReconcileReads,
    index: number,
    now: Date,
  ): SolanaReconcileDecision {
    const account = reads.receipts.accounts[index];
    return decideSolanaReconcile({
      attempts: row.solana_attempts ?? [],
      receiptSeenAt: row.solana_receipt_seen_at,
      height: reads.epoch.blockHeight,
      receipt: evaluateReceiptAccount({
        account: account ? { owner: account.owner, data: account.data } : null,
        programId: row.solana_program_id!,
        bump: receipt.bump,
        payoutId: payoutIdFromHex(row.solana_payout_id!),
        recipient: row.solana_recipient!,
        amountAtomic: BigInt(row.solana_amount_atomic!),
      }),
      receiptSlot: reads.receipts.contextSlot,
      statuses: reads.statuses,
      now,
    });
  }

  /**
   * `SOLANA_RECEIPT_FINALIZE_HOOK` (#2990): the watcher found a matching
   * receipt at `finalized` for a `reserved`, `sending` or `needs_review` row
   * (T12, §8.2, §9.3 step 6). The reconciler re-runs its own read path for
   * that one row (its gates and the genesis, a fresh read of the row, the
   * deployment binding, H and S, the receipt no older than the watcher's
   * read, the attempt statuses) and finalizes only on a `match`, through
   * the single paid transaction, with `solana_landed_slot` as a decimal
   * string. Anything else changes nothing and returns `unchanged`: the
   * watcher has already latched on a mismatch, and the next tick reads
   * again. Never sends; no chain call runs inside the transaction. Rejects
   * on an RPC error, which the watcher counts as an incomplete tick.
   */
  async finalizeFromReceipt(
    request: SolanaReceiptFinalizeRequest,
  ): Promise<SolanaReceiptFinalizeOutcome> {
    const gate = await this.gate.reconciler();
    if (!gate.open) return 'unchanged';
    const { context } = gate;
    if (!Types.ObjectId.isValid(request.withdrawalId)) return 'unchanged';
    const row = await this.ledger.findClaim(
      new Types.ObjectId(request.withdrawalId),
    );
    // T9 (`submitted`) stays the reconciler's own; a row that moved since
    // the watcher read it is left for the next tick.
    if (!row || row.solana_claim_state !== request.fromState) {
      return 'unchanged';
    }
    const binding = await checkDeploymentBinding(
      solanaReceiptRow(row),
      context.running,
    ).catch(() => ({ ok: false as const, mismatched: ['receiptAddress'] }));
    if (
      binding.ok === false ||
      binding.receipt.address !== request.receiptAddress
    ) {
      return 'unchanged';
    }
    const now = this.clock();
    const bound = [{ row, receipt: binding.receipt }];
    const reads = await this.readChain(bound, context, request.receiptSlot);
    const decision = this.decide(row, binding.receipt, reads, 0, now);
    if (decision.kind !== 'finalize') return 'unchanged';
    const applied = await this.finalizeRow(row, decision, now, {
      actor: WATCHER_ACTOR,
      setter: WATCHER_SETTER,
    });
    return applied ? 'finalized' : 'unchanged';
  }

  /**
   * T9 (from `submitted`) or T12 (from `reserved`, `sending` or
   * `needs_review`) for a `match`: a foreign landing records the latch
   * first (§9.2), then the single paid transaction, then the post-commit
   * notification and telemetry. True when this call moved the row.
   */
  private async finalizeRow(
    row: SolanaClaimRow,
    decision: Extract<SolanaReconcileDecision, { kind: 'finalize' }>,
    now: Date,
    by: FinalizeActor,
  ): Promise<boolean> {
    const withdrawalId = String(row._id);
    const from = row.solana_claim_state;
    if (
      from !== 'reserved' &&
      from !== 'sending' &&
      from !== 'submitted' &&
      from !== 'needs_review'
    ) {
      return false;
    }
    if (decision.foreign) {
      // Someone else used the claim authority (§9.2).
      await this.recordHalt(
        'foreign_receipt',
        `foreign_receipt:${withdrawalId}`,
        {
          withdrawal_id: withdrawalId,
          landed_slot: decision.landedSlot.toString(),
        },
        by.setter,
      );
    }
    const transition = transitionSolanaClaim(this.facts(row, now), {
      type: 'receipt_finalized',
    });
    if (!transition.ok) return false;
    const result = await this.ledger.finalize({
      id: row._id,
      from,
      finalizedAt: now,
      landedSlot: decision.landedSlot,
      signature: decision.signature,
      foreign: decision.foreign,
      outcomes: decision.outcomes,
      actor: by.actor,
    });
    if (!result.applied) return false;
    this.logger.log(
      `solana_reconciler_paid withdrawal=${withdrawalId} transition=${transition.id} foreign=${decision.foreign}`,
    );
    await this.afterPaid(result.row);
    return true;
  }

  private async apply(
    row: SolanaClaimRow,
    decision: SolanaReconcileDecision,
    context: SolanaLoopContext,
    now: Date,
    rebroadcastAllowed: () => Promise<boolean>,
  ): Promise<void> {
    const withdrawalId = String(row._id);
    switch (decision.kind) {
      case 'finalize':
        await this.finalizeRow(row, decision, now, {
          actor: ACTOR,
          setter: SETTER,
        });
        return;
      case 'review':
        if (decision.reviewReason === 'receipt_mismatch') {
          // Never paid; the balance stays reserved (SEC-9).
          await this.recordHalt(
            'receipt_mismatch',
            `receipt_mismatch:${withdrawalId}`,
            {
              withdrawal_id: withdrawalId,
            },
          );
        }
        await this.review(
          row,
          decision.reviewReason,
          decision.outcomes,
          context,
          now,
        );
        return;
      case 'attempts_dead': {
        if (decision.latch) {
          const code = String(
            decision.latch.code ?? decision.latch.name ?? 'unknown',
          );
          await this.recordHalt(
            decision.latch.class === 'hold'
              ? 'vault_token_account_frozen'
              : decision.latch.class,
            `${decision.latch.class}:landed:${withdrawalId}:${code}`,
            { withdrawal_id: withdrawalId, error_code: code },
          );
        }
        const deadFacts: SolanaClaimRowFacts = {
          ...this.facts(row, now),
          liveAttempts: 0,
        };
        const transition = transitionSolanaClaim(deadFacts, {
          type: 'attempts_dead',
          holdReason: decision.holdReason,
          failureClass: decision.failureClass,
        });
        if (!transition.ok) return;
        const toReview = transition.to === 'needs_review';
        const reviewReason =
          toReview &&
          transition.reviewReason !== 'keep' &&
          transition.reviewReason !== 'unset'
            ? transition.reviewReason
            : null;
        const moved = await this.ledger.attemptsDead({
          id: row._id,
          attemptCount: row.solana_attempts?.length ?? 0,
          outcomes: decision.outcomes,
          to: toReview ? 'needs_review' : 'reserved',
          holdReason: toReview ? null : decision.holdReason,
          reviewReason,
          nextAttemptAt: solanaHoldRetryAt(
            toReview ? null : decision.holdReason,
            now,
            row.solana_hold_reason,
          ),
        });
        if (moved && reviewReason) {
          this.alerts.payoutNeedsReview({
            withdrawalId,
            userId: String(row.user_id),
            reason: reviewReason,
            cluster: context.cluster,
            at: now,
          });
        }
        return;
      }
      case 'live':
        await this.ledger.updateAttemptOutcomes({
          id: row._id,
          outcomes: decision.outcomes,
        });
        if (await rebroadcastAllowed()) {
          await this.rebroadcast(row, decision.wires, context);
        }
        return;
      case 'wait':
        await this.ledger.updateAttemptOutcomes({
          id: row._id,
          outcomes: decision.outcomes,
        });
        return;
      default: {
        const unknown: never = decision;
        throw new Error(
          `Unknown reconcile decision: ${JSON.stringify(unknown)}`,
        );
      }
    }
  }

  /** §9.2: skipPreflight, maxRetries 0, AlreadyProcessed ignored; no state change. */
  private async rebroadcast(
    row: SolanaClaimRow,
    wires: readonly string[],
    context: SolanaLoopContext,
  ): Promise<void> {
    for (const wire of wires) {
      try {
        await context.rpc.sendTransaction(wire, { skipPreflight: true });
      } catch (error) {
        if (!isAlreadyProcessedError(error)) {
          this.logger.warn(
            `solana_reconciler_rebroadcast_failed withdrawal=${String(row._id)} error=${errorName(error)}`,
          );
        }
      }
    }
  }

  /** T11 for a reconciler finding, then the alert once the move committed. */
  private async review(
    row: SolanaClaimRow,
    reviewReason: SolanaReviewReason,
    outcomes: Parameters<SolanaClaimLedger['reconcileReview']>[0]['outcomes'],
    context: SolanaLoopContext,
    now: Date,
  ): Promise<void> {
    const transition = transitionSolanaClaim(this.facts(row, now), {
      type: 'reconcile_review',
      reviewReason,
    });
    if (!transition.ok) return;
    const moved = await this.ledger.reconcileReview({
      id: row._id,
      attemptCount: row.solana_attempts?.length ?? 0,
      outcomes,
      reviewReason,
    });
    this.logger.warn(
      `solana_reconciler_review withdrawal=${String(row._id)} reason=${reviewReason} moved=${moved}`,
    );
    if (moved) {
      this.alerts.payoutNeedsReview({
        withdrawalId: String(row._id),
        userId: String(row.user_id),
        reason: reviewReason,
        cluster: context.cluster,
        at: now,
      });
    }
  }

  /** Post-commit only: telemetry and the member notification never fail the tick. */
  private async afterPaid(row: {
    _id: unknown;
    user_id: unknown;
    amount_net?: number;
    currency?: string;
    createdAt?: Date;
  }): Promise<void> {
    try {
      this.telemetry.captureCashbackWithdrawSuccess({
        userId: String(row.user_id),
        withdrawMethod: 'solana_usdc',
        amount: Number(row.amount_net ?? 0),
        createdAt: row.createdAt,
        withdrawalId: String(row._id),
      });
      await this.telemetry.notifyWithdrawTransition('withdrawal.paid', {
        _id: row._id,
        user_id: row.user_id,
        amount_net: row.amount_net,
        currency: row.currency,
        method: 'solana_usdc',
      });
    } catch (error) {
      this.logger.warn(
        `solana_reconciler_post_commit_failed withdrawal=${String(row._id)} error=${errorName(error)}`,
      );
    }
  }

  private facts(row: SolanaClaimRow, now: Date): SolanaClaimRowFacts {
    return {
      state: row.solana_claim_state ?? null,
      leaseLive:
        row.solana_lease_until !== undefined && row.solana_lease_until > now,
      attemptsUsed: row.solana_attempts?.length ?? 0,
      liveAttempts: liveAttemptCount(row),
      attemptLimit: row.solana_attempt_limit ?? 0,
      receiptSeen:
        row.solana_receipt_seen_at !== undefined &&
        row.solana_receipt_seen_at !== null,
      reviewReason: null,
    };
  }

  private async recordHalt(
    reason: string,
    key: string,
    evidence: Record<string, string>,
    setBy: string = SETTER,
  ): Promise<void> {
    try {
      await this.latch.recordCause({ reason, key, evidence, setBy });
    } catch (error) {
      this.logger.error(
        `solana_reconciler_halt_record_failed reason=${reason} error=${errorName(error)}`,
      );
    }
  }
}
