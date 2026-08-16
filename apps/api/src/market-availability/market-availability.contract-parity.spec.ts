import {
  launchedMarketsFrom,
  resolveMarketAvailability,
} from '@gogocash/contracts';

import { marketAvailabilityFromEnv } from '../../scripts/backfill-market-availability';
import { launchedMarkets } from '../utils/market';

/**
 * Turns silent drift between the env implementation and the contract into a red
 * build, for as long as both exist.
 *
 * The migration is deliberately mid-flight: the collection and admin panel are
 * live, but the withdraw gate and registration still read `LAUNCHED_MARKETS`.
 * That means the SAME policy has two implementations — `launchedMarkets` in
 * `utils/market.ts` and `resolveMarketAvailability` in the contract — and the
 * panel promises operators they can compare the two before the cutover. If they
 * diverge, that comparison is confidently wrong and nothing else notices: the
 * contract spec next door asserts the intended parity in PROSE only.
 *
 * Delete this spec at the cutover, when the duplicate goes away.
 */
describe('market availability parity: env implementation vs contract resolver', () => {
  const ENV_CASES: { name: string; env: NodeJS.ProcessEnv }[] = [
    { name: 'unset', env: {} },
    { name: 'empty string', env: { LAUNCHED_MARKETS: '' } },
    { name: 'home only', env: { LAUNCHED_MARKETS: 'TH' } },
    {
      name: 'the current production value',
      env: { LAUNCHED_MARKETS: 'TH,VN,PH' },
    },
    { name: 'every market', env: { LAUNCHED_MARKETS: 'TH,VN,PH,LA' } },
    { name: 'home omitted', env: { LAUNCHED_MARKETS: 'VN,PH' } },
    { name: 'unknown entry', env: { LAUNCHED_MARKETS: 'TH,SG' } },
    { name: 'unparseable entry', env: { LAUNCHED_MARKETS: 'TH,VNM' } },
    { name: 'lowercase and padded', env: { LAUNCHED_MARKETS: ' th , vn ' } },
    { name: 'duplicated entry', env: { LAUNCHED_MARKETS: 'TH,VN,VN' } },
  ];

  it.each(ENV_CASES)(
    'resolves the same launched set as launchedMarkets for $name',
    ({ env }) => {
      // The bridge: the backfill's env reader produces rows, the contract
      // resolves them. That is exactly the path the cutover will take, so
      // comparing its output against the live env parser compares the two
      // implementations end to end rather than restating either.
      const viaContract = launchedMarketsFrom(
        resolveMarketAvailability(marketAvailabilityFromEnv(env)),
      );
      const viaEnv = launchedMarkets(env);

      expect([...viaContract].sort()).toEqual([...viaEnv].sort());
    },
  );

  it('agrees that the home market is always launched', () => {
    // Both sides special-case it, for the same reason (registration falls back
    // there) — so both have to keep doing it.
    for (const { env } of ENV_CASES) {
      expect(launchedMarkets(env)).toContain('TH');
      expect(
        launchedMarketsFrom(
          resolveMarketAvailability(marketAvailabilityFromEnv(env)),
        ),
      ).toContain('TH');
    }
  });
});
