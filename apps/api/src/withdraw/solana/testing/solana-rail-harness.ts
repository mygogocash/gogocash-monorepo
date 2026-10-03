/**
 * Spec-only wiring of the real sender, reconciler and loop gate over the
 * fakes in `solana-rail-fakes.ts` (#2989). Not used by any production path.
 */
import {
  loadSolanaRailConfig,
  type SolanaRailConfig,
} from '../solana-rail-config';
import { SolanaLoopGate } from '../solana-loop-gate';
import { SolanaReconcilerService } from '../solana-reconciler.service';
import type { SolanaSendMemberVerdict } from '../solana-send-member-checks';
import { SolanaSenderService } from '../solana-sender.service';
import {
  FakeSolanaChain,
  InMemorySolanaLedger,
  MINT,
  PROGRAM,
  reservedRow,
  systemAccount,
  tokenAccount,
  vaultAccount,
  type RailFixture,
} from './solana-rail-fakes';

const SPEC_RPC_URL = 'https://rpc.example.invalid/v1/key-abc123';
export const SPEC_T0 = new Date('2026-10-03T03:00:00.000Z');

export interface RailHarnessOptions {
  readonly env?: Record<string, string>;
  /** No SOLANA_* env at all: the default posture. */
  readonly railOff?: boolean;
  readonly watcherBaseline?: boolean;
  readonly watcherFresh?: boolean;
  readonly halted?: boolean;
  readonly member?: SolanaSendMemberVerdict;
  /** `RAILWAY_ENVIRONMENT_NAME` the A1 status fake models (default preview). */
  readonly environment?: 'preview' | 'production';
}

function specRailConfig(fixture: RailFixture): SolanaRailConfig {
  return {
    ...loadSolanaRailConfig({}),
    brakes: { enabled: true, requests: true, sender: true, reconciler: true },
    cluster: 'devnet',
    programId: PROGRAM,
    usdcMint: MINT,
    claimAuthority: fixture.claimAuthority.address,
    feePayer: fixture.feePayer.address,
    vault: fixture.vault,
    cronOwner: true,
    signer: 'present',
    priorityFeeCapMicrolamports: 100_000n,
    feePayerMinLamports: 10_000_000n,
    vaultLowAtomic: 1_000_000n,
    incomplete: [],
  };
}

export function railHarness(
  fixture: RailFixture,
  options: RailHarnessOptions = {},
) {
  const events: string[] = [];
  const chain = new FakeSolanaChain(events);
  chain.confirmed.set(fixture.vault, vaultAccount(fixture));
  chain.confirmed.set(fixture.vaultTokenAccount, tokenAccount(50_000_000n));
  chain.confirmed.set(fixture.feePayer.address, systemAccount(5_000_000_000n));
  const ledger = new InMemorySolanaLedger(events);
  const env: Record<string, string> = options.railOff
    ? {}
    : {
        SOLANA_WITHDRAW_ENABLED: 'true',
        SOLANA_RPC_URL: SPEC_RPC_URL,
        ...options.env,
      };
  const config = options.railOff
    ? loadSolanaRailConfig({})
    : specRailConfig(fixture);
  const environment = options.environment ?? 'preview';
  const snapshot = (attested: boolean) => ({
    checkedAt: Date.now(),
    config,
    attestation: attested
      ? { ok: true, environment, reason: null }
      : { ok: false, environment, reason: 'deployment_identity_missing' },
    incomplete: attested
      ? config.incomplete
      : [...config.incomplete, 'environment_attestation'],
  });
  /**
   * A1's two snapshots, faithfully: with the master switch off,
   * `ensureFresh` is the env-only `offline()` snapshot, which on production
   * never reads the deployment marker and so is always blocked. The
   * observation snapshot runs the full check whatever the master switch.
   */
  const status = {
    ensureFresh: jest.fn(async () =>
      snapshot(
        env.SOLANA_WITHDRAW_ENABLED === 'true' || environment !== 'production',
      ),
    ),
    ensureFreshForObservation: jest.fn(async () => snapshot(true)),
  };
  const latch = {
    isHalted: jest.fn(async () => options.halted ?? false),
    recordCause: jest.fn(async () => ({ recorded: true, first: true })),
  };
  // SOLANA_WATCHER_READINESS (#2990), as the sender's gate reads it.
  const watcher = {
    watcherBaselineExists: jest.fn(async () => options.watcherBaseline ?? true),
    isWatcherHeartbeatFresh: jest.fn(
      async (_now?: Date) => options.watcherFresh ?? true,
    ),
  };
  const rpcFactory = jest.fn(() => chain);
  const gate = new SolanaLoopGate(
    status as never,
    latch as never,
    watcher,
    rpcFactory,
    env,
  );
  const heartbeat = {
    record: jest.fn(
      async (_flow: string, tick: () => Promise<'ran' | 'gated'>) => tick(),
    ),
  };
  const members = {
    check: jest.fn(async () => options.member ?? ({ ok: true } as const)),
  };
  const alerts = { payoutNeedsReview: jest.fn(), balanceLow: jest.fn() };
  const telemetry = {
    captureCashbackWithdrawSuccess: jest.fn(),
    notifyWithdrawTransition: jest.fn(async () => undefined),
  };
  let now = SPEC_T0;
  const clock = () => now;
  const sender = new SolanaSenderService(
    ledger,
    gate,
    latch as never,
    heartbeat as never,
    members,
    async () => fixture.signer(),
    alerts as never,
    clock,
  );
  const reconciler = new SolanaReconcilerService(
    ledger,
    gate,
    latch as never,
    heartbeat as never,
    alerts as never,
    telemetry as never,
    clock,
  );
  return {
    chain,
    ledger,
    env,
    status,
    latch,
    watcher,
    rpcFactory,
    heartbeat,
    alerts,
    telemetry,
    sender,
    reconciler,
    events,
    now: () => now,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    async seed(overrides: Parameters<typeof reservedRow>[1] = {}) {
      const row = await reservedRow(fixture, overrides);
      ledger.put(row);
      return row;
    },
  };
}

export type RailHarness = ReturnType<typeof railHarness>;
