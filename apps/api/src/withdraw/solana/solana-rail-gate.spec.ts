import type { SolanaEnvAttestation } from './solana-env-attestation';
import type { SolanaHaltLatchService } from './solana-halt-latch.service';
import { SolanaRailGate } from './solana-rail-gate';
import {
  SOLANA_RAIL_RECHECK_MS,
  type SolanaRailSnapshot,
  type SolanaRailStatusService,
} from './solana-rail-status.service';

const ATTESTED: SolanaEnvAttestation = {
  ok: true,
  environment: 'preview',
  reason: null,
};

function snapshot(
  overrides: Partial<
    Pick<SolanaRailSnapshot, 'checkedAt' | 'attestation' | 'incomplete'>
  > = {},
): SolanaRailSnapshot {
  return {
    checkedAt: Date.now(),
    config: {} as SolanaRailSnapshot['config'],
    attestation: ATTESTED,
    incomplete: [],
    ...overrides,
  };
}

function gate(
  env: NodeJS.ProcessEnv,
  options: { snapshot?: SolanaRailSnapshot | null; halted?: boolean } = {},
) {
  const status = {
    current: jest.fn(() =>
      options.snapshot === undefined ? snapshot() : options.snapshot,
    ),
  };
  const latch = { isHalted: jest.fn(async () => options.halted ?? false) };
  return {
    gate: new SolanaRailGate(
      status as unknown as SolanaRailStatusService,
      latch as unknown as SolanaHaltLatchService,
      env,
    ),
    status,
    latch,
  };
}

const ON = { SOLANA_WITHDRAW_ENABLED: 'true' };

describe('SolanaRailGate.unavailableReason (contract §7.1)', () => {
  it('given everything open > then the rail is available (null)', async () => {
    await expect(gate(ON).gate.unavailableReason()).resolves.toBeNull();
  });

  describe('disabled', () => {
    it.each([[undefined], [''], ['TRUE'], ['1']])(
      'given SOLANA_WITHDRAW_ENABLED=%j > then disabled, before reading the latch',
      async (raw) => {
        const h = gate({ SOLANA_WITHDRAW_ENABLED: raw }, { halted: true });
        await expect(h.gate.unavailableReason()).resolves.toBe('disabled');
        expect(h.latch.isHalted).not.toHaveBeenCalled();
      },
    );

    it.each([
      'environment_not_allowed',
      'cluster_not_allowed',
      'local_devnet_not_opted_in',
      'mongo_not_loopback',
      'pilot_not_approved',
    ] as const)(
      'given attestation blocked by %s > then disabled, even when also halted',
      async (reason) => {
        const h = gate(ON, {
          halted: true,
          snapshot: snapshot({
            attestation: { ok: false, environment: 'other', reason },
            incomplete: ['environment_attestation'],
          }),
        });
        await expect(h.gate.unavailableReason()).resolves.toBe('disabled');
      },
    );
  });

  describe('paused', () => {
    it.each([
      [{ SOLANA_WITHDRAW_REQUESTS_ENABLED: 'false' }],
      [{ WITHDRAWALS_ENABLED: 'false' }],
      [{ WITHDRAWAL_REQUESTS_ENABLED: 'false' }],
    ])('given %j > then paused, ahead of maintenance', async (brake) => {
      const h = gate(
        { ...ON, ...brake },
        { snapshot: snapshot({ incomplete: ['SOLANA_RPC_URL'] }) },
      );
      await expect(h.gate.unavailableReason()).resolves.toBe('paused');
    });

    it('given a halted (or unreadable) latch > then paused, ahead of maintenance', async () => {
      const h = gate(ON, {
        halted: true,
        snapshot: snapshot({ incomplete: ['program_not_executable'] }),
      });
      await expect(h.gate.unavailableReason()).resolves.toBe('paused');
    });

    it('given only the reconciler or sender brake > then intake is not paused by it', async () => {
      const h = gate({
        ...ON,
        SOLANA_WITHDRAW_RECONCILER_ENABLED: 'false',
        SOLANA_WITHDRAW_SENDER_ENABLED: 'false',
      });
      await expect(h.gate.unavailableReason()).resolves.toBeNull();
    });
  });

  describe('maintenance', () => {
    it('given an incomplete config > then maintenance', async () => {
      const h = gate(ON, {
        snapshot: snapshot({ incomplete: ['program_not_executable'] }),
      });
      await expect(h.gate.unavailableReason()).resolves.toBe('maintenance');
    });

    it.each([
      'deployment_identity_missing',
      'deployment_identity_mismatch',
    ] as const)(
      'given the production marker check failed (%s) > then maintenance, not disabled',
      async (reason) => {
        const h = gate(ON, {
          snapshot: snapshot({
            attestation: { ok: false, environment: 'production', reason },
            incomplete: ['environment_attestation'],
          }),
        });
        await expect(h.gate.unavailableReason()).resolves.toBe('maintenance');
      },
    );

    it('given no check has completed yet > then maintenance (fail closed)', async () => {
      const h = gate(ON, { snapshot: null });
      await expect(h.gate.unavailableReason()).resolves.toBe('maintenance');
    });

    describe('given the last complete check is older than two recheck periods (a stalled check)', () => {
      const NOW = 10_000_000;
      const MAX_AGE = 2 * SOLANA_RAIL_RECHECK_MS;

      beforeEach(() => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW);
      });

      afterEach(() => {
        jest.restoreAllMocks();
      });

      it('> then maintenance, not available', async () => {
        const h = gate(ON, {
          snapshot: snapshot({ checkedAt: NOW - MAX_AGE - 1 }),
        });
        await expect(h.gate.unavailableReason()).resolves.toBe('maintenance');
      });

      it('> then a snapshot exactly at the bound is still trusted', async () => {
        const h = gate(ON, {
          snapshot: snapshot({ checkedAt: NOW - MAX_AGE }),
        });
        await expect(h.gate.unavailableReason()).resolves.toBeNull();
      });

      it('> then a pause still wins over the stale snapshot (precedence)', async () => {
        const h = gate(ON, {
          halted: true,
          snapshot: snapshot({ checkedAt: 0 }),
        });
        await expect(h.gate.unavailableReason()).resolves.toBe('paused');
      });
    });
  });
});
