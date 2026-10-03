import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

import {
  buildClaimSimulationTransaction,
  buildClaimTransaction,
  checkDeploymentBinding,
  ClaimTransactionError,
  claimComputeUnitLimitFromSimulation,
  classifyTransactionError,
  decodeClaimWire,
  decodeStrictBase58,
  decodeVault,
  payoutIdFromHex,
  priorityPriceFromRecentFees,
  renderConsentMessage,
  verifyConsentSignature,
  type ClaimTransaction,
  type ClaimTransactionInput,
  type ErrorClassification,
  type InstructionKind,
  type ReceiptRow,
} from '@gogocash/solana-cashback';
import {
  getBase64EncodedWireTransaction,
  getBase64Decoder,
  getSignatureFromTransaction,
  signTransaction,
  type Address,
} from '@solana/kit';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';
import type { SolanaFlowTickOutcome } from 'src/ops-alert/solana-flow-heartbeat.service';

import type { SolanaWithdrawAttempt } from '../schemas/withdraw.schema';
import type {
  SolanaHoldReason,
  SolanaReviewReason,
} from './solana-claim-state';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import { solanaHoldRetryAt } from './solana-hold-schedule';
import {
  SolanaLedgerTransitions,
  solanaBytes,
  type SolanaClaimLedger,
  type SolanaClaimRow,
} from './solana-ledger-transitions';
import { SolanaLoopGate, type SolanaLoopContext } from './solana-loop-gate';
import { SolanaRailAlerts } from './solana-rail-alerts';
import { isPreflightFailure } from './solana-send-rpc.client';
import {
  SOLANA_SEND_MEMBER_CHECKS,
  type SolanaSendMemberChecks,
} from './solana-send-member-checks';
import {
  SOLANA_SIGNER_SOURCE,
  type SolanaSigner,
  type SolanaSignerSource,
} from './solana-signer';
import type { SolanaSenderKick } from './solana-withdraw.service';

/** At most 5 rows per tick (§9 table, D-W1). */
export const SOLANA_SENDER_BATCH = 5;
/** `expires_at = clock.unix_timestamp + 300` (§9.1 step 4). */
const EXPIRY_SECONDS = 300n;
/** `solana_sim_retries` reaching 5 is T6 instead of T3 (§9.1, D-R22). */
const MAX_SIM_RETRIES = 5;
/** The Clock sysvar: `unix_timestamp` (i64) at byte 32. */
const SYSVAR_CLOCK = 'SysvarC1ock11111111111111111111111111111111';
/** The claim transaction's instructions by index, for §3.7 classification. */
const CLAIM_INSTRUCTION_KINDS: readonly InstructionKind[] = [
  'compute_budget',
  'compute_budget',
  'create_associated_token_idempotent',
  'claim',
];
/** Who records latch causes from here (§7.8). */
const SETTER = 'sender';
/** Optional clock override for specs. */
export const SOLANA_RAIL_CLOCK = 'SOLANA_RAIL_CLOCK';

type RowResult = 'continue' | 'stop';

/** A SPL token account's `amount` (u64 at byte 64), or null if too short. */
function tokenAmount(data: Uint8Array): bigint | null {
  if (data.length < 72) return null;
  return new DataView(
    data.buffer,
    data.byteOffset,
    data.byteLength,
  ).getBigUint64(64, true);
}

function clockUnixTimestamp(data: Uint8Array): bigint | null {
  if (data.length < 40) return null;
  return new DataView(
    data.buffer,
    data.byteOffset,
    data.byteLength,
  ).getBigInt64(32, true);
}

/** §3.8 step 1 input from a stored row. */
export function solanaReceiptRow(row: SolanaClaimRow): ReceiptRow {
  return {
    cluster: row.solana_cluster as ReceiptRow['cluster'],
    genesisHash: row.solana_genesis_hash ?? '',
    programId: row.solana_program_id ?? '',
    mint: row.solana_mint ?? '',
    vault: row.solana_vault ?? '',
    vaultTokenAccount: row.solana_vault_token_account ?? '',
    payoutIdHex: row.solana_payout_id ?? '',
    recipient: row.solana_recipient ?? '',
    amountAtomic: BigInt(row.solana_amount_atomic ?? '0'),
    receiptAddress: row.solana_receipt_address ?? '',
  };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * The Solana sender (contract v0 §9.1), run by `SolanaSenderCron` every 5 s
 * on the cron owner only. Per tick, at most 5 due `reserved` rows of this
 * cluster and vault, oldest first, each in order:
 *
 * 1. lease CAS (T2); a lost CAS skips the row;
 * 2. send-time re-checks: member, allowlist, market valve, the stored consent
 *    re-rendered and re-verified with the deployment binding, program state
 *    at `confirmed`, the attempt budget;
 * 3. the receipt-exists shortcut (T5);
 * 4. a `confirmed` blockhash and `expires_at` from the Clock sysvar at that
 *    slot;
 * 5. the vendored claim transaction, sized by an UNSIGNED simulation whose
 *    errors the vendored classifier sorts into a hold, a review or T5;
 * 6. sign, then persist the attempt with `{w: 'majority', j: true}` (T4);
 *    a lost or unacknowledged CAS means the bytes are dropped, never sent;
 * 7. broadcast with `minContextSlot` and record the outcome.
 *
 * No RPC call runs inside a database write, and every chain read precedes
 * the row's state change. A crash leaves either `sending` with nothing
 * persisted (T8 after the lease) or `submitted` with a persisted attempt; a
 * resend is safe because the receipt can be created only once.
 *
 * Logs carry the withdrawal id, codes and error class names only: never the
 * RPC URL, a key, a wallet address or a signature.
 */
@Injectable()
export class SolanaSenderService implements SolanaSenderKick {
  private readonly logger = new Logger(SolanaSenderService.name);
  private readonly owner = `solana-sender:${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;
  private readonly clock: () => Date;
  private signer: SolanaSigner | null = null;
  private busy = false;

  constructor(
    @Inject(SolanaLedgerTransitions)
    private readonly ledger: SolanaClaimLedger,
    private readonly gate: SolanaLoopGate,
    private readonly latch: SolanaHaltLatchService,
    private readonly heartbeat: SolanaFlowHeartbeatService,
    @Inject(SOLANA_SEND_MEMBER_CHECKS)
    private readonly members: SolanaSendMemberChecks,
    @Inject(SOLANA_SIGNER_SOURCE)
    private readonly signerSource: SolanaSignerSource,
    private readonly alerts: SolanaRailAlerts,
    @Optional() @Inject(SOLANA_RAIL_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /**
   * The post-commit kick of the §9 table (`SOLANA_SENDER_KICK`): one tick
   * now rather than at the next 5 s interval. Fire-and-forget and never
   * rejects. A no-op off the cron owner (the production web service, where
   * intake commits, never sends; the worker picks the row up on its own
   * interval) and while a tick runs. Member intake calls it only after its
   * commit (#2988, `SolanaWithdrawService`); the withdrawal id is not needed
   * because the tick takes every due row, oldest first.
   */
  kick(): void {
    if (!isLegacyCronEnabled() || this.busy) return;
    void this.tick().catch((error: unknown) => {
      this.logger.error(`solana_sender_kick_failed error=${errorName(error)}`);
    });
  }

  /** One tick, heartbeat-recorded. Overlapping ticks are skipped. */
  async tick(): Promise<SolanaFlowTickOutcome | 'busy'> {
    if (this.busy) return 'busy';
    this.busy = true;
    try {
      const now = this.clock();
      return await this.heartbeat.record(
        'solana_sender',
        () => this.runOnce(now),
        now,
      );
    } finally {
      this.busy = false;
    }
  }

  private async runOnce(now: Date): Promise<SolanaFlowTickOutcome> {
    const gate = await this.gate.sender(now);
    if (!gate.open) return 'gated';
    const { context } = gate;
    const signer = await this.loadSigner(context);
    if (!signer) return 'gated';

    const rows = await this.ledger.findDueReserved({
      cluster: context.cluster,
      vault: context.running.vault,
      now,
      limit: SOLANA_SENDER_BATCH,
    });
    let failure: unknown = null;
    for (const row of rows) {
      try {
        // Each row's lease runs from when that row is taken.
        const rowNow = this.clock();
        if ((await this.processRow(row, context, signer, rowNow)) === 'stop')
          break;
      } catch (error) {
        // The lease bounds the damage: T8 returns the row after 120 s.
        failure ??= error;
        this.logger.error(
          `solana_sender_row_failed withdrawal=${String(row._id)} error=${errorName(error)}`,
        );
      }
    }
    if (failure) throw failure;
    return 'ran';
  }

  private async loadSigner(
    context: SolanaLoopContext,
  ): Promise<SolanaSigner | null> {
    if (
      this.signer &&
      this.signer.feePayer === context.config.feePayer &&
      this.signer.claimAuthority === context.config.claimAuthority
    ) {
      return this.signer;
    }
    this.signer = await this.signerSource(context.config);
    return this.signer;
  }

  private async processRow(
    candidate: SolanaClaimRow,
    context: SolanaLoopContext,
    signer: SolanaSigner,
    now: Date,
  ): Promise<RowResult> {
    // 1. Lease (T2).
    const row = await this.ledger.lease({
      id: candidate._id,
      owner: this.owner,
      now,
    });
    if (!row) return 'continue';
    const id = row._id;
    const withdrawalId = String(id);
    const { rpc, running, config } = context;

    const hold = async (
      holdReason: SolanaHoldReason | null,
      options: { incrementSimRetries?: boolean } = {},
    ) => {
      await this.ledger.hold({
        id,
        owner: this.owner,
        holdReason,
        nextAttemptAt: solanaHoldRetryAt(
          holdReason,
          now,
          row.solana_hold_reason,
        ),
        ...options,
      });
      this.logger.log(
        `solana_sender_hold withdrawal=${withdrawalId} reason=${holdReason ?? 'retry'}`,
      );
    };
    const review = async (reviewReason: SolanaReviewReason, code?: string) => {
      const moved = await this.ledger.sendReview({
        id,
        owner: this.owner,
        reviewReason,
      });
      this.logger.warn(
        `solana_sender_review withdrawal=${withdrawalId} reason=${reviewReason}${
          code ? ` code=${code}` : ''
        }`,
      );
      if (moved) {
        this.alerts.payoutNeedsReview({
          withdrawalId,
          userId: String(row.user_id),
          reason: reviewReason,
          cluster: context.cluster,
          at: now,
        });
      }
    };
    const halt = (
      reason: string,
      key: string,
      evidence: Record<string, string>,
    ) => this.recordHalt(reason, key, evidence);

    // 2a-c. Member, allowlist, market valve.
    let member;
    try {
      member = await this.members.check({
        userId: row.user_id,
        cluster: context.cluster,
        recipient: row.solana_recipient ?? '',
      });
    } catch (error) {
      this.logger.warn(
        `solana_sender_member_check_failed withdrawal=${withdrawalId} error=${errorName(error)}`,
      );
      await hold('settlements_paused');
      return 'continue';
    }
    if (!member.ok) {
      if (member.kind === 'review') await review(member.reviewReason);
      else await hold(member.holdReason);
      return 'continue';
    }

    // 2d. Deployment binding (§3.8 step 1), then the stored consent (§4.9).
    let binding;
    try {
      binding = await checkDeploymentBinding(solanaReceiptRow(row), running);
    } catch {
      binding = { ok: false as const, mismatched: ['receiptAddress'] };
    }
    if (binding.ok === false) {
      await halt('deployment_mismatch', `deployment_mismatch:${withdrawalId}`, {
        withdrawal_id: withdrawalId,
        mismatched: binding.mismatched.join(','),
      });
      await review('deployment_mismatch');
      return 'continue';
    }
    if (!this.consentHolds(row, config.programId!)) {
      await halt('consent_invalid', `consent_invalid:${withdrawalId}`, {
        withdrawal_id: withdrawalId,
      });
      await review('consent_invalid');
      return 'continue';
    }

    // 2e. Program state at `confirmed`, plus the receipt for step 3.
    const amount = BigInt(row.solana_amount_atomic!);
    let accounts;
    try {
      accounts = (
        await rpc.getMultipleAccounts(
          [
            running.vault,
            running.vaultTokenAccount,
            signer.feePayer,
            row.solana_recipient_token_account!,
            row.solana_receipt_address!,
          ],
          { commitment: 'confirmed' },
        )
      ).accounts;
    } catch {
      await hold('rpc_error');
      return 'continue';
    }
    const [vaultAccount, vaultToken, feePayer, recipientAta, receipt] =
      accounts;
    let vault;
    try {
      vault = vaultAccount ? decodeVault(vaultAccount.data) : null;
    } catch {
      vault = null;
    }
    if (!vault) {
      await hold('config_mismatch');
      return 'continue';
    }
    if (vault.paused) {
      await hold('program_paused');
      return 'continue';
    }
    if (vault.claimAuthority !== signer.claimAuthority) {
      // signer=mismatch: the sender stops (§9.1 step 2).
      this.logger.error('solana_sender_signer_mismatch stopping=true');
      await hold('config_mismatch');
      return 'stop';
    }
    const vaultBalance = vaultToken ? tokenAmount(vaultToken.data) : null;
    if (vaultBalance === null || vaultBalance < amount) {
      await hold('vault_low');
      this.alerts.balanceLow({
        kind: 'vault_low',
        withdrawalId,
        cluster: context.cluster,
        balance: vaultBalance,
        threshold: config.vaultLowAtomic!,
        at: now,
      });
      return 'continue';
    }
    const feePayerLamports = feePayer?.lamports ?? 0n;
    if (feePayerLamports <= config.feePayerMinLamports!) {
      await hold('fee_payer_low');
      this.alerts.balanceLow({
        kind: 'fee_payer_low',
        withdrawalId,
        cluster: context.cluster,
        balance: feePayerLamports,
        threshold: config.feePayerMinLamports!,
        at: now,
      });
      return 'continue';
    }

    // 2f. Attempt budget.
    const attempts = row.solana_attempts ?? [];
    if (attempts.length >= (row.solana_attempt_limit ?? 0)) {
      await review('attempts_exhausted');
      return 'continue';
    }

    // 3. Receipt-exists shortcut (T5): the reconciler verifies it at finalized.
    if (receipt !== null) {
      await this.ledger.receiptSeen({ id, owner: this.owner, now });
      return 'continue';
    }

    // 4. Blockhash at `confirmed`, and the Clock at that slot.
    let lifetime;
    let expiresAt: bigint;
    let priorityPrice: bigint;
    try {
      lifetime = await rpc.getLatestBlockhash();
      const clock = await rpc.getMultipleAccounts([SYSVAR_CLOCK], {
        commitment: 'confirmed',
        minContextSlot: lifetime.contextSlot,
      });
      const unix = clock.accounts[0]
        ? clockUnixTimestamp(clock.accounts[0].data)
        : null;
      if (unix === null || clock.contextSlot < lifetime.contextSlot) {
        await hold('rpc_error');
        return 'continue';
      }
      expiresAt = unix + EXPIRY_SECONDS;
      priorityPrice = priorityPriceFromRecentFees(
        await rpc.getRecentPrioritizationFees([
          running.vault,
          running.vaultTokenAccount,
        ]),
        config.priorityFeeCapMicrolamports!,
      );
    } catch {
      await hold('rpc_error');
      return 'continue';
    }

    // 5. Build, sized by an unsigned simulation.
    const input: ClaimTransactionInput = {
      programAddress: running.programId as Address,
      vault: running.vault as Address,
      mint: running.mint as Address,
      recipient: row.solana_recipient as Address,
      payer: signer.feePayer as Address,
      claimAuthority: signer.claimAuthority as Address,
      payoutId: payoutIdFromHex(row.solana_payout_id!),
      amount,
      expiresAt,
      blockhash: lifetime.blockhash,
      lastValidBlockHeight: lifetime.lastValidBlockHeight,
      recipientAtaExists: recipientAta !== null,
      priorityPriceMicroLamports: priorityPrice,
      priorityPriceCapMicroLamports: config.priorityFeeCapMicrolamports!,
    };
    let transaction: ClaimTransaction;
    try {
      const simulationTx = await buildClaimSimulationTransaction(input);
      let simulation;
      try {
        simulation = await rpc.simulateUnsignedTransaction(
          getBase64Decoder().decode(simulationTx.unsignedWire),
        );
      } catch {
        await hold('rpc_error');
        return 'continue';
      }
      const sized = claimComputeUnitLimitFromSimulation(simulation, {
        recipientAtaExists: input.recipientAtaExists,
      });
      if (sized.ok === false) {
        if (sized.reason === 'simulation_error') {
          return this.onSimulationError(
            classifyTransactionError({
              err: sized.err,
              instructions: CLAIM_INSTRUCTION_KINDS,
              logs: simulation.logs,
            }),
            { row, context, hold, review, now },
          );
        }
        if (sized.reason === 'units_missing') {
          await hold('rpc_error');
          return 'continue';
        }
        await review('simulation_rejected', 'compute_units_exceed_cap');
        return 'continue';
      }
      transaction = await buildClaimTransaction({
        ...input,
        simulatedUnits: sized.simulatedUnits,
      });
    } catch (error) {
      if (!(error instanceof ClaimTransactionError)) throw error;
      // The builder refused our own inputs.
      if (
        error.code === 'recipient_conflict' ||
        error.code === 'compute_units_exceed_cap'
      ) {
        await review('simulation_rejected', error.code);
      } else if (error.code === 'vault_mismatch') {
        await halt('config', `config:vault_mismatch:${running.vault}`, {
          program_id: running.programId,
          vault: running.vault,
        });
        await hold('config_mismatch');
      } else {
        await halt('bug', `bug:claim_input:${withdrawalId}`, {
          withdrawal_id: withdrawalId,
        });
        await review('simulation_rejected', error.code);
      }
      return 'continue';
    }

    // 6. Sign, check the wire is the claim we meant, persist, then broadcast.
    const signed = await signTransaction(
      [...signer.keyPairs],
      transaction.transaction,
    );
    const signature = getSignatureFromTransaction(signed);
    const wire = getBase64EncodedWireTransaction(signed);
    const decoded = decodeClaimWire(wire, running.programId as Address);
    // Every claim field the wire commits to, the recipient first among them:
    // these bytes are persisted and broadcast next, and cannot be recalled.
    if (
      decoded.ok === false ||
      decoded.tuple.signature !== signature ||
      decoded.tuple.blockhash !== lifetime.blockhash ||
      decoded.tuple.payoutIdHex !== row.solana_payout_id ||
      decoded.tuple.amount !== amount ||
      decoded.tuple.vault !== running.vault ||
      decoded.tuple.recipient !== row.solana_recipient ||
      decoded.tuple.expiresAt !== expiresAt ||
      decoded.tuple.feePayer !== signer.feePayer ||
      decoded.tuple.claimAuthority !== signer.claimAuthority
    ) {
      await halt('bug', `bug:wire_mismatch:${withdrawalId}`, {
        withdrawal_id: withdrawalId,
      });
      await review('simulation_rejected', 'wire_mismatch');
      return 'continue';
    }
    // The brakes and the latch again, right before the point of no return.
    if (!this.gate.senderSwitchesOpen() || (await this.latch.isHalted())) {
      await hold('settlements_paused');
      return 'stop';
    }
    const n =
      attempts.reduce((max, attempt) => Math.max(max, attempt.n), 0) + 1;
    // The lease check of T4 uses the clock at the write, not the tick start.
    const persistAt = this.clock();
    const attempt: SolanaWithdrawAttempt = {
      n,
      signature,
      blockhash: lifetime.blockhash,
      last_valid_block_height: lifetime.lastValidBlockHeight.toString(),
      expires_at: Number(expiresAt),
      wire_base64: wire,
      created_at: persistAt,
      outcome: 'persisted',
    };
    let persisted = false;
    try {
      persisted = await this.ledger.persistAttempt({
        id,
        owner: this.owner,
        now: persistAt,
        attempt,
      });
    } catch (error) {
      // Unknown commit: never broadcast. If it did commit, the reconciler
      // rebroadcasts the stored wire while it is live; if not, T8.
      this.logger.error(
        `solana_sender_persist_unacknowledged withdrawal=${withdrawalId} error=${errorName(error)}`,
      );
    }
    if (!persisted) return 'continue';

    // 7. Broadcast.
    let outcome: 'broadcast' | 'send_unknown' | 'preflight_rejected' =
      'broadcast';
    let errorCode: number | null | undefined;
    let errorNameValue: string | null | undefined;
    try {
      await rpc.sendTransaction(wire, {
        skipPreflight: false,
        minContextSlot: lifetime.contextSlot,
      });
    } catch (error) {
      if (isPreflightFailure(error)) {
        const classified = classifyTransactionError({
          err: error.detail.transactionError,
          instructions: CLAIM_INSTRUCTION_KINDS,
          ...(error.detail.logs ? { logs: error.detail.logs } : {}),
        });
        outcome = 'preflight_rejected';
        errorCode = classified.code ?? null;
        errorNameValue = classified.name ?? null;
      } else {
        outcome = 'send_unknown';
      }
    }
    // `broadcast_at` is when the send returned, so it never precedes the
    // persist (`created_at`), whatever the row's start time was.
    const sentAt = this.clock();
    try {
      await this.ledger.recordSendOutcome({
        id,
        n,
        outcome,
        at: sentAt,
        ...(errorCode === undefined ? {} : { errorCode }),
        ...(errorNameValue === undefined ? {} : { errorName: errorNameValue }),
      });
    } catch (error) {
      this.logger.warn(
        `solana_sender_outcome_unrecorded withdrawal=${withdrawalId} error=${errorName(error)}`,
      );
    }
    this.logger.log(
      `solana_sender_attempt withdrawal=${withdrawalId} n=${n} outcome=${outcome}`,
    );
    return 'continue';
  }

  /** §9.1 step 5 table: the class of an unsigned simulation's error. */
  private async onSimulationError(
    classified: ErrorClassification,
    ctx: {
      row: SolanaClaimRow;
      context: SolanaLoopContext;
      hold: (
        reason: SolanaHoldReason | null,
        options?: { incrementSimRetries?: boolean },
      ) => Promise<void>;
      review: (reason: SolanaReviewReason, code?: string) => Promise<void>;
      now: Date;
    },
  ): Promise<RowResult> {
    const { row, context, hold, review } = ctx;
    const withdrawalId = String(row._id);
    const code = String(classified.code ?? classified.name ?? 'unknown');
    switch (classified.class) {
      case 'retry':
        if ((row.solana_sim_retries ?? 0) + 1 >= MAX_SIM_RETRIES) {
          await review('simulation_rejected', code);
        } else {
          await hold(null, { incrementSimRetries: true });
        }
        return 'continue';
      case 'hold':
        if (classified.haltLatch) {
          // 6014: the vault token account is frozen.
          await this.recordHalt(
            'vault_token_account_frozen',
            `vault_token_account_frozen:${context.running.vault}`,
            {
              vault: context.running.vault,
              error_code: code,
            },
          );
        }
        await hold(classified.holdReason ?? 'vault_low');
        return 'continue';
      case 'already_claimed':
        await this.ledger.receiptSeen({
          id: row._id,
          owner: this.owner,
          now: ctx.now,
        });
        return 'continue';
      case 'needs_review':
        await review('simulation_rejected', code);
        return 'continue';
      case 'bug':
        await this.recordHalt('bug', `bug:simulation:${withdrawalId}:${code}`, {
          withdrawal_id: withdrawalId,
          error_code: code,
        });
        await review('simulation_rejected', code);
        return 'continue';
      case 'config':
        await this.recordHalt('config', `config:simulation:${code}`, {
          program_id: context.running.programId,
          error_code: code,
        });
        await hold('config_mismatch');
        return 'continue';
      default:
        throw new Error(`Unknown error class: ${String(classified.class)}`);
    }
  }

  /**
   * §9.1 step 2 (SEC-7): re-render the message from the row's stored inputs
   * with the vendored renderer, byte-compare it with the stored message,
   * verify the stored signature over those bytes with the recipient key, and
   * require the program id the message names to be the configured one. The
   * claim is then built from the same row fields, so its tuple equals the
   * message's. No clock check: freshness onchain is `expires_at`.
   */
  private consentHolds(
    row: SolanaClaimRow,
    configuredProgramId: string,
  ): boolean {
    try {
      if (row.solana_program_id !== configuredProgramId) return false;
      const stored = solanaBytes(row.solana_consent_message);
      const signature = decodeStrictBase58(row.solana_consent_signature, 64);
      const publicKey = decodeStrictBase58(row.solana_recipient, 32);
      if (!stored || !signature || !publicKey) return false;
      const rendered = renderConsentMessage({
        cluster: row.solana_cluster as 'devnet' | 'mainnet',
        recipient: row.solana_recipient!,
        amountAtomic: BigInt(row.solana_amount_atomic!),
        deductedMinor: BigInt(row.solana_deducted_minor!),
        feeMinor: BigInt(row.solana_fee_minor!),
        nonce: row.solana_consent_nonce!,
        issuedAtMs: row.solana_consent_issued_at_ms!,
        expirationMs: row.solana_consent_expiration_ms!,
        withdrawalId: String(row._id),
        payoutIdHex: row.solana_payout_id!,
        programId: row.solana_program_id!,
        domain: row.solana_consent_domain!,
        uri: row.solana_consent_uri!,
      });
      return (
        Buffer.from(rendered).equals(Buffer.from(stored)) &&
        verifyConsentSignature(publicKey, stored, signature) === 'ok'
      );
    } catch {
      return false;
    }
  }

  private async recordHalt(
    reason: string,
    key: string,
    evidence: Record<string, string>,
  ): Promise<void> {
    try {
      await this.latch.recordCause({ reason, key, evidence, setBy: SETTER });
    } catch (error) {
      // The row still moves; the next occurrence retries the latch write.
      this.logger.error(
        `solana_sender_halt_record_failed reason=${reason} error=${errorName(error)}`,
      );
    }
  }
}
