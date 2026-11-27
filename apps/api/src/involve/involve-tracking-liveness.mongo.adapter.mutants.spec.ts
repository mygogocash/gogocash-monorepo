/**
 * #6398 Part 4 PR B: mutants the adapter pins.
 *
 * | ID | Mutant | Killed by |
 * |----|--------|-----------|
 * | M1 | Drop `$match` on list health | port contract `listHealthPage` decoy (`fake` + `mongo`) |
 * | M2 | Drop `_hop_rank` sort | port contract `listHealthPage` `$switch` rank order (`fake` + `mongo`) |
 * | M3 | Drop queued filter on claim | port contract `claimNextQueuedRun` status decoy (`fake` + `mongo`) |
 * | M4 | Drop `createdAt` sort on claim | port contract `claimNextQueuedRun` oldest-first order (`fake` + `mongo`) |
 * | M5 | Drop `ACTIVE_OFFER_FILTER` on live hide | port contract `tryHideLiveOnPausedHop` active-offer guards (`fake` + `mongo`) |
 * | M6 | Drop `skip_auto_hide` guard on live hide | port contract `tryHideLiveOnPausedHop` `skip_auto_hide` guard (`fake` + `mongo`) |
 * | M7 | Drop `partner_availability` guard on second hide | port contract `tryHideNotYetUnavailableOnPausedHop` unavailable guard (`fake` + `mongo`) |
 * | M8 | Swallow offer read failure as null | port contract `store failures throw > offer read` (`fake` + `mongo`) |
 * | M9 | Swallow run write failure | port contract `store failures throw > run write` (`fake` + `mongo`) |
 * | M10 | Skip `createIndexes` on boot | `commands.spec` index pin & `mutants.spec` |
 * | M11 | Drop `lean` on findOfferById | port contract `findOfferById` `expectPlainRow` (`mongo`) & `{ lean }` wrapper mismatch (`fake`: `toBeNull` / `toMatchObject` / `offer read`) |
 * | M12 | Drop `returnDocument: after` on claim | port contract `claimNextQueuedRun` `status: running` (`fake` + `mongo`) |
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
