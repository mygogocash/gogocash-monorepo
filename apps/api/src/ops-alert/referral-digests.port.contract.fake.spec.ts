import { MongoReferralDigestsAdapter } from './referral-digests.mongo.adapter';
import { describeReferralDigestsPortContract } from './referral-digests.port.contract';
import {
  brokenReferralDigestsAdapter,
  referralDigestsFakeStore,
} from './testing/referral-digests-fake-store';

/**
 * The referral digests port contract on an in-memory fake (#6401 Part 11). CI
 * runs this file. `referral-digests.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI. The fake, and what it honours, is
 * described in `testing/referral-digests-fake-store.ts`.
 */

const STORE_DOWN = 'database unavailable';

describe('MongoReferralDigestsAdapter on the fake store (CI)', () => {
  const store = referralDigestsFakeStore();

  describeReferralDigestsPortContract('fake store', () => ({
    port: () => store.adapter(),
    reset: async () => store.reset(),
    storeConversions: async (rows) => store.storeConversions(rows),
    storeFeeRates: async (rows) => store.storeFeeRates(rows),
    storeOffers: async (rows) => store.storeOffers(rows),
    brokenPort: () => brokenReferralDigestsAdapter(new Error(STORE_DOWN)),
  }));

  describe('a store error', () => {
    const AT = new Date('2026-11-18T01:00:00.000Z');
    const BONUS = {
      referral_bonus_payout_key:
        'referral:bonus:v1:source:legacy:purchase:conversion:involve:default:9001',
      referral_bonus_source_conversion_id: 9001,
    };
    it.each<
      [string, (adapter: MongoReferralDigestsAdapter) => Promise<unknown>]
    >([
      ['waitingBonuses', (a) => a.waitingBonuses(AT)],
      ['friendOrders', (a) => a.friendOrders([BONUS])],
      ['feeSettings', (a) => a.feeSettings()],
      ['referralBonusPercent', (a) => a.referralBonusPercent()],
      ['markedPurchases', (a) => a.markedPurchases()],
      ['countFinishedPurchases', (a) => a.countFinishedPurchases(AT)],
      [
        'offerMaxCaps',
        (a) => a.offerMaxCaps([{ offer_id: 5001, source: 'involve' }]),
      ],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      await expect(call(brokenReferralDigestsAdapter(storeError))).rejects.toBe(
        storeError,
      );
    });
  });
});
