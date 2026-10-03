import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  checkDeploymentBinding,
  decodeVault,
  evaluateReceiptAccount,
  findClassicAta,
  payoutIdFromHex,
  TOKEN_PROGRAM_ADDRESS,
  type Cluster,
  type DeploymentFields,
  type ReceiptCheck,
  type Vault,
} from '@gogocash/solana-cashback';
import { address } from '@solana/kit';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import type { OpsAlertEventKey } from 'src/ops-alert/ops-alert-event.catalog';
import type { SolanaFlowTickOutcome } from 'src/ops-alert/solana-flow-heartbeat.service';

import {
  SolanaChainProbe,
  type SolanaHaltEvidence,
} from './solana-chain-probe';
import { transitionSolanaClaim } from './solana-claim-state';
import { SOLANA_CLUSTER_PINS } from './solana-cluster-pins';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import {
  SOLANA_RECEIPT_FINALIZE_HOOK,
  type SolanaReceiptFinalizeHook,
} from './solana-receipt-finalize-hook';
import {
  isSolanaWithdrawReconcilerEnabled,
  type SolanaRailConfig,
} from './solana-rail-config';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RPC_FACTORY,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import {
  SOLANA_MULTIPLE_ACCOUNTS_MAX,
  type SolanaAccountsRpc,
  type SolanaMultipleAccountsRead,
  type SolanaReadRpcFactory,
  type SolanaRpc,
} from './solana-rpc.client';
import {
  checkSolanaConservation,
  decodeSplTokenAccount,
  diffSolanaVaultConfig,
  solanaBalanceAlertFigures,
  type SolanaVaultConfigValues,
  type SolanaVaultCounters,
} from './solana-watcher-checks';
import {
  SolanaWatcherDataError,
  SolanaWatcherStore,
  type SolanaWatcherBaseline,
  type SolanaWatcherObservation,
  type SolanaWatcherRow,
  type SolanaWatcherState,
  type SolanaVaultRowTotals,
} from './solana-watcher-store';

type SolanaWatcherRpc = SolanaRpc & SolanaAccountsRpc;

/** §9.3: released rows of the last 30 days are checked for a late receipt. */
const RELEASED_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
/** The setter name every watcher cause is recorded under (§7.8). */
const SET_BY = 'watcher';
const PAYOUT_ATOMIC = /^[1-9][0-9]{0,19}$/;

type SolanaWatcherReadFailure =
  | 'genesis_unavailable'
  | 'stale_read'
  | 'vault_missing'
  | 'vault_invalid'
  | 'vault_token_account_invalid';

/**
 * A chain read the watcher cannot use. The tick fails and changes nothing
 * (its heartbeat records the failure, which in time holds the sender). The
 * message is a fixed code: never a value, an address or the RPC URL.
 */
export class SolanaWatcherReadError extends Error {
  constructor(readonly code: SolanaWatcherReadFailure) {
    super(`solana_watcher_${code}`);
    this.name = 'SolanaWatcherReadError';
  }
}

/** Every check ran, but a latch write or a finalize call failed. */
class SolanaWatcherIncompleteTickError extends Error {
  constructor() {
    super('solana_watcher_tick_incomplete');
    this.name = 'SolanaWatcherIncompleteTickError';
  }
}

/** The validated config values one tick works from. */
interface WatcherTarget {
  readonly cluster: Cluster;
  readonly genesisHash: string;
  readonly programId: string;
  readonly mint: string;
  readonly vault: string;
  readonly claimAuthority: string;
  readonly feePayer: string;
  readonly vaultLowAtomic: bigint;
  readonly feePayerMinLamports: bigint;
}

interface TickContext {
  readonly now: Date;
  readonly target: WatcherTarget;
  readonly vaultTokenAccount: string;
  /** Latch writes and finalize calls that failed; the tick fails at its end. */
  failures: number;
}

interface Observed {
  readonly observation: SolanaWatcherObservation;
  readonly counters: SolanaVaultCounters;
  readonly slot: bigint;
}

interface BoundRow {
  readonly row: SolanaWatcherRow;
  readonly receiptAddress: string;
  readonly bump: number;
  readonly payoutId: Uint8Array;
  readonly recipient: string;
  readonly amountAtomic: bigint;
}

/**
 * The Solana receipt watcher (contract v0 §9.3), one tick every 60 s on the
 * CRON owner. It only reads the chain; its writes are the watcher document,
 * halt-latch causes, ops alerts and, for a matched receipt, the T12 finalize
 * hook. It never sends, rebroadcasts or releases, and never clears the latch
 * (§9.4).
 *
 * Per tick, in order:
 *  1. the paid rows of the configured vault (the lower bound of step 4);
 *  2. one `finalized` read of the vault, its token account and the fee payer
 *     (same slot, no older than the checkpoint or any paid row's landed
 *     slot), written as the last observation; balance alerts; the vault
 *     roles and caps compared with `expected_vault_config`;
 *  3. the paid and in-flight rows again (the upper bound and the baseline
 *     condition), then the baseline, written once by compare-and-set while
 *     nothing is paid or in flight, else the latch;
 *  4. conservation against the baseline. The two row reads bracket the
 *     vault read: a row paid after it may have landed after its slot, and a
 *     row leaves paid or in flight only once the chain proves it never
 *     landed, so neither race can trip a bound;
 *  5-6. the receipt of every non-terminal row and every row released in the
 *     last 30 days, at the PDA derived from the configured vault and the
 *     row's payout id (§3.8), so a receipt of any other vault (the demo-mint
 *     vault included) is never attributed;
 *  then the checkpoint, when conservation held.
 *
 * Gates (§9 table): SOLANA_WITHDRAW_RECONCILER_ENABLED, config complete,
 * environment attestation and genesis, from the status service's
 * observation snapshot (the marker and the chain probe run even with the
 * rail off). NOT stopped by SOLANA_WITHDRAW_ENABLED, the settlement switches
 * or the latch (§7.5).
 *
 * Logs and alerts carry withdrawal ids, masked member refs, counters and
 * slots only: never a wallet or vault address, a signature or the RPC URL.
 * Latch evidence (kept in `solana_rail_state`, never logged) holds the
 * observed onchain values the operator acknowledges at resume.
 */
@Injectable()
export class SolanaWatcherService {
  private readonly logger = new Logger(SolanaWatcherService.name);
  private rpc: SolanaWatcherRpc | null = null;
  private probe: SolanaChainProbe | null = null;

  constructor(
    private readonly store: SolanaWatcherStore,
    private readonly status: SolanaRailStatusService,
    private readonly latch: SolanaHaltLatchService,
    private readonly opsAlerts: OpsAlertService,
    @Inject(SOLANA_RPC_FACTORY)
    private readonly rpcFactory: SolanaReadRpcFactory,
    @Inject(SOLANA_RECEIPT_FINALIZE_HOOK)
    private readonly finalizeHook: SolanaReceiptFinalizeHook,
    @Inject(SOLANA_RAIL_ENV)
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  /**
   * One watcher pass. `gated` when a gate stopped it before any work (the
   * heartbeat then writes nothing, §9.6); `ran` when every check ran.
   * Rejects when a read failed (nothing changed) or when a latch write or a
   * finalize call failed after every other check ran.
   */
  async tick(now: Date = new Date()): Promise<SolanaFlowTickOutcome> {
    const target = await this.gate();
    if (!target) return 'gated';
    const rpc = this.rpc!;
    const ctx: TickContext = {
      now,
      target,
      vaultTokenAccount: await findClassicAta({
        owner: address(target.vault),
        mint: address(target.mint),
      }),
      failures: 0,
    };

    const stored = await this.store.readState();
    // A document of another vault (a redeploy) says nothing about this one.
    const own: SolanaWatcherState | null =
      stored && stored.vault === target.vault ? stored : null;
    const checkpoint = own?.checkpoint ?? null;

    // The lower bound is read before the vault: every row paid by now landed
    // at or before a slot the vault read is asked to reach.
    const before = await this.store.readVaultTotals(target.vault);
    const minSlot = maxSlot(checkpoint?.slot ?? null, before.maxPaidLandedSlot);
    const read = await rpc.getMultipleAccounts(
      [target.vault, ctx.vaultTokenAccount, target.feePayer],
      minSlot !== null
        ? { commitment: 'finalized', minContextSlot: minSlot }
        : { commitment: 'finalized' },
    );
    if (minSlot !== null && read.contextSlot < minSlot) {
      throw new SolanaWatcherReadError('stale_read');
    }
    const observed = this.decodeObservation(ctx, read);
    await this.store.writeObservation(observed.observation);
    await this.balanceAlerts(ctx, observed.observation);

    if (own?.expectedVaultConfig) {
      await this.compareVaultConfig(ctx, own.expectedVaultConfig, observed);
    }

    let regressed = false;
    if (
      checkpoint &&
      (observed.counters.claimCount < checkpoint.claimCount ||
        observed.counters.totalClaimed < checkpoint.totalClaimed)
    ) {
      // Lifetime counters never decrease at a later finalized slot.
      regressed = true;
      await this.halt(ctx, {
        reason: 'vault_counters_regressed',
        key: `vault_counters_regressed:${observed.counters.claimCount}:${observed.counters.totalClaimed}`,
        evidence: {
          vault: target.vault,
          observed_slot: observed.slot.toString(),
          claim_count: observed.counters.claimCount.toString(),
          total_claimed: observed.counters.totalClaimed.toString(),
          checkpoint_slot: checkpoint.slot.toString(),
          checkpoint_claim_count: checkpoint.claimCount.toString(),
          checkpoint_total_claimed: checkpoint.totalClaimed.toString(),
        },
      });
    }

    // The upper bound and the baseline condition are read after the vault:
    // anything that landed by its slot is still paid or in flight now.
    const after = await this.store.readVaultTotals(target.vault);
    const baseline = await this.ensureBaseline(ctx, own, observed, after);

    let conserved = false;
    if (baseline) {
      const result = checkSolanaConservation({
        observed: observed.counters,
        baseline,
        paid: before.paid,
        paidAndInflight: {
          count: after.paid.count + after.inflight.count,
          sum: after.paid.sum + after.inflight.sum,
        },
      });
      // `=== false`: this workspace typechecks with strictNullChecks off,
      // where negation does not narrow the union.
      if (result.ok === false) {
        await this.halt(ctx, {
          reason: 'conservation_violated',
          key: `conservation_violated:${observed.counters.claimCount}:${observed.counters.totalClaimed}`,
          evidence: {
            vault: target.vault,
            observed_slot: observed.slot.toString(),
            claim_count: observed.counters.claimCount.toString(),
            total_claimed: observed.counters.totalClaimed.toString(),
            baseline_claim_count: baseline.claimCount.toString(),
            baseline_total_claimed: baseline.totalClaimed.toString(),
            n_paid_before: before.paid.count.toString(),
            sum_paid_before: before.paid.sum.toString(),
            n_paid_after: after.paid.count.toString(),
            sum_paid_after: after.paid.sum.toString(),
            n_inflight_after: after.inflight.count.toString(),
            sum_inflight_after: after.inflight.sum.toString(),
            violated: result.violated,
          },
        });
      } else {
        conserved = true;
      }
    }

    await this.checkReceipts(ctx, observed.slot);

    if (conserved && !regressed) {
      await this.store.writeCheckpoint(target.vault, {
        slot: observed.slot,
        claimCount: observed.counters.claimCount,
        totalClaimed: observed.counters.totalClaimed,
        at: now,
      });
    }
    if (ctx.failures > 0) throw new SolanaWatcherIncompleteTickError();
    return 'ran';
  }

  /** The §9 table gates. Null means gated: nothing read, nothing written. */
  private async gate(): Promise<WatcherTarget | null> {
    if (!isSolanaWithdrawReconcilerEnabled(this.env)) return null;
    // Not `ensureFresh()`: that snapshot follows SOLANA_WITHDRAW_ENABLED,
    // which does not stop the watcher (§7.5).
    const snapshot = await this.status.ensureFreshForObservation();
    if (!snapshot.attestation.ok || snapshot.incomplete.length > 0) return null;
    const target = watcherTarget(snapshot.config);
    if (!target) return null;

    this.rpc ??= this.rpcFactory(this.env.SOLANA_RPC_URL ?? '');
    this.probe ??= new SolanaChainProbe(this.rpc);
    const genesis = await this.probe.checkGenesis(target.cluster);
    if (genesis === 'rpc_unavailable') {
      throw new SolanaWatcherReadError('genesis_unavailable');
    }
    return genesis === 'ok' ? target : null;
  }

  private decodeObservation(
    ctx: TickContext,
    read: SolanaMultipleAccountsRead,
  ): Observed {
    const { target } = ctx;
    const [vaultAccount, tokenAccount, feePayerAccount] = read.accounts;
    if (!vaultAccount) throw new SolanaWatcherReadError('vault_missing');
    let vault: Vault;
    try {
      if (vaultAccount.owner !== target.programId) throw new Error('owner');
      vault = decodeVault(vaultAccount.data);
    } catch {
      throw new SolanaWatcherReadError('vault_invalid');
    }
    if (
      vault.mint !== target.mint ||
      vault.vaultTokenAccount !== ctx.vaultTokenAccount
    ) {
      throw new SolanaWatcherReadError('vault_invalid');
    }
    const token =
      tokenAccount && tokenAccount.owner === TOKEN_PROGRAM_ADDRESS
        ? decodeSplTokenAccount(tokenAccount.data)
        : null;
    if (!token || token.mint !== target.mint || token.owner !== target.vault) {
      throw new SolanaWatcherReadError('vault_token_account_invalid');
    }

    const counters = {
      claimCount: vault.claimCount,
      totalClaimed: vault.totalClaimed,
    };
    return {
      slot: read.contextSlot,
      counters,
      observation: {
        observedAt: ctx.now,
        observedSlot: read.contextSlot,
        paused: vault.paused,
        config: {
          admin: vault.admin,
          guardian: vault.guardian,
          claim_authority: vault.claimAuthority,
          max_per_claim: vault.maxPerClaim.toString(),
          max_per_day: vault.maxPerDay.toString(),
        },
        currentDay: vault.currentDay,
        claimedToday: vault.claimedToday,
        ...counters,
        vaultTokenBalanceAtomic: token.amount,
        // An unfunded fee payer has no account: zero lamports.
        feePayerLamports: feePayerAccount?.lamports ?? 0n,
      },
    };
  }

  /** §9.3 step 1: any role or cap difference latches until resume acknowledges it. */
  private async compareVaultConfig(
    ctx: TickContext,
    expected: SolanaVaultConfigValues,
    observed: Observed,
  ): Promise<void> {
    const config = observed.observation.config;
    const changed = diffSolanaVaultConfig(expected, config);
    if (changed.length === 0) return;
    await this.halt(ctx, {
      reason: 'vault_config_changed',
      // The observed values: a persisting difference is one cause, a further
      // change a new one (§7.8).
      key: `vault_config_changed:${config.admin}:${config.guardian}:${config.claim_authority}:${config.max_per_claim}:${config.max_per_day}`,
      evidence: {
        vault: ctx.target.vault,
        observed_slot: observed.slot.toString(),
        changed,
        ...config,
      },
    });
  }

  /**
   * §9.3 step 3. Returns the baseline conservation is measured from, if any.
   * `totals` are the rows read after the vault: a row that went in flight
   * before the vault's slot is still in flight then.
   */
  private async ensureBaseline(
    ctx: TickContext,
    own: SolanaWatcherState | null,
    observed: Observed,
    totals: SolanaVaultRowTotals,
  ): Promise<SolanaWatcherBaseline | null> {
    if (own?.baseline) return own.baseline;
    if (totals.paid.count > 0n || totals.inflight.count > 0n) {
      // Something may have landed before any baseline: conservation cannot
      // be proven, so stop the rail.
      await this.halt(ctx, {
        reason: 'watcher_baseline_missing',
        key: `watcher_baseline_missing:${ctx.target.vault}`,
        evidence: {
          vault: ctx.target.vault,
          observed_slot: observed.slot.toString(),
          n_paid: totals.paid.count.toString(),
          n_inflight: totals.inflight.count.toString(),
        },
      });
      return null;
    }
    if (
      observed.observation.config.claim_authority !== ctx.target.claimAuthority
    ) {
      // Never anchor the baseline and expected config on a vault whose claim
      // key is not the configured one; the config-pin check's one-claim-key
      // probe (§7.7) latches on it. No baseline, so the sender holds.
      this.logger.warn(
        'solana_watcher_baseline_refused reason=claim_authority_mismatch',
      );
      return null;
    }
    const won = await this.store.casBaseline({
      vault: ctx.target.vault,
      counters: observed.counters,
      expected: observed.observation.config,
      at: ctx.now,
    });
    // A lost race: the winner's baseline is used from the next tick.
    return won ? { ...observed.counters, at: ctx.now } : null;
  }

  /** §9.3 steps 5 and 6. */
  private async checkReceipts(
    ctx: TickContext,
    minSlot: bigint,
  ): Promise<void> {
    const { target } = ctx;
    const rows = await this.store.readReceiptRows(
      target.vault,
      new Date(ctx.now.getTime() - RELEASED_LOOKBACK_MS),
    );
    const running: DeploymentFields = {
      cluster: target.cluster,
      genesisHash: target.genesisHash,
      programId: target.programId,
      mint: target.mint,
      vault: target.vault,
      vaultTokenAccount: ctx.vaultTokenAccount,
    };

    const bound: BoundRow[] = [];
    for (const row of rows) {
      const amountAtomic = parsePayoutAmount(row.amountAtomic);
      const binding = await checkDeploymentBinding(
        {
          cluster: (row.cluster ?? '') as Cluster,
          genesisHash: row.genesisHash ?? '',
          programId: row.programId ?? '',
          mint: row.mint ?? '',
          vault: row.vault ?? '',
          vaultTokenAccount: row.vaultTokenAccount ?? '',
          payoutIdHex: row.payoutIdHex ?? '',
          recipient: row.recipient ?? '',
          amountAtomic,
          receiptAddress: row.receiptAddress ?? '',
        },
        running,
      );
      if (binding.ok === false) {
        // §3.8 step 1: no chain read for this row; it was altered or belongs
        // to another deployment.
        await this.halt(ctx, {
          reason: 'deployment_mismatch',
          key: `deployment_mismatch:${row.id}`,
          evidence: { withdrawal_id: row.id, mismatched: binding.mismatched },
        });
        continue;
      }
      bound.push({
        row,
        receiptAddress: binding.receipt.address,
        bump: binding.receipt.bump,
        payoutId: payoutIdFromHex(row.payoutIdHex!),
        recipient: row.recipient ?? '',
        amountAtomic,
      });
    }

    for (let i = 0; i < bound.length; i += SOLANA_MULTIPLE_ACCOUNTS_MAX) {
      const chunk = bound.slice(i, i + SOLANA_MULTIPLE_ACCOUNTS_MAX);
      const read = await this.rpc!.getMultipleAccounts(
        chunk.map((entry) => entry.receiptAddress),
        { commitment: 'finalized', minContextSlot: minSlot },
      );
      if (read.contextSlot < minSlot) {
        throw new SolanaWatcherReadError('stale_read');
      }
      for (const [index, entry] of chunk.entries()) {
        const account = read.accounts[index];
        const check = evaluateReceiptAccount({
          account: account
            ? { owner: account.owner, data: account.data }
            : null,
          programId: target.programId,
          bump: entry.bump,
          payoutId: entry.payoutId,
          recipient: entry.recipient,
          amountAtomic: entry.amountAtomic,
        });
        await this.actOnReceipt(ctx, entry, check, read.contextSlot);
      }
    }
  }

  private async actOnReceipt(
    ctx: TickContext,
    entry: BoundRow,
    check: ReceiptCheck,
    slot: bigint,
  ): Promise<void> {
    const { row } = entry;
    if (check.outcome === 'absent') return;

    if (row.state === 'released') {
      // §9.3 step 5: a payout that landed after its reservation was returned.
      await this.halt(ctx, {
        reason: 'released_receipt_present',
        key: `released_receipt_present:${row.id}`,
        evidence: { withdrawal_id: row.id, receipt_slot: slot.toString() },
      });
      await this.alertNeedsReview(ctx, row, 'released_receipt_present');
      return;
    }

    if (check.outcome === 'mismatch') {
      // §3.8: never paid. The reconciler moves a submitted row to
      // needs_review; the watcher only ever sets the latch (§8.2 notes).
      await this.halt(ctx, {
        reason: 'receipt_mismatch',
        key: `receipt_mismatch:${row.id}`,
        evidence: {
          withdrawal_id: row.id,
          receipt_slot: slot.toString(),
          mismatch: check.reasons,
        },
      });
      await this.alertNeedsReview(ctx, row, 'receipt_mismatch');
      return;
    }

    const transition = transitionSolanaClaim(
      {
        state: row.state,
        leaseLive: false,
        attemptsUsed: 0,
        liveAttempts: 0,
        attemptLimit: 0,
        receiptSeen: false,
        reviewReason: null,
      },
      { type: 'receipt_finalized' },
    );
    // T9 (`submitted`) is the reconciler's; the watcher changes state only
    // through T12 (§8.2 notes).
    if (!transition.ok || transition.id !== 'T12') return;
    try {
      await this.finalizeHook.finalizeFromReceipt({
        withdrawalId: row.id,
        fromState: row.state as 'reserved' | 'sending' | 'needs_review',
        receiptAddress: entry.receiptAddress,
        receiptSlot: slot,
      });
    } catch (error) {
      ctx.failures += 1;
      this.logger.error(
        `solana_watcher_finalize_failed withdrawal_id=${row.id} error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }

  /**
   * §9.3 step 7. One alert per condition per network per UTC day, under the
   * same occurrence id and the same figures as the sender's `vault_low` /
   * `fee_payer_low` holds (`SolanaRailAlerts.balanceLow`), so the two
   * raisers share one email and either one carries the balance and limit.
   */
  private async balanceAlerts(
    ctx: TickContext,
    observation: SolanaWatcherObservation,
  ): Promise<void> {
    const { target, now } = ctx;
    const day = now.toISOString().slice(0, 10);
    if (observation.vaultTokenBalanceAtomic < target.vaultLowAtomic) {
      await this.dispatch(
        'ops.solana.vault_low',
        `vault_low:${target.cluster}:${day}`,
        {
          ...solanaBalanceAlertFigures(
            'vault_low',
            observation.vaultTokenBalanceAtomic,
            target.vaultLowAtomic,
          ),
          cluster: target.cluster,
          occurredAt: now.toISOString(),
        },
      );
    }
    if (observation.feePayerLamports < target.feePayerMinLamports) {
      await this.dispatch(
        'ops.solana.fee_payer_low',
        `fee_payer_low:${target.cluster}:${day}`,
        {
          ...solanaBalanceAlertFigures(
            'fee_payer_low',
            observation.feePayerLamports,
            target.feePayerMinLamports,
          ),
          cluster: target.cluster,
          occurredAt: now.toISOString(),
        },
      );
    }
  }

  /** Withdrawal id and a masked member ref only: never a wallet (PDPA, §9.3). */
  private async alertNeedsReview(
    ctx: TickContext,
    row: SolanaWatcherRow,
    reason: 'receipt_mismatch' | 'released_receipt_present',
  ): Promise<void> {
    await this.dispatch(
      'ops.solana.payout_needs_review',
      `${reason}:${row.id}`,
      {
        reason,
        reference: row.id,
        userRef: row.userId.slice(-6),
        cluster: ctx.target.cluster,
        occurredAt: ctx.now.toISOString(),
      },
    );
  }

  private async dispatch(
    event: OpsAlertEventKey,
    occurrenceId: string,
    vars: Record<string, string>,
  ): Promise<void> {
    // Never throws (OpsAlertService invariant 1).
    await this.opsAlerts.dispatch({ event, occurrenceId, vars });
  }

  /**
   * Records one latch cause (§7.8); the latch service raises the CRITICAL
   * `ops.solana.rail_halted` (with the guardian runbook) when it is new. A
   * failed write is counted, not thrown, so the remaining checks still run.
   */
  private async halt(
    ctx: TickContext,
    cause: { reason: string; key: string; evidence: SolanaHaltEvidence },
  ): Promise<void> {
    try {
      await this.latch.recordCause({ ...cause, setBy: SET_BY });
    } catch (error) {
      ctx.failures += 1;
      this.logger.error(
        `solana_watcher_halt_record_failed reason=${cause.reason} error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }
}

function watcherTarget(config: SolanaRailConfig): WatcherTarget | null {
  const {
    cluster,
    programId,
    usdcMint,
    vault,
    claimAuthority,
    feePayer,
    vaultLowAtomic,
    feePayerMinLamports,
  } = config;
  if (
    !cluster ||
    !programId ||
    !usdcMint ||
    !vault ||
    !claimAuthority ||
    !feePayer ||
    vaultLowAtomic === null ||
    feePayerMinLamports === null
  ) {
    return null;
  }
  return {
    cluster,
    genesisHash: SOLANA_CLUSTER_PINS[cluster].genesisHash,
    programId,
    mint: usdcMint,
    vault,
    claimAuthority,
    feePayer,
    vaultLowAtomic,
    feePayerMinLamports,
  };
}

/** The later of two optional slots. */
function maxSlot(a: bigint | null, b: bigint | null): bigint | null {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
}

function parsePayoutAmount(value: string | undefined): bigint {
  if (value !== undefined && PAYOUT_ATOMIC.test(value)) {
    const amount = BigInt(value);
    if (amount < 2n ** 64n) return amount;
  }
  throw new SolanaWatcherDataError('row_unreadable');
}
