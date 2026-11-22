/**
 * #6398 Part 6: mutants the adapter pins - each row names what breaks if the
 * matching test is removed.
 *
 * | ID | Mutant | Killed by |
 * |----|--------|-----------|
 * | M1 | Drop `{ enabled: true }` on merchant list | listEnabledMerchants command pin |
 * | M2 | Drop `user_id` on settings read | readUserSettings command pin |
 * | M3 | Drop `upsert: true` on settings write | upsertUserSettings command pin |
 * | M4 | Drop `$set` wrapper on settings write | commands replay spec |
 * | M5 | Drop `observed_at` sort on timeline | listMemberDetections command pin |
 * | M6 | Drop `limit(50)` on timeline | listMemberDetections command pin |
 * | M7 | Drop `expires_at` gt on screenshot read | findActiveScreenshotJob command pin |
 * | M8 | Swallow settings read failure as null | contract store-failures settings read |
 * | M9 | Swallow detection insert failure | contract store-failures detection insert |
 * | M10 | Skip OfferCashbackAllowedPort on port | contract hands out reader |
 * | M11 | Drop `enabled` on mint merchant read | findEnabledMerchant uses enabled true |
 * | M12 | Chain create without await on detection | service port spec awaits insert |
 */

import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';

import { MongoGototrackAdapter } from './gototrack.mongo.adapter';

describe('Gototrack adapter mutant table (#6398 Part 6)', () => {
  it('M10 - offerCashbackAllowedReads is an OfferCashbackAllowedPort', () => {
    const adapter = new MongoGototrackAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { exists: jest.fn(), distinct: jest.fn() } as never,
    );
    expect(adapter.offerCashbackAllowedReads()).toBeInstanceOf(
      OfferCashbackAllowedPort,
    );
  });
});
