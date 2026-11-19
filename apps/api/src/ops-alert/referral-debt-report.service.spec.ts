import { ReferralDebtReportService } from './referral-debt-report.service';
import { MongoReferralDigestsAdapter } from './referral-digests.mongo.adapter';

const NOW = new Date('2026-09-20T01:00:00.000Z');
const LAST_NIGHT = new Date('2026-09-19T18:00:00.000Z');
const LONG_AGO = new Date('2026-09-01T00:00:00.000Z');

function service(
  over: {
    docs?: unknown[];
    fee?: unknown;
    finished?: number;
    offers?: unknown[];
  } = {},
) {
  const docs = over.docs ?? [];
  const conversionModel = {
    find: () => ({ lean: () => Promise.resolve(docs) }),
    countDocuments: () => Promise.resolve(over.finished ?? 1),
  };
  const feeRateModel = {
    findOne: () => ({
      lean: () =>
        Promise.resolve(over.fee ?? { system: 0, referral_bonus_percent: 15 }),
    }),
  };
  const offerModel = {
    find: jest.fn(() => ({ lean: () => Promise.resolve(over.offers ?? []) })),
  };
  return new ReferralDebtReportService(
    new MongoReferralDigestsAdapter(
      conversionModel as never,
      feeRateModel as never,
      offerModel as never,
    ),
  );
}

describe('ReferralDebtReportService', () => {
  it('given a night of marked purchases > then it reports what is owed, split by reason', async () => {
    /*
     * The number that lands in the 6am note. It has to count only what is
     * genuinely owed: a paid bonus is not debt, and a friend who earned
     * nothing is not debt either.
     */
    const summary = await service({
      docs: [
        // Paid. Not owed.
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'paid',
          payout: 500,
          updatedAt: LAST_NIGHT,
        },
        // Gave up after eight nights. Friend kept ฿200, so ฿30 is owed.
        {
          referral_bonus_dispatch_status: 'exhausted',
          payout: 200,
          updatedAt: LAST_NIGHT,
        },
        // Written down as a correct zero before the rounding was removed.
        // The friend kept ฿4, so ฿0.60 is owed.
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'zero_bonus',
          payout: 4,
          updatedAt: LAST_NIGHT,
        },
      ],
    }).report(NOW);

    expect(summary?.owedSatang).toBe(3060);
    expect(summary?.byReasonSatang).toEqual({
      gave_up: 3000,
      rounded_away: 60,
    });
  });

  it('given purchases finished but nothing was marked > then the figure says it cannot be trusted', async () => {
    /*
     * The heartbeat, carried with the number. Every row here was last touched
     * weeks ago, so nothing ran last night — and a zero on such a night means
     * nothing at all.
     */
    const summary = await service({
      docs: [
        {
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'paid',
          payout: 500,
          updatedAt: LONG_AGO,
        },
      ],
      finished: 140,
    }).report(NOW);

    expect(summary?.heartbeat).toEqual({
      verdict: 'not_marking',
      trustworthy: false,
    });
  });

  it("given an unpaid bonus on a partner shop with a Max cap > then it is valued on the friend's capped cashback (#2847)", async () => {
    /*
     * The report must value a debt the way the payment pays it. At a partner
     * shop the friend is capped at the shop's live Max cap: 2,000 raw, 30%
     * fee -> 1,400, capped at 50. 15% of 50 is 7.50, not 15% of 1,400.
     */
    const summary = await service({
      fee: { system: 30, max_cap: 100000, referral_bonus_percent: 15 },
      offers: [{ offer_id: 9001, source: 'involve', max_cap: 50 }],
      docs: [
        {
          referral_bonus_dispatch_status: 'exhausted',
          offer_id: 9001,
          source: 'involve',
          payout: 2000,
          datetime_conversion: new Date('2026-09-01T00:00:00.000Z'),
          updatedAt: LAST_NIGHT,
        },
      ],
    }).report(NOW);

    expect(summary?.owedSatang).toBe(750);
  });

  it('given no database at all > then it reports nothing rather than throwing', async () => {
    /*
     * This runs inside the daily "everything is fine" note, and that note's
     * ABSENCE is how an operator learns the scheduler died. A report that
     * throws would delete the note and manufacture a false emergency.
     */
    const bare = new ReferralDebtReportService();
    await expect(bare.report(NOW)).resolves.toBeNull();
  });
});
