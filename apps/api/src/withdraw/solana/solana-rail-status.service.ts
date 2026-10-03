import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { isWithdrawalSettlementsEnabled } from '../withdraw-gate';
import {
  SolanaChainProbe,
  type SolanaChainProbeTarget,
  type SolanaHaltCauseInput,
} from './solana-chain-probe';
import { SOLANA_CLUSTER_PINS } from './solana-cluster-pins';
import {
  attestSolanaEnvironment,
  type SolanaDeploymentIdentity,
  type SolanaEnvAttestation,
} from './solana-env-attestation';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import {
  isSolanaWithdrawSenderEnabled,
  loadSolanaRailConfig,
  type SolanaRailConfig,
  type SolanaSignerState,
} from './solana-rail-config';
import type { SolanaRpc } from './solana-rpc.client';
import { SolanaRailState } from './schemas/solana-rail-state.schema';

/** Builds the RPC client from `SOLANA_RPC_URL`. A token so specs inject fakes. */
export const SOLANA_RPC_FACTORY = 'SOLANA_RPC_FACTORY';
/** The environment the rail reads (process.env outside specs). */
export const SOLANA_RAIL_ENV = 'SOLANA_RAIL_ENV';
/** "At boot and every 60 s" (§6.8, §7.7). */
export const SOLANA_RAIL_RECHECK_MS = 60_000;

export type SolanaRpcFactory = (url: string) => SolanaRpc;

/** The setter name the config-pin check records latch causes under. */
const CONFIG_PIN_CHECK = 'config_pin_check';

export interface SolanaRailSnapshot {
  readonly checkedAt: number;
  readonly config: SolanaRailConfig;
  readonly attestation: SolanaEnvAttestation;
  /**
   * Every reason the config is incomplete: §7.10 names, then
   * `environment_attestation`, then chain-probe reasons. Never values.
   */
  readonly incomplete: readonly string[];
}

export interface SolanaRailBootLineInput {
  readonly railOn: boolean;
  readonly cluster: string;
  readonly envGuardOk: boolean;
  readonly incomplete: number;
  readonly signer: SolanaSignerState;
  readonly senderOn: boolean;
}

/** The §7.7 boot line. Every field is a closed vocabulary or a count. */
export function describeSolanaRailBoot(input: SolanaRailBootLineInput): string {
  const onOff = (on: boolean) => (on ? 'on' : 'off');
  return (
    `solana-withdraw rail=${onOff(input.railOn)} ` +
    `cluster=${input.cluster} ` +
    `env_guard=${input.envGuardOk ? 'ok' : 'blocked'} ` +
    `config=${input.incomplete === 0 ? 'complete' : `incomplete(${input.incomplete})`} ` +
    `signer=${input.signer} ` +
    `sender=${onOff(input.senderOn)}`
  );
}

/**
 * Whether the Solana rail config is complete right now (contract v0 §6.8,
 * §7.7), held as a snapshot the gate reads without I/O.
 *
 * Loads in BOTH processes (the worker boots the same AppModule) and logs the
 * boot line in each. With the rail off it does nothing else on its own: no
 * RPC client, no database read, no timer (only the cron owner's observation
 * loops, the reconciler and the watcher, which that switch does not stop,
 * ask for a full check through `ensureFreshForObservation`). With the rail on it checks at boot and every
 * 60 s on an unref'd timer: environment attestation (reading the production
 * deployment marker), then, only on an attested environment, the read-only
 * chain probe. Probe halt causes are recorded on the latch as the config-pin
 * check. The check never throws; an unexpected failure is an incomplete
 * snapshot, so the gate fails closed.
 *
 * This per-process check is deliberately not behind the cron gate: the web
 * service needs it to refuse intake, the worker to hold the sender. The latch
 * deduplicates causes by key, so two processes recording the same condition
 * write it once.
 */
@Injectable()
export class SolanaRailStatusService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SolanaRailStatusService.name);
  private readonly config: SolanaRailConfig;
  private snapshot: SolanaRailSnapshot | null = null;
  private inflight: Promise<SolanaRailSnapshot> | null = null;
  /** The rail-off observation snapshot, kept apart from `snapshot`. */
  private observation: SolanaRailSnapshot | null = null;
  private observationInflight: Promise<SolanaRailSnapshot> | null = null;
  private probe: SolanaChainProbe | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(SolanaRailState.name)
    private readonly model: Model<SolanaRailState>,
    private readonly latch: SolanaHaltLatchService,
    @Inject(SOLANA_RPC_FACTORY)
    private readonly rpcFactory: SolanaRpcFactory,
    @Inject(SOLANA_RAIL_ENV)
    private readonly env: NodeJS.ProcessEnv,
  ) {
    this.config = loadSolanaRailConfig(env);
  }

  onApplicationBootstrap(): void {
    if (!this.config.brakes.enabled) {
      Logger.log(
        this.bootLine(this.store(this.offline(Date.now()))),
        'Bootstrap',
      );
      return;
    }
    // Not awaited: the chain probe can take a few RPC timeouts, and boot (and
    // the health check) must not wait on a third party.
    void this.bootAudit();
    this.timer = setInterval(() => void this.refresh(), SOLANA_RAIL_RECHECK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs a check and logs the boot line for it. Never rejects. */
  async bootAudit(): Promise<string> {
    const line = this.bootLine(await this.refresh());
    Logger.log(line, 'Bootstrap');
    return line;
  }

  /** The last snapshot, without I/O; null before the first check. */
  current(): SolanaRailSnapshot | null {
    return this.snapshot;
  }

  /** A snapshot younger than `maxAgeMs`, re-checking when it is older. */
  async ensureFresh(
    maxAgeMs: number = SOLANA_RAIL_RECHECK_MS,
  ): Promise<SolanaRailSnapshot> {
    if (this.snapshot && Date.now() - this.snapshot.checkedAt < maxAgeMs) {
      return this.snapshot;
    }
    return this.refresh();
  }

  /** Runs one check, shared by concurrent callers. Never rejects. */
  refresh(): Promise<SolanaRailSnapshot> {
    this.inflight ??= this.check().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /**
   * The snapshot the observation loops gate on: the watcher, and the
   * reconciler's reads (contract v0 §9 table: "config complete, environment
   * attestation, genesis"). SOLANA_WITHDRAW_ENABLED does not stop them
   * (§7.5), so this runs the same check as the rail-on path, reading the
   * production marker and running the read-only chain probe, whatever that
   * switch says. With the rail on it IS the shared snapshot. With the rail
   * off it is kept apart from `current()`, so the member gate and the boot
   * line keep their env-only rail-off answer. With no SOLANA_CLUSTER it is
   * answered without any I/O, so a deployment with no SOLANA_* values still
   * reads and calls nothing; the chain probe also needs an attested
   * environment, as on the rail-on path.
   *
   * Like the rail-on check, a probe halt cause (pins, key separation, one
   * claim key per vault) is recorded on the latch as the config-pin check.
   * Never rejects.
   */
  async ensureFreshForObservation(
    maxAgeMs: number = SOLANA_RAIL_RECHECK_MS,
  ): Promise<SolanaRailSnapshot> {
    if (this.config.brakes.enabled) return this.ensureFresh(maxAgeMs);
    if (
      this.observation &&
      Date.now() - this.observation.checkedAt < maxAgeMs
    ) {
      return this.observation;
    }
    this.observationInflight ??= this.observe().finally(() => {
      this.observationInflight = null;
    });
    return this.observationInflight;
  }

  private async check(): Promise<SolanaRailSnapshot> {
    const checkedAt = Date.now();
    return this.store(
      this.config.brakes.enabled
        ? await this.attestAndProbe(checkedAt)
        : this.offline(checkedAt),
    );
  }

  private async observe(): Promise<SolanaRailSnapshot> {
    const checkedAt = Date.now();
    // No cluster means no rail is configured here: nothing is worth a read.
    // Any other config runs the rail-on check, so production always reads
    // its deployment marker (§7.7) even while the env alone is incomplete.
    this.observation =
      this.config.cluster === null
        ? this.offline(checkedAt)
        : await this.attestAndProbe(checkedAt);
    return this.observation;
  }

  /**
   * Environment attestation (reading the production marker), then, only on
   * an attested environment, the read-only chain probe. Stores nothing; the
   * caller decides which snapshot it is. Never rejects.
   */
  private async attestAndProbe(checkedAt: number): Promise<SolanaRailSnapshot> {
    const config = this.config;
    try {
      const marker =
        this.env.RAILWAY_ENVIRONMENT_NAME === 'production'
          ? await this.readDeploymentIdentity()
          : null;
      const attestation = this.attest(marker);
      const incomplete: string[] = [...config.incomplete];
      if (!attestation.ok) incomplete.push('environment_attestation');

      const target = probeTarget(config);
      // Never call a cluster from an environment that is not attested for it.
      if (
        attestation.ok &&
        target &&
        !config.incomplete.includes('SOLANA_RPC_URL')
      ) {
        this.probe ??= new SolanaChainProbe(
          this.rpcFactory(this.env.SOLANA_RPC_URL!),
        );
        const result = await this.probe.check(target);
        incomplete.push(...result.reasons);
        for (const cause of result.haltCauses) await this.recordHalt(cause);
      }
      return { checkedAt, config, attestation, incomplete };
    } catch (error) {
      // The error may echo the RPC URL; its class is enough to correlate.
      this.logger.warn(
        `solana_rail_check_failed error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return {
        checkedAt,
        config,
        attestation: this.attest(null),
        incomplete: [...config.incomplete, 'status_check_failed'],
      };
    }
  }

  /**
   * The env-only snapshot: no database and no network. The production
   * marker is therefore never read here, so a rail-off line on production
   * always reads `env_guard=blocked` (§7.7 has only ok|blocked).
   */
  private offline(checkedAt: number): SolanaRailSnapshot {
    const attestation = this.attest(null);
    return {
      checkedAt,
      config: this.config,
      attestation,
      incomplete: attestation.ok
        ? [...this.config.incomplete]
        : [...this.config.incomplete, 'environment_attestation'],
    };
  }

  private store(snapshot: SolanaRailSnapshot): SolanaRailSnapshot {
    this.snapshot = snapshot;
    return snapshot;
  }

  private attest(
    marker: SolanaDeploymentIdentity | null,
  ): SolanaEnvAttestation {
    const { cluster, programId, vault } = this.config;
    return attestSolanaEnvironment({
      railwayEnvironmentName: this.env.RAILWAY_ENVIRONMENT_NAME,
      cluster,
      localDevnet: this.env.SOLANA_WITHDRAW_LOCAL_DEVNET,
      mongoUri: this.env.MONGO_URI,
      pilotApproved: this.env.SOLANA_WITHDRAW_PILOT_APPROVED,
      deploymentIdentity: marker,
      runningIdentity:
        cluster && programId && vault
          ? {
              cluster,
              genesis_hash: SOLANA_CLUSTER_PINS[cluster].genesisHash,
              program_id: programId,
              vault,
            }
          : null,
    });
  }

  /** The production marker, or null when absent or unreadable (fail closed). */
  private async readDeploymentIdentity(): Promise<SolanaDeploymentIdentity | null> {
    try {
      const doc = await this.model
        .findOne({ _id: 'deployment_identity' })
        .lean()
        .exec();
      const { cluster, genesis_hash, program_id, vault } = doc ?? {};
      return typeof cluster === 'string' &&
        typeof genesis_hash === 'string' &&
        typeof program_id === 'string' &&
        typeof vault === 'string'
        ? { cluster, genesis_hash, program_id, vault }
        : null;
    } catch (error) {
      this.logger.warn(
        `solana_rail_deployment_identity_read_failed error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return null;
    }
  }

  private async recordHalt(cause: SolanaHaltCauseInput): Promise<void> {
    try {
      await this.latch.recordCause({ ...cause, setBy: CONFIG_PIN_CHECK });
    } catch (error) {
      // The config already reads incomplete; the next check retries the write.
      this.logger.warn(
        `solana_rail_halt_record_failed reason=${cause.reason} error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }

  private bootLine(snapshot: SolanaRailSnapshot): string {
    const { config } = snapshot;
    const rawCluster = this.env.SOLANA_CLUSTER;
    return describeSolanaRailBoot({
      railOn: config.brakes.enabled,
      cluster:
        config.cluster ??
        (rawCluster === undefined || rawCluster === '' ? 'none' : 'invalid'),
      envGuardOk: snapshot.attestation.ok,
      incomplete: snapshot.incomplete.length,
      signer: config.signer,
      // Whether this process may run the sender at all: the Solana switches,
      // the global settlement switch (§7.5) and cron ownership. `?? ''` so an
      // absent key never falls through to the gate's process.env default.
      senderOn:
        config.cronOwner &&
        isSolanaWithdrawSenderEnabled(this.env) &&
        isWithdrawalSettlementsEnabled(
          this.env.WITHDRAWAL_SETTLEMENTS_ENABLED ?? '',
          this.env.WITHDRAWALS_ENABLED ?? '',
        ),
    });
  }
}

function probeTarget(config: SolanaRailConfig): SolanaChainProbeTarget | null {
  const {
    cluster,
    programId,
    vault,
    claimAuthority,
    feePayer,
    upgradeAuthority,
    deploySlot,
  } = config;
  if (
    !cluster ||
    !programId ||
    !vault ||
    !claimAuthority ||
    !feePayer ||
    !upgradeAuthority ||
    deploySlot === null
  ) {
    return null;
  }
  return {
    cluster,
    programId,
    vault,
    claimAuthority,
    feePayer,
    upgradeAuthority,
    deploySlot,
  };
}
