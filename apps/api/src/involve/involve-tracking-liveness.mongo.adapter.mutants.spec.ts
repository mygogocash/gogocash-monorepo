/**
 * #6398 Part 4 PR B: mutants the adapter pins.
 *
 * | ID | Mutant | Killed by |
 * |----|--------|-----------|
 * | M1 | Drop `$match` on list health | mongo.adapter.spec aggregation pin |
 * | M2 | Drop `_hop_rank` sort | mongo.adapter.spec sort pin |
 * | M3 | Drop queued filter on claim | commands claim filter pin |
 * | M4 | Drop `createdAt` sort on claim | commands claim sort pin |
 * | M5 | Drop `ACTIVE_OFFER_FILTER` on live hide | commands live-hide pin |
 * | M6 | Drop `skip_auto_hide` guard on live hide | commands live-hide filter pin |
 * | M7 | Drop `partner_availability` guard on second hide | contract hide cases |
 * | M8 | Swallow offer read failure as null | contract store-failures offer read |
 * | M9 | Swallow run write failure | contract store-failures run write |
 * | M10 | Skip `createIndexes` on boot | commands index pin |
 * | M11 | Drop `lean` on findOfferById | contract find row shape |
 * | M12 | Drop `returnDocument: after` on claim | claim sets running status |
 */

import { MongoInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.mongo.adapter';

describe('Involve tracking liveness adapter mutant table (#6398 Part 4 PR B)', () => {
  it('M10 — startRunIndexSetup calls createIndexes on the run model', async () => {
    const createIndexes = jest.fn().mockResolvedValue(undefined);
    await new MongoInvolveTrackingLivenessAdapter(
      {} as never,
      { createIndexes } as never,
    ).startRunIndexSetup();
    expect(createIndexes).toHaveBeenCalled();
  });
});
