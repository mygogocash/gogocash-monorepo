import {
  loadSolanaRailConfig,
  type SolanaRailConfig,
} from './solana-rail-config';
import { SolanaLoopGate, type SolanaLoopGateReason } from './solana-loop-gate';
import {
  FakeSolanaChain,
  MINT,
  PROGRAM,
  railFixture,
  type RailFixture,
} from './testing/solana-rail-fakes';

const RPC_URL = 'https://rpc.example.invalid/v1/key-abc123';
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

let fixture: RailFixture;
beforeAll(async () => {
  fixture = await railFixture();
});

interface Setup {
  /** Env overrides on top of a rail that is on; `undefined` removes a key. */
  readonly env?: Record<string, string | undefined>;
  readonly config?: Partial<SolanaRailConfig>;
  readonly attestationOk?: boolean;
  readonly incomplete?: readonly string[];
  /** How old the A1 snapshot is, in ms. */
  readonly ageMs?: number;
  readonly halted?: boolean;
  readonly watcherBaseline?: boolean;
  readonly watcherFresh?: boolean;
  readonly genesis?: string;
  readonly genesisFails?: boolean;
}

function railConfig(overrides: Partial<SolanaRailConfig>): SolanaRailConfig {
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
    ...overrides,
  };
}

function setup(options: Setup = {}) {
  const events: string[] = [];
  const chain = new FakeSolanaChain(events);
  if (options.genesis) chain.genesis = options.genesis;
  if (options.genesisFails) chain.failing.add('getGenesisHash');
  const env: Record<string, string> = {
    SOLANA_WITHDRAW_ENABLED: 'true',
    SOLANA_RPC_URL: RPC_URL,
  };
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const config = railConfig(options.config ?? {});
  const snapshot = async () => ({
    checkedAt: Date.now() - (options.ageMs ?? 0),
    config,
    attestation:
      options.attestationOk === false
        ? {
            ok: false,
            environment: 'preview',
            reason: 'deployment_identity_missing',
          }
        : { ok: true, environment: 'preview', reason: null },
    incomplete: options.incomplete ?? [],
  });
  const status = {
    ensureFresh: jest.fn(snapshot),
    ensureFreshForObservation: jest.fn(snapshot),
  };
  const latch = { isHalted: jest.fn(async () => options.halted ?? false) };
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
  return { gate, status, latch, watcher, rpcFactory, events };
}

const NOW = new Date('2026-10-03T03:00:00.000Z');

/** Snapshot refusals both loops share (A1 attestation and completeness). */
const SNAPSHOT_REFUSALS: [string, Setup, SolanaLoopGateReason][] = [
  [
    'an environment attestation that is not ok',
    { attestationOk: false },
    'env_guard_blocked',
  ],
  [
    'an incomplete config',
    { incomplete: ['SOLANA_WITHDRAW_VAULT'] },
    'config_incomplete',
  ],
  ['a snapshot older than 120 s', { ageMs: 120_001 }, 'config_incomplete'],
  ['no cluster', { config: { cluster: null } }, 'config_incomplete'],
  ['no program id', { config: { programId: null } }, 'config_incomplete'],
  ['no USDC mint', { config: { usdcMint: null } }, 'config_incomplete'],
  ['no vault', { config: { vault: null } }, 'config_incomplete'],
  ['a genesis mismatch', { genesis: MAINNET_GENESIS }, 'genesis_mismatch'],
  [
    'an RPC failure on the genesis read',
    { genesisFails: true },
    'rpc_unavailable',
  ],
];

describe('SolanaLoopGate (contract v0 §9 table)', () => {
  describe('sender()', () => {
    it.each<[string, Setup, SolanaLoopGateReason]>([
      [
        'SOLANA_WITHDRAW_ENABLED unset',
        { env: { SOLANA_WITHDRAW_ENABLED: undefined } },
        'rail_disabled',
      ],
      [
        'the sender brake',
        { env: { SOLANA_WITHDRAW_SENDER_ENABLED: 'false' } },
        'sender_braked',
      ],
      [
        'the settlement switch',
        { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
        'settlements_paused',
      ],
      [
        'the master withdrawals switch',
        { env: { WITHDRAWALS_ENABLED: 'false' } },
        'settlements_paused',
      ],
      [
        'not the cron owner',
        { config: { cronOwner: false } },
        'not_cron_owner',
      ],
      ['signer=absent', { config: { signer: 'absent' } }, 'signer_not_present'],
      [
        'signer=mismatch',
        { config: { signer: 'mismatch' } },
        'signer_not_present',
      ],
      ...SNAPSHOT_REFUSALS,
      ['a set halt latch', { halted: true }, 'halted'],
      [
        'no watcher baseline',
        { watcherBaseline: false },
        'watcher_baseline_missing',
      ],
      ['a stale watcher heartbeat', { watcherFresh: false }, 'watcher_stale'],
    ])('given %s > then closed with %s', async (_label, options, reason) => {
      const { gate } = setup(options);

      await expect(gate.sender(NOW)).resolves.toEqual({ open: false, reason });
    });

    it.each<[string, Setup]>([
      [
        'SOLANA_WITHDRAW_ENABLED unset',
        { env: { SOLANA_WITHDRAW_ENABLED: undefined } },
      ],
      [
        'the sender brake',
        { env: { SOLANA_WITHDRAW_SENDER_ENABLED: 'false' } },
      ],
      [
        'the settlement switch',
        { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
      ],
    ])(
      'given %s > then closed before any database read or RPC',
      async (_label, options) => {
        const { gate, status, latch, rpcFactory } = setup(options);

        await gate.sender(NOW);

        expect(status.ensureFresh).not.toHaveBeenCalled();
        expect(latch.isHalted).not.toHaveBeenCalled();
        expect(rpcFactory).not.toHaveBeenCalled();
      },
    );

    it.each<[string, Setup]>([
      ['not the cron owner', { config: { cronOwner: false } }],
      ['an environment attestation that is not ok', { attestationOk: false }],
      ['a snapshot older than 120 s', { ageMs: 120_001 }],
    ])(
      'given %s > then closed before the latch, the watcher or the chain',
      async (_label, options) => {
        const { gate, latch, watcher, rpcFactory } = setup(options);

        await gate.sender(NOW);

        expect(latch.isHalted).not.toHaveBeenCalled();
        expect(watcher.watcherBaselineExists).not.toHaveBeenCalled();
        expect(rpcFactory).not.toHaveBeenCalled();
      },
    );

    it('given every gate open > then open with the running deployment of §3.8 step 1', async () => {
      const { gate, watcher, events } = setup();

      const result = await gate.sender(NOW);

      expect(result.open).toBe(true);
      if (result.open) {
        expect(result.context.cluster).toBe('devnet');
        expect(result.context.running).toEqual(fixture.running);
      }
      expect(watcher.isWatcherHeartbeatFresh).toHaveBeenCalledWith(NOW);
      expect(events).toEqual(['rpc:getGenesisHash']);
    });
  });

  describe('reconciler()', () => {
    it.each<[string, Setup, SolanaLoopGateReason]>([
      [
        'its brake',
        { env: { SOLANA_WITHDRAW_RECONCILER_ENABLED: 'false' } },
        'reconciler_braked',
      ],
      ...SNAPSHOT_REFUSALS,
    ])('given %s > then closed with %s', async (_label, options, reason) => {
      const { gate } = setup(options);

      await expect(gate.reconciler()).resolves.toEqual({ open: false, reason });
    });

    it('given its brake > then closed before any database read or RPC', async () => {
      const { gate, status, rpcFactory } = setup({
        env: { SOLANA_WITHDRAW_RECONCILER_ENABLED: 'false' },
      });

      await gate.reconciler();

      expect(status.ensureFreshForObservation).not.toHaveBeenCalled();
      expect(rpcFactory).not.toHaveBeenCalled();
    });

    it('stays open with the rail braked and halted: a receipt is a fact (§7.5)', async () => {
      const { gate, status, latch, watcher } = setup({
        env: {
          SOLANA_WITHDRAW_ENABLED: undefined,
          SOLANA_WITHDRAW_SENDER_ENABLED: 'false',
          WITHDRAWAL_SETTLEMENTS_ENABLED: 'false',
          WITHDRAWALS_ENABLED: 'false',
        },
        config: { cronOwner: false, signer: 'absent' },
        halted: true,
        watcherBaseline: false,
        watcherFresh: false,
      });

      await expect(gate.reconciler()).resolves.toMatchObject({ open: true });

      // The observation snapshot, never the master-switch-gated one.
      expect(status.ensureFreshForObservation).toHaveBeenCalled();
      expect(status.ensureFresh).not.toHaveBeenCalled();
      expect(latch.isHalted).not.toHaveBeenCalled();
      expect(watcher.watcherBaselineExists).not.toHaveBeenCalled();
    });
  });

  describe('senderSwitchesOpen()', () => {
    it.each<[string, Record<string, string | undefined>, boolean]>([
      ['every switch on', {}, true],
      [
        'SOLANA_WITHDRAW_ENABLED unset',
        { SOLANA_WITHDRAW_ENABLED: undefined },
        false,
      ],
      ['the sender brake', { SOLANA_WITHDRAW_SENDER_ENABLED: 'false' }, false],
      [
        'the settlement switch',
        { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' },
        false,
      ],
      [
        'the master withdrawals switch',
        { WITHDRAWALS_ENABLED: 'false' },
        false,
      ],
    ])('given %s > then %s, with no I/O', (_label, env, open) => {
      const { gate, status, latch, rpcFactory } = setup({ env });

      expect(gate.senderSwitchesOpen()).toBe(open);

      expect(status.ensureFresh).not.toHaveBeenCalled();
      expect(latch.isHalted).not.toHaveBeenCalled();
      expect(rpcFactory).not.toHaveBeenCalled();
    });
  });
});
