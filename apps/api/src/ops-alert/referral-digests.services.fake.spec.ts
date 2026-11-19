import { Logger } from '@nestjs/common';

import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

import { ReferralBonusPendingDigestService } from './referral-bonus-pending-digest.service';
import { ReferralDebtReportService } from './referral-debt-report.service';
import {
  brokenReferralDigestsAdapter,
  referralDigestsFakeStore,
  type Row,
} from './testing/referral-digests-fake-store';

/**
 * #6401 Part 11: the two services over the referral digests port, on the
 * in-memory fake store, in CI. The recorded spec
 * (`referral-digests.recorded.mongo.spec.ts`) pins every answer and driver
 * command on a real MongoDB, but it skips in CI. This file pins in CI what each
 * service decides on its own: the digest's 45-day cutoff, its list of twenty,
 * its friend-order reads of 200 bonuses at a time and its error log; the
 * report's four reads in today's order, its one offers read, its 24-hour window
 * from the exact millisecond, and its null for a failed read and for no port.
 * The fake logs every model call in the order the service started it. Data is
 * synthetic.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** 08:00 on 18 Nov 2026 in Bangkok. */
const NOW = new Date('2026-11-18T01:00:00.000Z');
const CUTOFF = new Date(NOW.getTime() - 45 * DAY_MS);
const SINCE = new Date(NOW.getTime() - DAY_MS);

const hex = (n: number): string => `6552d${String(n).padStart(19, '0')}`;
const friendKey = (conversionId: number, network = 'involve'): string =>
  `legacy:purchase:conversion:${network}:default:${conversionId}`;
const bonusKey = (conversionId: number): string =>
  `referral:bonus:v1:source:${friendKey(conversionId)}`;

/** A pending bonus for friend purchase `9000 + n`, minted at `mintedAt`. */
const bonusRow = (n: number, mintedAt: Date): Row => ({
  _id: hex(100 + n),
  offer_name: REFERRAL_BONUS_OFFER_NAME,
  conversion_status: 'pending',
  referral_bonus_payout_key: bonusKey(9000 + n),
  referral_bonus_source_conversion_id: 9000 + n,
  datetime_conversion: mintedAt,
});

/** Friend purchase `9000 + n` on Involve, the order bonus `n` names. */
const orderRow = (n: number): Row => ({
  _id: hex(300 + n),
  conversion_id: 9000 + n,
  source: 'involve',
  conversion_status: 'approved',
  legacy_point_payout_key: friendKey(9000 + n),
});

/** The fee singleton: a 30% fee, a THB 1,000 global Max cap and a 20% share. */
const FEE = {
  _id: hex(700),
  system: 30,
  max_cap: 1000,
  referral_bonus_percent: 20,
};

/** A purchase whose bonus gave up last night, bought after the Max cap cutoff. */
const gaveUpRow = (n: number, over: Row = {}): Row => ({
  _id: hex(400 + n),
  conversion_id: 7700 + n,
  offer_id: 5001,
  source: 'involve',
  conversion_status: 'approved',
  payout: 2000,
  datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
  updatedAt: new Date('2026-11-17T20:00:00.000Z'),
  legacy_point_reconciliation_status: 'completed',
  referral_bonus_dispatch_status: 'exhausted',
  ...over,
});

/** A purchase that finished with no referral mark. */
const finishedRow = (n: number, updatedAt: Date): Row => ({
  _id: hex(600 + n),
  conversion_id: 7800 + n,
  conversion_status: 'approved',
  legacy_point_reconciliation_status: 'completed',
  updatedAt,
});

describe('the referral digests over the fake store (#6401 Part 11, CI)', () => {
  const store = referralDigestsFakeStore();
  const dispatch = jest.fn();
  const saved: Record<string, string | undefined> = {};

  beforeAll(() => {
    // The valuation reads these on every call; the figures below use none.
    for (const key of [
      'MAX_CAP_ENFORCE_FROM',
      'CASHBACK_LOCK_ENABLED',
      'UPSIZE_MAX_CAP_ENFORCE_FROM',
    ]) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(() => {
    store.reset();
    dispatch.mockReset();
    dispatch.mockResolvedValue({ status: 'sent' });
  });

  afterEach(() => jest.restoreAllMocks());

  const digest = () =>
    new ReferralBonusPendingDigestService(store.adapter(), {
      dispatch,
    } as never);
  const report = () => new ReferralDebtReportService(store.adapter());
  const sent = () =>
    dispatch.mock.calls[0]?.[0] as {
      vars: Record<string, string>;
      table: string[][];
    };

  describe('the referral bonus pending digest', () => {
    it('lists a bonus minted a millisecond more than 45 days ago and leaves out one minted exactly 45 days ago', async () => {
      store.storeConversions([
        bonusRow(1, CUTOFF),
        orderRow(1),
        bonusRow(2, new Date(CUTOFF.getTime() - 1)),
        orderRow(2),
      ]);

      await expect(digest().sweepAndAlert(NOW)).resolves.toEqual({
        listed: 1,
        status: 'sent',
      });
      expect(sent().table).toEqual([[bonusKey(9002)]]);
      expect(store.calls[0].filter.datetime_conversion).toEqual({
        $lt: CUTOFF,
      });
    });

    it('lists the oldest twenty bonuses a re-sync can settle and counts the rest', async () => {
      for (let n = 1; n <= 25; n += 1) {
        store.storeConversions([
          bonusRow(n, new Date(CUTOFF.getTime() - n * HOUR_MS)),
          orderRow(n),
        ]);
      }

      await expect(digest().sweepAndAlert(NOW)).resolves.toEqual({
        listed: 20,
        status: 'sent',
      });
      expect(sent().table).toHaveLength(20);
      expect(sent().table[0]).toEqual([bonusKey(9025)]);
      expect(sent().vars).toMatchObject({
        count: '25',
        resyncCount: '25',
        overflowCount: '5',
      });
    });

    it('reads the friend orders of 201 bonuses 200 at a time', async () => {
      for (let n = 1; n <= 201; n += 1) {
        store.storeConversions([
          bonusRow(n, new Date(CUTOFF.getTime() - n * HOUR_MS)),
          orderRow(n),
        ]);
      }

      await digest().sweepAndAlert(NOW);

      const friendReads = store.calls
        .filter((call) => 'conversion_id' in call.filter)
        .map(
          (call) =>
            (call.filter.conversion_id as { $in: unknown[] }).$in.length,
        );
      expect(friendReads).toEqual([200, 1]);
      expect(sent().vars.count).toBe('201');
    });

    it('answers failed without dispatching, and logs the error with its stack, when a read fails', async () => {
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const service = new ReferralBonusPendingDigestService(
        brokenReferralDigestsAdapter(new Error('fake store down')),
        { dispatch } as never,
      );

      await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 0,
        status: 'failed',
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledTimes(1);
      expect(errors.mock.calls[0][0]).toBe(
        'Referral bonus pending digest failed.',
      );
      expect(String(errors.mock.calls[0][1])).toMatch(
        /^Error: fake store down\n {4}at /,
      );
    });
  });

  describe('the referral debt report', () => {
    it("starts today's four reads in today's order, the fee singleton twice, then reads the offers once", async () => {
      store.storeFeeRates([FEE]);
      store.storeConversions([gaveUpRow(1), gaveUpRow(2, { offer_id: 5002 })]);

      await report().report(NOW);

      expect(store.calls.map((call) => `${call.model}.${call.method}`)).toEqual(
        [
          'FeeRate.findOne',
          'FeeRate.findOne',
          'Conversion.find',
          'Conversion.countDocuments',
          'Offer.find',
        ],
      );
    });

    it('reads the offers of every marked purchase in one list', async () => {
      store.storeFeeRates([FEE]);
      store.storeConversions([
        gaveUpRow(1),
        gaveUpRow(2, { offer_id: 5002 }),
        gaveUpRow(3, { offer_id: 5003 }),
      ]);

      await report().report(NOW);

      expect(
        store.calls
          .filter((call) => call.model === 'Offer')
          .map((call) => call.filter),
      ).toEqual([{ offer_id: { $in: [5001, 5002, 5003] } }]);
    });

    it('values a purchase on the fee singleton and the share it read', async () => {
      // THB 2,000 less the 30% fee is THB 1,400, capped at the global THB
      // 1,000; 20% of that is THB 200, which is 20,000 satang.
      store.storeFeeRates([FEE]);
      store.storeConversions([gaveUpRow(1, { offer_id: 5002 })]);

      const summary = await report().report(NOW);

      expect(summary?.owedSatang).toBe(20_000);
      expect(summary?.byReasonSatang).toEqual({ gave_up: 20_000 });
    });

    it('takes a mark written exactly 24 hours back as proof the marking ran', async () => {
      store.storeFeeRates([FEE]);
      store.storeConversions([
        gaveUpRow(1, {
          updatedAt: SINCE,
          legacy_point_reconciliation_status: 'ready',
        }),
      ]);

      const summary = await report().report(NOW);

      expect(summary?.heartbeat).toEqual({
        verdict: 'healthy',
        trustworthy: true,
      });
    });

    it('counts a purchase finished exactly 24 hours back, and no mark written a millisecond earlier', async () => {
      store.storeFeeRates([FEE]);
      store.storeConversions([
        gaveUpRow(1, {
          updatedAt: new Date(SINCE.getTime() - 1),
          legacy_point_reconciliation_status: 'ready',
        }),
        finishedRow(1, SINCE),
      ]);

      const summary = await report().report(NOW);

      expect(summary?.heartbeat).toEqual({
        verdict: 'not_marking',
        trustworthy: false,
      });
    });

    it('answers null with a warning, and never throws, when a read fails', async () => {
      const warnings = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await expect(
        new ReferralDebtReportService(
          brokenReferralDigestsAdapter(new Error('fake store down')),
        ).report(NOW),
      ).resolves.toBeNull();
      expect(warnings.mock.calls).toEqual([
        ['Referral debt report failed: fake store down'],
      ]);
    });

    it('answers null with no port', async () => {
      await expect(new ReferralDebtReportService().report(NOW)).resolves.toBe(
        null,
      );
    });
  });
});
