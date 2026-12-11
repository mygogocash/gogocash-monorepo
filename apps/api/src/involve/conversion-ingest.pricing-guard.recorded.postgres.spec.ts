import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';

import {
  p,
  usePgAdminRig,
  wireRow,
  type PgAdminOptions,
} from './testing/conversion-ingest-admin.postgres';
import type { Row } from './testing/conversion-ingest-recording.postgres';

const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

externalPostgresConfigured();
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

describePostgres(
  'conversion ingest pricing pull under a guard, recorded on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(240_000);

    const { rig, run, stagePull, withoutRate } = usePgAdminRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-pricing-guard`,
      schemaPrefix: 'recorded_ingest_pricing',
      fxToUsd: mockFxToUsd,
    });
    const { pick } = rig;

    const waiting = (over: Row = {}) =>
      withoutRate(stagePull(p({ currency: 'SGD', ...over })));

    const priced = (
      name: string,
      note: string,
      row: Row,
      options: PgAdminOptions = {},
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
