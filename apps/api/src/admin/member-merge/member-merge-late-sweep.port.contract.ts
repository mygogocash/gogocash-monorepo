import type { MemberMergeLateSweepPort } from './member-merge-late-sweep.port';

export type LateSweepUserSeed = {
  id: string;
  merged_into_user_id?: string | null;
};

export type LateSweepMergeSeed = {
  id: string;
  merge_id: string;
  status: 'running' | 'done';
  kept_user_id: string;
  closed_user_id: string;
  merged_at: Date;
  late_sweep_due: boolean;
  late_sweep_lease_until?: Date | null;
  late_sweep_lease_token?: string | null;
  late_sweep_attempts?: number;
  late_sweep_moved?: number;
};

export type LateSweepConversionSeed = {
  id: string;
  conversion_id: number;
  user_id?: string | null;
  aff_sub1?: string | null;
  merged_from_user_id?: string | null;
  conversion_status?: string;
  payout?: number;
  sale_amount?: number;
  lifecycle_transition_version?: number;
  lifecycle_payload_hash?: string | null;
};

export type LateSweepWalletAdjustmentSeed = {
  id: string;
  user_id: string;
  idempotency_key: string;
  amount?: number;
};

export type StoredMergeState = {
  merge_id: string;
  late_sweep_due: boolean | null;
  late_sweep_attempts: number | null;
  late_sweep_moved: number | null;
  late_sweep_last_error: string | null;
  late_sweep_cleared_at: Date | null;
  audit: Record<string, unknown> | null;
  moved_ids: Record<string, unknown> | null;
};

export type MemberMergeLateSweepContractHarness = {
  port(appendRequired: jest.Mock): MemberMergeLateSweepPort;
  brokenPort(appendRequired: jest.Mock): MemberMergeLateSweepPort;
  reset(): Promise<void>;
  seedUsers(rows: readonly LateSweepUserSeed[]): Promise<void>;
  seedMerges(rows: readonly LateSweepMergeSeed[]): Promise<void>;
  seedConversions(rows: readonly LateSweepConversionSeed[]): Promise<void>;
  seedWalletAdjustments(
    rows: readonly LateSweepWalletAdjustmentSeed[],
  ): Promise<void>;
  findMerge(mergeId: string): Promise<StoredMergeState | null>;
  findConversion(id: string): Promise<{
    id: string;
    user_id: string | null;
    aff_sub1: string | null;
    merged_from_user_id: string | null;
    lifecycle_payload_hash: string | null;
  } | null>;
  findWalletAdjustment(id: string): Promise<{
    id: string;
    user_id: string;
  } | null>;
};

const T0 = new Date('2026-11-06T05:00:00.000Z');
const hexOf = (n: number) => n.toString(16).padStart(24, '0');

export function describeMemberMergeLateSweepContract(
  name: string,
  makeHarness: () => MemberMergeLateSweepContractHarness,
): void {
  describe(`MemberMergeLateSweepPort contract (${name})`, () => {
    let harness: MemberMergeLateSweepContractHarness;
    let appendRequired: jest.Mock;
    let port: MemberMergeLateSweepPort;

    beforeEach(async () => {
      harness = makeHarness();
      await harness.reset();
      appendRequired = jest.fn(async () => undefined);
      port = harness.port(appendRequired);
    });

    it('clears a settled due merge when nothing remains on the closed account', async () => {
      const kept = hexOf(1);
      const closed = hexOf(2);
      await harness.seedUsers([
        { id: kept },
        { id: closed, merged_into_user_id: kept },
      ]);
      await harness.seedMerges([
        {
          id: hexOf(100),
          merge_id: 'merge-clean',
          status: 'done',
          kept_user_id: kept,
          closed_user_id: closed,
          merged_at: new Date(T0.getTime() - 3 * 60_000),
          late_sweep_due: true,
        },
        {
          id: hexOf(101),
          merge_id: 'merge-unsettled',
          status: 'done',
          kept_user_id: kept,
          closed_user_id: closed,
          merged_at: new Date(T0.getTime() - 30_000),
          late_sweep_due: true,
        },
        {
          id: hexOf(102),
          merge_id: 'merge-leased',
          status: 'done',
          kept_user_id: kept,
          closed_user_id: closed,
          merged_at: new Date(T0.getTime() - 5 * 60_000),
          late_sweep_due: true,
          late_sweep_lease_until: new Date(T0.getTime() + 60_000),
          late_sweep_lease_token: 'active-lease',
        },
      ]);

      const res = await port.sweepDue(T0);
      expect(res).toEqual({ swept: 1, cleared: 1, moved: 0, failures: [] });
      expect(appendRequired).not.toHaveBeenCalled();

      const stored = await harness.findMerge('merge-clean');
      expect(stored?.late_sweep_due).toBe(false);
      expect(stored?.late_sweep_cleared_at).toEqual(T0);
      expect(stored?.late_sweep_attempts).toBe(1);
      expect(stored?.late_sweep_last_error).toBeNull();
    });

    it('moves late conversions (user_id, aff_sub1, merged_from_user_id, lifecycle_payload_hash) and late wallet adjustments, then clears on second pass', async () => {
      const kept = hexOf(10);
      const closed = hexOf(11);
      await harness.seedUsers([
        { id: kept },
        { id: closed, merged_into_user_id: kept },
      ]);
      await harness.seedMerges([
        {
          id: hexOf(200),
          merge_id: 'merge-late-rows',
          status: 'done',
          kept_user_id: kept,
          closed_user_id: closed,
          merged_at: new Date(T0.getTime() - 5 * 60_000),
          late_sweep_due: true,
        },
      ]);
      await harness.seedConversions([
        {
          id: hexOf(301),
          conversion_id: 9001,
          user_id: closed,
          aff_sub1: `user_id:${closed}`,
          lifecycle_transition_version: 1,
        },
      ]);
      await harness.seedWalletAdjustments([
        {
          id: hexOf(401),
          user_id: closed,
          idempotency_key: 'adj-late-1',
          amount: 15,
        },
      ]);

      const res = await port.sweepDue(T0);
      expect(res).toEqual({ swept: 1, cleared: 1, moved: 2, failures: [] });

      const movedConv = await harness.findConversion(hexOf(301));
      expect(movedConv).toMatchObject({
        id: hexOf(301),
        user_id: kept,
        aff_sub1: `user_id:${kept}`,
        merged_from_user_id: closed,
      });
      expect(typeof movedConv?.lifecycle_payload_hash).toBe('string');

      const movedAdj = await harness.findWalletAdjustment(hexOf(401));
      expect(movedAdj).toEqual({ id: hexOf(401), user_id: kept });

      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'system',
          actor_id: 'member-merge',
          action: 'member.accounts_merged_late_rows',
          entity_type: 'user',
          entity_id: kept,
          metadata: expect.objectContaining({
            merge_id: 'merge-late-rows',
            kept_user_id: kept,
            closed_user_id: closed,
            source: 'late_sweep',
            moved: { conversions: 1, walletadjustments: 1 },
          }),
        }),
      );

      const stored = await harness.findMerge('merge-late-rows');
      expect(stored?.late_sweep_due).toBe(false);
      expect(stored?.late_sweep_moved).toBe(2);
      expect(stored?.moved_ids).toMatchObject({
        conversions: [hexOf(301)],
        walletadjustments: [hexOf(401)],
      });
      expect(stored?.audit).toMatchObject({
        moved: { conversions: 1, walletadjustments: 1 },
      });
    });

    it('follows chained merges to the live end target and fails closed if the chain is broken or wallet adjustment collides', async () => {
      const kept = hexOf(20);
      const finalTarget = hexOf(21);
      const closed = hexOf(22);
      await harness.seedUsers([
        { id: finalTarget },
        { id: kept, merged_into_user_id: finalTarget },
        { id: closed, merged_into_user_id: kept },
      ]);
      await harness.seedMerges([
        {
          id: hexOf(205),
          merge_id: 'merge-chained',
          status: 'done',
          kept_user_id: kept,
          closed_user_id: closed,
          merged_at: new Date(T0.getTime() - 5 * 60_000),
          late_sweep_due: true,
        },
      ]);
      await harness.seedWalletAdjustments([
        { id: hexOf(405), user_id: finalTarget, idempotency_key: 'dup-key' },
        { id: hexOf(406), user_id: closed, idempotency_key: 'dup-key' },
      ]);

      const res = await port.sweepDue(T0);
      expect(res).toEqual({
        swept: 1,
        cleared: 0,
        moved: 0,
        failures: [{ mergeId: 'merge-chained', attempts: 1, error: 'Error' }],
      });

      const stored = await harness.findMerge('merge-chained');
      expect(stored?.late_sweep_due).toBe(true);
      expect(stored?.late_sweep_last_error).toBe('Error');
      expect(await harness.findWalletAdjustment(hexOf(406))).toEqual({
        id: hexOf(406),
        user_id: closed,
      });
    });

    it('rejects on a broken store', async () => {
      await expect(
        harness.brokenPort(appendRequired).sweepDue(T0),
      ).rejects.toThrow();
    });
  });
}
