import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import {
  p,
  useAdminRig,
  wireRow,
  type AdminOptions,
} from './testing/conversion-ingest-admin';
import type { Row } from './testing/conversion-ingest-recording';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6466 Part 3, carried from the re-check of #6764 (its Low 1). The pull that
 * prices an order which waited for an exchange rate, when a guard fires on that
 * same pull: `clearFxPending` clears the flag its own waiting step set and
 * nothing else, so a flag the pull carries for its own reason (here the
 * integrity guard's `amount_out_of_range`) must win. Part 2's pull suite records
 * the pricing pull with no guard (steps 68 to 68c); no step made a guard fire on
 * it, so removing that rule failed none of them. These two steps do, and the
 * second is the same pull with no guard, for contrast.
 *
 * The step is a pull (`upsertFromAuthoritativePull`), not an admin path: it sits
 * in this Part because the re-check asked for it to be carried with the shared
 * harness, and Part 2's spec and recordings stay as they are. The other arm the
 * re-check named, the `flagged` expression of `clearFxPending` for an incoming
 * flag that has no reason, is not recorded: no pull row carries `flagged: true`
 * without a reason (the mappers never set `flagged`; guards set it with their
 * reason), so no recording can reach it.
 *
 * Each step runs on a real MongoDB replica set (`npm run test:mongo`; skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-pricing-guard/`. The order is
 * stored by the real service while the exchange rate lookup finds none (SGD, so
 * the ledger needs a price). Every id is synthetic, and the clock and the
 * environment variables are set per step and restored in `finally`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'conversion ingest pricing pull under a guard, recorded before the layer list (#6466 Part 3)',
  () => {
    jest.setTimeout(240_000);

    const { rig, run, stagePull, withoutRate } = useAdminRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-pricing-guard`,
      databasePrefix: 'recorded_ingest_pricing',
      baseMongoUri: baseMongoUri!,
      fxToUsd: mockFxToUsd,
    });
    const { pick } = rig;

    /** The order, waiting for a rate: stored while the lookup finds none. */
    const waiting = (over: Row = {}) =>
      withoutRate(stagePull(p({ currency: 'SGD', ...over })));

    const priced = (
      name: string,
      note: string,
      row: Row,
      options: AdminOptions = {},
    ) =>
      run(
        name,
        {
          method: 'upsertFromAuthoritativePull',
          note,
          source: 'involve',
          row,
        },
        () =>
          pick('legacy').upsertFromAuthoritativePull(wireRow(row), 'involve'),
        options,
      );

    it('records the pull that prices a waiting order, with and without a guard on that pull', async () => {
      await priced(
        '01-pricing-pull-whose-integrity-guard-fires-keeps-the-guards-reason',
        "the stored order waits for a rate; the pull prices it (the waiting flag is off) and its payout is over 10,000,000, so the integrity guard flags it: the guard's reason is stored and the order stays flagged and quarantined, instead of the flag being cleared over it",
        p({ currency: 'SGD', payout: 20_000_000 }),
        { stage: waiting() },
      );
      await priced(
        '01a-pricing-pull-with-no-guard-clears-the-waiting-flag',
        'the same pull with an ordinary payout: the order is priced and the waiting flag is cleared',
        p({ currency: 'SGD' }),
        { stage: waiting() },
      );
    });
  },
);
