import {
  findClassicAta,
  type DeploymentFields,
} from '@gogocash/solana-cashback';
import type { Address } from '@solana/kit';
import { Inject, Injectable } from '@nestjs/common';

import { isWithdrawalSettlementsEnabled } from '../withdraw-gate';
import { SolanaChainProbe } from './solana-chain-probe';
import { SOLANA_CLUSTER_PINS, type SolanaCluster } from './solana-cluster-pins';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import {
  isSolanaWithdrawEnabled,
  isSolanaWithdrawReconcilerEnabled,
  isSolanaWithdrawSenderEnabled,
  type SolanaRailConfig,
} from './solana-rail-config';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RAIL_RECHECK_MS,
  SolanaRailStatusService,
  type SolanaRailSnapshot,
} from './solana-rail-status.service';
import type {
  SolanaSendRpc,
  SolanaSendRpcFactory,
} from './solana-send-rpc.client';
import {
  SOLANA_WATCHER_READINESS,
  type SolanaWatcherReadiness,
} from './solana-watcher-readiness';

/** Builds the send-path RPC client from `SOLANA_RPC_URL`; specs inject fakes. */
export const SOLANA_SEND_RPC_FACTORY = 'SOLANA_SEND_RPC_FACTORY';

/** The oldest A1 status snapshot a loop trusts: two recheck periods. */
const SNAPSHOT_MAX_AGE_MS = 2 * SOLANA_RAIL_RECHECK_MS;

export type SolanaLoopGateReason =
  | 'rail_disabled'
  | 'sender_braked'
  | 'settlements_paused'
  | 'reconciler_braked'
  | 'not_cron_owner'
  | 'signer_not_present'
  | 'env_guard_blocked'
  | 'config_incomplete'
  | 'halted'
  | 'watcher_baseline_missing'
  | 'watcher_stale'
  | 'genesis_mismatch'
  | 'rpc_unavailable';

/** What a loop may use once its gates are open. */
export interface SolanaLoopContext {
  readonly config: SolanaRailConfig;
  readonly cluster: SolanaCluster;
  /** The running deployment fields of §3.8 step 1. */
  readonly running: DeploymentFields;
  readonly rpc: SolanaSendRpc;
}

export type SolanaLoopGateResult =
  | { readonly open: true; readonly context: SolanaLoopContext }
  | { readonly open: false; readonly reason: SolanaLoopGateReason };

/**
 * The gates of contract v0 §9 (table) for the sender and the reconciler, and
 * the one RPC client both use.
 *
 * Env-only checks run first, so a rail with no SOLANA_* env answers without a
 * database read or a network call. The A1 status snapshot supplies config
 * completeness and environment attestation; the genesis hash is re-checked on
 * every tick through the A1 chain probe's 60 s cache (§7.7).
 *
 * - sender (and the reconciler's rebroadcasts): the master switch, the sender
 *   brake, the settlement switches, cron ownership, `signer=present`, an
 *   attested and complete config, a clear and readable latch, the watcher
 *   baseline, a watcher heartbeat at most 300 s old, and the genesis.
 * - reconciler: its own brake, an attested and complete config, and the
 *   genesis. Not the settlement switches, the master switch or the latch: an
 *   onchain receipt is a fact (§7.5).
 */
@Injectable()
export class SolanaLoopGate {
  private rpc: SolanaSendRpc | null = null;
  private probe: SolanaChainProbe | null = null;
  private vaultTokenAccount: { key: string; value: string } | null = null;

  constructor(
    private readonly status: SolanaRailStatusService,
    private readonly latch: SolanaHaltLatchService,
    @Inject(SOLANA_WATCHER_READINESS)
    private readonly watcher: SolanaWatcherReadiness,
    @Inject(SOLANA_SEND_RPC_FACTORY)
    private readonly rpcFactory: SolanaSendRpcFactory,
    @Inject(SOLANA_RAIL_ENV)
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  /**
   * The env switches that stop new attempts and rebroadcasts (§7.5). No I/O:
   * the sender re-reads them right before it persists an attempt.
   */
  senderSwitchesOpen(): boolean {
    const env = this.env;
    return (
      isSolanaWithdrawEnabled(env) &&
      isSolanaWithdrawSenderEnabled(env) &&
      // `?? ''` keeps an absent key from falling to the process.env default.
      isWithdrawalSettlementsEnabled(
        env.WITHDRAWAL_SETTLEMENTS_ENABLED ?? '',
        env.WITHDRAWALS_ENABLED ?? '',
      )
    );
  }

  async sender(now: Date): Promise<SolanaLoopGateResult> {
    const env = this.env;
    if (!isSolanaWithdrawEnabled(env)) return closed('rail_disabled');
    if (!isSolanaWithdrawSenderEnabled(env)) return closed('sender_braked');
    if (!this.senderSwitchesOpen()) return closed('settlements_paused');

    const snapshot = await this.status.ensureFresh(SNAPSHOT_MAX_AGE_MS);
    const { config } = snapshot;
    if (!config.cronOwner) return closed('not_cron_owner');
    if (config.signer !== 'present') return closed('signer_not_present');
    const configured = checkSnapshot(snapshot);
    if (configured) return closed(configured);
    if (await this.latch.isHalted()) return closed('halted');
    // D-W6 (#2990): the watcher's baseline for this vault exists and its
    // heartbeat succeeded within 300 s; both reads fail closed.
    if (!(await this.watcher.watcherBaselineExists())) {
      return closed('watcher_baseline_missing');
    }
    if (!(await this.watcher.isWatcherHeartbeatFresh(now))) {
      return closed('watcher_stale');
    }
    return this.withChain(config);
  }

  async reconciler(): Promise<SolanaLoopGateResult> {
    if (!isSolanaWithdrawReconcilerEnabled(this.env)) {
      return closed('reconciler_braked');
    }
    return this.chainReads();
  }

  /**
   * #2991 — admin reverify's one read path (§7.3, T13): the reconciler's
   * gates without its brake, which stops the scheduled ticks only. Like the
   * reconciler it is not stopped by the master switch, the settlement
   * switches or the latch (§7.5: "admin reverify and resume"), and it never
   * sends, so it needs no sender gate.
   */
  reverify(): Promise<SolanaLoopGateResult> {
    return this.chainReads();
  }

  /** An attested, complete config and the genesis (§9 table, reconciler row). */
  private async chainReads(): Promise<SolanaLoopGateResult> {
    // Not `ensureFresh`: with the master switch off that is A1's env-only
    // offline snapshot, which never reads the production marker or probes
    // the chain. The reconciler keeps running then (§7.5), so it needs the
    // full check; with no SOLANA_CLUSTER this is still zero I/O.
    const snapshot =
      await this.status.ensureFreshForObservation(SNAPSHOT_MAX_AGE_MS);
    const configured = checkSnapshot(snapshot);
    if (configured) return closed(configured);
    return this.withChain(snapshot.config);
  }

  private async withChain(
    config: SolanaRailConfig,
  ): Promise<SolanaLoopGateResult> {
    const cluster = config.cluster!;
    this.rpc ??= this.rpcFactory(this.env.SOLANA_RPC_URL!);
    this.probe ??= new SolanaChainProbe(this.rpc);
    const genesis = await this.probe.checkGenesis(cluster);
    if (genesis !== 'ok') return closed(genesis);
    return {
      open: true,
      context: {
        config,
        cluster,
        rpc: this.rpc,
        running: {
          cluster,
          genesisHash: SOLANA_CLUSTER_PINS[cluster].genesisHash,
          programId: config.programId!,
          mint: config.usdcMint!,
          vault: config.vault!,
          vaultTokenAccount: await this.vaultTokenAccountOf(config),
        },
      },
    };
  }

  /** The canonical vault ATA, derived once per (vault, mint). */
  private async vaultTokenAccountOf(config: SolanaRailConfig): Promise<string> {
    const key = `${config.vault}:${config.usdcMint}`;
    if (this.vaultTokenAccount?.key !== key) {
      this.vaultTokenAccount = {
        key,
        value: await findClassicAta({
          owner: config.vault as Address,
          mint: config.usdcMint as Address,
        }),
      };
    }
    return this.vaultTokenAccount.value;
  }
}

function closed(reason: SolanaLoopGateReason): SolanaLoopGateResult {
  return { open: false, reason };
}

/**
 * Attestation and completeness from the A1 snapshot, trusted for two
 * recheck periods. Every value a loop dereferences must be present.
 */
function checkSnapshot(
  snapshot: SolanaRailSnapshot,
): SolanaLoopGateReason | null {
  if (!snapshot.attestation.ok) return 'env_guard_blocked';
  const { config } = snapshot;
  if (
    snapshot.incomplete.length > 0 ||
    Date.now() - snapshot.checkedAt > SNAPSHOT_MAX_AGE_MS ||
    !config.cluster ||
    !config.programId ||
    !config.usdcMint ||
    !config.vault
  ) {
    return 'config_incomplete';
  }
  return null;
}
