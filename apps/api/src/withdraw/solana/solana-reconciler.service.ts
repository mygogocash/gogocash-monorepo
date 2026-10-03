import {
  checkDeploymentBinding,
  evaluateReceiptAccount,
  payoutIdFromHex,
  type Pda,
} from '@gogocash/solana-cashback';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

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
import {
  decideSolanaReconcile,
  type SolanaReconcileDecision,
} from './solana-reconcile-decision';
import { SolanaRpcError } from './solana-rpc.client';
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
export class SolanaReconcilerService {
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
    const { rpc } = context;
    // §9.2 read order: height, then receipts no older, then statuses.
    const epoch = await rpc.getEpochInfo();
    const receipts = await rpc.getMultipleAccounts(
      bound.map(({ receipt }) => receipt.address),
      { commitment: 'finalized', minContextSlot: epoch.absoluteSlot },
    );
    if (receipts.contextSlot < epoch.absoluteSlot) {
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

    let senderGate: Promise<SolanaLoopGateResult> | null = null;
    const rebroadcastAllowed = async () => {
      senderGate ??= this.gate.sender(now);
      return (await senderGate).open;
    };

    for (const [index, { row, receipt }] of bound.entries()) {
      try {
        const account = receipts.accounts[index];
        const decision = decideSolanaReconcile({
          attempts: row.solana_attempts ?? [],
          receiptSeenAt: row.solana_receipt_seen_at,
          height: epoch.blockHeight,
          receipt: evaluateReceiptAccount({
            account: account
              ? { owner: account.owner, data: account.data }
              : null,
            programId: row.solana_program_id!,
            bump: receipt.bump,
            payoutId: payoutIdFromHex(row.solana_payout_id!),
            recipient: row.solana_recipient!,
            amountAtomic: BigInt(row.solana_amount_atomic!),
          }),
          receiptSlot: receipts.contextSlot,
          statuses,
          now,
        });
        await this.apply(row, decision, context, now, rebroadcastAllowed);
      } catch (error) {
        fail(row, error);
      }
    }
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
      case 'finalize': {
        if (decision.foreign) {
          // Someone else used the claim authority (§9.2).
          await this.recordHalt(
            'foreign_receipt',
            `foreign_receipt:${withdrawalId}`,
            {
              withdrawal_id: withdrawalId,
              landed_slot: decision.landedSlot.toString(),
            },
          );
        }
        const transition = transitionSolanaClaim(this.facts(row, now), {
          type: 'receipt_finalized',
        });
        if (!transition.ok) return;
        const result = await this.ledger.finalize({
          id: row._id,
          from: 'submitted',
          finalizedAt: now,
          landedSlot: decision.landedSlot,
          signature: decision.signature,
          foreign: decision.foreign,
          outcomes: decision.outcomes,
          actor: ACTOR,
        });
        if (result.applied) {
          this.logger.log(
            `solana_reconciler_paid withdrawal=${withdrawalId} foreign=${decision.foreign}`,
          );
          await this.afterPaid(result.row);
        }
        return;
      }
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
  ): Promise<void> {
    try {
      await this.latch.recordCause({ reason, key, evidence, setBy: SETTER });
    } catch (error) {
      this.logger.error(
        `solana_reconciler_halt_record_failed reason=${reason} error=${errorName(error)}`,
      );
    }
  }
}
