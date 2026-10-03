import type { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';

import type { SolanaRailStatusService } from './solana-rail-status.service';
import { SolanaWatcherReadinessService } from './solana-watcher-readiness';
import {
  SolanaWatcherStore,
  type SolanaWatcherState,
} from './solana-watcher-store';

const VAULT = '4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG';
const OTHER_VAULT = '2eDusayXKM6xkoo86HM2iYjVuJtizTwAL9qvrFpZTinb';

const state = (over: Partial<SolanaWatcherState> = {}): SolanaWatcherState => ({
  vault: VAULT,
  baseline: { claimCount: 0n, totalClaimed: 0n, at: new Date() },
  expectedVaultConfig: {
    admin: VAULT,
    guardian: VAULT,
    claim_authority: VAULT,
    max_per_claim: '5000000',
    max_per_day: '20000000',
  },
  checkpoint: null,
  ...over,
});

function build(options: {
  read?: () => Promise<SolanaWatcherState | null>;
  vault?: string | null;
  snapshot?: boolean;
  fresh?: boolean;
}) {
  const store = { readState: jest.fn(options.read ?? (async () => state())) };
  const heartbeat = {
    isWatcherFresh: jest.fn(async () => options.fresh ?? true),
  };
  const status = {
    current: jest.fn(() =>
      options.snapshot === false
        ? null
        : {
            config: {
              vault: options.vault === undefined ? VAULT : options.vault,
            },
          },
    ),
  };
  const readiness = new SolanaWatcherReadinessService(
    store as unknown as SolanaWatcherStore,
    heartbeat as unknown as SolanaFlowHeartbeatService,
    status as unknown as SolanaRailStatusService,
  );
  return { readiness, store, heartbeat };
}

/**
 * Contract v0 §9.1 / D-W6: the sender holds until the watcher baseline exists
 * and the `solana_watcher` heartbeat is at most 300 s old. These are the two
 * reads the sender (A5) makes, through `SolanaWatcherReadiness`. Both fail
 * closed: anything they cannot prove reads as "hold".
 */
describe('SolanaWatcherReadinessService', () => {
  describe('watcherBaselineExists', () => {
    it('is true when the baseline exists for the configured vault', async () => {
      await expect(build({}).readiness.watcherBaselineExists()).resolves.toBe(
        true,
      );
    });

    it('is false before the first baseline', async () => {
      const { readiness } = build({
        read: async () => state({ baseline: null, expectedVaultConfig: null }),
      });
      await expect(readiness.watcherBaselineExists()).resolves.toBe(false);
    });

    it('is false with no watcher document at all', async () => {
      const { readiness } = build({ read: async () => null });
      await expect(readiness.watcherBaselineExists()).resolves.toBe(false);
    });

    it('is false when the baseline belongs to another vault', async () => {
      const { readiness } = build({
        read: async () => state({ vault: OTHER_VAULT }),
      });
      await expect(readiness.watcherBaselineExists()).resolves.toBe(false);
    });

    it('is false when no vault is configured or the rail status has not run', async () => {
      await expect(
        build({ vault: null }).readiness.watcherBaselineExists(),
      ).resolves.toBe(false);
      const { readiness, store } = build({ snapshot: false });
      await expect(readiness.watcherBaselineExists()).resolves.toBe(false);
      expect(store.readState).not.toHaveBeenCalled();
    });

    it('fails closed when the document cannot be read or is corrupt', async () => {
      const { readiness } = build({
        read: async () => {
          throw new Error('connection reset');
        },
      });
      await expect(readiness.watcherBaselineExists()).resolves.toBe(false);
    });

    // #2989: the counters the sender's gate relies on must be exact u64
    // decimals; the real store refuses anything else, and that reads as
    // "hold".
    it.each([
      ['a malformed counter', { baseline_claim_count: '-1' }],
      ['a counter above u64', { baseline_claim_count: '18446744073709551616' }],
    ])('with the real store, %s reads as no baseline', async (_label, bad) => {
      const doc = {
        _id: 'watcher',
        vault: VAULT,
        baseline_claim_count: '0',
        baseline_total_claimed: '0',
        baseline_at: new Date(),
        expected_vault_config: state().expectedVaultConfig,
        ...bad,
      };
      const railState = {
        findOne: jest.fn(() => ({
          lean: () => ({ exec: async () => doc }),
        })),
      };
      const store = new SolanaWatcherStore(railState as never, {} as never);
      const { readiness } = build({ read: () => store.readState() });
      await expect(readiness.watcherBaselineExists()).resolves.toBe(false);
      expect(railState.findOne).toHaveBeenCalledWith(
        { _id: 'watcher' },
        expect.any(Object),
      );
    });
  });

  describe('isWatcherHeartbeatFresh', () => {
    it('delegates to the 300 s watcher heartbeat reader', async () => {
      const now = new Date('2026-10-03T00:00:00.000Z');
      const fresh = build({ fresh: true });
      await expect(fresh.readiness.isWatcherHeartbeatFresh(now)).resolves.toBe(
        true,
      );
      expect(fresh.heartbeat.isWatcherFresh).toHaveBeenCalledWith(now);

      const stale = build({ fresh: false });
      await expect(stale.readiness.isWatcherHeartbeatFresh(now)).resolves.toBe(
        false,
      );
    });
  });
});
