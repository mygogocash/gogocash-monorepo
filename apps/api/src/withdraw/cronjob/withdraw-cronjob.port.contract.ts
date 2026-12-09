import {
  PREDATES_MINT_REASON,
  UNCONFIRMED_FIRST_APPROVAL_REASON,
} from 'src/involve/postback-attribution';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { WithdrawCronjobPort } from './withdraw-cronjob.port';

type Row = Record<string, unknown>;

export type WithdrawCronjobContractHarness = {
  /** The port over the conversions and the missing-order claims. */
  port(): WithdrawCronjobPort;
  /** The port built without the missing-order claims (TasksModule). */
  portWithoutClaims(): WithdrawCronjobPort;
  /** The port over a store that refuses every read. */
  brokenPort(): WithdrawCronjobPort;
  reset(): Promise<void>;
  /** Stores conversions as given, outside the port. */
  storeConversions(rows: Row[]): Promise<void>;
  /** Stores missing-order claims as given, outside the port. */
  storeClaims(rows: Row[]): Promise<void>;
  /** True for the broken store's own refusal. */
  isStoreDownError(error: unknown): boolean;
};

const at = (iso: string) => new Date(iso);

/**
 * A Pending Involve row purchased at `iso`. A field `extra` sets to
 * undefined is left out of the row.
 */
function pending(conversionId: number, iso: string, extra: Row = {}): Row {
  const row: Row = {
    conversion_id: conversionId,
    conversion_status: 'pending',
    source: 'involve',
    datetime_conversion: at(iso),
    ...extra,
  };
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => {
      throw new Error('the broken store answered');
    },
    (error: unknown) => error,
  );
}

/**
 * #6405 Part 18: what every `WithdrawCronjobPort` adapter keeps. The month
 * lists are the ones `JobService` read on main; which months a run reads is
 * the caller's decision and is not tested here.
 */
export function describeWithdrawCronjobPortContract(
  name: string,
  harness: () => WithdrawCronjobContractHarness,
): void {
  describe(`WithdrawCronjobPort contract (${name})`, () => {
    let h: WithdrawCronjobContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('pendingInvolveCohorts', () => {
      it('answers each month holding a Pending Involve row once, oldest first', async () => {
        await h.storeConversions([
          pending(11, '2026-03-04T00:00:00.000Z'),
          pending(12, '2025-11-30T23:59:59.000Z'),
          pending(13, '2026-03-20T00:00:00.000Z'),
          // A legacy Involve row has no source, or a null one.
          pending(14, '2026-01-15T00:00:00.000Z', { source: undefined }),
          pending(15, '2025-12-01T00:00:00.000Z', { source: null }),
        ]);

        await expect(h.port().pendingInvolveCohorts()).resolves.toEqual([
          '2025-11',
          '2025-12',
          '2026-01',
          '2026-03',
        ]);
      });

      it('names the month of the purchase in UTC', async () => {
        // 1 April in Bangkok, still 31 March in UTC.
        await h.storeConversions([pending(21, '2026-03-31T20:00:00.000Z')]);

        await expect(h.port().pendingInvolveCohorts()).resolves.toEqual([
          '2026-03',
        ]);
      });

      it('leaves out a row of another source, status, a conversion id of 0 or less, or no real purchase date', async () => {
        await h.storeConversions([
          pending(31, '2026-02-10T00:00:00.000Z'),
          pending(32, '2025-01-10T00:00:00.000Z', { source: 'optimise' }),
          pending(33, '2025-02-10T00:00:00.000Z', {
            conversion_status: 'approved',
          }),
          pending(34, '2025-03-10T00:00:00.000Z', {
            conversion_status: 'Pending',
          }),
          pending(-35, '2025-04-10T00:00:00.000Z'),
          pending(0, '2025-05-10T00:00:00.000Z'),
          {
            ...pending(36, '2025-06-10T00:00:00.000Z'),
            datetime_conversion: '2025-06-10T00:00:00.000Z',
          },
        ]);

        await expect(h.port().pendingInvolveCohorts()).resolves.toEqual([
          '2026-02',
        ]);
      });

      it('answers an empty list when no row is Pending', async () => {
        await expect(h.port().pendingInvolveCohorts()).resolves.toEqual([]);
      });

      it('propagates a refused read', async () => {
        const error = await refusal(() =>
          h.brokenPort().pendingInvolveCohorts(),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('recentFinalInvolveCohorts', () => {
      const since = at('2026-05-01T00:00:00.000Z');

      it('answers the months of Involve rows in the statuses written at or after the time, oldest first', async () => {
        await h.storeConversions([
          // Written exactly at the time (the `$gte` edge), in a month no other
          // row answers, so a strict start drops 2026-03.
          pending(41, '2026-03-02T00:00:00.000Z', {
            conversion_status: 'approved',
            updatedAt: since,
          }),
          // 1 October in Bangkok, still 30 September in UTC.
          pending(42, '2025-09-30T20:00:00.000Z', {
            conversion_status: 'paid',
            updatedAt: at('2026-06-01T00:00:00.000Z'),
          }),
          pending(43, '2026-04-20T00:00:00.000Z', {
            conversion_status: 'paid',
            updatedAt: at('2026-06-01T00:00:00.000Z'),
            source: null,
          }),
          // Written a moment too early.
          pending(44, '2025-10-02T00:00:00.000Z', {
            conversion_status: 'approved',
            updatedAt: at('2026-04-30T23:59:59.999Z'),
          }),
          // Another status.
          pending(45, '2025-11-02T00:00:00.000Z', {
            conversion_status: 'rejected',
            updatedAt: at('2026-06-01T00:00:00.000Z'),
          }),
          // Not Involve, no partner id, no real purchase date.
          pending(46, '2025-12-02T00:00:00.000Z', {
            conversion_status: 'approved',
            updatedAt: at('2026-06-01T00:00:00.000Z'),
            source: 'impact',
          }),
          pending(-47, '2026-01-02T00:00:00.000Z', {
            conversion_status: 'approved',
            updatedAt: at('2026-06-01T00:00:00.000Z'),
          }),
          {
            ...pending(48, '2026-02-02T00:00:00.000Z', {
              conversion_status: 'approved',
              updatedAt: at('2026-06-01T00:00:00.000Z'),
            }),
            datetime_conversion: '2026-02-02',
          },
          // Conversion id 0 is no partner id (the `$gt 0` edge): its own month.
          pending(0, '2025-12-15T00:00:00.000Z', {
            conversion_status: 'approved',
            updatedAt: at('2026-06-01T00:00:00.000Z'),
          }),
        ]);

        await expect(
          h.port().recentFinalInvolveCohorts(['approved', 'paid'], since),
        ).resolves.toEqual(['2025-09', '2026-03', '2026-04']);
      });

      it('answers an empty list for a status no row holds', async () => {
        await h.storeConversions([
          pending(49, '2026-04-02T00:00:00.000Z', {
            conversion_status: 'approved',
            updatedAt: since,
          }),
        ]);

        await expect(
          h.port().recentFinalInvolveCohorts(['rejected'], since),
        ).resolves.toEqual([]);
      });

      it('propagates a refused read', async () => {
        const error = await refusal(() =>
          h.brokenPort().recentFinalInvolveCohorts(['approved'], since),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('openNotPendingInvolveCohorts', () => {
      it('answers the months of open Involve rows that are not exactly Pending', async () => {
        await h.storeConversions([
          pending(51, '2026-01-05T00:00:00.000Z', {
            conversion_status: 'processing',
          }),
          // 1 September in Bangkok, still 31 August in UTC.
          pending(52, '2025-08-31T20:00:00.000Z', { conversion_status: '' }),
          pending(53, '2025-09-05T00:00:00.000Z', {
            conversion_status: undefined,
          }),
          pending(54, '2025-10-05T00:00:00.000Z', {
            conversion_status: 'quarantined',
            flag_reason: PREDATES_MINT_REASON,
          }),
          pending(50, '2025-11-05T00:00:00.000Z', {
            conversion_status: 'quarantined',
            flag_reason: UNCONFIRMED_FIRST_APPROVAL_REASON,
          }),
          // Pending, final, or quarantined for another reason: left out.
          pending(55, '2024-01-05T00:00:00.000Z'),
          pending(56, '2024-02-05T00:00:00.000Z', {
            conversion_status: 'approved',
          }),
          pending(57, '2024-03-05T00:00:00.000Z', {
            conversion_status: 'quarantined',
            flag_reason: 'manual_hold',
          }),
          pending(58, '2024-04-05T00:00:00.000Z', {
            conversion_status: 'processing',
            source: 'accesstrade',
          }),
          pending(-59, '2024-05-05T00:00:00.000Z', {
            conversion_status: 'processing',
          }),
        ]);

        await expect(h.port().openNotPendingInvolveCohorts()).resolves.toEqual([
          '2025-08',
          '2025-09',
          '2025-10',
          '2025-11',
          '2026-01',
        ]);
      });

      it('propagates a refused read', async () => {
        const error = await refusal(() =>
          h.brokenPort().openNotPendingInvolveCohorts(),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('awaitingPaymentInvolveCohorts', () => {
      // A time long before the run's own clock, so a port that reads its
      // own clock instead of `now` answers differently.
      const now = at('2026-03-01T00:00:00.000Z');
      const approved = (id: number, iso: string, extra: Row = {}): Row =>
        pending(id, iso, {
          conversion_status: 'approved',
          partner_approved_at: at('2026-01-20T00:00:00.000Z'),
          ...extra,
        });

      it('answers the months of approved Involve rows still waiting for payment at the given time', async () => {
        await h.storeConversions([
          approved(61, '2025-12-10T00:00:00.000Z'),
          // 1 August in Bangkok, still 31 July in UTC.
          approved(62, '2025-07-31T20:00:00.000Z', {
            partner_status: 'approved',
          }),
          // A take-back inside the window at `now` keeps the row.
          approved(63, '2025-08-10T00:00:00.000Z', {
            partner_reversal_open_at: at('2026-02-01T00:00:00.000Z'),
          }),
        ]);

        await expect(
          h.port().awaitingPaymentInvolveCohorts(now),
        ).resolves.toEqual(['2025-07', '2025-08', '2025-12']);
      });

      it('leaves out a row paid, marked paid by the partner, minted by GoGoCash, taken back long before the time, or not approved', async () => {
        await h.storeConversions([
          approved(64, '2025-12-10T00:00:00.000Z'),
          approved(65, '2024-01-10T00:00:00.000Z', {
            partner_paid_at: at('2026-02-01T00:00:00.000Z'),
          }),
          approved(66, '2024-02-10T00:00:00.000Z', { partner_status: 'paid' }),
          approved(67, '2024-03-10T00:00:00.000Z', {
            quest_synthetic_reward: true,
          }),
          approved(68, '2024-04-10T00:00:00.000Z', {
            partner_reversal_open_at: at('2025-10-01T00:00:00.000Z'),
          }),
          approved(69, '2024-05-10T00:00:00.000Z', {
            conversion_status: 'paid',
          }),
          approved(70, '2024-06-10T00:00:00.000Z', {
            source: 'optimise',
          }),
        ]);

        await expect(
          h.port().awaitingPaymentInvolveCohorts(now),
        ).resolves.toEqual(['2025-12']);
      });

      it('propagates a refused read', async () => {
        const error = await refusal(() =>
          h.brokenPort().awaitingPaymentInvolveCohorts(now),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('openClaimCohorts', () => {
      it('answers the purchase months (UTC) of claims still waiting for the partner, oldest first', async () => {
        await h.storeClaims([
          {
            status: 'pending',
            purchase_date: at('2026-02-28T20:00:00.000Z'),
            purchaseDate: '2026-02-28',
          },
          {
            status: 'under_review',
            purchase_date: at('2025-10-03T00:00:00.000Z'),
            purchaseDate: '2025-10-03',
          },
          // Filed before purchase_date existed: only the text.
          { status: 'pending', purchaseDate: '2025-06-15' },
          {
            status: 'pending',
            purchase_date: null,
            purchaseDate: '2025-07-15',
          },
          {
            status: 'pending',
            purchase_date: at('2026-02-01T00:00:00.000Z'),
            purchaseDate: '2026-02-01',
          },
        ]);

        await expect(h.port().openClaimCohorts()).resolves.toEqual([
          '2025-06',
          '2025-07',
          '2025-10',
          '2026-02',
        ]);
      });

      it('reads purchase_date before the purchaseDate text', async () => {
        await h.storeClaims([
          {
            status: 'pending',
            purchase_date: at('2025-03-03T00:00:00.000Z'),
            purchaseDate: '2025-09-09',
          },
        ]);

        await expect(h.port().openClaimCohorts()).resolves.toEqual(['2025-03']);
      });

      it('reads a purchaseDate text with no zone as UTC, whatever the host time zone', async () => {
        // Local midnight in Bangkok would be 28 February in UTC.
        await h.storeClaims([
          { status: 'pending', purchaseDate: '2026-03-01T00:00:00' },
        ]);

        await expect(h.port().openClaimCohorts()).resolves.toEqual(['2026-03']);
      });

      it('leaves out a decided claim and a claim with no readable purchase date', async () => {
        await h.storeClaims([
          {
            status: 'approved',
            purchase_date: at('2025-01-03T00:00:00.000Z'),
            purchaseDate: '2025-01-03',
          },
          {
            status: 'rejected',
            purchase_date: at('2025-02-03T00:00:00.000Z'),
            purchaseDate: '2025-02-03',
          },
          { status: 'pending', purchaseDate: 'not a date' },
          { status: 'under_review' },
          {
            status: 'under_review',
            purchase_date: at('2025-04-03T00:00:00.000Z'),
            purchaseDate: '2025-04-03',
          },
        ]);

        await expect(h.port().openClaimCohorts()).resolves.toEqual(['2025-04']);
      });

      it('answers an empty list on a store without the missing-order claims', async () => {
        await h.storeClaims([
          {
            status: 'pending',
            purchase_date: at('2025-04-03T00:00:00.000Z'),
            purchaseDate: '2025-04-03',
          },
        ]);

        await expect(h.portWithoutClaims().openClaimCohorts()).resolves.toEqual(
          [],
        );
      });

      it('propagates a refused read', async () => {
        const error = await refusal(() => h.brokenPort().openClaimCohorts());
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('storedInvolveRows', () => {
      it('answers the stored Involve rows with the ids, any status, with the re-read fields only', async () => {
        await h.storeConversions([
          pending(81, '2026-05-01T00:00:00.000Z', {
            conversion_status: 'approved',
            updatedAt: at('2026-05-02T00:00:00.000Z'),
            partner_approved_at: at('2026-05-03T00:00:00.000Z'),
            partner_paid_at: null,
            partner_status: 'approved',
            offer_name: 'Shop',
            quest_synthetic_reward: false,
            partner_reversal_open_at: at('2026-05-04T00:00:00.000Z'),
            payout: 120,
            user_id: 'member-81',
          }),
          pending(82, '2026-05-01T00:00:00.000Z', {
            conversion_status: 'rejected',
            source: undefined,
          }),
          // Another id, another source.
          pending(83, '2026-05-01T00:00:00.000Z'),
          pending(84, '2026-05-01T00:00:00.000Z', { source: 'optimise' }),
        ]);

        const rows = await h.port().storedInvolveRows([81, 82, 84, 99]);

        expectPlainRow(rows);
        const byId = new Map(rows.map((row) => [row.conversion_id, row]));
        expect([...byId.keys()].sort()).toEqual([81, 82]);
        const { _id: firstId, ...first } = byId.get(81)!;
        expect(firstId).toBeDefined();
        expect(first).toEqual({
          conversion_id: 81,
          conversion_status: 'approved',
          updatedAt: at('2026-05-02T00:00:00.000Z'),
          source: 'involve',
          datetime_conversion: at('2026-05-01T00:00:00.000Z'),
          partner_approved_at: at('2026-05-03T00:00:00.000Z'),
          partner_paid_at: null,
          partner_status: 'approved',
          offer_name: 'Shop',
          quest_synthetic_reward: false,
          partner_reversal_open_at: at('2026-05-04T00:00:00.000Z'),
        });
        const { _id: secondId, ...second } = byId.get(82)!;
        expect(secondId).toBeDefined();
        expect(second).toEqual({
          conversion_id: 82,
          conversion_status: 'rejected',
          datetime_conversion: at('2026-05-01T00:00:00.000Z'),
        });
      });

      it('answers an empty list when no id is stored', async () => {
        await h.storeConversions([pending(85, '2026-05-01T00:00:00.000Z')]);

        await expect(h.port().storedInvolveRows([86])).resolves.toEqual([]);
        await expect(h.port().storedInvolveRows([])).resolves.toEqual([]);
      });

      it('propagates a refused read', async () => {
        const error = await refusal(() =>
          h.brokenPort().storedInvolveRows([1]),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
