import {
  checkDeploymentBinding,
  evaluateReceiptAccount,
  payoutIdFromHex,
  type Pda,
} from '@gogocash/solana-cashback';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';

import {
  SolanaFlowHeartbeatService,
  type SolanaFlowTickOutcome,
} from 'src/ops-alert/solana-flow-heartbeat.service';

import { WithdrawTelemetryService } from '../withdraw-telemetry.service';
import {
  transitionSolanaClaim,
  type SolanaClaimRefusalReason,
  type SolanaClaimRowFacts,
  type SolanaClaimTransition,
  type SolanaReconcilerEvent,
  type SolanaReviewReason,
} from './solana-claim-state';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import { solanaHoldRetryAt } from './solana-hold-schedule';
import {
  SolanaLedgerTransitions,
  type SolanaClaimLedger,
  type SolanaClaimRow,
  type SolanaFinalizedRow,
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
/** The same, for admin reverify (T13, #2991); the admin is in its own audit row. */
const REVERIFY_SETTER = 'admin_reverify';
const REVERIFY_ACTOR = 'solana_admin_reverify';

/** What admin reverify (T13, contract v0 §7.3, #2991) did with one row. */
export type SolanaReverifyResult =
  /** Before any read: a live lease, or a terminal row (`409`). */
  | { readonly kind: 'refused'; readonly reason: SolanaClaimRefusalReason }
  /** The chain could not be read (gates or RPC); nothing changed (`503`). */
  | { readonly kind: 'outcome_unknown' }
  /** The row moved between the reads and the write; nothing changed (`409`). */
  | { readonly kind: 'conflict' }
  /** Applied, or a no-op T13 (`transition.changed === false`). */
  | { readonly kind: 'done'; readonly transition: SolanaClaimTransition };

/**
 * Writes the admin's audit row for one T13: inside the state change's
 * transaction (`session`), or on its own (`null`) when nothing changed. A
 * throw aborts the transaction, so the state change never commits alone.
 */
export type SolanaReverifyAudit = (
  transition: SolanaClaimTransition,
  session: ClientSession | null,
) => Promise<void>;

type ReverifyFinding = SolanaReconcilerEvent | { readonly type: 'no_change' };

interface ReverifyRead {
  readonly finding: ReverifyFinding;
  /** Null when the row was not read (deployment mismatch, §3.8 step 1). */
  readonly decision: SolanaReconcileDecision | null;
  readonly cluster: string;
}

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
        const write = this.attemptsDeadWrite(row, decision, transition, now);
        const moved = await this.ledger.attemptsDead(write);
        if (moved && write.reviewReason) {
          this.alerts.payoutNeedsReview({
            withdrawalId,
            userId: String(row.user_id),
            reason: write.reviewReason,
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

  /**
   * Admin reverify (T13, contract v0 §7.3, §8.2; #2991): this reconciler's
   * read path once for one row, through the same claim-state machine.
   *
   * - A live lease or a terminal row is refused before any read.
   * - Gates: an attested, complete config and the genesis; not the
   *   reconciler brake, the master switch or the latch (§7.5).
   * - Reads, all at `finalized`, as a tick does: H and S, the receipt, the
   *   attempt statuses. A row bound to another deployment is not read.
   *   Any failure there is `outcome_unknown`: nothing changes.
   * - The latch is recorded as the tick and the watcher would (mismatch,
   *   foreign receipt, deployment mismatch; a latching landed failure only
   *   with the `submitted` row's T10 / T11 write).
   * - A change runs in the rail's one transaction together with the admin's
   *   audit row (`audit`); `needs_review` only ever moves to `finalized`.
   *   A no-op still calls `audit`, with no session.
   *
   * Never sends: no rebroadcast, no new attempt, no signature (§9.4).
   */
  async reverify(
    row: SolanaClaimRow,
    audit: SolanaReverifyAudit,
  ): Promise<SolanaReverifyResult> {
    const withdrawalId = String(row._id);
    const now = this.clock();
    const facts = this.facts(row, now);
    const before = transitionSolanaClaim(facts, {
      type: 'admin_reverify',
      finding: { type: 'no_change' },
    });
    if (before.ok === false) return { kind: 'refused', reason: before.reason };

    let found: ReverifyRead | null;
    try {
      found = await this.readForReverify(row, now);
    } catch (error) {
      this.logger.warn(
        `solana_reverify_read_failed withdrawal=${withdrawalId} error=${errorName(error)}`,
      );
      return { kind: 'outcome_unknown' };
    }
    if (!found) return { kind: 'outcome_unknown' };
    const read: ReverifyRead = found;
    const finding = read.finding;

    // As a tick: the decision has proven every attempt dead (§9.2).
    const transition = transitionSolanaClaim(
      finding.type === 'attempts_dead' ? { ...facts, liveAttempts: 0 } : facts,
      { type: 'admin_reverify', finding },
    );
    if (transition.ok === false) {
      // The lease and terminal checks passed above, so only a malformed
      // finding is left: a bug, never a state the admin can act on.
      throw new Error(`solana_reverify_refused reason=${transition.reason}`);
    }
    if (!transition.changed) {
      await audit(transition, null);
      return { kind: 'done', transition };
    }

    const moved = await this.ledger.runTransaction(async (session) => {
      const result = await this.applyReverify(
        row,
        transition,
        read,
        now,
        session,
      );
      if (result === null) return null;
      await audit(transition, session);
      return result;
    });
    if (moved === null) return { kind: 'conflict' };

    this.logger.log(
      `solana_reverify_applied withdrawal=${withdrawalId} from=${String(transition.from)} to=${transition.to}`,
    );
    if (moved !== true) await this.afterPaid(moved);
    if (
      transition.to === 'needs_review' &&
      transition.reviewReason !== 'keep' &&
      transition.reviewReason !== 'unset'
    ) {
      this.alerts.payoutNeedsReview({
        withdrawalId,
        userId: String(row.user_id),
        reason: transition.reviewReason,
        cluster: read.cluster,
        at: now,
      });
    }
    return { kind: 'done', transition };
  }

  /** Null when the gates are closed; throws on any chain read failure. */
  private async readForReverify(
    row: SolanaClaimRow,
    now: Date,
  ): Promise<ReverifyRead | null> {
    const withdrawalId = String(row._id);
    const gate = await this.gate.reverify();
    if (gate.open === false) {
      this.logger.warn(
        `solana_reverify_gated withdrawal=${withdrawalId} reason=${gate.reason}`,
      );
      return null;
    }
    const { context } = gate;
    const state = row.solana_claim_state;
    const binding = await checkDeploymentBinding(
      solanaReceiptRow(row),
      context.running,
    ).catch(() => ({ ok: false as const, mismatched: ['receiptAddress'] }));
    if (binding.ok === false) {
      await this.recordHalt(
        'deployment_mismatch',
        `deployment_mismatch:${withdrawalId}`,
        {
          withdrawal_id: withdrawalId,
          mismatched: binding.mismatched.join(','),
        },
        REVERIFY_SETTER,
      );
      return {
        finding:
          state === 'submitted'
            ? { type: 'reconcile_review', reviewReason: 'deployment_mismatch' }
            : state === 'sending'
              ? { type: 'lease_expired' }
              : { type: 'no_change' },
        decision: null,
        cluster: context.cluster,
      };
    }
    const bound = [{ row, receipt: binding.receipt }];
    const reads = await this.readChain(bound, context, null);
    const decision = this.decide(row, binding.receipt, reads, 0, now);
    const finding = reverifyFinding(state, decision);
    await this.recordDecisionHalt(row, decision, finding);
    return { finding, decision, cluster: context.cluster };
  }

  /**
   * The latch causes a tick records for this decision, before any write.
   *
   * A mismatched receipt and a deployment mismatch are conditions: the
   * watcher re-reads every non-terminal row and re-records them each tick
   * (§9.3), so they are recorded here for any state. A landed failure of a
   * latching class is an event the tick records once, with the T10 / T11
   * write that takes the row out of `submitted`; reverify records it only
   * with that same write. A `reserved` or `needs_review` row already left
   * `submitted` and latched then, so recording it again would re-halt a
   * rail the operator resumed after acknowledging that cause.
   */
  private async recordDecisionHalt(
    row: SolanaClaimRow,
    decision: SolanaReconcileDecision,
    finding: ReverifyFinding,
  ): Promise<void> {
    const withdrawalId = String(row._id);
    if (decision.kind === 'finalize' && decision.foreign) {
      await this.recordHalt(
        'foreign_receipt',
        `foreign_receipt:${withdrawalId}`,
        {
          withdrawal_id: withdrawalId,
          landed_slot: decision.landedSlot.toString(),
        },
        REVERIFY_SETTER,
      );
    } else if (
      decision.kind === 'review' &&
      decision.reviewReason === 'receipt_mismatch'
    ) {
      await this.recordHalt(
        'receipt_mismatch',
        `receipt_mismatch:${withdrawalId}`,
        { withdrawal_id: withdrawalId },
        REVERIFY_SETTER,
      );
    } else if (decision.kind === 'attempts_dead' && decision.latch) {
      const code = String(
        decision.latch.code ?? decision.latch.name ?? 'unknown',
      );
      if (finding.type !== 'attempts_dead') {
        this.logger.log(
          `solana_reverify_latch_skipped withdrawal=${withdrawalId} state=${String(row.solana_claim_state)} class=${decision.latch.class}`,
        );
        return;
      }
      await this.recordHalt(
        decision.latch.class === 'hold'
          ? 'vault_token_account_frozen'
          : decision.latch.class,
        `${decision.latch.class}:landed:${withdrawalId}:${code}`,
        { withdrawal_id: withdrawalId, error_code: code },
        REVERIFY_SETTER,
      );
    }
  }

  /**
   * One T13 write inside the admin's transaction, by its target: the paid
   * transaction's write for `finalized`, the T8 CAS for an expired
   * `sending` row, the T10 / T11 CAS for `submitted`. Null when the CAS is
   * lost; the finalized row for `finalized`, else true.
   */
  private async applyReverify(
    row: SolanaClaimRow,
    transition: SolanaClaimTransition,
    read: ReverifyRead,
    now: Date,
    session: ClientSession,
  ): Promise<SolanaFinalizedRow | true | null> {
    const from = row.solana_claim_state;
    const { decision, finding } = read;
    const attemptCount = row.solana_attempts?.length ?? 0;
    if (transition.to === 'finalized') {
      if (
        decision?.kind !== 'finalize' ||
        (from !== 'reserved' &&
          from !== 'sending' &&
          from !== 'submitted' &&
          from !== 'needs_review')
      ) {
        throw new Error('solana_reverify_finalize_without_a_match');
      }
      return this.ledger.finalizeInSession(
        {
          id: row._id,
          from,
          finalizedAt: now,
          landedSlot: decision.landedSlot,
          signature: decision.signature,
          foreign: decision.foreign,
          outcomes: decision.outcomes,
          actor: REVERIFY_ACTOR,
        },
        session,
      );
    }
    let moved: boolean;
    if (finding.type === 'lease_expired') {
      moved = await this.ledger.leaseExpired({
        id: row._id,
        now,
        attemptCount,
        to: 'reserved',
        session,
      });
    } else if (
      finding.type === 'attempts_dead' &&
      decision?.kind === 'attempts_dead'
    ) {
      moved = await this.ledger.attemptsDead({
        ...this.attemptsDeadWrite(row, decision, transition, now),
        session,
      });
    } else if (finding.type === 'reconcile_review') {
      moved = await this.ledger.reconcileReview({
        id: row._id,
        attemptCount,
        outcomes: decision?.outcomes ?? [],
        reviewReason: finding.reviewReason,
        session,
      });
    } else {
      throw new Error(`solana_reverify_unexpected_finding ${finding.type}`);
    }
    return moved ? true : null;
  }

  /** T10 / T11 write for a decision that proved every attempt dead (§9.2). */
  private attemptsDeadWrite(
    row: SolanaClaimRow,
    decision: Extract<SolanaReconcileDecision, { kind: 'attempts_dead' }>,
    transition: SolanaClaimTransition,
    now: Date,
  ): Parameters<SolanaClaimLedger['attemptsDead']>[0] & {
    readonly reviewReason: SolanaReviewReason | null;
  } {
    const toReview = transition.to === 'needs_review';
    const reviewReason =
      toReview &&
      transition.reviewReason !== 'keep' &&
      transition.reviewReason !== 'unset'
        ? transition.reviewReason
        : null;
    return {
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
    };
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

/**
 * The reconciler event a T13 applies (§8.2): the receipt finalizes any
 * non-terminal row; an expired `sending` row takes T8 (T7 is the tick's
 * alone); a `submitted` row takes the tick's own finding; anything else read
 * here changes nothing.
 */
function reverifyFinding(
  state: SolanaClaimRow['solana_claim_state'],
  decision: SolanaReconcileDecision,
): ReverifyFinding {
  if (decision.kind === 'finalize') return { type: 'receipt_finalized' };
  if (state === 'sending') return { type: 'lease_expired' };
  if (state !== 'submitted') return { type: 'no_change' };
  if (decision.kind === 'review') {
    return { type: 'reconcile_review', reviewReason: decision.reviewReason };
  }
  if (decision.kind === 'attempts_dead') {
    return {
      type: 'attempts_dead',
      holdReason: decision.holdReason,
      failureClass: decision.failureClass,
    };
  }
  return { type: 'no_change' };
}
