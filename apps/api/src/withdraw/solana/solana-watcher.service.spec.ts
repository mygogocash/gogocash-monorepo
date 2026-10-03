import { randomBytes } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { Types, type Model } from 'mongoose';

import { findReceiptPda, payoutIdFromHex } from '@gogocash/solana-cashback';
import { address } from '@solana/kit';

import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import { decodeStrictBase58, encodeBase58 } from './solana-base58';
import type { SolanaClaimState } from './solana-claim-state';
import type { SolanaHaltLatchService } from './solana-halt-latch.service';
import type { SolanaReceiptFinalizeHook } from './solana-receipt-finalize-hook';
import { loadSolanaRailConfig } from './solana-rail-config';
import { SolanaRailStatusService } from './solana-rail-status.service';
import type {
  SolanaParsedAccount,
  SolanaRawAccount,
} from './solana-rpc.client';
import type { SolanaRailState } from './schemas/solana-rail-state.schema';
import type { SolanaVaultConfigValues } from './solana-watcher-checks';
import {
  SolanaWatcherReadError,
  SolanaWatcherService,
} from './solana-watcher.service';
import type {
  SolanaWatcherCheckpointValue,
  SolanaWatcherObservation,
  SolanaWatcherRow,
  SolanaWatcherState,
  SolanaWatcherStore,
} from './solana-watcher-store';

/**
 * v0 publishes no mainnet program id (§2.4), so a production config can
 * never be complete and the production gate path could not run at all. For
 * that path only, this spec pins a mainnet entry that reuses the devnet
 * program id and mint (so the vault, its token account and the receipt PDAs
 * are the devnet vectors below) under the real mainnet genesis. Devnet is
 * unchanged.
 */
jest.mock('./solana-cluster-pins', () => {
  const actual = jest.requireActual('./solana-cluster-pins');
  return {
    ...actual,
    SOLANA_CLUSTER_PINS: {
      ...actual.SOLANA_CLUSTER_PINS,
      mainnet: {
        ...actual.SOLANA_CLUSTER_PINS.mainnet,
        programId: actual.SOLANA_CLUSTER_PINS.devnet.programId,
        usdcMint: actual.SOLANA_CLUSTER_PINS.devnet.usdcMint,
      },
    },
  };
});

// Contract v0 §2.4 vectors (placeholder program id, devnet USDC).
const PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';
const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const VAULT = '4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG';
const VAULT_ATA = 'CgjjwVZpirGFVos8ugDeYXLVCbnbikEhTM2JUsD58wQZ';
/** The vault of the mainnet mint under the same program: another vault. */
const DEMO_VAULT = '2eDusayXKM6xkoo86HM2iYjVuJtizTwAL9qvrFpZTinb';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
/** ProgramData PDA of PROGRAM under the upgradeable loader. */
const PROGRAM_DATA = '5TKnZEGM435amgcnJX53LoPoiTsYA3yxUMFmd6UvLF7g';
const RECIPIENT = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';

const key = (fill: number) => encodeBase58(Buffer.alloc(32, fill));
const ADMIN = key(11);
const GUARDIAN = key(12);
const CLAIM_AUTHORITY = key(13);
const FEE_PAYER = key(14);
const UPGRADE = key(15);
const OTHER_WALLET = key(16);

const NOW = new Date('2026-10-03T03:00:00.000Z');
const BASE58_RUN = /[1-9A-HJ-NP-Za-km-z]{32,44}/;

function railEnv(
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  return {
    RAILWAY_ENVIRONMENT_NAME: 'preview',
    CRON_ENABLED: 'false',
    SOLANA_WITHDRAW_ENABLED: 'true',
    SOLANA_CLUSTER: 'devnet',
    SOLANA_PROGRAM_ID: PROGRAM,
    SOLANA_USDC_MINT: MINT,
    SOLANA_CLAIM_AUTHORITY_PUBKEY: CLAIM_AUTHORITY,
    SOLANA_FEE_PAYER_PUBKEY: FEE_PAYER,
    SOLANA_SIWS_DOMAIN: 'app-staging.gogocash.co',
    SOLANA_SIWS_URI: 'https://app-staging.gogocash.co',
    SOLANA_PROGRAM_UPGRADE_AUTHORITY: UPGRADE,
    SOLANA_PROGRAM_DEPLOY_SLOT: '412345678',
    SOLANA_RPC_URL: 'https://rpc.example.invalid/key-abc123',
    SOLANA_RPC_PROVIDER_LABEL: 'helius-devnet',
    SOLANA_WITHDRAW_FEE_FLOOR_MINOR: '500',
    SOLANA_WITHDRAW_ATA_FEE_MINOR: '700',
    SOLANA_WITHDRAW_VAULT_LOW_ATOMIC: '10000000',
    SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS: '50000000',
    ...overrides,
  };
}

interface VaultState {
  paused: boolean;
  admin: string;
  guardian: string;
  claimAuthority: string;
  maxPerClaim: bigint;
  maxPerDay: bigint;
  currentDay: bigint;
  claimedToday: bigint;
  totalClaimed: bigint;
  claimCount: bigint;
  mint: string;
  vaultTokenAccount: string;
}

const VAULT_DEFAULTS: VaultState = {
  paused: false,
  admin: ADMIN,
  guardian: GUARDIAN,
  claimAuthority: CLAIM_AUTHORITY,
  maxPerClaim: 5_000_000n,
  maxPerDay: 20_000_000n,
  currentDay: 20729n,
  claimedToday: 0n,
  totalClaimed: 0n,
  claimCount: 0n,
  mint: MINT,
  vaultTokenAccount: VAULT_ATA,
};

/** A §3.2 Vault account (324 bytes, version 1). */
function vaultData(over: Partial<VaultState> = {}): Uint8Array {
  const v = { ...VAULT_DEFAULTS, ...over };
  const data = new Uint8Array(324);
  const view = new DataView(data.buffer);
  data.set(Buffer.from('d308e82b02987577', 'hex'), 0);
  data[8] = 1;
  data[9] = 254;
  data[10] = v.paused ? 1 : 0;
  data[11] = 6;
  data.set(decodeStrictBase58(v.mint, 32)!, 12);
  data.set(decodeStrictBase58(v.vaultTokenAccount, 32)!, 44);
  data.set(decodeStrictBase58(v.admin, 32)!, 76);
  data.set(decodeStrictBase58(v.guardian, 32)!, 140);
  data.set(decodeStrictBase58(v.claimAuthority, 32)!, 172);
  view.setBigUint64(204, v.maxPerClaim, true);
  view.setBigUint64(212, v.maxPerDay, true);
  view.setBigInt64(220, v.currentDay, true);
  view.setBigUint64(228, v.claimedToday, true);
  view.setBigUint64(236, v.totalClaimed, true);
  view.setBigUint64(244, v.claimCount, true);
  return data;
}

/** A classic SPL Token account (165 bytes). */
function tokenAccountData(amount: bigint, owner = VAULT): Uint8Array {
  const data = new Uint8Array(165);
  data.set(decodeStrictBase58(MINT, 32)!, 0);
  data.set(decodeStrictBase58(owner, 32)!, 32);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  data[108] = 1;
  return data;
}

type TestRow = SolanaWatcherRow & {
  readonly releasedAt?: Date;
  /** `solana_landed_slot` of a paid row (§6.7). */
  readonly landedSlot?: bigint;
  readonly bump: number;
};

async function row(over: {
  state: SolanaClaimState;
  amount?: bigint;
  payoutIdHex?: string;
  recipient?: string;
  receiptAddress?: string;
  releasedAt?: Date;
  landedSlot?: bigint;
  userId?: string;
}): Promise<TestRow> {
  const payoutIdHex = over.payoutIdHex ?? randomBytes(32).toString('hex');
  const pda = await findReceiptPda({
    programAddress: address(PROGRAM),
    vault: address(VAULT),
    payoutId: payoutIdFromHex(payoutIdHex),
  });
  return {
    id: new Types.ObjectId().toHexString(),
    userId: over.userId ?? new Types.ObjectId().toHexString(),
    state: over.state,
    cluster: 'devnet',
    genesisHash: DEVNET_GENESIS,
    programId: PROGRAM,
    mint: MINT,
    vault: VAULT,
    vaultTokenAccount: VAULT_ATA,
    receiptAddress: over.receiptAddress ?? pda.address,
    payoutIdHex,
    recipient: over.recipient ?? RECIPIENT,
    amountAtomic: String(over.amount ?? 1_000_000n),
    releasedAt: over.releasedAt,
    landedSlot: over.landedSlot,
    bump: pda.bump,
  };
}

/** A §3.2 Receipt account (89 bytes) for `r`, owned by the program. */
function receiptAccount(
  r: TestRow,
  over: { recipient?: string; amount?: bigint; owner?: string } = {},
): SolanaRawAccount {
  const data = new Uint8Array(89);
  const view = new DataView(data.buffer);
  data.set(Buffer.from('279a496a50669199', 'hex'), 0);
  data[8] = r.bump;
  data.set(Buffer.from(r.payoutIdHex!, 'hex'), 9);
  data.set(decodeStrictBase58(over.recipient ?? r.recipient!, 32)!, 41);
  view.setBigUint64(73, over.amount ?? BigInt(r.amountAtomic!), true);
  view.setBigInt64(81, 1_790_910_270n, true);
  return {
    owner: over.owner ?? PROGRAM,
    executable: false,
    lamports: 1_102_360n,
    data,
  };
}

const PAID: readonly SolanaClaimState[] = ['finalized'];
const INFLIGHT: readonly SolanaClaimState[] = [
  'sending',
  'submitted',
  'needs_review',
];

/** In-memory stand-in with the store's semantics (the real one has its own real-Mongo spec). */
class MemoryStore {
  state: SolanaWatcherState | null = null;
  rows: TestRow[] = [];
  readonly readState = jest.fn(async () => this.state);
  readonly writeObservation = jest.fn(
    async (observation: SolanaWatcherObservation) => {
      void observation;
    },
  );
  readonly casBaseline = jest.fn(
    async (input: {
      vault: string;
      counters: { claimCount: bigint; totalClaimed: bigint };
      expected: SolanaVaultConfigValues;
      at: Date;
    }) => {
      if (this.state?.baseline && this.state.vault === input.vault) {
        return false;
      }
      this.state = {
        vault: input.vault,
        baseline: { ...input.counters, at: input.at },
        expectedVaultConfig: input.expected,
        checkpoint: null,
      };
      return true;
    },
  );
  readonly writeCheckpoint = jest.fn(
    async (vault: string, checkpoint: SolanaWatcherCheckpointValue) => {
      if (this.state?.vault === vault) {
        this.state = { ...this.state, checkpoint };
      }
    },
  );
  readonly readVaultTotals = jest.fn(async (vault: string) => {
    const total = (states: readonly SolanaClaimState[]) => {
      const rows = this.rows.filter(
        (r) => r.vault === vault && states.includes(r.state),
      );
      return {
        count: BigInt(rows.length),
        sum: rows.reduce((sum, r) => sum + BigInt(r.amountAtomic!), 0n),
      };
    };
    const landed = this.rows
      .filter((r) => r.vault === vault && PAID.includes(r.state))
      .flatMap((r) => (r.landedSlot === undefined ? [] : [r.landedSlot]));
    return {
      paid: total(PAID),
      inflight: total(INFLIGHT),
      maxPaidLandedSlot: landed.length
        ? landed.reduce((max, slot) => (slot > max ? slot : max))
        : null,
    };
  });
  readonly readReceiptRows = jest.fn(async (vault: string, since: Date) =>
    this.rows.filter(
      (r) =>
        r.vault === vault &&
        (['reserved', ...INFLIGHT].includes(r.state) ||
          (r.state === 'released' &&
            r.releasedAt !== undefined &&
            r.releasedAt >= since)),
    ),
  );

  withBaseline(over: Partial<SolanaWatcherState> = {}) {
    this.state = {
      vault: VAULT,
      baseline: { claimCount: 0n, totalClaimed: 0n, at: NOW },
      expectedVaultConfig: {
        admin: ADMIN,
        guardian: GUARDIAN,
        claim_authority: CLAIM_AUTHORITY,
        max_per_claim: '5000000',
        max_per_day: '20000000',
      },
      checkpoint: null,
      ...over,
    };
    return this;
  }
}

function fakeStatus(
  env: NodeJS.ProcessEnv,
  over: { attestationOk?: boolean; incomplete?: string[] } = {},
) {
  const config = loadSolanaRailConfig(env);
  const snapshot = {
    checkedAt: Date.now(),
    config,
    attestation: {
      ok: over.attestationOk ?? true,
      environment: 'preview',
      reason: over.attestationOk === false ? 'cluster_not_allowed' : null,
    },
    incomplete: over.incomplete ?? [...config.incomplete],
  };
  // Only the observation snapshot (§7.5): the member snapshot, which
  // follows SOLANA_WITHDRAW_ENABLED, is not offered, so a watcher that asked
  // for it would fail here.
  return {
    ensureFreshForObservation: jest.fn(async () => snapshot),
    current: jest.fn(() => snapshot),
  };
}

/** The read-only chain probe's view (§7.7) of a healthy deployment. */
function probeRpc(over: { genesis?: string; authority?: string } = {}) {
  const parsed = (
    type: string,
    info: Record<string, unknown>,
  ): SolanaParsedAccount => ({
    executable: type === 'program',
    owner: LOADER,
    parsed: { program: 'bpf-upgradeable-loader', type, info },
  });
  return {
    getGenesisHash: jest.fn(async () => over.genesis ?? DEVNET_GENESIS),
    getParsedAccountInfo: jest.fn(async (account: string) =>
      account === PROGRAM
        ? parsed('program', { programData: PROGRAM_DATA })
        : parsed('programData', {
            authority: over.authority ?? UPGRADE,
            slot: 412345678,
          }),
    ),
    getProgramAccounts: jest.fn(async () => [
      { pubkey: VAULT, data: vaultData() },
    ]),
  };
}

/** The real status service over a fake marker read and the probe RPC. */
function realStatus(
  env: NodeJS.ProcessEnv,
  rpc: ReturnType<typeof probeRpc>,
  marker: unknown = null,
) {
  const findOne = jest.fn(() => ({
    lean: () => ({ exec: async () => marker }),
  }));
  const rpcFactory = jest.fn((url: string) => {
    void url;
    return rpc;
  });
  const latch = {
    recordCause: jest.fn(async () => ({ recorded: true, first: true })),
  };
  const status = new SolanaRailStatusService(
    { findOne } as unknown as Model<SolanaRailState>,
    latch as unknown as SolanaHaltLatchService,
    rpcFactory,
    env,
  );
  return { status, findOne, rpcFactory, latch };
}

function harness(
  options: {
    env?: NodeJS.ProcessEnv;
    status?: unknown;
    vault?: Partial<VaultState>;
    vaultBalance?: bigint;
    feePayerLamports?: bigint | null;
    slot?: bigint;
  } = {},
) {
  const env = options.env ?? railEnv();
  const status = options.status ?? fakeStatus(env);
  const store = new MemoryStore();
  const accounts = new Map<string, SolanaRawAccount>();
  const chain = { slot: options.slot ?? 1_000n, genesis: DEVNET_GENESIS };
  const setVault = (over: Partial<VaultState> = {}) =>
    accounts.set(VAULT, {
      owner: PROGRAM,
      executable: false,
      lamports: 2_296_160n,
      data: vaultData({ ...options.vault, ...over }),
    });
  setVault();
  accounts.set(VAULT_ATA, {
    owner: TOKEN_PROGRAM,
    executable: false,
    lamports: 2_039_280n,
    data: tokenAccountData(options.vaultBalance ?? 100_000_000n),
  });
  if (options.feePayerLamports !== null) {
    accounts.set(FEE_PAYER, {
      owner: '11111111111111111111111111111111',
      executable: false,
      lamports: options.feePayerLamports ?? 1_000_000_000n,
      data: new Uint8Array(),
    });
  }
  const notUsed = async () => {
    throw new Error('the watcher never calls this');
  };
  const rpc = {
    getGenesisHash: jest.fn(async () => chain.genesis),
    getParsedAccountInfo: jest.fn(notUsed),
    getProgramAccounts: jest.fn(notUsed),
    getMultipleAccounts: jest.fn(
      async (
        addresses: readonly string[],
        readOptions: {
          commitment: 'confirmed' | 'finalized';
          minContextSlot?: bigint;
        },
      ) => {
        void readOptions;
        return {
          contextSlot: chain.slot,
          accounts: addresses.map((a) => accounts.get(a) ?? null),
        };
      },
    ),
  };
  const rpcFactory = jest.fn((url: string) => {
    void url;
    return rpc;
  });
  const latch = {
    recordCause: jest.fn(async (cause: { key: string }) => {
      void cause;
      return { recorded: true, first: false };
    }),
    // The watcher is not stopped by the latch (§9 table): it must never ask.
    isHalted: jest.fn(async () => true),
  };
  const opsAlerts = {
    dispatch: jest.fn(async (input: unknown) => {
      void input;
      return { status: 'sent' as const };
    }),
  };
  const hook = {
    finalizeFromReceipt: jest.fn<
      ReturnType<SolanaReceiptFinalizeHook['finalizeFromReceipt']>,
      Parameters<SolanaReceiptFinalizeHook['finalizeFromReceipt']>
    >(async () => 'finalized'),
  };
  const service = new SolanaWatcherService(
    store as unknown as SolanaWatcherStore,
    status as unknown as SolanaRailStatusService,
    latch as unknown as SolanaHaltLatchService,
    opsAlerts as unknown as OpsAlertService,
    rpcFactory,
    hook,
    env,
  );
  const causes = () =>
    latch.recordCause.mock.calls.map(
      ([cause]) =>
        cause as {
          key: string;
          reason: string;
          setBy: string;
          evidence: Record<string, unknown>;
        },
    );
  const alerts = (event: string) =>
    opsAlerts.dispatch.mock.calls
      .map(
        ([input]) =>
          input as {
            event: string;
            occurrenceId: string;
            vars: Record<string, string>;
          },
      )
      .filter((input) => input.event === event);
  return {
    service,
    store,
    accounts,
    chain,
    rpc,
    rpcFactory,
    latch,
    opsAlerts,
    hook,
    setVault,
    causes,
    alerts,
  };
}

describe('SolanaWatcherService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  /**
   * §9 table: the watcher's gates are the reconciler's —
   * SOLANA_WITHDRAW_RECONCILER_ENABLED, config complete, environment
   * attestation and genesis. A gated tick reports `gated`, so its heartbeat
   * writes nothing (§9.6).
   */
  describe('gates', () => {
    it('with no SOLANA_* env at all: gated, no RPC client, no database read', async () => {
      const env = {};
      const h = harness({ env, status: fakeStatus(env) });

      await expect(h.service.tick(NOW)).resolves.toBe('gated');

      expect(h.rpcFactory).not.toHaveBeenCalled();
      expect(h.store.readState).not.toHaveBeenCalled();
      expect(h.store.writeObservation).not.toHaveBeenCalled();
    });

    it('with SOLANA_WITHDRAW_RECONCILER_ENABLED=false (the observation brake): gated before any read', async () => {
      const env = railEnv({ SOLANA_WITHDRAW_RECONCILER_ENABLED: 'false' });
      const h = harness({ env });

      await expect(h.service.tick(NOW)).resolves.toBe('gated');
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('with environment attestation blocked: gated', async () => {
      const env = railEnv();
      const h = harness({
        env,
        status: fakeStatus(env, { attestationOk: false }),
      });
      await expect(h.service.tick(NOW)).resolves.toBe('gated');
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('with the config incomplete: gated', async () => {
      const env = railEnv();
      const h = harness({
        env,
        status: fakeStatus(env, { incomplete: ['program_not_executable'] }),
      });
      await expect(h.service.tick(NOW)).resolves.toBe('gated');
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('on a genesis mismatch: gated, no account read', async () => {
      const h = harness();
      h.chain.genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

      await expect(h.service.tick(NOW)).resolves.toBe('gated');
      expect(h.rpc.getMultipleAccounts).not.toHaveBeenCalled();
    });

    it('when the genesis read fails: the tick fails, nothing is written', async () => {
      const h = harness();
      h.rpc.getGenesisHash.mockRejectedValueOnce(new Error('down'));

      await expect(h.service.tick(NOW)).rejects.toBeInstanceOf(
        SolanaWatcherReadError,
      );
      expect(h.store.writeObservation).not.toHaveBeenCalled();
    });

    it('is not stopped by the halt latch: it never even reads it', async () => {
      const h = harness();
      await expect(h.service.tick(NOW)).resolves.toBe('ran');
      expect(h.latch.isHalted).not.toHaveBeenCalled();
    });

    /**
     * §7.5: SOLANA_WITHDRAW_ENABLED does not stop the watcher. With the rail
     * off, the real status service still runs the full observation check
     * (attestation and the read-only chain probe), and the watcher observes
     * the vault. It only ever reads: neither RPC it holds has a send method.
     */
    it('with the rail off (SOLANA_WITHDRAW_ENABLED unset): the chain probe still runs, the watcher observes, and only reads', async () => {
      const env = railEnv({ SOLANA_WITHDRAW_ENABLED: undefined });
      const probe = probeRpc();
      const real = realStatus(env, probe);
      const h = harness({ env, status: real.status });

      await expect(h.service.tick(NOW)).resolves.toBe('ran');

      expect(probe.getParsedAccountInfo).toHaveBeenCalledWith(PROGRAM);
      expect(probe.getProgramAccounts).toHaveBeenCalledTimes(1);
      expect(h.store.writeObservation).toHaveBeenCalledTimes(1);
      expect(h.store.casBaseline).toHaveBeenCalledTimes(1);
      expect(h.rpc.getGenesisHash).toHaveBeenCalled();
      expect(h.rpc.getMultipleAccounts).toHaveBeenCalled();
      expect(Object.keys(probe)).not.toContain('sendTransaction');
      expect(Object.keys(h.rpc)).not.toContain('sendTransaction');
    });

    /**
     * Without the probe the first tick could anchor the baseline and
     * `expected_vault_config` on a vault whose roles nobody checked against
     * the pins (§7.7 key separation, one claim key per vault).
     */
    it('with the rail off and a ProgramData pin mismatch: gated, no observation and no baseline', async () => {
      const env = railEnv({ SOLANA_WITHDRAW_ENABLED: undefined });
      const real = realStatus(env, probeRpc({ authority: OTHER_WALLET }));
      const h = harness({ env, status: real.status });

      await expect(h.service.tick(NOW)).resolves.toBe('gated');

      expect(h.store.writeObservation).not.toHaveBeenCalled();
      expect(h.store.casBaseline).not.toHaveBeenCalled();
      expect(real.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'program_pin_mismatch' }),
      );
    });

    /**
     * The incident case: on production the rail-off member snapshot never
     * reads the deployment marker, so it is always env_guard=blocked. The
     * watcher must not inherit that: braking the rail (for example on a
     * suspected claim-key leak) must leave conservation, late-receipt and
     * vault-config checks running.
     */
    describe('on production with the rail off', () => {
      const productionEnv = () =>
        railEnv({
          SOLANA_WITHDRAW_ENABLED: undefined,
          RAILWAY_ENVIRONMENT_NAME: 'production',
          SOLANA_CLUSTER: 'mainnet',
          SOLANA_SIWS_DOMAIN: 'app.gogocash.co',
          SOLANA_SIWS_URI: 'https://app.gogocash.co',
          SOLANA_WITHDRAW_PILOT_APPROVED: 'true',
        });
      const marker = {
        _id: 'deployment_identity',
        cluster: 'mainnet',
        genesis_hash: MAINNET_GENESIS,
        program_id: PROGRAM,
        vault: VAULT,
      };

      it('with a matching deployment marker: reads it and the tick runs', async () => {
        const env = productionEnv();
        const real = realStatus(
          env,
          probeRpc({ genesis: MAINNET_GENESIS }),
          marker,
        );
        const h = harness({ env, status: real.status });
        h.chain.genesis = MAINNET_GENESIS;

        await expect(h.service.tick(NOW)).resolves.toBe('ran');

        expect(real.findOne).toHaveBeenCalledWith({
          _id: 'deployment_identity',
        });
        expect(h.store.writeObservation).toHaveBeenCalledTimes(1);
        expect(h.store.casBaseline).toHaveBeenCalledTimes(1);
        // The member snapshot is still the rail-off one.
        expect(real.status.current()).toBeNull();
      });

      it('without the marker: gated (fails closed), no chain read', async () => {
        const env = productionEnv();
        const probe = probeRpc({ genesis: MAINNET_GENESIS });
        const real = realStatus(env, probe, null);
        const h = harness({ env, status: real.status });
        h.chain.genesis = MAINNET_GENESIS;

        await expect(h.service.tick(NOW)).resolves.toBe('gated');

        expect(real.rpcFactory).not.toHaveBeenCalled();
        expect(h.rpc.getMultipleAccounts).not.toHaveBeenCalled();
      });
    });
  });

  describe('observation (§9.3 step 1, §6.8)', () => {
    it('writes the last observation from one finalized read of the vault, its token account and the fee payer', async () => {
      const h = harness({
        vault: {
          paused: true,
          claimCount: 3n,
          totalClaimed: 4_500_000n,
          claimedToday: 1_500_000n,
        },
        vaultBalance: 95_500_000n,
        feePayerLamports: 812_345_678n,
        slot: 4_242n,
      });

      await h.service.tick(NOW);

      expect(h.rpc.getMultipleAccounts.mock.calls[0][0]).toEqual([
        VAULT,
        VAULT_ATA,
        FEE_PAYER,
      ]);
      expect(h.store.writeObservation).toHaveBeenCalledWith({
        observedAt: NOW,
        observedSlot: 4_242n,
        paused: true,
        config: {
          admin: ADMIN,
          guardian: GUARDIAN,
          claim_authority: CLAIM_AUTHORITY,
          max_per_claim: '5000000',
          max_per_day: '20000000',
        },
        currentDay: 20729n,
        claimedToday: 1_500_000n,
        claimCount: 3n,
        totalClaimed: 4_500_000n,
        vaultTokenBalanceAtomic: 95_500_000n,
        feePayerLamports: 812_345_678n,
      });
    });

    it('reads a missing fee payer account as zero lamports', async () => {
      const h = harness({ feePayerLamports: null });
      await h.service.tick(NOW);
      expect(h.store.writeObservation.mock.calls[0][0].feePayerLamports).toBe(
        0n,
      );
    });

    it.each([
      [
        'the vault account is missing',
        (a: Map<string, SolanaRawAccount>) => a.delete(VAULT),
      ],
      [
        'the vault is owned by another program',
        (a: Map<string, SolanaRawAccount>) =>
          a.set(VAULT, { ...a.get(VAULT)!, owner: TOKEN_PROGRAM }),
      ],
      [
        'the vault names another token account',
        (a: Map<string, SolanaRawAccount>) =>
          a.set(VAULT, {
            ...a.get(VAULT)!,
            data: vaultData({ vaultTokenAccount: OTHER_WALLET }),
          }),
      ],
      [
        'the token account is not the vault one',
        (a: Map<string, SolanaRawAccount>) =>
          a.set(VAULT_ATA, {
            owner: TOKEN_PROGRAM,
            executable: false,
            lamports: 1n,
            data: tokenAccountData(1n, OTHER_WALLET),
          }),
      ],
    ])('fails the tick and writes nothing when %s', async (_label, mutate) => {
      const h = harness();
      mutate(h.accounts);

      await expect(h.service.tick(NOW)).rejects.toBeInstanceOf(
        SolanaWatcherReadError,
      );
      expect(h.store.writeObservation).not.toHaveBeenCalled();
      expect(h.store.casBaseline).not.toHaveBeenCalled();
    });
  });

  /**
   * §9.3 step 3: the baseline is written once, by compare-and-set, on the
   * first tick for the vault, and only while N_paid = 0 and N_inflight = 0.
   * Without it while anything is paid or in flight, conservation cannot be
   * proven, so the watcher sets the latch.
   */
  describe('baseline', () => {
    it('on the first tick with nothing paid or in flight: writes the observed counters and config as the baseline', async () => {
      const h = harness({
        vault: { claimCount: 7n, totalClaimed: 21_000_000n },
      });

      await expect(h.service.tick(NOW)).resolves.toBe('ran');

      expect(h.store.casBaseline).toHaveBeenCalledWith({
        vault: VAULT,
        counters: { claimCount: 7n, totalClaimed: 21_000_000n },
        expected: {
          admin: ADMIN,
          guardian: GUARDIAN,
          claim_authority: CLAIM_AUTHORITY,
          max_per_claim: '5000000',
          max_per_day: '20000000',
        },
        at: NOW,
      });
      expect(h.causes()).toEqual([]);
      expect(h.store.state?.checkpoint).toEqual({
        slot: 1_000n,
        claimCount: 7n,
        totalClaimed: 21_000_000n,
        at: NOW,
      });
    });

    it('counts reserved rows as neither paid nor in flight, so they do not block the baseline', async () => {
      const h = harness();
      h.store.rows.push(await row({ state: 'reserved' }));

      await h.service.tick(NOW);
      expect(h.store.casBaseline).toHaveBeenCalledTimes(1);
      expect(h.causes()).toEqual([]);
    });

    it.each<[string, SolanaClaimState]>([
      ['a paid row', 'finalized'],
      ['a row in flight', 'submitted'],
      ['a row in review', 'needs_review'],
    ])(
      'with no baseline while there is %s: sets the latch and writes no baseline',
      async (_label, state) => {
        const h = harness();
        h.store.rows.push(await row({ state }));

        await expect(h.service.tick(NOW)).resolves.toBe('ran');

        expect(h.store.casBaseline).not.toHaveBeenCalled();
        expect(h.causes()).toEqual([
          expect.objectContaining({
            reason: 'watcher_baseline_missing',
            key: `watcher_baseline_missing:${VAULT}`,
            setBy: 'watcher',
          }),
        ]);
        expect(h.store.writeCheckpoint).not.toHaveBeenCalled();
      },
    );

    it('never rewrites an existing baseline of the same vault', async () => {
      const h = harness({
        vault: { claimCount: 2n, totalClaimed: 2_000_000n },
      });
      h.store.withBaseline();
      h.store.rows.push(
        await row({ state: 'finalized', amount: 1_000_000n }),
        await row({ state: 'finalized', amount: 1_000_000n }),
      );

      await h.service.tick(NOW);
      expect(h.store.casBaseline).not.toHaveBeenCalled();
      expect(h.causes()).toEqual([]);
    });

    it('re-baselines when the stored baseline belongs to another vault and nothing of this vault is paid or in flight', async () => {
      const h = harness({ vault: { claimCount: 1n, totalClaimed: 9n } });
      h.store.withBaseline({ vault: DEMO_VAULT });

      await h.service.tick(NOW);

      expect(h.store.casBaseline).toHaveBeenCalledWith(
        expect.objectContaining({
          vault: VAULT,
          counters: { claimCount: 1n, totalClaimed: 9n },
        }),
      );
      expect(h.causes()).toEqual([]);
    });

    it('refuses to baseline a vault that names another claim authority than the configured one', async () => {
      const h = harness({ vault: { claimAuthority: OTHER_WALLET } });

      await expect(h.service.tick(NOW)).resolves.toBe('ran');

      expect(h.store.casBaseline).not.toHaveBeenCalled();
      expect(h.store.writeCheckpoint).not.toHaveBeenCalled();
    });

    it('decides the baseline on rows read after the vault: a row that went in flight meanwhile blocks it', async () => {
      const h = harness();
      const r = await row({ state: 'reserved' });
      h.store.rows.push(r);
      const vaultRead = h.rpc.getMultipleAccounts.getMockImplementation()!;
      h.rpc.getMultipleAccounts.mockImplementationOnce(
        async (addresses, readOptions) => {
          const read = await vaultRead(addresses, readOptions);
          // The sender persisted an attempt (T4) after the vault read.
          h.store.rows[0] = { ...r, state: 'submitted' };
          return read;
        },
      );

      await h.service.tick(NOW);

      expect(h.store.casBaseline).not.toHaveBeenCalled();
      expect(h.causes().map((c) => c.reason)).toEqual([
        'watcher_baseline_missing',
      ]);
    });

    it('when the compare-and-set is lost to a concurrent tick: skips conservation this tick, no checkpoint', async () => {
      const h = harness();
      h.store.casBaseline.mockResolvedValueOnce(false);

      await expect(h.service.tick(NOW)).resolves.toBe('ran');
      expect(h.causes()).toEqual([]);
      expect(h.store.writeCheckpoint).not.toHaveBeenCalled();
    });
  });

  /**
   * §9.3 step 4, through the watcher: two paid rows of 1 USDC each and one
   * submitted row of 2 USDC against a baseline of (10 claims, 100 USDC).
   */
  describe('conservation', () => {
    async function withRows(vault: Partial<VaultState>) {
      const h = harness({ vault });
      h.store.withBaseline({
        baseline: { claimCount: 10n, totalClaimed: 100_000_000n, at: NOW },
      });
      h.store.rows.push(
        await row({ state: 'finalized', amount: 1_000_000n }),
        await row({ state: 'finalized', amount: 1_000_000n }),
        await row({ state: 'submitted', amount: 2_000_000n }),
      );
      return h;
    }

    it('holds at the upper edge (the in-flight row landed) and advances the checkpoint', async () => {
      const h = await withRows({ claimCount: 13n, totalClaimed: 104_000_000n });

      await h.service.tick(NOW);

      expect(h.causes()).toEqual([]);
      expect(h.store.writeCheckpoint).toHaveBeenCalledWith(VAULT, {
        slot: 1_000n,
        claimCount: 13n,
        totalClaimed: 104_000_000n,
        at: NOW,
      });
    });

    it('holds at the lower edge (nothing in flight landed yet)', async () => {
      const h = await withRows({ claimCount: 12n, totalClaimed: 102_000_000n });
      await h.service.tick(NOW);
      expect(h.causes()).toEqual([]);
    });

    it('one atomic unit above Σpaid + Σinflight: latch with the evidence, no checkpoint', async () => {
      const h = await withRows({ claimCount: 13n, totalClaimed: 104_000_001n });

      await h.service.tick(NOW);

      expect(h.causes()).toEqual([
        {
          reason: 'conservation_violated',
          key: 'conservation_violated:13:104000001',
          setBy: 'watcher',
          evidence: {
            vault: VAULT,
            observed_slot: '1000',
            claim_count: '13',
            total_claimed: '104000001',
            baseline_claim_count: '10',
            baseline_total_claimed: '100000000',
            n_paid_before: '2',
            sum_paid_before: '2000000',
            n_paid_after: '2',
            sum_paid_after: '2000000',
            n_inflight_after: '1',
            sum_inflight_after: '2000000',
            violated: ['amount_above_paid_and_inflight'],
          },
        },
      ]);
      expect(h.store.writeCheckpoint).not.toHaveBeenCalled();
    });

    it('one atomic unit below Σpaid: latch', async () => {
      const h = await withRows({ claimCount: 12n, totalClaimed: 101_999_999n });
      await h.service.tick(NOW);
      expect(h.causes().map((c) => c.evidence.violated)).toEqual([
        ['amount_below_paid'],
      ]);
    });

    it('one claim more than N_paid + N_inflight: latch', async () => {
      const h = await withRows({ claimCount: 14n, totalClaimed: 104_000_000n });
      await h.service.tick(NOW);
      expect(h.causes().map((c) => c.evidence.violated)).toEqual([
        ['count_above_paid_and_inflight'],
      ]);
    });

    it('one claim fewer than N_paid: latch', async () => {
      const h = await withRows({ claimCount: 11n, totalClaimed: 102_000_000n });
      await h.service.tick(NOW);
      expect(h.causes().map((c) => c.evidence.violated)).toEqual([
        ['count_below_paid'],
      ]);
    });

    /**
     * The two DB reads around the vault read. The vault is read at finalized
     * slot S; the reconciler can commit T9 for a claim that landed after S
     * before the watcher reads the rows. Σpaid read after the vault would
     * then hold a payout the counters at S do not, and the lower bound would
     * latch with no anomaly. So the lower bound uses the rows read before
     * the vault, the upper bound (and the baseline) the rows read after it:
     * a row leaves paid ∪ in-flight only once the chain proves it never
     * landed.
     */
    it('a row finalized by the reconciler between the vault read and the row read (it landed after S): no latch', async () => {
      // At S: the two paid rows landed, the submitted one not yet.
      const h = await withRows({ claimCount: 12n, totalClaimed: 102_000_000n });
      const vaultRead = h.rpc.getMultipleAccounts.getMockImplementation()!;
      h.rpc.getMultipleAccounts.mockImplementationOnce(
        async (addresses, readOptions) => {
          const read = await vaultRead(addresses, readOptions);
          h.store.rows[2] = { ...h.store.rows[2], state: 'finalized' };
          return read;
        },
      );

      await expect(h.service.tick(NOW)).resolves.toBe('ran');

      expect(h.causes()).toEqual([]);
      expect(h.store.writeCheckpoint).toHaveBeenCalledTimes(1);
    });

    it('a row returned to reserved with proof (T10) between the reads: still no latch', async () => {
      const h = await withRows({ claimCount: 12n, totalClaimed: 102_000_000n });
      const vaultRead = h.rpc.getMultipleAccounts.getMockImplementation()!;
      h.rpc.getMultipleAccounts.mockImplementationOnce(
        async (addresses, readOptions) => {
          const read = await vaultRead(addresses, readOptions);
          h.store.rows[2] = { ...h.store.rows[2], state: 'reserved' };
          return read;
        },
      );

      await h.service.tick(NOW);
      expect(h.causes()).toEqual([]);
    });

    it('a paid row the counters never show is still caught on the before-read', async () => {
      const h = await withRows({ claimCount: 12n, totalClaimed: 102_000_000n });
      h.store.rows.push(await row({ state: 'finalized', amount: 1_000_000n }));

      await h.service.tick(NOW);

      expect(h.causes().map((c) => c.evidence.violated)).toEqual([
        ['amount_below_paid', 'count_below_paid'],
      ]);
    });

    /**
     * A paid row's landed slot is a floor for the vault read: a node that
     * has not finalized that slot yet (a load-balanced RPC lagging the one
     * the reconciler used) would show counters without the payout.
     */
    it('reads the vault no older than the newest landed slot of a paid row', async () => {
      const h = harness({
        vault: { claimCount: 1n, totalClaimed: 1_000_000n },
        slot: 6_000n,
      });
      h.store.withBaseline({
        checkpoint: { slot: 1_000n, claimCount: 0n, totalClaimed: 0n, at: NOW },
      });
      h.store.rows.push(
        await row({ state: 'finalized', landedSlot: 5_000n }),
        // Not paid: its slot is no floor.
        await row({ state: 'submitted', landedSlot: 9_000n }),
      );

      await expect(h.service.tick(NOW)).resolves.toBe('ran');
      expect(h.rpc.getMultipleAccounts.mock.calls[0][1]).toEqual({
        commitment: 'finalized',
        minContextSlot: 5_000n,
      });
    });

    it('a node answering from before a paid row landed fails the tick and writes nothing', async () => {
      const h = harness({
        vault: { claimCount: 0n, totalClaimed: 0n },
        slot: 4_999n,
      });
      h.store.withBaseline();
      h.store.rows.push(await row({ state: 'finalized', landedSlot: 5_000n }));

      await expect(h.service.tick(NOW)).rejects.toBeInstanceOf(
        SolanaWatcherReadError,
      );
      expect(h.store.writeObservation).not.toHaveBeenCalled();
      expect(h.causes()).toEqual([]);
    });
  });

  /**
   * §9.3 step 1: any difference from `expected_vault_config` sets the latch
   * with `vault_config_changed`; the key carries the observed values, so a
   * persisting difference is one cause and a further change is a new one.
   */
  describe('expected vault config', () => {
    it('a changed admin sets the latch with the observed values as evidence', async () => {
      const h = harness({ vault: { admin: OTHER_WALLET } });
      h.store.withBaseline();

      await h.service.tick(NOW);

      expect(h.causes()).toEqual([
        {
          reason: 'vault_config_changed',
          key: `vault_config_changed:${OTHER_WALLET}:${GUARDIAN}:${CLAIM_AUTHORITY}:5000000:20000000`,
          setBy: 'watcher',
          evidence: {
            vault: VAULT,
            observed_slot: '1000',
            changed: ['admin'],
            admin: OTHER_WALLET,
            guardian: GUARDIAN,
            claim_authority: CLAIM_AUTHORITY,
            max_per_claim: '5000000',
            max_per_day: '20000000',
          },
        },
      ]);
      // Observation-only: the observation is still written.
      expect(h.store.writeObservation).toHaveBeenCalledTimes(1);
    });

    it('records the same key on every tick while the difference persists, and a new key for a further change', async () => {
      const h = harness({ vault: { maxPerDay: 30_000_000n } });
      h.store.withBaseline();

      await h.service.tick(NOW);
      await h.service.tick(NOW);
      h.setVault({ maxPerDay: 40_000_000n });
      await h.service.tick(NOW);

      expect(h.causes().map((c) => c.key)).toEqual([
        `vault_config_changed:${ADMIN}:${GUARDIAN}:${CLAIM_AUTHORITY}:5000000:30000000`,
        `vault_config_changed:${ADMIN}:${GUARDIAN}:${CLAIM_AUTHORITY}:5000000:30000000`,
        `vault_config_changed:${ADMIN}:${GUARDIAN}:${CLAIM_AUTHORITY}:5000000:40000000`,
      ]);
    });

    it('a pause alone is not a config change', async () => {
      const h = harness({ vault: { paused: true } });
      h.store.withBaseline();
      await h.service.tick(NOW);
      expect(h.causes()).toEqual([]);
    });
  });

  /**
   * §9.3 steps 5 and 6. A receipt is attributed to a row only at
   * `findReceiptPda(configured vault, row payout_id)` under the configured
   * program, after the §3.8 deployment binding; every outcome of the §3.8
   * check is acted on here.
   */
  describe('receipts', () => {
    async function withRow(
      state: SolanaClaimState,
      over: Parameters<typeof row>[0] = { state },
    ) {
      // Counters equal to the baseline, so conservation holds and only the
      // receipt path is under test.
      const h = harness({
        vault: { claimCount: 1n, totalClaimed: 1_000_000n },
      });
      h.store.withBaseline({
        baseline: { claimCount: 1n, totalClaimed: 1_000_000n, at: NOW },
      });
      const r = await row({ ...over, state });
      h.store.rows.push(r);
      return { h, r };
    }

    it.each<SolanaClaimState>(['reserved', 'sending', 'needs_review'])(
      'a %s row whose matching receipt exists: finalized through the hook (T12)',
      async (state) => {
        const { h, r } = await withRow(state);
        h.accounts.set(r.receiptAddress!, receiptAccount(r));
        h.chain.slot = 1_000n;

        await h.service.tick(NOW);

        expect(h.hook.finalizeFromReceipt).toHaveBeenCalledWith({
          withdrawalId: r.id,
          fromState: state,
          receiptAddress: r.receiptAddress,
          receiptSlot: 1_000n,
        });
      },
    );

    /**
     * A `reserved` row has nothing that could land (§8.1), so its receipt is
     * unexplained by any row: the counters move past Σpaid + Σinflight and
     * conservation latches, while the receipt (the member got exactly the
     * signed tuple) still finalizes the row through T12.
     */
    it('a receipt that landed for a reserved row: the conservation latch, and still T12', async () => {
      const h = harness({
        vault: { claimCount: 1n, totalClaimed: 1_000_000n },
      });
      h.store.withBaseline();
      const r = await row({ state: 'reserved' });
      h.store.rows.push(r);
      h.accounts.set(r.receiptAddress!, receiptAccount(r));

      await h.service.tick(NOW);

      expect(h.causes().map((c) => c.reason)).toEqual([
        'conservation_violated',
      ]);
      expect(h.hook.finalizeFromReceipt).toHaveBeenCalledWith(
        expect.objectContaining({ withdrawalId: r.id, fromState: 'reserved' }),
      );
    });

    it('a submitted row whose matching receipt exists: left to the reconciler (T9), no latch', async () => {
      const { h, r } = await withRow('submitted');
      h.accounts.set(r.receiptAddress!, receiptAccount(r));

      await h.service.tick(NOW);
      expect(h.hook.finalizeFromReceipt).not.toHaveBeenCalled();
      expect(h.causes()).toEqual([]);
    });

    it('reads receipts no older than the vault read (minContextSlot)', async () => {
      const { h, r } = await withRow('reserved');
      h.chain.slot = 7_777n;

      await h.service.tick(NOW);

      const receiptCall = h.rpc.getMultipleAccounts.mock.calls.find(
        ([addresses]) => addresses.includes(r.receiptAddress!),
      );
      expect(receiptCall?.[1]).toEqual({
        commitment: 'finalized',
        minContextSlot: 7_777n,
      });
    });

    it('no receipt yet: nothing happens', async () => {
      const { h } = await withRow('reserved');
      await h.service.tick(NOW);
      expect(h.hook.finalizeFromReceipt).not.toHaveBeenCalled();
      expect(h.causes()).toEqual([]);
    });

    it('a receipt for the same payout id under the demo-mint vault is not attributed', async () => {
      const { h, r } = await withRow('reserved');
      const foreign = await findReceiptPda({
        programAddress: address(PROGRAM),
        vault: address(DEMO_VAULT),
        payoutId: payoutIdFromHex(r.payoutIdHex!),
      });
      h.accounts.set(foreign.address, receiptAccount(r));

      await h.service.tick(NOW);

      expect(h.hook.finalizeFromReceipt).not.toHaveBeenCalled();
      expect(h.causes()).toEqual([]);
      const read = h.rpc.getMultipleAccounts.mock.calls.flatMap(([a]) => a);
      expect(read).not.toContain(foreign.address);
    });

    it('a row whose stored receipt address is not the derived one: latch (deployment_mismatch), its receipt is never read', async () => {
      const { h, r } = await withRow('reserved', {
        state: 'reserved',
        receiptAddress: '3abi6WfgCceNoMX3Gq5HcqhBePA6T6oNuy7ahhWUQNJR',
      });

      await h.service.tick(NOW);

      expect(h.causes()).toEqual([
        {
          reason: 'deployment_mismatch',
          key: `deployment_mismatch:${r.id}`,
          setBy: 'watcher',
          evidence: { withdrawal_id: r.id, mismatched: ['receiptAddress'] },
        },
      ]);
      const read = h.rpc.getMultipleAccounts.mock.calls.flatMap(([a]) => a);
      expect(read).not.toContain(r.receiptAddress);
      expect(h.hook.finalizeFromReceipt).not.toHaveBeenCalled();
    });

    it.each([
      [
        'another recipient (a leaked claim key front-running the payout id)',
        { recipient: OTHER_WALLET },
        ['recipient'],
      ],
      ['another amount', { amount: 999_999n }, ['amount']],
      [
        'an account the program does not own',
        { owner: TOKEN_PROGRAM },
        ['owner'],
      ],
    ])(
      'a receipt with %s: latch, CRITICAL needs-review alert with a masked member ref, never finalized',
      async (_label, over, reasons) => {
        const { h, r } = await withRow('reserved', {
          state: 'reserved',
          userId: '66f0aa11bb22cc33dd44ee55',
        });
        h.accounts.set(r.receiptAddress!, receiptAccount(r, over));

        await h.service.tick(NOW);

        expect(h.causes()).toEqual([
          {
            reason: 'receipt_mismatch',
            key: `receipt_mismatch:${r.id}`,
            setBy: 'watcher',
            evidence: {
              withdrawal_id: r.id,
              receipt_slot: '1000',
              mismatch: reasons,
            },
          },
        ]);
        expect(h.hook.finalizeFromReceipt).not.toHaveBeenCalled();
        const [alert] = h.alerts('ops.solana.payout_needs_review');
        expect(alert).toEqual({
          event: 'ops.solana.payout_needs_review',
          occurrenceId: `receipt_mismatch:${r.id}`,
          vars: {
            reason: 'receipt_mismatch',
            reference: r.id,
            userRef: 'dd44ee55'.slice(-6),
            cluster: 'devnet',
            occurredAt: NOW.toISOString(),
          },
        });
        expect(JSON.stringify(alert)).not.toMatch(BASE58_RUN);
      },
    );

    it('a released row whose receipt exists (paid after release, a double payment): latch and alert', async () => {
      const { h, r } = await withRow('released', {
        state: 'released',
        releasedAt: new Date(NOW.getTime() - 86_400_000),
      });
      h.accounts.set(r.receiptAddress!, receiptAccount(r));

      await h.service.tick(NOW);

      expect(h.causes()).toEqual([
        {
          reason: 'released_receipt_present',
          key: `released_receipt_present:${r.id}`,
          setBy: 'watcher',
          evidence: { withdrawal_id: r.id, receipt_slot: '1000' },
        },
      ]);
      expect(h.alerts('ops.solana.payout_needs_review')).toHaveLength(1);
      expect(h.hook.finalizeFromReceipt).not.toHaveBeenCalled();
    });

    it('a released row with no receipt: nothing happens; rows released more than 30 days ago are not read', async () => {
      const { h } = await withRow('released', {
        state: 'released',
        releasedAt: new Date(NOW.getTime() - 86_400_000),
      });
      await h.service.tick(NOW);
      expect(h.causes()).toEqual([]);
      expect(h.store.readReceiptRows).toHaveBeenCalledWith(
        VAULT,
        new Date(NOW.getTime() - 30 * 86_400_000),
      );
    });

    it('reads receipts in requests of at most 100 addresses', async () => {
      const h = harness();
      h.store.withBaseline();
      for (let i = 0; i < 150; i += 1) {
        h.store.rows.push(await row({ state: 'reserved' }));
      }

      await h.service.tick(NOW);

      const sizes = h.rpc.getMultipleAccounts.mock.calls
        .slice(1)
        .map(([addresses]) => addresses.length);
      expect(sizes).toEqual([100, 50]);
    });

    it('a receipt read from a node behind the vault read fails the tick', async () => {
      const { h } = await withRow('reserved');
      h.rpc.getMultipleAccounts
        .mockImplementationOnce(async (addresses) => ({
          contextSlot: 1_000n,
          accounts: addresses.map((a) => h.accounts.get(a) ?? null),
        }))
        .mockImplementationOnce(async (addresses) => ({
          contextSlot: 999n,
          accounts: addresses.map(() => null),
        }));

      await expect(h.service.tick(NOW)).rejects.toBeInstanceOf(
        SolanaWatcherReadError,
      );
      expect(h.hook.finalizeFromReceipt).not.toHaveBeenCalled();
    });

    it('when the finalize hook throws: the other checks still run, then the tick fails', async () => {
      const h = harness({ vaultBalance: 1n });
      h.store.withBaseline();
      const a = await row({ state: 'reserved' });
      const b = await row({ state: 'needs_review' });
      h.store.rows.push(a, b);
      h.accounts.set(a.receiptAddress!, receiptAccount(a));
      h.accounts.set(b.receiptAddress!, receiptAccount(b));
      h.setVault({ claimCount: 2n, totalClaimed: 2_000_000n });
      h.hook.finalizeFromReceipt.mockRejectedValueOnce(new Error('tx aborted'));

      await expect(h.service.tick(NOW)).rejects.toThrow(
        'solana_watcher_tick_incomplete',
      );
      expect(h.hook.finalizeFromReceipt).toHaveBeenCalledTimes(2);
      expect(h.alerts('ops.solana.vault_low')).toHaveLength(1);
    });
  });

  /**
   * The §6.8 checkpoint: the last observation whose conservation check
   * passed. The next read asks for at least its slot, so the watcher catches
   * up after a gap from where it left off, and never compares a lagging
   * node's older view.
   */
  describe('checkpoint', () => {
    it('resumes after a gap: reads from the checkpoint slot, proves the claims that landed meanwhile, advances', async () => {
      const h = harness({
        vault: { claimCount: 7n, totalClaimed: 7_000_000n },
        slot: 9_000n,
      });
      h.store.withBaseline({
        baseline: { claimCount: 4n, totalClaimed: 4_000_000n, at: NOW },
        checkpoint: {
          slot: 1_000n,
          claimCount: 4n,
          totalClaimed: 4_000_000n,
          at: new Date(NOW.getTime() - 3_600_000),
        },
      });
      h.store.rows.push(
        await row({ state: 'finalized' }),
        await row({ state: 'finalized' }),
        await row({ state: 'submitted' }),
      );

      await expect(h.service.tick(NOW)).resolves.toBe('ran');

      expect(h.rpc.getMultipleAccounts.mock.calls[0][1]).toEqual({
        commitment: 'finalized',
        minContextSlot: 1_000n,
      });
      expect(h.causes()).toEqual([]);
      expect(h.store.state?.checkpoint).toEqual({
        slot: 9_000n,
        claimCount: 7n,
        totalClaimed: 7_000_000n,
        at: NOW,
      });
    });

    it('a node answering from before the checkpoint fails the tick and writes nothing', async () => {
      const h = harness({ slot: 999n });
      h.store.withBaseline({
        checkpoint: { slot: 1_000n, claimCount: 0n, totalClaimed: 0n, at: NOW },
      });

      await expect(h.service.tick(NOW)).rejects.toBeInstanceOf(
        SolanaWatcherReadError,
      );
      expect(h.store.writeObservation).not.toHaveBeenCalled();
      expect(h.store.writeCheckpoint).not.toHaveBeenCalled();
    });

    it('counters that went backwards since the checkpoint: latch, checkpoint kept', async () => {
      const h = harness({
        vault: { claimCount: 5n, totalClaimed: 5_000_000n },
        slot: 2_000n,
      });
      h.store.withBaseline({
        baseline: { claimCount: 0n, totalClaimed: 0n, at: NOW },
        checkpoint: {
          slot: 1_000n,
          claimCount: 6n,
          totalClaimed: 6_000_000n,
          at: NOW,
        },
      });
      for (let i = 0; i < 5; i += 1) {
        h.store.rows.push(await row({ state: 'finalized' }));
      }

      await h.service.tick(NOW);

      expect(h.causes()).toEqual([
        expect.objectContaining({
          reason: 'vault_counters_regressed',
          key: 'vault_counters_regressed:5:5000000',
        }),
      ]);
      expect(h.store.writeCheckpoint).not.toHaveBeenCalled();
    });

    it('ignores a checkpoint that belongs to another vault', async () => {
      const h = harness();
      h.store.withBaseline({
        vault: DEMO_VAULT,
        checkpoint: { slot: 5_000n, claimCount: 0n, totalClaimed: 0n, at: NOW },
      });

      await h.service.tick(NOW);
      expect(h.rpc.getMultipleAccounts.mock.calls[0][1]).toEqual({
        commitment: 'finalized',
      });
    });
  });

  /** §9.3 step 7: balance alerts, no wallet address in them (PDPA, §9.3). */
  describe('balance alerts', () => {
    it('vault token balance below SOLANA_WITHDRAW_VAULT_LOW_ATOMIC: ops.solana.vault_low, once a day', async () => {
      const h = harness({ vaultBalance: 9_999_999n });

      await h.service.tick(NOW);

      expect(h.alerts('ops.solana.vault_low')).toEqual([
        {
          event: 'ops.solana.vault_low',
          occurrenceId: 'vault_low:devnet:2026-10-03',
          vars: {
            amount: '9.999999',
            currency: 'USDC',
            threshold: '10 USDC',
            cluster: 'devnet',
            occurredAt: NOW.toISOString(),
          },
        },
      ]);
    });

    it('a balance exactly at the limit raises nothing', async () => {
      const h = harness({
        vaultBalance: 10_000_000n,
        feePayerLamports: 50_000_000n,
      });
      await h.service.tick(NOW);
      expect(h.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it('fee payer below SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS: ops.solana.fee_payer_low with SOL figures', async () => {
      const h = harness({ feePayerLamports: 49_999_999n });

      await h.service.tick(NOW);

      const alerts = h.alerts('ops.solana.fee_payer_low');
      expect(alerts).toEqual([
        {
          event: 'ops.solana.fee_payer_low',
          occurrenceId: 'fee_payer_low:devnet:2026-10-03',
          vars: {
            amount: '0.049999999',
            currency: 'SOL',
            threshold: '0.05 SOL',
            cluster: 'devnet',
            occurredAt: NOW.toISOString(),
          },
        },
      ]);
      expect(JSON.stringify(alerts)).not.toMatch(BASE58_RUN);
    });
  });

  describe('failures', () => {
    it('a latch write that fails does not skip the remaining checks, and fails the tick at the end', async () => {
      const h = harness({ vault: { admin: OTHER_WALLET }, vaultBalance: 1n });
      h.store.withBaseline();
      h.latch.recordCause.mockRejectedValueOnce(new Error('contended'));

      await expect(h.service.tick(NOW)).rejects.toThrow(
        'solana_watcher_tick_incomplete',
      );
      expect(h.alerts('ops.solana.vault_low')).toHaveLength(1);
    });

    it('an RPC failure on the vault read fails the tick and writes nothing', async () => {
      const h = harness();
      h.rpc.getMultipleAccounts.mockRejectedValueOnce(new Error('timeout'));

      await expect(h.service.tick(NOW)).rejects.toThrow('timeout');
      expect(h.store.writeObservation).not.toHaveBeenCalled();
    });

    it('builds one RPC client and reuses it across ticks', async () => {
      const h = harness();
      await h.service.tick(NOW);
      await h.service.tick(NOW);
      expect(h.rpcFactory).toHaveBeenCalledTimes(1);
      expect(h.rpcFactory).toHaveBeenCalledWith(
        'https://rpc.example.invalid/key-abc123',
      );
    });
  });
});
