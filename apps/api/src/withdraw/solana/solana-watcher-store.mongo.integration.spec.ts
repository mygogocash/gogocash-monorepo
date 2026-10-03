import { randomUUID } from 'node:crypto';

import mongoose, { Connection, Model, Types } from 'mongoose';

import { Withdraw, WithdrawSchema } from '../schemas/withdraw.schema';
import {
  SolanaRailState,
  SolanaRailStateSchema,
} from './schemas/solana-rail-state.schema';
import { SolanaChallengeChainReader } from './solana-challenge-chain';
import {
  SolanaWatcherDataError,
  SolanaWatcherStore,
  type SolanaWatcherObservation,
} from './solana-watcher-store';
import type { SolanaVaultConfigValues } from './solana-watcher-checks';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const VAULT = '4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG';
const DEMO_VAULT = '2eDusayXKM6xkoo86HM2iYjVuJtizTwAL9qvrFpZTinb';
const CONFIG: SolanaVaultConfigValues = {
  admin: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
  guardian: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  claim_authority: 'CgjjwVZpirGFVos8ugDeYXLVCbnbikEhTM2JUsD58wQZ',
  max_per_claim: '5000000',
  max_per_day: '20000000',
};
const AT = new Date('2026-10-03T00:00:00.000Z');

const observation = (
  over: Partial<SolanaWatcherObservation> = {},
): SolanaWatcherObservation => ({
  observedAt: AT,
  observedSlot: 412_000_000n,
  paused: false,
  config: CONFIG,
  currentDay: 20729n,
  claimedToday: 0n,
  claimCount: 4n,
  totalClaimed: 9_000_000n,
  vaultTokenBalanceAtomic: 100_000_000n,
  feePayerLamports: 50_000_000n,
  ...over,
});

/**
 * #2990 (A6) — the watcher document and the row reads against a real
 * MongoDB. The baseline is the one value conservation is measured from, so
 * its write-once compare-and-set has to hold under a real race, not only
 * under mocks: exactly one tick may win, a written baseline is never moved
 * for the same vault, and the observation written every tick never touches
 * it.
 */
describeWithMongo('Solana watcher store real-Mongo contract', () => {
  let connection: Connection;
  let railState: Model<SolanaRailState>;
  let withdraws: Model<Withdraw>;
  let store: SolanaWatcherStore;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_solana_watcher_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    railState = connection.model<SolanaRailState>(
      SolanaRailState.name,
      SolanaRailStateSchema,
    );
    withdraws = connection.model<Withdraw>(Withdraw.name, WithdrawSchema);
    await railState.init();
    store = new SolanaWatcherStore(railState, withdraws);
  });

  beforeEach(async () => {
    await railState.deleteMany({});
    await withdraws.collection.deleteMany({});
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describe('baseline compare-and-set (§9.3 step 3)', () => {
    it('lets exactly one of many concurrent first ticks write the baseline', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          store.casBaseline({
            vault: VAULT,
            counters: { claimCount: BigInt(i), totalClaimed: BigInt(i * 10) },
            expected: CONFIG,
            at: AT,
          }),
        ),
      );

      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = results.indexOf(true);
      const state = await store.readState();
      expect(state?.vault).toBe(VAULT);
      expect(state?.baseline).toEqual({
        claimCount: BigInt(winner),
        totalClaimed: BigInt(winner * 10),
        at: AT,
      });
      expect(state?.expectedVaultConfig).toEqual(CONFIG);
    });

    it('writes onto a document that so far holds only observations, keeping them', async () => {
      await store.writeObservation(observation());

      await expect(
        store.casBaseline({
          vault: VAULT,
          counters: { claimCount: 4n, totalClaimed: 9_000_000n },
          expected: CONFIG,
          at: AT,
        }),
      ).resolves.toBe(true);

      const raw = await railState.findById('watcher').lean();
      expect(raw?.observed_slot).toBe('412000000');
      expect(raw?.baseline_total_claimed).toBe('9000000');
      expect(raw?.baseline_claim_count).toBe('4');
    });

    it('never moves a written baseline for the same vault', async () => {
      await store.casBaseline({
        vault: VAULT,
        counters: { claimCount: 4n, totalClaimed: 9_000_000n },
        expected: CONFIG,
        at: AT,
      });

      await expect(
        store.casBaseline({
          vault: VAULT,
          counters: { claimCount: 0n, totalClaimed: 0n },
          expected: { ...CONFIG, max_per_day: '1' },
          at: new Date(),
        }),
      ).resolves.toBe(false);

      const state = await store.readState();
      expect(state?.baseline?.totalClaimed).toBe(9_000_000n);
      expect(state?.expectedVaultConfig?.max_per_day).toBe('20000000');
    });

    it('replaces the baseline of another vault and drops that vault checkpoint', async () => {
      await store.casBaseline({
        vault: DEMO_VAULT,
        counters: { claimCount: 1n, totalClaimed: 1n },
        expected: CONFIG,
        at: AT,
      });
      await store.writeCheckpoint(DEMO_VAULT, {
        slot: 5n,
        claimCount: 1n,
        totalClaimed: 1n,
        at: AT,
      });

      await expect(
        store.casBaseline({
          vault: VAULT,
          counters: { claimCount: 4n, totalClaimed: 9_000_000n },
          expected: CONFIG,
          at: AT,
        }),
      ).resolves.toBe(true);

      const state = await store.readState();
      expect(state?.vault).toBe(VAULT);
      expect(state?.baseline?.claimCount).toBe(4n);
      expect(state?.checkpoint).toBeNull();
    });

    it('keeps the baseline through every later observation write', async () => {
      await store.casBaseline({
        vault: VAULT,
        counters: { claimCount: 4n, totalClaimed: 9_000_000n },
        expected: CONFIG,
        at: AT,
      });
      await store.writeObservation(
        observation({ claimCount: 9n, totalClaimed: 2n ** 63n }),
      );

      const state = await store.readState();
      expect(state?.baseline?.totalClaimed).toBe(9_000_000n);
      const raw = await railState.findById('watcher').lean();
      expect(raw?.total_claimed).toBe('9223372036854775808');
      expect(raw?.claim_authority).toBe(CONFIG.claim_authority);
    });
  });

  /**
   * #2990 → #2988: `GET config` reads the watcher's last observation through
   * the challenge reader (§7.1, D-R23) instead of the chain. Same document,
   * same field names and formats, end to end.
   */
  describe('observation read back by GET config', () => {
    it('reads what the watcher wrote: observed_at, paused and the on-chain max per claim', async () => {
      const reader = new SolanaChallengeChainReader(
        jest.fn() as never,
        {},
        railState,
      );
      await expect(reader.readWatcherObservation()).resolves.toEqual({
        observedAt: null,
        paused: null,
        maxPerClaimAtomic: null,
      });

      await store.writeObservation(observation({ paused: true }));

      await expect(reader.readWatcherObservation()).resolves.toEqual({
        observedAt: AT,
        paused: true,
        maxPerClaimAtomic: 5_000_000n,
      });
    });
  });

  describe('checkpoint', () => {
    it('is written only onto the document of the same vault', async () => {
      await store.casBaseline({
        vault: VAULT,
        counters: { claimCount: 4n, totalClaimed: 9_000_000n },
        expected: CONFIG,
        at: AT,
      });

      await store.writeCheckpoint(DEMO_VAULT, {
        slot: 9n,
        claimCount: 9n,
        totalClaimed: 9n,
        at: AT,
      });
      expect((await store.readState())?.checkpoint).toBeNull();

      await store.writeCheckpoint(VAULT, {
        slot: 412_000_123n,
        claimCount: 5n,
        totalClaimed: 10_000_000n,
        at: AT,
      });
      expect((await store.readState())?.checkpoint).toEqual({
        slot: 412_000_123n,
        claimCount: 5n,
        totalClaimed: 10_000_000n,
        at: AT,
      });
    });
  });

  it('refuses to read a half-written baseline rather than trusting part of it', async () => {
    await railState.collection.insertOne({
      _id: 'watcher',
      vault: VAULT,
      baseline_total_claimed: '9000000',
    } as never);

    await expect(store.readState()).rejects.toBeInstanceOf(
      SolanaWatcherDataError,
    );
  });

  describe('row reads (§9.3 steps 2, 5 and 6)', () => {
    const row = (over: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(),
      method: 'solana_usdc',
      withdraw_mode: 'solana_claim',
      solana_vault: VAULT,
      solana_amount_atomic: '1000000',
      ...over,
    });

    it('sums paid and in-flight rows of the configured vault only, exactly as bigint', async () => {
      await withdraws.collection.insertMany([
        row({
          solana_claim_state: 'finalized',
          solana_amount_atomic: '9007199254740993',
          solana_landed_slot: '412000007',
        }),
        row({
          solana_claim_state: 'finalized',
          solana_amount_atomic: '2',
          solana_landed_slot: '412000001',
        }),
        row({ solana_claim_state: 'sending' }),
        row({ solana_claim_state: 'submitted' }),
        row({ solana_claim_state: 'needs_review' }),
        // Not counted: nothing that could land, or the reservation returned.
        row({ solana_claim_state: 'reserved' }),
        row({ solana_claim_state: 'released' }),
        // Not this vault (the demo-mint vault) and not this lane.
        row({
          solana_claim_state: 'finalized',
          solana_vault: DEMO_VAULT,
          solana_landed_slot: '499000000',
        }),
        {
          ...row({
            solana_claim_state: 'finalized',
            solana_landed_slot: '499000000',
          }),
          method: 'crypto',
        },
      ]);

      await expect(store.readVaultTotals(VAULT)).resolves.toEqual({
        paid: { count: 2n, sum: 9007199254740995n },
        inflight: { count: 3n, sum: 3_000_000n },
        maxPaidLandedSlot: 412_000_007n,
      });
    });

    it('takes no landed-slot floor from paid rows without a readable landed slot', async () => {
      await withdraws.collection.insertMany([
        row({ solana_claim_state: 'finalized' }),
        row({ solana_claim_state: 'finalized', solana_landed_slot: 'x1' }),
        row({ solana_claim_state: 'submitted', solana_landed_slot: '7' }),
      ]);
      await expect(store.readVaultTotals(VAULT)).resolves.toMatchObject({
        paid: { count: 2n, sum: 2_000_000n },
        maxPaidLandedSlot: null,
      });
    });

    it('refuses a counted row whose amount it cannot read, rather than undercount', async () => {
      await withdraws.collection.insertMany([
        row({ solana_claim_state: 'submitted', solana_amount_atomic: '1e6' }),
      ]);
      await expect(store.readVaultTotals(VAULT)).rejects.toBeInstanceOf(
        SolanaWatcherDataError,
      );
    });

    it('returns non-terminal rows and rows released since the cutoff, of the configured vault', async () => {
      const since = new Date('2026-09-03T00:00:00.000Z');
      const keep = [
        row({
          solana_claim_state: 'reserved',
          solana_payout_id: 'a'.repeat(64),
        }),
        row({ solana_claim_state: 'sending' }),
        row({ solana_claim_state: 'submitted' }),
        row({ solana_claim_state: 'needs_review' }),
        row({
          solana_claim_state: 'released',
          solana_released_at: new Date('2026-09-04T00:00:00.000Z'),
        }),
      ];
      await withdraws.collection.insertMany([
        ...keep,
        row({ solana_claim_state: 'finalized' }),
        row({
          solana_claim_state: 'released',
          solana_released_at: new Date('2026-09-01T00:00:00.000Z'),
        }),
        row({ solana_claim_state: 'reserved', solana_vault: DEMO_VAULT }),
      ]);

      const rows = await store.readReceiptRows(VAULT, since);

      expect(rows.map((r) => r.id).sort()).toEqual(
        keep.map((r) => r._id.toHexString()).sort(),
      );
      const reserved = rows.find((r) => r.state === 'reserved');
      expect(reserved).toMatchObject({
        payoutIdHex: 'a'.repeat(64),
        vault: VAULT,
        amountAtomic: '1000000',
      });
      expect(reserved?.userId).toMatch(/^[0-9a-f]{24}$/);
    });
  });
});
